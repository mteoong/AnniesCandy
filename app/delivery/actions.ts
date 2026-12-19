'use server'

/**
 * Server actions for changing deliveries. Thin wrappers over lib/delivery/ops.ts so the
 * dashboard and the voice assistant share one set of rules. Every successful change is
 * written to the command log (lib/delivery/commands.ts) so it can be undone.
 *
 * Note: there is no login yet, so anyone who can reach the site can call these
 * (the same as the dashboard's direct database writes before this change).
 */
import { createServerClient } from '@/lib/supabase-server'
import { runLogged, undoLast } from '@/lib/delivery/commands'
import type { Item, OpResult, StopKey } from '@/lib/delivery/ops'
import type { Delivery, WarehouseDrop } from '@/lib/delivery-types'

const db = () => createServerClient()

async function safe<T>(fn: () => Promise<OpResult<T>>): Promise<OpResult<T>> {
  try {
    return await fn()
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Something went wrong' }
  }
}

async function dateOfDelivery(deliveryId: number): Promise<string> {
  const { data } = await db().from('deliveries').select('delivery_date').eq('id', deliveryId).maybeSingle()
  return data?.delivery_date ?? new Date().toLocaleDateString('en-CA')
}

export async function assignOrderAction(a: { date: string; orderId: number; truckId: number; items?: Item[] }) {
  return safe(() => runLogged<{ delivery: Delivery; items: Item[] }>(db(), a.date, 'dashboard', { op: 'assignOrder', args: a }))
}
export async function removeDeliveryAction(a: { deliveryId: number }) {
  return safe(async () => runLogged<{ truckId: number }>(db(), await dateOfDelivery(a.deliveryId), 'dashboard', { op: 'removeDelivery', args: a }))
}
export async function moveDeliveryAction(a: { deliveryId: number; toTruckId: number }) {
  return safe(async () => runLogged<{ fromTruckId: number; stopOrder: number }>(db(), await dateOfDelivery(a.deliveryId), 'dashboard', { op: 'moveDelivery', args: a }))
}
export async function setDeliveryItemsAction(a: { deliveryId: number; items: Item[] }) {
  return safe(async () => runLogged<{ truckId: number; items: Item[] }>(db(), await dateOfDelivery(a.deliveryId), 'dashboard', { op: 'setDeliveryItems', args: a }))
}
export async function addWarehouseDropAction(a: { date: string; truckId: number; items: Item[] }) {
  return safe(() => runLogged<{ rows: WarehouseDrop[] }>(db(), a.date, 'dashboard', { op: 'addWarehouseDrop', args: a }))
}
export async function removeWarehouseDropAction(a: { date: string; truckId: number }) {
  return safe(() => runLogged<null>(db(), a.date, 'dashboard', { op: 'removeWarehouseDrop', args: a }))
}
export async function reorderStopsAction(a: { date: string; truckId: number; order: StopKey[] }) {
  return safe(() => runLogged<null>(db(), a.date, 'dashboard', { op: 'reorderStops', args: a }))
}

/** Undo the most recent delivery change (from the dashboard or the assistant) */
export async function undoLastAction() {
  return safe(async () => {
    const r = await undoLast(db(), 'dashboard')
    if (!r.ok) return r
    return { ok: true as const, data: { date: r.data.undid.date, what: describe(r.data.undid.ops[0]) }, undo: r.undo }
  })
}

function describe(op: { op: string } | undefined): string {
  switch (op?.op) {
    case 'assignOrder': return 'assignment'
    case 'removeDelivery': return 'removed stop'
    case 'moveDelivery': return 'truck move'
    case 'setDeliveryItems': return 'amount change'
    case 'addWarehouseDrop': return 'warehouse drop'
    case 'removeWarehouseDrop': return 'removed warehouse drop'
    case 'reorderStops': return 'stop reorder'
    case 'setOrderItems': return 'order change'
    default: return 'last change'
  }
}
