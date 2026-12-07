import { test, expect } from '../support/fixtures'

/** Where the first planet is drawn: the animation loop writes its transform every frame. */
const transformOf = (page: import('@playwright/test').Page, id: string): Promise<string> =>
  page.locator(`[data-service-id="${id}"]`).evaluate((el) => (el as HTMLElement).style.transform)

test('by default the galaxy rotates and running planets pulse (the control for the next test)', async ({ page, backend }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto(`${backend.url}/?api=mock`)
  await expect(page.locator('.service-planet')).toHaveCount(9)
  const before = await transformOf(page, 'frontend-service')
  await expect.poll(() => transformOf(page, 'frontend-service'), { timeout: 5000 }).not.toBe(before)
  expect(await page.evaluate(() => document.getAnimations().length)).toBeGreaterThan(0)
})

test('with prefers-reduced-motion nothing rotates, pulses or transitions, and everything still works', async ({ page, backend }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(`${backend.url}/?api=mock`)
  await expect(page.locator('.service-planet')).toHaveCount(9)

  const before = await transformOf(page, 'frontend-service')
  expect(before, 'the planet is placed (the loop still runs)').not.toBe('')
  await page.waitForTimeout(1500)
  expect(await transformOf(page, 'frontend-service'), 'and it does not move').toBe(before)
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0)

  // Interaction is unaffected: the panel opens, and it does not slide in (it has a 300 ms slide
  // animation for everyone else, which the next test shows)
  await page.locator('[data-service-id="frontend-service"]').click()
  await expect(page.locator('.service-detail-panel')).toBeVisible()
  const panel = await page.locator('.service-detail-panel').evaluate((el) => getComputedStyle(el).animationName)
  expect(panel).toBe('none')
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0)
})

test('...whereas by default the panel slides in (so the check above can fail)', async ({ page, backend }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto(`${backend.url}/?api=mock`)
  await expect(page.locator('.service-planet')).toHaveCount(9)
  await page.locator('[data-service-id="frontend-service"]').click()
  await expect(page.locator('.service-detail-panel')).toBeVisible()
  const panel = await page.locator('.service-detail-panel').evaluate((el) => getComputedStyle(el).animationName)
  expect(panel).not.toBe('none')
})
