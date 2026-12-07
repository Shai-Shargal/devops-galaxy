import { test, expect, planet, pollNow } from '../support/fixtures'

const ALL = ['ok', 'failing', 'running', 'queued-stuck', 'waiting', 'no-runs', 'gone', 'flaky']

test.describe('every situation a planet can be in', () => {
  test.use({
    initialModes: {
      'acme/failing': 'failing',
      'acme/running': 'running:2',
      'acme/queued-stuck': 'queued:180', // three hours: far past the 60-minute default
      'acme/waiting': 'waiting:10',
      'acme/no-runs': 'empty',
      'acme/gone': '404' // missing from the very first refresh, so there is nothing earlier to show
    }
  })

  test('is shown, in words and not by colour alone', async ({ page, fake, backend }) => {
    await page.goto(`${backend.url}/`)
    await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: green$/)
    await expect(planet(page, 'flaky')).toHaveAttribute('aria-label', /Status: green$/)

    // "flaky" was fine, then GitHub started failing: its last known status stays, and says it may be old
    fake.modes['acme/flaky'] = '502'

    await expect(planet(page, 'failing')).toHaveAttribute('aria-label', /Status: red$/)
    await expect(planet(page, 'running')).toHaveAttribute('aria-label', /Status: orange$/)
    await expect(planet(page, 'queued-stuck')).toHaveAttribute('aria-label', /Status: orange, stuck: queued for 3 h$/)
    await expect(planet(page, 'waiting')).toHaveAttribute('aria-label', /Status: orange, waiting for approval$/)
    await expect(planet(page, 'no-runs')).toHaveAttribute('aria-label', /Status: unknown, no runs yet$/)
    await expect(planet(page, 'gone')).toHaveAttribute('aria-label', /Status: unknown, unreachable$/)
    await pollNow(page)
    await expect(planet(page, 'flaky')).toHaveAttribute('aria-label', /Status: green, status may be out of date: last refresh failed/)

    // A badge only where there is something the colour cannot say
    for (const id of ['queued-stuck', 'waiting', 'gone', 'flaky']) await expect(planet(page, id).locator('.planet-badge')).toHaveCount(1)
    for (const id of ['ok', 'failing', 'running', 'no-runs']) await expect(planet(page, id).locator('.planet-badge')).toHaveCount(0)

    // The header counts what is on screen: "flaky" still counts as healthy, because that is its last known status
    await expect(page.locator('.stat-item.green .stat-count')).toHaveText('2')
    await expect(page.locator('.stat-item.orange .stat-count')).toHaveText('3')
    await expect(page.locator('.stat-item.red .stat-count')).toHaveText('1')
    await expect(page.locator('.stat-item.unknown .stat-count')).toHaveText('2')
  })
})

test.describe('the detail panel', () => {
  test.use({ initialModes: { 'acme/queued-stuck': 'queued:180', 'acme/gone': '404' } })

  test('says what is wrong, in a sentence', async ({ page, backend }) => {
    await page.goto(`${backend.url}/`)
    await expect(planet(page, 'queued-stuck')).toHaveAttribute('aria-label', /stuck/)
    await planet(page, 'queued-stuck').click()
    await expect(page.locator('.service-detail-panel .detail-warning')).toContainText('queued for 3 h, longer than expected')

    await planet(page, 'gone').click()
    await expect(page.locator('.service-detail-panel .detail-warning')).toContainText('Could not read this service')
    await expect(page.locator('.service-detail-panel .detail-warning')).toContainText('404')
  })
})

test('every planet is on screen', async ({ page, backend }) => {
  await page.goto(`${backend.url}/`)
  for (const id of ALL) await expect(planet(page, id)).toBeVisible()
})

test('the galaxy works without the third-party GalaxyJS host (edwson.com is never contacted)', async ({ page, backend }) => {
  const blocked: string[] = []
  page.on('requestfailed', (request) => {
    if (request.url().includes('edwson.com')) blocked.push(request.url())
  })
  await page.goto(`${backend.url}/`)
  await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: green$/)
  expect(blocked.length, 'the page does ask for GalaxyJS, and the test refuses it').toBeGreaterThan(0)
  await expect(page.locator('.header-title h1')).toHaveText('DevOps Galaxy')
})
