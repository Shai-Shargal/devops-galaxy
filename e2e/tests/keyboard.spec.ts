import { test, expect, planet } from '../support/fixtures'

const ORDER = ['ok', 'failing', 'running', 'queued-stuck', 'waiting', 'no-runs', 'gone', 'flaky']
const focusedId = (page: import('@playwright/test').Page): Promise<string | null> =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.serviceId ?? null)

test('the galaxy is ONE Tab stop, and the arrow keys walk the planets in list order', async ({ page, backend }) => {
  await page.goto(`${backend.url}/`)
  await expect(planet(page, 'flaky')).toBeVisible()

  // Exactly one planet can take focus with Tab; the rest are reached with the arrow keys
  await expect(page.locator('.service-planet[tabindex="0"]')).toHaveCount(1)
  await expect(page.locator('.service-planet[tabindex="-1"]')).toHaveCount(ORDER.length - 1)

  await page.keyboard.press('Tab')
  const entry = await focusedId(page)
  expect(entry).toBe('ok')

  await page.keyboard.press('ArrowRight')
  expect(await focusedId(page)).toBe('failing')
  await page.keyboard.press('ArrowDown')
  expect(await focusedId(page)).toBe('running')
  await page.keyboard.press('ArrowLeft')
  expect(await focusedId(page)).toBe('failing')
  await page.keyboard.press('End')
  expect(await focusedId(page)).toBe('flaky')
  await page.keyboard.press('ArrowRight')
  expect(await focusedId(page), 'it stops at the end instead of wrapping').toBe('flaky')
  await page.keyboard.press('Home')
  expect(await focusedId(page)).toBe('ok')

  // One more Tab leaves the galaxy altogether
  await page.keyboard.press('Tab')
  expect(await focusedId(page)).toBeNull()
})

test('Enter opens a planet, focus moves into its panel, and Escape gives it back to the planet', async ({ page, backend }) => {
  await page.goto(`${backend.url}/`)
  await expect(planet(page, 'ok')).toHaveAttribute('aria-label', /Status: green$/)

  await page.keyboard.press('Tab')
  await page.keyboard.press('ArrowRight')
  expect(await focusedId(page)).toBe('failing')
  await page.keyboard.press('Enter')

  const panel = page.locator('.service-detail-panel')
  await expect(panel).toBeVisible()
  await expect(panel).toHaveAttribute('aria-label', 'failing details')
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.service-detail-panel')))).toBe(true)

  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await focusedId(page)).toBe('failing')
})
