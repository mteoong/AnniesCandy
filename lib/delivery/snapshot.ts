/**
 * A compact picture of the delivery dashboard for one day: trucks and what's on them,
 * orders still to assign, and stock left. Saved with every logged command (so the
 * assistant can later learn the dispatcher's decisions) and used as the assistant's context.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { getOrderRemaining } from '@/lib/delivery-remaining'
import { SPREAD_PRODUCT_IDS } from '@/lib/delivery-types'
import type { Delivery, DeliveryItem, Order, OrderItem, WarehouseDrop } from '@/lib/delivery-types'

export type Snapshot = {
  date: string
  products: { id: string; name: string }[]
  trucks: {
    id: number
    name: string
    capacityCases: number
    loadCases: number // empako counts double, as on the dashboard
    stops: (
      | { stop: number; deliveryId: number; orderId: number; customer: string; items: Record<string, number>; ordered: Record<string, number>; finalized: boolean }
      | { stop: number; warehouseDrop: true; items: Record<string, number> }
    )[]
  }[]
  ordersToAssign: {
    orderId: number
    customer: string
    city: string
    window: string // "2026-12-20" or "2026-12-19..2026-12-22"
    timing: 'overdue' | 'today' | 'future'
    ordered: Record<string, number>
    remaining: Record<string, number>
    empako: string[]
    notes: string | null
  }[]
  stockLeft: Record<string, number>
}

const isEmpako = (empako: Set<string> | undefined, productId: string) =>
  !SPREAD_PRODUCT_IDS.has(productId) && (empako?.has(productId) ?? false)

export async function buildSnapshot(db: SupabaseClient, date: string): Promise<Snapshot> {
  const [prods, trucksQ, avail, custs, ordersQ, inv, drops] = await Promise.all([
    db.from('delivery_products').select('id, name').order('display_order'),
    db.from('trucks').select('id, name, capacity_cases').eq('active', true).order('name'),
    db.from('truck_availability').select('truck_id, available').eq('date', date),
    db.from('customers').select('id, name, city'),
    db.from('orders').select('*').neq('status', 'cancelled'),
    db.from('daily_inventory').select('product_id, cases_available, cases_available_40x1').eq('date', date),
    db.from('warehouse_drops').select('*').eq('date', date),
  ])
  for (const q of [prods, trucksQ, avail, custs, ordersQ, inv, drops]) if (q.error) throw new Error(q.error.message)

  const orders = ((ordersQ.data ?? []) as Order[]).filter((o) => o.order_type !== 'bodega')
  const orderIds = orders.map((o) => o.id)
  const [oisQ, delsQ] = await Promise.all([
    orderIds.length ? db.from('order_items').select('*').in('order_id', orderIds) : Promise.resolve({ data: [], error: null }),
    orderIds.length ? db.from('deliveries').select('*').in('order_id', orderIds) : Promise.resolve({ data: [], error: null }),
  ])
  if (oisQ.error) throw new Error(oisQ.error.message)
  if (delsQ.error) throw new Error(delsQ.error.message)
  const orderItems = (oisQ.data ?? []) as OrderItem[]
  const deliveries = (delsQ.data ?? []) as Delivery[]
  const delIds = deliveries.map((d) => d.id)
  const diQ = delIds.length ? await db.from('delivery_items').select('*').in('delivery_id', delIds) : { data: [], error: null }
  if (diQ.error) throw new Error(diQ.error.message)
  const deliveryItems = (diQ.data ?? []) as DeliveryItem[]

  const customer = new Map(((custs.data ?? []) as { id: number; name: string; city: string }[]).map((c) => [c.id, c]))
  const orderById = new Map(orders.map((o) => [o.id, o]))
  const itemsByOrder = new Map<number, OrderItem[]>()
  const empakoByOrder = new Map<number, Set<string>>()
  for (const oi of orderItems) {
    if (!itemsByOrder.has(oi.order_id)) itemsByOrder.set(oi.order_id, [])
    itemsByOrder.get(oi.order_id)!.push(oi)
    if (oi.empako) {
      if (!empakoByOrder.has(oi.order_id)) empakoByOrder.set(oi.order_id, new Set())
      empakoByOrder.get(oi.order_id)!.add(oi.product_id)
    }
  }
  const orderedOf = (orderId: number) => {
    const out: Record<string, number> = {}
    for (const oi of itemsByOrder.get(orderId) ?? []) if (oi.cases > 0) out[oi.product_id] = (out[oi.product_id] ?? 0) + oi.cases
    return out
  }
  const itemsByDelivery = new Map<number, Record<string, number>>()
  for (const di of deliveryItems) {
    const m = itemsByDelivery.get(di.delivery_id) ?? {}
    m[di.product_id] = (m[di.product_id] ?? 0) + di.cases
    itemsByDelivery.set(di.delivery_id, m)
  }

  // Trucks working today, with their route
  const available = new Set(((avail.data ?? []) as { truck_id: number; available: boolean }[]).filter((a) => a.available).map((a) => a.truck_id))
  const today = deliveries.filter((d) => d.delivery_date === date)
  const dropRows = (drops.data ?? []) as WarehouseDrop[]
  const assignedEmpako: Record<string, number> = {}
  const assignedRegular: Record<string, number> = {}

  const trucks: Snapshot['trucks'] = ((trucksQ.data ?? []) as { id: number; name: string; capacity_cases: number }[])
    .filter((t) => available.has(t.id) || today.some((d) => d.truck_id === t.id) || dropRows.some((d) => d.truck_id === t.id))
    .map((t) => {
      let load = 0
      const stops: Snapshot['trucks'][number]['stops'] = []
      for (const d of today.filter((x) => x.truck_id === t.id)) {
        const items = itemsByDelivery.get(d.id) ?? {}
        const emp = empakoByOrder.get(d.order_id)
        for (const [p, c] of Object.entries(items)) {
          const e = isEmpako(emp, p)
          load += e ? c * 2 : c
          const tally = e ? assignedEmpako : assignedRegular
          tally[p] = (tally[p] ?? 0) + c
        }
        const o = orderById.get(d.order_id)
        stops.push({
          stop: d.stop_order, deliveryId: d.id, orderId: d.order_id,
          customer: customer.get(o?.customer_id ?? -1)?.name ?? `Order ${d.order_id}`,
          items, ordered: orderedOf(d.order_id), finalized: d.finalized,
        })
      }
      const truckDrops = dropRows.filter((d) => d.truck_id === t.id)
      if (truckDrops.length) {
        const items: Record<string, number> = {}
        for (const d of truckDrops) {
          items[d.product_id] = (items[d.product_id] ?? 0) + d.cases
          assignedRegular[d.product_id] = (assignedRegular[d.product_id] ?? 0) + d.cases
          load += d.cases
        }
        stops.push({ stop: truckDrops[0].stop_order, warehouseDrop: true, items })
      }
      stops.sort((a, b) => a.stop - b.stop)
      return { id: t.id, name: t.name, capacityCases: t.capacity_cases, loadCases: load, stops }
    })

  // Orders with something left to deliver (same rule as the dashboard's Orders list)
  const ordersToAssign: Snapshot['ordersToAssign'] = []
  for (const o of orders) {
    const rem = getOrderRemaining(o.id, itemsByOrder.get(o.id) ?? [], deliveries, deliveryItems)
    if (rem.totalOrdered > 0 && rem.totalRemaining === 0) continue
    const remaining: Record<string, number> = {}
    for (const [p, v] of Object.entries(rem.byItem)) if (v.remaining > 0) remaining[p] = v.remaining
    const s = o.delivery_date_start, e = o.delivery_date_end
    const c = customer.get(o.customer_id)
    ordersToAssign.push({
      orderId: o.id,
      customer: c?.name ?? `Customer ${o.customer_id}`,
      city: c?.city ?? '',
      window: s === e ? s : `${s}..${e}`,
      timing: e < date ? 'overdue' : s <= date ? 'today' : 'future',
      ordered: orderedOf(o.id),
      remaining,
      empako: [...(empakoByOrder.get(o.id) ?? [])],
      notes: o.notes,
    })
  }
  ordersToAssign.sort((a, b) => a.window.localeCompare(b.window))

  // Stock left after everything assigned today
  const stockLeft: Record<string, number> = {}
  for (const r of (inv.data ?? []) as { product_id: string; cases_available: number; cases_available_40x1: number | null }[]) {
    const fromRegular = Math.max(0, (assignedEmpako[r.product_id] ?? 0) - (r.cases_available_40x1 ?? 0))
    stockLeft[r.product_id] = (r.cases_available ?? 0) - (assignedRegular[r.product_id] ?? 0) - fromRegular * 2
  }

  return {
    date,
    products: (prods.data ?? []) as { id: string; name: string }[],
    trucks,
    ordersToAssign,
    stockLeft,
  }
}
