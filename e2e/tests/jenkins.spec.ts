import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test as base, expect, planet, pollNow } from '../support/fixtures'
import { startBackend, type Backend } from '../support/backend'
import { startFakeGitlab, type FakeGitlab } from '../support/fakeGitlab'
import { startFakeJenkins, type FakeJenkins } from '../support/fakeJenkins'

const SERVICES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../services.jenkins.json')
const NOTE = 'No build, test or deploy stages to show'

/** The same fixtures, plus a fake GitLab and a fake Jenkins, and a backend tracking all three systems. */
const test = base.extend<{ gitlab: FakeGitlab; jenkins: FakeJenkins; three: Backend; jenkinsModes: Record<string, string> }>({
  // In place before the backend's first refresh
  jenkinsModes: [{}, { option: true }],
  gitlab: async ({}, use) => {
    const gitlab = await startFakeGitlab()
    await use(gitlab)
    await gitlab.close()
  },
  jenkins: async ({ jenkinsModes }, use) => {
    const jenkins = await startFakeJenkins()
    jenkins.modes = { ...jenkinsModes }
    await use(jenkins)
    await jenkins.close()
  },
  three: async ({ fake, gitlab, jenkins }, use) => {
    const backend = await startBackend(fake.url, {
      SERVICES_FILE: SERVICES,
      GITLAB_API_URL: gitlab.url,
      GITLAB_TOKEN: 'glpat-FAKE_FOR_E2E',
      JENKINS_URL: jenkins.url,
      JENKINS_USER: 'ci-reader',
      JENKINS_TOKEN: 'jenkins-FAKE_FOR_E2E'
    })
    await use(backend)
    await backend.stop()
  }
})

test('Jenkins jobs sit next to GitHub and GitLab; the panel shows stages where there are some and says so where not', async ({ page, three }) => {
  await page.goto(`${three.url}/`)
  for (const id of ['hub-api', 'lab-web', 'jen-pay', 'jen-nightly']) {
    await expect(planet(page, id)).toHaveAttribute('aria-label', /Status: green$/)
  }
  const panel = page.locator('.service-detail-panel')
  const row = (label: string) => panel.locator('.detail-row .label', { hasText: label })

  await planet(page, 'jen-pay').press('Enter')
  await expect(panel).toContainText('Change built by Jenkins')
  await expect(panel.locator('.stage-name')).toHaveText(['Build', 'Test'])
  await expect(panel).not.toContainText(NOTE)
  await expect(row('Branch:')).toHaveCount(1)
  await expect(panel.getByRole('link', { name: /View on/ })).toHaveCount(0)

  await page.keyboard.press('Escape')
  await planet(page, 'jen-nightly').press('Enter')
  await expect(panel).toContainText(NOTE)
  await expect(panel.locator('.stage-name')).toHaveCount(0)
  await expect(row('Run:')).toHaveCount(1)
  await expect(row('Branch:')).toHaveCount(0)
  await expect(row('Repository:')).toHaveCount(0)

  await page.keyboard.press('Escape')
  await planet(page, 'hub-api').press('Enter')
  await expect(panel).not.toContainText(NOTE)
  await expect(row('Branch:')).toHaveCount(1)
})

test.describe('unfinished Jenkins builds', () => {
  test.use({ jenkinsModes: { pay: 'approval', nightly: 'queued' } })

  test('a build waiting for input says so; a queued one claims no run number, commit or stages', async ({ page, three }) => {
    await page.goto(`${three.url}/`)
    await expect(planet(page, 'jen-pay')).toHaveAttribute('aria-label', /Status: orange, waiting for approval/)
    await expect(planet(page, 'jen-nightly')).toHaveAttribute('aria-label', /Status: orange, queued/)

    const panel = page.locator('.service-detail-panel')
    await planet(page, 'jen-nightly').press('Enter')
    await expect(panel).toContainText('Latest Pipeline')
    await expect(panel.locator('.detail-row .label', { hasText: 'Run:' })).toHaveCount(0)
    await expect(panel).not.toContainText('Last Commit')
    await expect(panel).not.toContainText(NOTE)
  })
})

test('Jenkins credentials revoked: its planets are marked old, while GitHub and GitLab still change live', async ({ page, fake, gitlab, jenkins, three }) => {
  await page.goto(`${three.url}/`)
  await expect(planet(page, 'jen-pay')).toHaveAttribute('aria-label', /Status: green$/)

  jenkins.tokenValid = false
  fake.modes['acme/hub-api'] = 'failing'
  gitlab.modes['acme/platform/web'] = 'failing'
  await expect(async () => {
    await pollNow(page)
    await expect(planet(page, 'jen-pay')).toHaveAttribute('aria-label', /Status: green, .*out of date/, { timeout: 1000 })
    await expect(planet(page, 'hub-api')).toHaveAttribute('aria-label', /Status: red$/, { timeout: 1000 })
    await expect(planet(page, 'lab-web')).toHaveAttribute('aria-label', /Status: red$/, { timeout: 1000 })
  }).toPass({ timeout: 20_000 })
  await expect(planet(page, 'jen-nightly')).toHaveAttribute('aria-label', /Status: green, .*out of date/)

  const health = await (await fetch(`${three.url}/api/health`)).json()
  expect(health.status).toBe('degraded')
  expect(health.auth.adapter).toBe('jenkins')
  expect(health.reasons.join(' ')).toContain('Jenkins rejected the credentials')
})
