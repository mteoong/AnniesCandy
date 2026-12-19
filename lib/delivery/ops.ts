/**
 * Delivery assignment operations — the single source of truth for how deliveries change.
 *
 * Used by the dashboard (through the server actions in app/delivery/actions.ts) and, later,
 * by the voice assistant. Every successful operation returns `undo`: a list of operations
 * that reverses it, so commands can be logged and undone.
 *
 * Runs on the server only. Takes a Supabase client so callers decide which credentials to use.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { getOrderRemaining } from '@/lib/delivery-remaining'
import { SPREAD_PRODUCT_IDS } from '@/lib/delivery-types'
import type { Delivery, DeliveryItem, OrderItem, WarehouseDrop } from '@/lib/delivery-types'

export type Item = { productId: string; cases: number }
/** A stop in a truck's route: a customer delivery, or the truck's bodega/warehouse drop */
export type StopKey = number | 'warehouse'

/** Serializable description of an operation, so it can be stored in a log and replayed for undo */
export type Op =
  | { op: 'assignOrder'; args: { date: string; orderId: number; truckId: number; items?: Item[] } }
  | { op: 'removeDelivery'; args: { deliveryId: number } }
  | { op: 'restoreDelivery'; args: { delivery: Omit<Delivery, 'id' | 'created_at'>; items: Item[] } }
  | { op: 'moveDelivery'; args: { deliveryId: number; toTruckId: number } }
  | { op: 'setDeliveryItems'; args: { deliveryId: number; items: Item[] } }
  | { op: 'addWarehouseDrop'; args: { date: string; truckId: number; items: Item[] } }
  | { op: 'setWarehouseDrop'; args: { date: string; truckId: number; items: Item[]; stopOrder: number | null } }
  | { op: 'removeWarehouseDrop'; args: { date: string; truckId: number } }
  | { op: 'reorderStops'; args: { date: string; truckId: number; order: StopKey[] } }
  | { op: 'setOrderItems'; args: { orderId: number; items: Item[] } }

export type OpResult<T = unknown> =
  | { ok: true; data: T; undo: Op[] }
  | { ok: false; error: string }

type Db = SupabaseClient

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })
const cleanItems = (items: Item[]) => items.filter((i) => i.cases > 0).map((i) => ({ productId: i.productId, cases: Math.round(i.cases) }))

// ── Reading the day's state ───────────────────────────────────────────────────

type DayState = {
  inventory: Record<string, number>
  inventory40x1: Record<string, number>
  deliveries: Delivery[]
  deliveryItems: DeliveryItem[]
  warehouseDrops: WarehouseDrop[]
  empako: Map<number, Set<string>> // orderId -> product ids packed as empako
  productName: Map<string, string>
}

async function loadDay(db: Db, date: string): Promise<DayState> {
  const [inv, dels, drops, prods] = await Promise.all([
    db.from('daily_inventory').select('product_id, cases_available, cases_available_40x1').eq('date', date),
    db.from('deliveries').select('*').eq('delivery_date', date),
    db.from('warehouse_drops').select('*').eq('date', date),
    db.from('delivery_products').select('id, name'),
  ])
  if (inv.error) throw new Error(inv.error.message)
  if (dels.error) throw new Error(dels.error.message)
  if (drops.error) throw new Error(drops.error.message)

  const deliveries = (dels.data ?? []) as Delivery[]
  const ids = deliveries.map((d) => d.id)
  const orderIds = [...new Set(deliveries.map((d) => d.order_id))]
  const [items, ois] = await Promise.all([
    ids.length ? db.from('delivery_items').select('*').in('delivery_id', ids) : Promise.resolve({ data: [], error: null }),
    orderIds.length ? db.from('order_items').select('order_id, product_id, empako').in('order_id', orderIds) : Promise.resolve({ data: [], error: null }),
  ])
  if (items.error) throw new Error(items.error.message)
  if (ois.error) throw new Error(ois.error.message)

  const inventory: Record<string, number> = {}
  const inventory40x1: Record<string, number> = {}
  for (const r of inv.data ?? []) {
    inventory[r.product_id] = r.cases_available ?? 0
    inventory40x1[r.product_id] = r.cases_available_40x1 ?? 0
  }
  const empako = new Map<number, Set<string>>()
  for (const oi of (ois.data ?? []) as Pick<OrderItem, 'order_id' | 'product_id' | 'empako'>[]) {
    if (!oi.empako) continue
    if (!empako.has(oi.order_id)) empako.set(oi.order_id, new Set())
    empako.get(oi.order_id)!.add(oi.product_id)
  }
  return {
    inventory, inventory40x1, deliveries,
    deliveryItems: (items.data ?? []) as DeliveryItem[],
    warehouseDrops: (drops.data ?? []) as WarehouseDrop[],
    empako,
    productName: new Map((prods.data ?? []).map((p: { id: string; name: string }) => [p.id, p.name])),
  }
}

