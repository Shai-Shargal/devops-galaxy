/**
 * Error types shared across the backend.
 *
 * HttpError carries a status code and is turned into the API's error
 * response format by the error handler in app.js. AdapterError and
 * RateLimitError are raised by CI/CD adapters and handled by the aggregator.
 */

export class HttpError extends Error {
  constructor(statusCode, message, details = undefined) {
    super(message)
    this.name = 'HttpError'
    this.statusCode = statusCode
    this.details = details
  }
}

export class AdapterError extends Error {
  constructor(message, { cause } = {}) {
    super(message, { cause })
    this.name = 'AdapterError'
  }
}

/** The upstream API is refusing requests until `resetAt` (a Date). */
export class RateLimitError extends AdapterError {
  constructor(message, resetAt) {
    super(message)
    this.name = 'RateLimitError'
    this.resetAt = resetAt
  }
}

/**
 * The upstream API rejected our credentials (e.g. an expired or revoked token). It affects every
 * request, not one service, so the aggregator treats it as a global condition and backs off.
 */
export class AuthError extends AdapterError {
  constructor(message, { cause } = {}) {
    super(message, { cause })
    this.name = 'AuthError'
  }
}
