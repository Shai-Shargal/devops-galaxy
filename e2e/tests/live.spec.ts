import { test, expect, planet } from '../support/fixtures'
import { startBackend } from '../support/backend'

test('a repository turning red shows up on its own, with no reload', async ({ page, fake, backend }) => {
  await page.goto(`${backend.url}/`)
  await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: green$/)

  fake.modes['acme/ok'] = 'failing'
  // No help from the test: the browser polls (every 5 s at the least), the backend has refreshed by then
  await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: red$/, { timeout: 20_000 })
})

test('the backend goes away: the last known state stays, a banner says so, and it heals when the backend is back', async ({ page, backend }) => {
  await page.goto(`${backend.url}/`)
  await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: green$/)
  await expect(page.locator('.refresh-banner')).toHaveCount(0)

  await backend.kill()
  await expect(page.locator('.refresh-banner')).toContainText('Live data unavailable, showing the last known state', { timeout: 20_000 })
  await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: green$/)

  await backend.restart()
  await expect(page.locator('.refresh-banner')).toHaveCount(0, { timeout: 20_000 })
})

test('the token is revoked: planets keep their last status and say it may be old, and the backend says why', async ({ page, fake, backend }) => {
  await page.goto(`${backend.url}/`)
  await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: green$/)

  fake.tokenValid = false
  await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: green, status may be out of date: last refresh failed/, { timeout: 20_000 })

  const health = await (await fetch(`${backend.url}/api/health`)).json()
  expect(health.status).toBe('down')
  expect(health.auth.rejected).toBe(true)
  expect(backend.output()).not.toContain('ghp_FAKE_TOKEN')
})

test('while the backend is still warming up the page says "loading", then shows the answers within seconds', async ({ page, fake }) => {
  fake.delayMs = 4000 // GitHub is slow: the backend's first refresh is still going when the page loads
  // A refresh interval of a minute: only the browser's quick re-poll while warming up can show the answers sooner
  const backend = await startBackend(fake.url, { REFRESH_INTERVAL: '60000' })
  try {
    await page.goto(`${backend.url}/`)
    await expect(page.locator('.refresh-indicator')).toHaveText('Loading status…')
    await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: unknown, loading status$/)
    await expect(page.locator('.stat-item.green .stat-count')).toHaveText('–')

    fake.delayMs = 0
    await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: green$/, { timeout: 15_000 })
    await expect(page.locator('.refresh-indicator')).not.toHaveText('Loading status…')
    await expect(page.locator('.stat-item.green .stat-count')).toHaveText('8')
  } finally {
    await backend.stop()
  }
})