const isEmpako = (empako: Set<string> | undefined, productId: string) =>
  !SPREAD_PRODUCT_IDS.has(productId) && (empako?.has(productId) ?? false)

/**
 * Same rule as the dashboard: empako cases use 40x1 stock first; any overflow uses 2 regular
 * cases each. Checks only the products being added. `excludeDeliveryId` leaves out a delivery
 * whose items are being replaced.
 */
function checkOrderStock(day: DayState, orderEmpako: Set<string> | undefined, items: Item[], excludeDeliveryId?: number): string | null {
  const empakoTotal: Record<string, number> = {}
  const regularTotal: Record<string, number> = {}
  const orderOf = new Map(day.deliveries.map((d) => [d.id, d.order_id]))
  for (const di of day.deliveryItems) {
    if (di.delivery_id === excludeDeliveryId) continue
    const e = isEmpako(day.empako.get(orderOf.get(di.delivery_id) ?? -1), di.product_id)
    const t = e ? empakoTotal : regularTotal
    t[di.product_id] = (t[di.product_id] ?? 0) + di.cases
  }
  for (const d of day.warehouseDrops) regularTotal[d.product_id] = (regularTotal[d.product_id] ?? 0) + d.cases
  for (const i of items) {
    const t = isEmpako(orderEmpako, i.productId) ? empakoTotal : regularTotal
    t[i.productId] = (t[i.productId] ?? 0) + i.cases
  }
  for (const productId of new Set(items.map((i) => i.productId))) {
    const fromRegular = Math.max(0, (empakoTotal[productId] ?? 0) - (day.inventory40x1[productId] ?? 0))
    if ((regularTotal[productId] ?? 0) + fromRegular * 2 > (day.inventory[productId] ?? 0)) return `Not enough ${day.productName.get(productId) ?? productId} in inventory`
  }
  return null
}

/** Truck stops for a day in route order (warehouse drop included as 'warehouse') */
function routeOf(day: DayState, truckId: number): { key: StopKey; stopOrder: number }[] {
  const stops: { key: StopKey; stopOrder: number }[] = day.deliveries
    .filter((d) => d.truck_id === truckId)
    .map((d) => ({ key: d.id, stopOrder: d.stop_order }))
  const drop = day.warehouseDrops.find((d) => d.truck_id === truckId)
  if (drop) stops.push({ key: 'warehouse', stopOrder: drop.stop_order })
  return stops.sort((a, b) => a.stopOrder - b.stopOrder)
}

async function writeRoute(db: Db, date: string, truckId: number, order: StopKey[]) {
  await Promise.all(order.map((key, i) =>
    key === 'warehouse'
      ? db.from('warehouse_drops').update({ stop_order: i + 1 }).eq('truck_id', truckId).eq('date', date)
      : db.from('deliveries').update({ stop_order: i + 1 }).eq('id', key),
  ))
}

async function getDelivery(db: Db, deliveryId: number) {
  const { data, error } = await db.from('deliveries').select('*').eq('id', deliveryId).maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return null
  const { data: items, error: iErr } = await db.from('delivery_items').select('product_id, cases').eq('delivery_id', deliveryId)
  if (iErr) throw new Error(iErr.message)
  return { delivery: data as Delivery, items: (items ?? []).map((i) => ({ productId: i.product_id, cases: i.cases })) as Item[] }
}

// ── Operations ────────────────────────────────────────────────────────────────

