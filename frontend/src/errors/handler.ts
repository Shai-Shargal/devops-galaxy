/**
 * Error Handler
 *
 * Logs a failure and gives back the words to show for it.
 */

import { formatErrorForLog, getUserMessage } from './messages'
import type { AppError } from './types'

/**
 * Log an error under `context` and return the user message for it
 */
export function handleErrorWithMessage(
  error: AppError | Error,
  context: string
): string {
  console.error(`[${context}]`, formatErrorForLog(error))
  return getUserMessage(error)
}
