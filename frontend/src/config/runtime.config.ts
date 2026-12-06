/**
 * Runtime Configuration
 *
 * What the server told this page when it loaded (`window.__GALAXY_CONFIG__`, from /config.js), validated.
 * Anything missing or invalid is simply absent, so the build-time defaults apply. See utils/runtimeConfig.ts.
 */

import { readRuntimeConfig } from '../utils/runtimeConfig'

export const RUNTIME_CONFIG = readRuntimeConfig(
  typeof window === 'undefined' ? undefined : (window as unknown as { __GALAXY_CONFIG__?: unknown }).__GALAXY_CONFIG__
)