/** Put an order on a truck. Without `items`, sends everything the order still has left. */
export async function assignOrder(db: Db, a: { date: string; orderId: number; truckId: number; items?: Item[] }): Promise<OpResult<{ delivery: Delivery; items: Item[] }>> {
  const { data: order, error: oErr } = await db.from('orders').select('id, status').eq('id', a.orderId).maybeSingle()
  if (oErr) return fail(oErr.message)
  if (!order) return fail(`Order ${a.orderId} not found`)
  if (order.status === 'cancelled') return fail(`Order ${a.orderId} is cancelled`)

  let items: Item[]
  const { data: ois, error: oiErr } = await db.from('order_items').select('*').eq('order_id', a.orderId)
  if (oiErr) return fail(oiErr.message)
  const orderEmpako = new Set(((ois ?? []) as OrderItem[]).filter((i) => i.empako).map((i) => i.product_id))
  if (a.items) {
    items = cleanItems(a.items)
  } else {
    const { data: all, error } = await db.from('deliveries').select('*').eq('order_id', a.orderId)
    if (error) return fail(error.message)
    const ids = (all ?? []).map((d) => d.id)
    const { data: allItems, error: e2 } = ids.length
      ? await db.from('delivery_items').select('*').in('delivery_id', ids)
      : { data: [], error: null }
    if (e2) return fail(e2.message)
    const rem = getOrderRemaining(a.orderId, (ois ?? []) as OrderItem[], (all ?? []) as Delivery[], (allItems ?? []) as DeliveryItem[])
    items = Object.entries(rem.byItem).filter(([, v]) => v.remaining > 0).map(([productId, v]) => ({ productId, cases: v.remaining }))
  }
  if (!items.length) return fail('No items remaining for this order')

  const day = await loadDay(db, a.date)
  const stockErr = checkOrderStock(day, orderEmpako, items)
  if (stockErr) return fail(stockErr)

  const stopOrder = routeOf(day, a.truckId).length + 1
  const { data: delivery, error: dErr } = await db.from('deliveries')
    .insert({ order_id: a.orderId, truck_id: a.truckId, delivery_date: a.date, stop_order: stopOrder, finalized: false })
    .select().single()
  if (dErr || !delivery) return fail('Failed to create delivery')
  const { error: iErr } = await db.from('delivery_items').insert(items.map((i) => ({ delivery_id: delivery.id, product_id: i.productId, cases: i.cases })))
  if (iErr) {
    await db.from('deliveries').delete().eq('id', delivery.id)
    return fail('Failed to save delivery items')
  }
  return { ok: true, data: { delivery: delivery as Delivery, items }, undo: [{ op: 'removeDelivery', args: { deliveryId: delivery.id } }] }
}

/** Take a delivery off its truck (back to unassigned). Later stops move up. */
export async function removeDelivery(db: Db, a: { deliveryId: number }): Promise<OpResult<{ truckId: number }>> {
  const found = await getDelivery(db, a.deliveryId)
  if (!found) return fail('Delivery not found')
  const { delivery, items } = found
  if (delivery.finalized) return fail('This delivery is finalized and can’t be changed')

  const { error } = await db.from('deliveries').delete().eq('id', a.deliveryId)
  if (error) return fail('Failed to remove stop')
  const day = await loadDay(db, delivery.delivery_date)
  await writeRoute(db, delivery.delivery_date, delivery.truck_id, routeOf(day, delivery.truck_id).map((s) => s.key))

  const { order_id, truck_id, delivery_date, stop_order, finalized } = delivery
  return {
    ok: true, data: { truckId: truck_id },
    undo: [{ op: 'restoreDelivery', args: { delivery: { order_id, truck_id, delivery_date, stop_order, finalized }, items } }],
  }
}

