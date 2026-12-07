import { test as base, expect, type Locator, type Page } from '@playwright/test'
import { startFakeGithub, type FakeGithub } from './fakeGithub'
import { startBackend, type Backend } from './backend'

interface Options {
  /** What GitHub says about each repository from the start (the backend's first refresh already sees it) */
  initialModes: Record<string, string>
}

interface Fixtures {
  fake: FakeGithub
  /** The real backend, serving the built frontend; it refreshes every second, so a change to `fake` shows within moments */
  backend: Backend
}

/**
 * A fresh fake GitHub and a fresh backend for every test, so nothing one test does (a rejected token, a
 * stale service) leaks into the next. The external GalaxyJS script (edwson.com) is never contacted: the
 * suite must not depend on a third-party host, and the app has to work without it.
 */
export const test = base.extend<Fixtures & Options>({
  initialModes: [{}, { option: true }],
  fake: async ({ initialModes }, use) => {
    const fake = await startFakeGithub()
    fake.modes = { ...initialModes }
    await use(fake)
    await fake.close()
  },
  backend: async ({ fake }, use) => {
    const backend = await startBackend(fake.url)
    await use(backend)
    await backend.stop()
  },
  page: async ({ page }, use) => {
    await page.route('https://edwson.com/**', (route) => route.abort())
    await use(page)
  }
})

export { expect }

/** The planet of a service (a button in the galaxy). */
export const planet = (page: Page, id: string): Locator => page.locator(`[data-service-id="${id}"]`)

/** Ask for fresh data right now, the way coming back to the tab does, instead of waiting for the next poll. */
export const pollNow = (page: Page): Promise<void> =>
  page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
