/**
 * Real Service Repository
 *
 * Reads live pipeline status from the DevOps Galaxy backend
 * (see backend/README.md). The API is read-only: which services exist is
 * configured on the server (backend/data/services.json), so add/update/delete
 * are rejected and the UI hides those controls via `capabilities.readOnly`.
 */

import { ServiceRepository, type RepositoryCapabilities } from './serviceRepository'
import { mapApiServices, computeFreshness, ApiContractError } from './apiMapper'
import type { Freshness } from '../utils/freshness'
import { AppError, ApiResponseError, NetworkError, NotFoundError, ReadOnlyError } from '../errors'
import { API_CONFIG, SPIRAL_CONFIG } from '../config'
import type { Service } from '../types'

/** The part of the HTTP client this repository needs (lets tests substitute a fake). */
export interface HttpGet {
  get<T>(endpoint: string): Promise<T>
}

const LAYOUT = {
  initialTheta: SPIRAL_CONFIG.INITIAL_THETA,
  thetaStep: SPIRAL_CONFIG.LIST_THETA_STEP
}

export class RealServiceRepository extends ServiceRepository {
  readonly capabilities: RepositoryCapabilities = {
    readOnly: true,
    pollIntervalMs: API_CONFIG.POLL_INTERVAL_MS
  }

  /** Freshness of the most recent successful getServices() call */
  private freshness: Freshness | null = null

  constructor(private readonly http: HttpGet) {
    super()
  }

  override getFreshness(): Freshness | null {
    return this.freshness
  }

  /**
   * One request returns every service with its pipeline embedded. Positions
   * come from list order, so they need the whole list and stay stable
   * between polls.
   */
  async getServices(): Promise<Service[]> {
    let body: unknown
    try {
      body = await this.http.get<unknown>('/api/services?include=pipeline')
    } catch (err) {
      if (err instanceof AppError) throw err
      const reason = err instanceof Error ? err.message : String(err)
      throw new NetworkError(
        `Could not reach the DevOps Galaxy API at ${API_CONFIG.BASE_URL} (${reason})`,
        undefined,
        err instanceof Error ? err : undefined
      )
    }

    try {
      const services = mapApiServices(body, LAYOUT)
      // Only after the body mapped cleanly, so a malformed response never replaces good freshness
      this.freshness = computeFreshness(body)
      return services
    } catch (err) {
      if (err instanceof ApiContractError) throw new ApiResponseError(err.message)
      throw err
    }
  }

  async getServiceById(id: string): Promise<Service> {
    const service = (await this.getServices()).find((s) => s.id === id)
    if (!service) throw new NotFoundError('Service', id)
    return service
  }

  async addService(): Promise<Service> {
    throw new ReadOnlyError('add a service')
  }

  async updateService(): Promise<Service> {
    throw new ReadOnlyError('update a service')
  }

  async deleteService(): Promise<void> {
    throw new ReadOnlyError('delete a service')
  }

  async searchServices(query: string): Promise<Service[]> {
    const needle = query.toLowerCase()
    return (await this.getServices()).filter(
      (s) => s.name.toLowerCase().includes(needle) || s.team.toLowerCase().includes(needle)
    )
  }

  async getServiceDependencies(serviceId: string): Promise<Service[]> {
    const services = await this.getServices()
    const service = services.find((s) => s.id === serviceId)
    if (!service) throw new NotFoundError('Service', serviceId)
    return services.filter((s) => service.dependencies.includes(s.id))
  }

  async getServiceDependents(serviceId: string): Promise<Service[]> {
    const services = await this.getServices()
    if (!services.some((s) => s.id === serviceId)) throw new NotFoundError('Service', serviceId)
    return services.filter((s) => s.dependencies.includes(serviceId))
  }

  async healthCheck(): Promise<boolean> {
    try {
      const body = await this.http.get<{ status?: string }>('/api/health')
      return body?.status === 'ok'
    } catch {
      return false
    }
  }
}