/** Put a removed delivery back where it was (used by undo) */
export async function restoreDelivery(db: Db, a: { delivery: Omit<Delivery, 'id' | 'created_at'>; items: Item[] }): Promise<OpResult<{ delivery: Delivery; items: Item[] }>> {
  const day = await loadDay(db, a.delivery.delivery_date)
  const stockErr = checkOrderStock(day, day.empako.get(a.delivery.order_id), a.items)
  if (stockErr) return fail(stockErr)
  const { data: delivery, error } = await db.from('deliveries').insert(a.delivery).select().single()
  if (error || !delivery) return fail('Failed to restore delivery')
  if (a.items.length) {
    const { error: iErr } = await db.from('delivery_items').insert(a.items.map((i) => ({ delivery_id: delivery.id, product_id: i.productId, cases: i.cases })))
    if (iErr) return fail('Delivery restored but its items failed to save')
  }
  // Slot it back at its old position, ahead of whatever now has that number
  const route = routeOf(day, a.delivery.truck_id).map((s) => s.key)
  route.splice(Math.max(0, a.delivery.stop_order - 1), 0, delivery.id)
  await writeRoute(db, a.delivery.delivery_date, a.delivery.truck_id, route)
  return { ok: true, data: { delivery: delivery as Delivery, items: a.items }, undo: [{ op: 'removeDelivery', args: { deliveryId: delivery.id } }] }
}

/** Move a delivery to another truck (added as its last stop) */
export async function moveDelivery(db: Db, a: { deliveryId: number; toTruckId: number }): Promise<OpResult<{ fromTruckId: number; stopOrder: number }>> {
  const found = await getDelivery(db, a.deliveryId)
  if (!found) return fail('Delivery not found')
  const { delivery } = found
  if (delivery.finalized) return fail('This delivery is finalized and can’t be changed')
  if (delivery.truck_id === a.toTruckId) return fail('That delivery is already on this truck')

  const day = await loadDay(db, delivery.delivery_date)
  const stopOrder = routeOf(day, a.toTruckId).length + 1
  const { error } = await db.from('deliveries').update({ truck_id: a.toTruckId, stop_order: stopOrder }).eq('id', a.deliveryId)
  if (error) return fail('Failed to move delivery')
  const fromRoute = routeOf(day, delivery.truck_id).map((s) => s.key).filter((k) => k !== a.deliveryId)
  await writeRoute(db, delivery.delivery_date, delivery.truck_id, fromRoute)

  const backRoute = routeOf(day, delivery.truck_id).map((s) => s.key)
  return {
    ok: true, data: { fromTruckId: delivery.truck_id, stopOrder },
    undo: [
      { op: 'moveDelivery', args: { deliveryId: a.deliveryId, toTruckId: delivery.truck_id } },
      { op: 'reorderStops', args: { date: delivery.delivery_date, truckId: delivery.truck_id, order: backRoute } },
    ],
  }
}

/** Change the amounts on a delivery (partial / split / edit) */
export async function setDeliveryItems(db: Db, a: { deliveryId: number; items: Item[] }): Promise<OpResult<{ truckId: number; items: Item[] }>> {
  const found = await getDelivery(db, a.deliveryId)
  if (!found) return fail('Delivery not found')
  const { delivery, items: before } = found
  if (delivery.finalized) return fail('This delivery is finalized and can’t be changed')
  const items = cleanItems(a.items)

  const day = await loadDay(db, delivery.delivery_date)
  const stockErr = checkOrderStock(day, day.empako.get(delivery.order_id), items, a.deliveryId)
  if (stockErr) return fail(stockErr)

  const { error: delErr } = await db.from('delivery_items').delete().eq('delivery_id', a.deliveryId)
  if (delErr) return fail('Failed to update delivery')
  if (items.length) {
    const { error } = await db.from('delivery_items').insert(items.map((i) => ({ delivery_id: a.deliveryId, product_id: i.productId, cases: i.cases })))
    if (error) return fail('Delivery updated but items failed to save')
  }
  return { ok: true, data: { truckId: delivery.truck_id, items }, undo: [{ op: 'setDeliveryItems', args: { deliveryId: a.deliveryId, items: before } }] }
}

/**
 * Change how many cases a customer ordered. Only the products listed change; 0 removes a product.
 * Refuses to go below what is already on trucks for that order: change the delivery first.
 */
