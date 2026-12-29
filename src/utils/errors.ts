/**
 * Custom error classes for better error handling
 */

import { ProtocolErrorCode as ErrorCode } from '@modelcontextprotocol/server';
import type { ApiFailure } from '../api/failure.js';
import type { AltegioError } from '../types/altegio.types.js';
import { noteError } from './tool-call-observation.js';

/**
 * Base error class for MCP server errors
 */
export class MCPError extends Error {
  public readonly code: ErrorCode;
  public readonly data?: unknown;

  constructor(
    message: string,
    code: ErrorCode = ErrorCode.InternalError,
    data?: unknown
  ) {
    super(message);
    this.name = 'MCPError';
    this.code = code;
    this.data = data;
    Error.captureStackTrace(this, this.constructor);
    // Keeps the cause of a tool's `isError` result for the tool_call log.
    noteError(this);
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      data: this.data,
    };
  }
}

/**
 * Error thrown when a method is not found
 */
export class MethodNotFoundError extends MCPError {
  constructor(method: string) {
    super(`Method not found: ${method}`, ErrorCode.MethodNotFound);
    this.name = 'MethodNotFoundError';
  }
}

/**
 * Error thrown when request parameters are invalid
 */
export class InvalidParamsError extends MCPError {
  constructor(message: string, data?: unknown) {
    super(message, ErrorCode.InvalidParams, data);
    this.name = 'InvalidParamsError';
  }
}

/**
 * Error thrown when tool execution fails
 */
export class ToolExecutionError extends MCPError {
  constructor(toolName: string, originalError: Error) {
    super(
      `Tool execution failed for '${toolName}': ${originalError.message}`,
      ErrorCode.InternalError,
      {
        tool: toolName,
        originalError: originalError.message,
      }
    );
    this.name = 'ToolExecutionError';
  }
}

/**
 * Error thrown when prompt execution fails
 */
export class PromptExecutionError extends MCPError {
  constructor(promptName: string, originalError: Error) {
    super(
      `Prompt execution failed for '${promptName}': ${originalError.message}`,
      ErrorCode.InternalError,
      {
        prompt: promptName,
        originalError: originalError.message,
      }
    );
    this.name = 'PromptExecutionError';
  }
}

/**
 * The universal executor declined a call on policy or validation grounds —
 * a write while only reads are allowlisted (ADR-001 D2), a preview operation,
 * or arguments that do not satisfy the catalog contract.
 *
 * Its message reaches the model verbatim (see `withErrorHandling`), so write it
 * as the instruction the caller needs, not as a diagnostic.
 */
export class ExecutorRefusalError extends MCPError {
  constructor(
    message: string,
    data?: unknown,
    readonly nextStep = message
  ) {
    super(message, ErrorCode.InvalidRequest, data);
    this.name = 'ExecutorRefusalError';
  }
}

/**
 * Altegio API specific error
 */
export class AltegioApiError extends Error implements AltegioError {
  public readonly code?: number;
  public readonly statusCode?: number;
  public readonly response?: unknown;
  /**
   * What Altegio answered, set by `withFailure` (`../api/failure.ts`) where the
   * real response was read. Absent on a refusal of this server. `declare`: an
   * initialized class field would be enumerable, and the logger prints those.
   */
  declare public readonly failure?: ApiFailure;

  constructor(message: string, statusCode?: number, response?: unknown) {
    super(message);
    this.name = 'AltegioApiError';
    this.statusCode = statusCode;
    this.code = statusCode;
    this.response = response;
    Error.captureStackTrace(this, this.constructor);
    // Keeps the cause of a tool's `isError` result for the tool_call log.
    noteError(this);
  }
}

/**
 * A refusal whose status reads as a missing right or sign-in, but whose message
 * names another cause: a module or a licence that is off, a read that serves
 * only its own user.
 */
export class KnownCauseError extends AltegioApiError {}

