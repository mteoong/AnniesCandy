'use client'

/**
 * Live refresh for the delivery dashboard: when deliveries change somewhere else (the voice
 * assistant, another device), the page reloads its data.
 *
 * Needs Supabase Realtime turned on for the delivery tables (docs/delivery-assistant.sql).
 * Without it, nothing happens and the dashboard works as before.
 */
import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { supabase as raw } from '@/lib/supabase'

const WATCHED = [
  'deliveries', 'delivery_items', 'warehouse_drops', 'orders', 'order_items',
  'daily_inventory', 'truck_availability', 'warehouse_daily',
] as const

/** Changes that arrive this soon after this page saved something are its own, not someone else's */
const ECHO_MS = 4000
let lastLocalWrite = 0
export const markLocalWrite = () => { lastLocalWrite = Date.now() }

/** The browser Supabase client, noting each write so its echo doesn't reload the page */
export const trackedSupabase: typeof raw = new Proxy(raw, {
  get(target, prop, receiver) {
    if (prop !== 'from') return Reflect.get(target, prop, receiver)
    return (table: string) => {
      const q = target.from(table)
      for (const m of ['insert', 'update', 'upsert', 'delete'] as const) {
        const orig = q[m].bind(q) as (...args: unknown[]) => unknown
        ;(q as unknown as Record<string, unknown>)[m] = (...args: unknown[]) => { markLocalWrite(); return orig(...args) }
      }
      return q
    }
  },
})

/** Wrap a server action so its echo doesn't reload the page */
export function tracked<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  return (...args: A) => { markLocalWrite(); return fn(...args) }
}

/**
 * Reload the page's data when someone else changes deliveries. Waits while `busy` (dragging,
 * a dialog open, typing) so nothing is lost mid-edit.
 */
export function useLiveRefresh(busy: boolean) {
  const router = useRouter()
  const pending = useRef(false)
  const busyRef = useRef(busy)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const isBusy = () =>
      busyRef.current ||
      !!document.querySelector('[role="dialog"], [data-slot="dialog-popup"]') ||
      (document.activeElement instanceof HTMLElement && document.activeElement.matches('input, textarea, select, [contenteditable="true"]'))

    const tryRefresh = () => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        if (!pending.current) return
        if (isBusy()) { tryRefresh(); return } // check again shortly
        pending.current = false
        router.refresh()
      }, 700)
    }

    // A unique name per mount: reusing one name can hand back a channel that is still closing
    let channel = raw.channel(`delivery-dashboard-${Math.random().toString(36).slice(2)}`)
    for (const table of WATCHED) {
      channel = channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => {
        if (Date.now() - lastLocalWrite < ECHO_MS) return
        pending.current = true
        tryRefresh()
      })
    }
    channel.subscribe((status, err) => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') console.warn('[live refresh]', status, err?.message ?? '')
    })

    // Safety net: catch up when the tablet wakes or the tab comes back into view
    const onVisible = () => { if (document.visibilityState === 'visible') { pending.current = true; tryRefresh() } }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      if (timer.current) clearTimeout(timer.current)
      raw.removeChannel(channel)
    }
  }, [router])

  useEffect(() => { busyRef.current = busy }, [busy])
}
