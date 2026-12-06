/**
 * Service Repository Factory
 *
 * Central place to choose between the mock and real implementations.
 *
 * Selection, highest priority first (see utils/runtimeConfig.ts):
 *   1. ?api=mock | ?api=real in the page URL
 *   2. the server's runtime choice (DATA_SOURCE on the backend, via /config.js)
 *   3. VITE_DATA_SOURCE=mock | real (see .env.example)
 *   4. development builds use mock; production builds use real
 */

import type { IServiceRepository } from './serviceRepository'
import { mockServiceRepository } from './mockServiceRepository'
import { RealServiceRepository } from './realServiceRepository'
import { httpClient } from './client'
import { API_CONFIG, RUNTIME_CONFIG } from '../config'
import { resolveDataSource } from '../utils/runtimeConfig'

function getRepository(): IServiceRepository {
  const dataSource = resolveDataSource({
    query: typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('api') : null,
    runtime: RUNTIME_CONFIG,
    build: import.meta.env.VITE_DATA_SOURCE as unknown,
    dev: import.meta.env.DEV
  })
  if (dataSource === 'real') {
    httpClient.setBaseUrl(API_CONFIG.BASE_URL)
    return new RealServiceRepository(httpClient)
  }
  return mockServiceRepository
}

/**
 * Global service repository instance
 * Use this throughout the application
 */
export const serviceRepository = getRepository()

export type { IServiceRepository } from './serviceRepository'
export { httpClient } from './client'
