// Ensures module is only imported in server environments
if (typeof window !== 'undefined') {
  throw new Error('This module can only be loaded on the server')
}

import net from 'net'

export class UnauthorizedError extends Error {
  constructor(message = 'Unauthorized') {
    super(message)
    this.name = 'UnauthorizedError'
  }
}

export class RateLimitedError extends Error {
  readonly retryAfter: number
  constructor(retryAfter = 60, message = 'Too many requests') {
    super(message)
    this.name = 'RateLimitedError'
    this.retryAfter = retryAfter
  }
}

export interface CoreApiProblemDetails {
  problemType?: string
  problemTitle?: string
  problemDetail?: string
}

export class ValidationError extends Error {
  readonly problemType?: string
  readonly problemTitle?: string
  readonly problemDetail?: string
  constructor(message = 'Validation failed', problem?: CoreApiProblemDetails) {
    super(message)
    this.name = 'ValidationError'
    this.problemType = problem?.problemType
    this.problemTitle = problem?.problemTitle
    this.problemDetail = problem?.problemDetail
  }
}

export class ConflictError extends Error {
  readonly retryAfter?: number
  readonly problemType?: string
  readonly problemTitle?: string
  readonly problemDetail?: string
  constructor(message = 'Conflict', retryAfter?: number, problem?: CoreApiProblemDetails) {
    super(message)
    this.name = 'ConflictError'
    this.retryAfter = retryAfter
    this.problemType = problem?.problemType
    this.problemTitle = problem?.problemTitle
    this.problemDetail = problem?.problemDetail
  }
}

export class NotFoundError extends Error {
  constructor(message = 'Not found') {
    super(message)
    this.name = 'NotFoundError'
  }
}

export class UnprocessableEntityError extends Error {
  readonly problemType?: string
  readonly problemTitle?: string
  readonly problemDetail?: string
  constructor(message = 'Unprocessable entity', problem?: CoreApiProblemDetails) {
    super(message)
    this.name = 'UnprocessableEntityError'
    this.problemType = problem?.problemType
    this.problemTitle = problem?.problemTitle
    this.problemDetail = problem?.problemDetail
  }
}

export class UnavailableError extends Error {
  constructor(message = 'Service unavailable') {
    super(message)
    this.name = 'UnavailableError'
  }
}

export interface ClientIpContext {
  headers?: Headers | Record<string, string | string[] | undefined>
}

/**
 * Validates and extracts a single client IP address from platform headers.
 * Never passes through user-supplied chains or multi-entry headers.
 */
export function extractClientIp(headers?: Headers | Record<string, string | string[] | undefined>): string | null {
  if (!headers) return null

  const getHeader = (name: string): string | null => {
    if (typeof (headers as Headers).get === 'function') {
      return (headers as Headers).get(name)
    }
    const val = (headers as Record<string, string | string[] | undefined>)[name.toLowerCase()] ||
                (headers as Record<string, string | string[] | undefined>)[name]
    if (Array.isArray(val)) return val[0] || null
    return typeof val === 'string' ? val : null
  }

  // Look for standard platform headers that provide a single validated IP
  const candidate = getHeader('cf-connecting-ip') ||
                    getHeader('x-real-ip') ||
                    getHeader('fastly-client-ip') ||
                    getHeader('true-client-ip') ||
                    getHeader('x-client-ip')

  if (candidate) {
    const trimmed = candidate.trim()
    if (net.isIP(trimmed) !== 0) {
      return trimmed
    }
    return null
  }

  // If fallback to x-forwarded-for, ensure it's strictly a single IP literal, not a comma-separated list
  const xff = getHeader('x-forwarded-for')
  if (xff) {
    const trimmed = xff.trim()
    if (!trimmed.includes(',') && net.isIP(trimmed) !== 0) {
      return trimmed
    }
  }

  return null
}

export interface CoreApiRequestOptions {
  method?: string
  path: string
  body?: unknown
  token?: string
  clientIp?: string | null
  idempotencyKey?: string | null
  headers?: Record<string, string>
}

const DEFAULT_CORE_API_TIMEOUT_MS = 8000

function getValidatedBaseUrl(): string {
  const raw = process.env.CORE_API_URL?.trim()
  if (!raw) {
    throw new UnavailableError('Backend service configuration missing')
  }

  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new UnavailableError('Backend service configuration invalid')
  }

  if (!parsed.hostname) {
    throw new UnavailableError('Backend service configuration invalid')
  }

  const isHttps = parsed.protocol === 'https:'
  const isNonProdHttp =
    parsed.protocol === 'http:' && process.env.NODE_ENV !== 'production'

  if (!isHttps && !isNonProdHttp) {
    throw new UnavailableError('Backend service configuration invalid')
  }

  return raw.replace(/\/+$/, '')
}

