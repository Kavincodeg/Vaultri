// @vitest-environment jsdom
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { PaymentStatusPoller } from '@/components/PaymentStatusPoller'

const mockRefresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: mockRefresh,
    push: vi.fn(),
  }),
}))

describe('/dashboard/[id] ?paid=1 PaymentStatusPoller & Page Handling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.restoreAllMocks()
    mockRefresh.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not render payment received banner when isPaidCallback is false', () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ dealStatus: 'deposit_pending', depositStatus: 'created' }),
    })

    const { container } = render(
      React.createElement(PaymentStatusPoller, {
        dealId: 'deal-1',
        initialDepositStatus: 'created',
        initialDealStatus: 'deposit_pending',
        isPaidCallback: false,
      })
    )

    expect(container.textContent).toBe('')
  })

  it('shows "Payment received" message on ?paid=1, refetches up to 5 attempts, and stops + refreshes once confirmed', async () => {
    let callCount = 0
    global.fetch = vi.fn().mockImplementation(async () => {
      callCount++
      if (callCount < 3) {
        return {
          ok: true,
          json: async () => ({ dealStatus: 'deposit_pending', depositStatus: 'created' }),
        }
      }
      return {
        ok: true,
        json: async () => ({ dealStatus: 'deposit_paid', depositStatus: 'completed' }),
      }
    })

    render(
      React.createElement(PaymentStatusPoller, {
        dealId: 'deal-paid-1',
        initialDepositStatus: 'created',
        initialDealStatus: 'deposit_pending',
        isPaidCallback: true,
      })
    )

    expect(screen.getByRole('status').textContent).toMatch(/payment received/i)

    // Advance 3 polling ticks (2000ms each)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(callCount).toBe(1)
    expect(mockRefresh).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(callCount).toBe(2)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(callCount).toBe(3)
    expect(mockRefresh).toHaveBeenCalledTimes(1)

    // No further polling after confirmation
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
    })
    expect(callCount).toBe(3)
  })

  it('caps ?paid=1 retries at 5 attempts when webhook has not arrived yet', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ dealStatus: 'deposit_pending', depositStatus: 'created' }),
    })
    global.fetch = fetchMock

    render(
      React.createElement(PaymentStatusPoller, {
        dealId: 'deal-paid-2',
        initialDepositStatus: 'created',
        initialDealStatus: 'deposit_pending',
        isPaidCallback: true,
      })
    )

    expect(screen.getByRole('status').textContent).toMatch(/payment received/i)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })

    expect(fetchMock).toHaveBeenCalledTimes(5)
    expect(fetchMock).toHaveBeenCalledWith('/api/deals/deal-paid-2/status', { cache: 'no-store' })
  })
})
