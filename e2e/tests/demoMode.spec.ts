import { test, expect } from '../support/fixtures'

// Demo mode (?api=mock) needs no backend data at all: it is the in-browser mock, editable, with the Add Service dialog.

test('the Add Service dialog is a real modal: focus stays inside it, Escape closes it, focus goes back to its button', async ({ page, backend }) => {
  await page.goto(`${backend.url}/?api=mock`)
  const opener = page.getByRole('button', { name: '+ Add Service' })
  await opener.click()

  const dialog = page.getByRole('dialog', { name: 'Create New Service' })
  await expect(dialog).toBeVisible()
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true)

  // Tab and Shift+Tab wrap around inside the dialog, however many times
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true)
  }
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Shift+Tab')
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true)
  }

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()
})

test('demo mode shows the demo services, including the stale, stuck and no-runs examples', async ({ page, backend }) => {
  await page.goto(`${backend.url}/?api=mock`)
  await expect(page.locator('.service-planet')).toHaveCount(9)
  await expect(page.locator('[data-service-id="inventory-service"]')).toHaveAttribute('aria-label', /stuck: queued for 3 days/)
  await expect(page.locator('[data-service-id="search-service"]')).toHaveAttribute('aria-label', /out of date/)
  await expect(page.locator('[data-service-id="reporting-service"]')).toHaveAttribute('aria-label', /no runs yet/)
})
