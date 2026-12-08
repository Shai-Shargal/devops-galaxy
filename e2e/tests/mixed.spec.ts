import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test as base, expect, planet, pollNow } from '../support/fixtures'
import { startBackend, type Backend } from '../support/backend'
import { startFakeGitlab, type FakeGitlab } from '../support/fakeGitlab'

const SERVICES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../services.mixed.json')

/** The same fixtures, plus a fake GitLab, and a backend that tracks one service on each system. */
const test = base.extend<{ gitlab: FakeGitlab; mixed: Backend }>({
  gitlab: async ({}, use) => {
    const gitlab = await startFakeGitlab()
    await use(gitlab)
    await gitlab.close()
  },
  mixed: async ({ fake, gitlab }, use) => {
    const backend = await startBackend(fake.url, { SERVICES_FILE: SERVICES, GITLAB_API_URL: gitlab.url, GITLAB_TOKEN: 'glpat-FAKE_FOR_E2E' })
    await use(backend)
    await backend.stop()
  }
})

test('a GitHub and a GitLab service sit in one galaxy, each linking to its own system', async ({ page, mixed }) => {
  await page.goto(`${mixed.url}/`)
  await expect(planet(page, 'hub-api')).toHaveAttribute('aria-label', /Status: green$/)
  await expect(planet(page, 'lab-web')).toHaveAttribute('aria-label', /Status: green$/)

  const panel = page.locator('.service-detail-panel')
  await planet(page, 'lab-web').press('Enter')
  await expect(panel).toContainText('Change on GitLab')
  const link = panel.getByRole('link', { name: 'View on GitLab' })
  await expect(link).toHaveAttribute('href', 'https://gitlab.com/acme/platform/web/-/commit/def456abc123')
  await expect(panel.getByRole('link', { name: 'View on GitHub' })).toHaveCount(0)

  await page.keyboard.press('Escape')
  await planet(page, 'hub-api').press('Enter')
  await expect(panel.getByRole('link', { name: 'View on GitHub' })).toHaveCount(1)
})

test('GitHub rate limited: its planet is marked old, while the GitLab planet still changes live', async ({ page, fake, gitlab, mixed }) => {
  await page.goto(`${mixed.url}/`)
  await expect(planet(page, 'hub-api')).toHaveAttribute('aria-label', /Status: green$/)

  fake.limited = true
  gitlab.modes['acme/platform/web'] = 'failing'
  await expect(async () => {
    await pollNow(page)
    await expect(planet(page, 'lab-web')).toHaveAttribute('aria-label', /Status: red$/, { timeout: 1000 })
    await expect(planet(page, 'hub-api')).toHaveAttribute('aria-label', /Status: green, .*out of date/, { timeout: 1000 })
  }).toPass({ timeout: 20_000 })
  await expect(planet(page, 'lab-web')).toHaveAttribute('aria-label', /Status: red$/)

  const health = await (await fetch(`${mixed.url}/api/health`)).json()
  expect(health.status).toBe('degraded')
  expect(health.adapters.github.rateLimitedUntil).not.toBeNull()
  expect(health.adapters.gitlab.rateLimitedUntil).toBeNull()
})
