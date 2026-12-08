/**
 * HTTP Client
 *
 * GET with a timeout and retries. The API is read-only, so nothing else is sent.
 */

import { NetworkError, TimeoutError } from '../errors'

interface RequestConfig {
  headers?: Record<string, string>
  timeout?: number
  retries?: number
}

/**
 * HTTP Client class
 */
class HttpClient {
  private baseUrl: string = ''
  private defaultTimeout: number = 30000 // 30 seconds
  private readonly defaultHeaders: Record<string, string> = {
    'Content-Type': 'application/json'
  }

  /**
   * Set base URL for API
   */
  setBaseUrl(url: string): void {
    this.baseUrl = url
  }

  /**
   * Make GET request
   */
  async get<T>(
    endpoint: string,
    config: RequestConfig = {}
  ): Promise<T> {
    const {
      headers = {},
      timeout = this.defaultTimeout,
      retries = 3
    } = config

    const url = this.baseUrl ? `${this.baseUrl}${endpoint}` : endpoint
    const allHeaders = { ...this.defaultHeaders, ...headers }

    let lastError: Error | null = null

    // Retry logic
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const response = await this.fetchWithTimeout(url, {
          method: 'GET',
          headers: allHeaders,
          timeout
        })

        if (!response.ok) {
          throw new NetworkError(
            `HTTP ${response.status}: ${response.statusText}`,
            response.status
          )
        }

        const data = await response.json()
        return data as T
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))

        // Don't retry on certain errors
        if (
          lastError instanceof NetworkError &&
          lastError.statusCode &&
          lastError.statusCode >= 400 &&
          lastError.statusCode < 500
        ) {
          throw lastError
        }

        // Retry after delay
        if (attempt < retries) {
          const delay = Math.pow(2, attempt - 1) * 1000 // Exponential backoff
          await new Promise((resolve) => setTimeout(resolve, delay))
        }
      }
    }

    // All retries exhausted
    if (lastError) {
      throw lastError
    }

    throw new NetworkError('Request failed after retries')
  }

  /**
   * Fetch with timeout
   */
  private fetchWithTimeout(
    url: string,
    options: RequestInit & { timeout?: number }
  ): Promise<Response> {
    const { timeout = this.defaultTimeout, ...fetchOptions } = options

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeout)

    return fetch(url, { ...fetchOptions, signal: controller.signal })
      .then((response) => {
        clearTimeout(timeoutId)
        return response
      })
      .catch((error) => {
        clearTimeout(timeoutId)
        if (error.name === 'AbortError') {
          throw new TimeoutError('Request', timeout)
        }
        throw error
      })
  }
}

/**
 * Global HTTP client instance
 */
export const httpClient = new HttpClient()