export async function setOrderItems(db: Db, a: { orderId: number; items: Item[] }): Promise<OpResult<{ items: Item[] }>> {
  const [{ data: ois, error: oiErr }, { data: dels, error: dErr }, { data: prods }] = await Promise.all([
    db.from('order_items').select('*').eq('order_id', a.orderId),
    db.from('deliveries').select('id').eq('order_id', a.orderId),
    db.from('delivery_products').select('id, name'),
  ])
  if (oiErr || dErr) return fail('Failed to load the order')
  const name = new Map(((prods ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]))
  const delIds = ((dels ?? []) as { id: number }[]).map((d) => d.id)
  const onTrucks: Record<string, number> = {}
  if (delIds.length) {
    const { data: dis, error } = await db.from('delivery_items').select('product_id, cases').in('delivery_id', delIds)
    if (error) return fail('Failed to load the order’s deliveries')
    for (const di of (dis ?? []) as { product_id: string; cases: number }[]) onTrucks[di.product_id] = (onTrucks[di.product_id] ?? 0) + di.cases
  }

  const current = new Map(((ois ?? []) as OrderItem[]).map((i) => [i.product_id, i]))
  const changes = new Map<string, number>()
  for (const i of a.items) changes.set(i.productId, Math.max(0, Math.round(i.cases)))
  for (const [pid, cases] of changes) {
    const assigned = onTrucks[pid] ?? 0
    if (cases < assigned) return fail(`${assigned} cases of ${name.get(pid) ?? pid} are already on trucks for this order. Lower the delivery first.`)
  }

  const before: Item[] = []
  for (const [pid, cases] of changes) {
    const row = current.get(pid)
    before.push({ productId: pid, cases: row?.cases ?? 0 })
    if (row && cases === 0) {
      const { error } = await db.from('order_items').delete().eq('id', row.id)
      if (error) return fail('Failed to update the order')
    } else if (row) {
      const { error } = await db.from('order_items').update({ cases }).eq('id', row.id)
      if (error) return fail('Failed to update the order')
    } else if (cases > 0) {
      const { error } = await db.from('order_items').insert({ order_id: a.orderId, product_id: pid, cases, empako: false })
      if (error) return fail('Failed to update the order')
    }
  }
  return { ok: true, data: { items: [...changes].map(([productId, cases]) => ({ productId, cases })) }, undo: [{ op: 'setOrderItems', args: { orderId: a.orderId, items: before } }] }
}

function dropSnapshot(day: DayState, truckId: number) {
  const rows = day.warehouseDrops.filter((d) => d.truck_id === truckId)
  return { items: rows.map((r) => ({ productId: r.product_id, cases: r.cases })), stopOrder: rows[0]?.stop_order ?? null }
}

/** Add stock to a truck's bodega/warehouse drop (adds to what's already there) */
export async function addWarehouseDrop(db: Db, a: { date: string; truckId: number; items: Item[] }): Promise<OpResult<{ rows: WarehouseDrop[] }>> {
  const items = cleanItems(a.items)
  if (!items.length) return fail('Nothing to add')
  const day = await loadDay(db, a.date)

  // Same rule the dashboard uses for drops: plain inventory minus everything already assigned
  const assigned: Record<string, number> = {}
  for (const di of day.deliveryItems) assigned[di.product_id] = (assigned[di.product_id] ?? 0) + di.cases
  for (const d of day.warehouseDrops) assigned[d.product_id] = (assigned[d.product_id] ?? 0) + d.cases
  for (const i of items) {
    if ((day.inventory[i.productId] ?? 0) - (assigned[i.productId] ?? 0) < i.cases) return fail(`Not enough ${day.productName.get(i.productId) ?? i.productId} in inventory`)
  }

  const before = dropSnapshot(day, a.truckId)
  const merged = new Map(before.items.map((i) => [i.productId, i.cases]))
  for (const i of items) merged.set(i.productId, (merged.get(i.productId) ?? 0) + i.cases)
  const stopOrder = before.stopOrder ?? routeOf(day, a.truckId).length + 1
  const res = await writeDrop(db, a.date, a.truckId, [...merged].map(([productId, cases]) => ({ productId, cases })), stopOrder)
  if (!res.ok) return res
  return {
    ok: true, data: res.data,
    undo: [before.items.length
      ? { op: 'setWarehouseDrop', args: { date: a.date, truckId: a.truckId, items: before.items, stopOrder: before.stopOrder } }
      : { op: 'removeWarehouseDrop', args: { date: a.date, truckId: a.truckId } }],
  }
}