function getCoreApiTimeoutMs(): number {
  const raw = process.env.CORE_API_TIMEOUT_MS
  if (!raw) return DEFAULT_CORE_API_TIMEOUT_MS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_CORE_API_TIMEOUT_MS
  }
  return Math.floor(parsed)
}

async function readProblemDetails(response: Response): Promise<CoreApiProblemDetails | undefined> {
  if (typeof response.json !== 'function') return undefined
  try {
    const body = (await response.json()) as Record<string, unknown> | null
    if (!body || typeof body !== 'object') return undefined
    return {
      problemType: typeof body.type === 'string' ? body.type : undefined,
      problemTitle: typeof body.title === 'string' ? body.title : undefined,
      problemDetail:
        typeof body.detail === 'string'
          ? body.detail
          : typeof body.message === 'string'
            ? body.message
            : undefined,
    }
  } catch {
    return undefined
  }
}

export async function coreApiFetch<T>(options: CoreApiRequestOptions): Promise<T> {
  const baseUrl = getValidatedBaseUrl()

  const internalSecret = process.env.CORE_API_INTERNAL_SECRET

  const headers: Record<string, string> = {
    'Accept': 'application/json',
    ...(options.headers || {}),
  }

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }

  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`
  }

  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey
  }

  // Client IP Forwarding:
  // If clientIp is valid IPv4/IPv6 AND internalSecret is present, send both X-Forwarded-For and X-Internal-Secret.
  // If no valid address, send neither header.
  if (options.clientIp && net.isIP(options.clientIp) !== 0 && internalSecret) {
    headers['X-Forwarded-For'] = options.clientIp
    headers['X-Internal-Secret'] = internalSecret
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), getCoreApiTimeoutMs())

  try {
    let response: Response
    try {
      response = await fetch(`${baseUrl}${options.path}`, {
        method: options.method || 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      })
    } catch (err: unknown) {
      const errorObj =
        err && typeof err === 'object'
          ? (err as { name?: unknown; cause?: { code?: unknown; message?: unknown } })
          : undefined
      const name = typeof errorObj?.name === 'string' ? errorObj.name : undefined
      const cause =
        errorObj?.cause && typeof errorObj.cause === 'object' ? errorObj.cause : undefined
      const causeCode =
        typeof cause?.code === 'string' || typeof cause?.code === 'number'
          ? cause.code
          : undefined
      const causeMessage = typeof cause?.message === 'string' ? cause.message : undefined
      console.error('coreApiFetch failed', {
        name,
        causeCode,
        causeMessage,
      })
      throw new UnavailableError('Failed to communicate with service')
    }

    if (!response.ok) {
      if (response.status === 401) {
        throw new UnauthorizedError()
      }
      if (response.status === 404) {
        throw new NotFoundError()
      }
      if (response.status === 422) {
        const problem = await readProblemDetails(response)
        throw new UnprocessableEntityError('Unprocessable entity', problem)
      }
      if (response.status === 429) {
        const retryAfterHeader = typeof response.headers?.get === 'function' ? response.headers.get('retry-after') : null
        let retryAfter = 60
        if (retryAfterHeader) {
          const parsed = parseInt(retryAfterHeader, 10)
          if (!isNaN(parsed) && parsed > 0) {
            retryAfter = parsed
          }
        }
        throw new RateLimitedError(retryAfter)
      }
      if (response.status === 409) {
        const retryAfterHeader = typeof response.headers?.get === 'function' ? response.headers.get('retry-after') : null
        let retryAfter: number | undefined
        if (retryAfterHeader) {
          const parsed = parseInt(retryAfterHeader, 10)
          if (!isNaN(parsed) && parsed > 0) {
            retryAfter = parsed
          }
        }
        const problem = await readProblemDetails(response)
        throw new ConflictError('Conflict', retryAfter, problem)
      }
      if (response.status === 400) {
        const problem = await readProblemDetails(response)
        throw new ValidationError('Validation failed', problem)
      }
      throw new UnavailableError('Service returned an error status')
    }

    if (response.status === 204 || response.status === 202) {
      if (typeof response.text === 'function') {
        try {
          const text = await response.text()
          if (!text || text.trim().length === 0) return undefined as T
          return JSON.parse(text) as T
        } catch {
          return undefined as T
        }
      }
      return undefined as T
    }

    return (await response.json()) as T
  } catch (error: unknown) {
    if (error instanceof UnauthorizedError ||
        error instanceof NotFoundError ||
        error instanceof UnprocessableEntityError ||
        error instanceof RateLimitedError ||
        error instanceof ValidationError ||
        error instanceof ConflictError ||
        error instanceof UnavailableError) {
      throw error
    }
    // Network errors, timeouts, aborts
    throw new UnavailableError('Failed to communicate with service')
  } finally {
    clearTimeout(timeoutId)
  }
}
