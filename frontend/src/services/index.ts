/**
 * Service Repository Factory
 *
 * Central place to choose between the mock and real implementations.
 *
 * Selection, highest priority first:
 *   1. ?api=mock | ?api=real in the page URL
 *   2. VITE_DATA_SOURCE=mock | real (see .env.example)
 *   3. development builds use mock; production builds use real
 */

import type { IServiceRepository } from './serviceRepository'
import { mockServiceRepository } from './mockServiceRepository'
import { RealServiceRepository } from './realServiceRepository'
import { httpClient } from './client'
import { API_CONFIG } from '../config'

type DataSource = 'mock' | 'real'

function parseDataSource(value: unknown): DataSource | null {
  return value === 'mock' || value === 'real' ? value : null
}

function chooseDataSource(): DataSource {
  const fromQuery =
    typeof window !== 'undefined'
      ? parseDataSource(new URLSearchParams(window.location.search).get('api'))
      : null

  return (
    fromQuery ??
    parseDataSource(import.meta.env.VITE_DATA_SOURCE) ??
    (import.meta.env.DEV ? 'mock' : 'real')
  )
}

function getRepository(): IServiceRepository {
  if (chooseDataSource() === 'real') {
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