async function writeDrop(db: Db, date: string, truckId: number, items: Item[], stopOrder: number): Promise<OpResult<{ rows: WarehouseDrop[] }>> {
  const { error: delErr } = await db.from('warehouse_drops').delete().eq('truck_id', truckId).eq('date', date)
  if (delErr) return fail(`Failed to save warehouse drop: ${delErr.message}`)
  if (!items.length) return { ok: true, data: { rows: [] }, undo: [] }
  const { data, error } = await db.from('warehouse_drops')
    .insert(items.map((i) => ({ truck_id: truckId, date, product_id: i.productId, cases: i.cases, stop_order: stopOrder })))
    .select()
  if (error) return fail(`Failed to save warehouse drop: ${error.message}`)
  return { ok: true, data: { rows: (data ?? []) as WarehouseDrop[] }, undo: [] }
}

/** Replace a truck's warehouse drop exactly (used by undo) */
export async function setWarehouseDrop(db: Db, a: { date: string; truckId: number; items: Item[]; stopOrder: number | null }): Promise<OpResult<{ rows: WarehouseDrop[] }>> {
  const day = await loadDay(db, a.date)
  const before = dropSnapshot(day, a.truckId)
  const stopOrder = a.stopOrder ?? before.stopOrder ?? routeOf(day, a.truckId).length + 1
  const res = await writeDrop(db, a.date, a.truckId, cleanItems(a.items), stopOrder)
  if (!res.ok) return res
  return { ok: true, data: res.data, undo: [{ op: 'setWarehouseDrop', args: { date: a.date, truckId: a.truckId, items: before.items, stopOrder: before.stopOrder } }] }
}

/** Remove a truck's whole warehouse drop. Later stops move up. */
export async function removeWarehouseDrop(db: Db, a: { date: string; truckId: number }): Promise<OpResult<null>> {
  const day = await loadDay(db, a.date)
  const before = dropSnapshot(day, a.truckId)
  const { error } = await db.from('warehouse_drops').delete().eq('truck_id', a.truckId).eq('date', a.date)
  if (error) return fail('Failed to remove warehouse stop')
  await writeRoute(db, a.date, a.truckId, routeOf(day, a.truckId).map((s) => s.key).filter((k) => k !== 'warehouse'))
  return {
    ok: true, data: null,
    undo: before.items.length ? [{ op: 'setWarehouseDrop', args: { date: a.date, truckId: a.truckId, items: before.items, stopOrder: before.stopOrder } }] : [],
  }
}

/** Set a truck's route order. `order` lists its stops; any stop not listed keeps its place at the end. */
export async function reorderStops(db: Db, a: { date: string; truckId: number; order: StopKey[] }): Promise<OpResult<null>> {
  const day = await loadDay(db, a.date)
  const current = routeOf(day, a.truckId).map((s) => s.key)
  const valid = new Set(current)
  const order = a.order.filter((k) => valid.has(k))
  for (const k of current) if (!order.includes(k)) order.push(k)
  await writeRoute(db, a.date, a.truckId, order)
  return { ok: true, data: null, undo: [{ op: 'reorderStops', args: { date: a.date, truckId: a.truckId, order: current } }] }
}

/** Run a stored operation (used to apply undo lists) */
export async function runOp(db: Db, o: Op): Promise<OpResult> {
  switch (o.op) {
    case 'assignOrder': return assignOrder(db, o.args)
    case 'removeDelivery': return removeDelivery(db, o.args)
    case 'restoreDelivery': return restoreDelivery(db, o.args)
    case 'moveDelivery': return moveDelivery(db, o.args)
    case 'setDeliveryItems': return setDeliveryItems(db, o.args)
    case 'addWarehouseDrop': return addWarehouseDrop(db, o.args)
    case 'setWarehouseDrop': return setWarehouseDrop(db, o.args)
    case 'removeWarehouseDrop': return removeWarehouseDrop(db, o.args)
    case 'reorderStops': return reorderStops(db, o.args)
    case 'setOrderItems': return setOrderItems(db, o.args)
  }
}

/** Run an undo list in order; stops at the first failure */
export async function runUndo(db: Db, ops: Op[]): Promise<OpResult<null>> {
  const redo: Op[] = []
  for (const o of ops) {
    const r = await runOp(db, o)
    if (!r.ok) return r
    redo.unshift(...r.undo)
  }
  return { ok: true, data: null, undo: redo }
}