/** Errors wrap errors a few levels deep; a longer chain is a cycle. */
const MAX_CAUSES = 10;

/** What was answered before the body broke off, by the error that broke it. */
const brokenAnswers = new WeakMap<object, ApiFailure>();

/**
 * Note the answer whose body broke off with `error`: a transport error, which
 * adapters pass on as it is.
 */
export function noteBrokenAnswer(error: unknown, failure: ApiFailure): void {
  if (typeof error === 'object' && error !== null) {
    brokenAnswers.set(error, failure);
  }
}

/**
 * What Altegio answered, from the error or the errors that caused it. Nothing
 * is guessed from `response`: some errors keep local data there.
 */
export function failureOf(error: unknown): ApiFailure | undefined {
  let current = error;
  for (
    let i = 0;
    i < MAX_CAUSES && typeof current === 'object' && current !== null;
    i++
  ) {
    const failure =
      current instanceof AltegioApiError
        ? current.failure
        : brokenAnswers.get(current);
    if (failure) return failure;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * A definitive input rejection with a server-authored recovery message.
 * `correctable`: false when no other argument would be accepted, so the
 * caller is not told to repeat the call.
 */
export class ToolInputError extends AltegioApiError {
  constructor(
    message: string,
    readonly correctable = true
  ) {
    super(message, 422);
    this.name = 'ToolInputError';
  }
}

/**
 * Authentication error
 */
export class AuthenticationError extends AltegioApiError {
  constructor(message = 'Authentication failed') {
    super(message, 401);
    this.name = 'AuthenticationError';
  }
}

/**
 * The connection uses the old Altegio sign-in, which API v3 does not accept.
 * Raised before anything is sent: the old token never goes to v3.
 */
export class LegacySignInError extends AltegioApiError {
  constructor(message: string) {
    super(message, 401);
    this.name = 'LegacySignInError';
  }
}

/**
 * Rate limit error
 */
export class RateLimitError extends AltegioApiError {
  public readonly retryAfter?: number;

  constructor(message = 'Rate limit exceeded', retryAfter?: number) {
    super(message, 429);
    this.name = 'RateLimitError';
    this.retryAfter = retryAfter;
  }
}

/**
 * Configuration error
 */
export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Validation error
 */
export class ValidationError extends Error {
  public readonly errors: unknown[];

  constructor(message: string, errors: unknown[] = []) {
    super(message);
    this.name = 'ValidationError';
    this.errors = errors;
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Type guard to check if error is an MCPError
 */
export function isMCPError(error: unknown): error is MCPError {
  return error instanceof MCPError;
}

/**
 * Type guard to check if error is an AltegioApiError
 */
export function isAltegioApiError(error: unknown): error is AltegioApiError {
  return error instanceof AltegioApiError;
}

/**
 * Convert any error to MCPError
 */
export function toMCPError(error: unknown): MCPError {
  if (isMCPError(error)) {
    return error;
  }

  if (error instanceof Error) {
    return new MCPError(error.message, ErrorCode.InternalError, {
      name: error.name,
      stack: error.stack,
    });
  }

  return new MCPError('An unknown error occurred', ErrorCode.InternalError, {
    error,
  });
}

/**
 * Error handler utility
 */
export class ErrorHandler {
  private static readonly RETRYABLE_ERRORS = [408, 429, 500, 502, 503, 504];

  public static isRetryable(error: unknown): boolean {
    if (isAltegioApiError(error) && error.statusCode) {
      return this.RETRYABLE_ERRORS.includes(error.statusCode);
    }
    return false;
  }

  public static getRetryDelay(error: unknown, attempt: number): number {
    if (error instanceof RateLimitError && error.retryAfter) {
      return error.retryAfter * 1000;
    }
    // Exponential backoff with jitter
    const baseDelay = Math.min(1000 * Math.pow(2, attempt), 30000);
    const jitter = Math.random() * 1000;
    return baseDelay + jitter;
  }
}
