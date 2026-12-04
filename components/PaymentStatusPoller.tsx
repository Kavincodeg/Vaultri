'use client'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

interface Props {
  dealId: string
  /** Current deposit status from server render — polling stops if already 'completed' */
  initialDepositStatus: string | null
  /** Current deal status from server render */
  initialDealStatus: string
  /** True when customer/seller is redirected back from Razorpay with ?paid=1 */
  isPaidCallback?: boolean
}

const PAID_RETRY_INTERVAL_MS = 2000
const MAX_PAID_RETRY_ATTEMPTS = 5
const BACKGROUND_POLL_INTERVAL_MS = 4000

/**
 * Polls /api/deals/[id]/status while a deposit is pending or when redirected back
 * with ?paid=1 (short retry up to 5 attempts so webhook settlement is reflected promptly).
 * Refreshes the router once payment settles so the server component re-renders with fresh data.
 */
export function PaymentStatusPoller({
  dealId,
  initialDepositStatus,
  initialDealStatus,
  isPaidCallback = false,
}: Props) {
  const router = useRouter()
  const routerRef = useRef(router)
  routerRef.current = router
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [confirmed, setConfirmed] = useState(initialDepositStatus === 'completed')
  const [retriesExhausted, setRetriesExhausted] = useState(false)

  const shouldPollPaid = Boolean(
    isPaidCallback &&
      !confirmed &&
      !retriesExhausted &&
      initialDepositStatus !== 'completed'
  )
  const shouldPollBackground =
    !isPaidCallback &&
    !confirmed &&
    initialDepositStatus !== 'completed' &&
    initialDealStatus === 'deposit_pending'

  useEffect(() => {
    if (initialDepositStatus === 'completed') {
      setConfirmed(true)
    }
  }, [initialDepositStatus])

  useEffect(() => {
    if (!shouldPollPaid && !shouldPollBackground) return

    let attempts = 0
    const pollDelay = shouldPollPaid ? PAID_RETRY_INTERVAL_MS : BACKGROUND_POLL_INTERVAL_MS

    intervalRef.current = setInterval(async () => {
      attempts += 1
      try {
        const res = await fetch(`/api/deals/${dealId}/status`, { cache: 'no-store' })
        if (res.ok) {
          const data = await res.json()
          if (data.depositStatus === 'completed' || data.dealStatus === 'deposit_paid') {
            if (intervalRef.current) clearInterval(intervalRef.current)
            setConfirmed(true)
            routerRef.current.refresh()
            return
          }
        }
      } catch {
        // Network error — silently retry next tick
      }

      if (shouldPollPaid && attempts >= MAX_PAID_RETRY_ATTEMPTS) {
        if (intervalRef.current) clearInterval(intervalRef.current)
        setRetriesExhausted(true)
        routerRef.current.refresh()
      }
    }, pollDelay)

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
    }
  }, [dealId, shouldPollPaid, shouldPollBackground])

  if (!isPaidCallback) {
    return null
  }

  return (
    <div
      role='status'
      className={confirmed ? 'alert alert-success' : 'alert alert-info'}
      style={{ marginTop: '20px', marginBottom: '4px' }}
    >
      {confirmed
        ? 'Payment received — your deal status has been updated.'
        : retriesExhausted
          ? 'Payment received — confirmation is still processing. Please refresh in a moment if the status has not updated.'
          : 'Payment received — confirming payment status and refreshing deal...'}
    </div>
  )
}
