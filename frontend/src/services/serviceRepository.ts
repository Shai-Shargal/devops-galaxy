/**
 * Service Repository Interface
 *
 * Data access layer abstraction.
 * Defines the contract for service data operations.
 *
 * This interface allows swapping between mock and real implementations
 * without changing the consuming code.
 */

import type { Service } from '../types'
import type { Freshness } from '../utils/freshness'

/**
 * What a repository implementation supports, so the UI can adapt
 * without knowing which implementation it has.
 */
export interface RepositoryCapabilities {
  /** add/update/delete are not supported (the UI hides those controls) */
  readOnly: boolean
  /** How often to re-fetch because the data changes on its own; null if it never does */
  pollIntervalMs: number | null
}

/**
 * Service Repository Interface
 *
 * All data access operations for services go through this interface.
 * Implementation can be swapped between mock and real API.
 */
export interface IServiceRepository {
  readonly capabilities: RepositoryCapabilities

  /**
   * Get all services
   */
  getServices(): Promise<Service[]>

  /**
   * How old the data returned by the most recent getServices() call is, or null when this
   * data source has no notion of freshness (e.g. in-memory mock data).
   */
  getFreshness(): Freshness | null

  /**
   * Get a single service by ID
   */
  getServiceById(id: string): Promise<Service>

  /**
   * Add a new service
   */
  addService(service: Omit<Service, 'id' | 'position' | 'lastUpdate'>): Promise<Service>

  /**
   * Update an existing service
   */
  updateService(id: string, updates: Partial<Service>): Promise<Service>

  /**
   * Delete a service
   */
  deleteService(id: string): Promise<void>

  /**
   * Search services by name or team
   */
  searchServices(query: string): Promise<Service[]>

  /**
   * Get service dependencies
   */
  getServiceDependencies(serviceId: string): Promise<Service[]>

  /**
   * Get services that depend on this service
   */
  getServiceDependents(serviceId: string): Promise<Service[]>

  /**
   * Health check
   */
  healthCheck(): Promise<boolean>
}

/**
 * Abstract base repository
 */
export abstract class ServiceRepository implements IServiceRepository {
  abstract readonly capabilities: RepositoryCapabilities

  getFreshness(): Freshness | null {
    return null
  }

  abstract getServices(): Promise<Service[]>
  abstract getServiceById(id: string): Promise<Service>
  abstract addService(service: Omit<Service, 'id' | 'position' | 'lastUpdate'>): Promise<Service>
  abstract updateService(id: string, updates: Partial<Service>): Promise<Service>
  abstract deleteService(id: string): Promise<void>
  abstract searchServices(query: string): Promise<Service[]>
  abstract getServiceDependencies(serviceId: string): Promise<Service[]>
  abstract getServiceDependents(serviceId: string): Promise<Service[]>
  abstract healthCheck(): Promise<boolean>
}
