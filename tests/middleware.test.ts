import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

const limitMock = vi.fn()
const redisCtorMock = vi.fn()
const ratelimitCtorMock = vi.fn()

vi.mock('@upstash/ratelimit', () => {
  class MockRatelimit {
    static slidingWindow = vi.fn(() => 'sliding-window-limiter')
    constructor(opts: unknown) {
      ratelimitCtorMock(opts)
    }
    limit = limitMock
  }
  return { Ratelimit: MockRatelimit }
})

vi.mock('@upstash/redis/cloudflare', () => {
  class MockRedis {
    constructor(opts: unknown) {
      redisCtorMock(opts)
    }
  }
  return { Redis: MockRedis }
})

describe('Rate Limit Middleware Resilience', () => {
  const originalEnv = process.env

  beforeEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
    limitMock.mockReset()
    redisCtorMock.mockReset()
    ratelimitCtorMock.mockReset()
    process.env = {
      ...originalEnv,
      UPSTASH_REDIS_REST_URL: 'https://secret-redis.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: 'secret-upstash-token-xyz',
    }
  })

  afterEach(() => {
    process.env = originalEnv
  })

  function makeRequest(pathname: string) {
    return new NextRequest(`http://localhost:3000${pathname}`, {
      method: 'POST',
      headers: {
        'x-forwarded-for': '203.0.113.42',
      },
    })
  }

  describe('limiter throws "fetch failed"', () => {
    it.each([
      '/api/auth/signup',
      '/api/auth/callback/credentials',
    ])('fails open with NextResponse.next() on %s and logs only name, causeCode, route', async (pathname) => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const cause = Object.assign(
        new Error('getaddrinfo ENOTFOUND https://secret-redis.upstash.io'),
        { code: 'ENOTFOUND' }
      )
      limitMock.mockRejectedValue(
        Object.assign(new TypeError('fetch failed'), { cause })
      )

      const { middleware } = await import('@/middleware')
      const res = await middleware(makeRequest(pathname))

      expect(res.status).toBe(200)
      expect(res.headers.get('x-middleware-next')).toBe('1')
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1)
      expect(consoleErrorSpy).toHaveBeenCalledWith({
        name: 'TypeError',
        causeCode: 'ENOTFOUND',
        route: pathname,
      })

      const loggedText = JSON.stringify(consoleErrorSpy.mock.calls[0])
      expect(loggedText).not.toContain('secret-redis.upstash.io')
      expect(loggedText).not.toContain('secret-upstash-token-xyz')
      expect(loggedText).not.toContain('203.0.113.42')
    })

    it.each([
      '/api/deals',
      '/api/cancellation',
    ])('fails closed with 503 JSON on %s and logs only name, causeCode, route', async (pathname) => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const cause = Object.assign(
        new Error('connect ECONNREFUSED https://secret-redis.upstash.io'),
        { code: 'ECONNREFUSED' }
      )
      limitMock.mockRejectedValue(
        Object.assign(new TypeError('fetch failed'), { cause })
      )

      const { middleware } = await import('@/middleware')
      const res = await middleware(makeRequest(pathname))

      expect(res.status).toBe(503)
      expect(res.headers.get('content-type')).toContain('application/json')
      expect(await res.json()).toEqual({ error: 'Service temporarily unavailable' })
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1)
      expect(consoleErrorSpy).toHaveBeenCalledWith({
        name: 'TypeError',
        causeCode: 'ECONNREFUSED',
        route: pathname,
      })

      const loggedText = JSON.stringify(consoleErrorSpy.mock.calls[0])
      expect(loggedText).not.toContain('secret-redis.upstash.io')
      expect(loggedText).not.toContain('secret-upstash-token-xyz')
      expect(loggedText).not.toContain('203.0.113.42')
    })
  })

  describe('getRouteLimiter() or unexpected errors follow per-route policy', () => {
    it('fails open on /api/auth/signup when Redis initialization throws', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      redisCtorMock.mockImplementation(() => {
        throw new RangeError('Invalid Upstash URL https://secret-redis.upstash.io')
      })

      const { middleware } = await import('@/middleware')
      const res = await middleware(makeRequest('/api/auth/signup'))

      expect(res.status).toBe(200)
      expect(res.headers.get('x-middleware-next')).toBe('1')
      expect(consoleErrorSpy).toHaveBeenCalledWith({
        name: 'RangeError',
        causeCode: undefined,
        route: '/api/auth/signup',
      })
    })

    it('fails closed with 503 JSON on /api/deals when Redis initialization throws', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      redisCtorMock.mockImplementation(() => {
        throw new RangeError('Invalid Upstash URL https://secret-redis.upstash.io')
      })

      const { middleware } = await import('@/middleware')
      const res = await middleware(makeRequest('/api/deals'))

      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: 'Service temporarily unavailable' })
      expect(consoleErrorSpy).toHaveBeenCalledWith({
        name: 'RangeError',
        causeCode: undefined,
        route: '/api/deals',
      })
    })
  })

  describe('happy path and 429 path unchanged', () => {
    it('allows request through on happy path when limiter succeeds', async () => {
      limitMock.mockResolvedValue({ success: true, limit: 5, remaining: 4 })

      const { middleware } = await import('@/middleware')
      const res = await middleware(makeRequest('/api/auth/signup'))

      expect(limitMock).toHaveBeenCalledWith('203.0.113.42')
      expect(res.status).toBe(200)
      expect(res.headers.get('x-middleware-next')).toBe('1')
    })

    it('allows request through when Upstash env vars are unset', async () => {
      delete process.env.UPSTASH_REDIS_REST_URL
      delete process.env.UPSTASH_REDIS_REST_TOKEN

      const { middleware } = await import('@/middleware')
      const res = await middleware(makeRequest('/api/deals'))

      expect(limitMock).not.toHaveBeenCalled()
      expect(res.status).toBe(200)
      expect(res.headers.get('x-middleware-next')).toBe('1')
    })

    it('returns 429 JSON with rate-limit headers when limiter returns success: false', async () => {
      limitMock.mockResolvedValue({ success: false, limit: 10, remaining: 0 })

      const { middleware } = await import('@/middleware')
      const res = await middleware(makeRequest('/api/deals'))

      expect(res.status).toBe(429)
      expect(res.headers.get('Content-Type')).toBe('application/json')
      expect(res.headers.get('X-RateLimit-Limit')).toBe('10')
      expect(res.headers.get('X-RateLimit-Remaining')).toBe('0')
      expect(res.headers.get('Retry-After')).toBe('60')
      expect(await res.json()).toEqual({
        error: 'Too many requests — please wait a moment',
      })
    })
  })
})
