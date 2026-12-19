/**
 * The delivery assistant: turns the dispatcher's spoken/typed commands into delivery changes.
 *
 * Claude (Sonnet 5.5) sees the day's dashboard (trucks, stops, orders left, stock) and calls
 * tools that run the same operations as the dashboard. Every change is logged with a
 * snapshot (source 'voice') so "undo that" works and his decisions can be learned later.
 *
 * Server only. Needs ANTHROPIC_API_KEY in the environment.
 */
import Anthropic from '@anthropic-ai/sdk'
import type * as Beta from '@anthropic-ai/sdk/resources/beta/messages/messages'
import type { SupabaseClient } from '@supabase/supabase-js'
import { runLogged, undoLast } from '@/lib/delivery/commands'
import { buildSnapshot, type Snapshot } from '@/lib/delivery/snapshot'
import type { Item, Op, StopKey } from '@/lib/delivery/ops'

type MessageParam = Beta.BetaMessageParam
type Tool = Beta.BetaTool

const MODEL = 'claude-sonnet-5-5'
const MAX_STEPS = 8

export type ChatTurn = { role: 'user' | 'assistant'; content: string }
export type ActionTaken = { tool: string; ok: boolean; summary: string; date: string }
export type AssistantReply = { reply: string; actions: ActionTaken[]; date: string }

// ── Prompt ──────────────────────────────────────────────────────────────────────

const INSTRUCTIONS = `You are the delivery assistant for Annie's Candy, a candy maker in the Philippines.
You help the dispatcher plan truck deliveries. He talks to you by voice on his phone, so his
messages are short, informal, may have speech-to-text mistakes, and may mix in Tagalog words.

What he does: he assigns customer orders to trucks for a delivery day — all of an order or part
of it (splitting an order across trucks or days), moves deliveries between trucks, changes
amounts, puts the stops in order, and adds "warehouse" (bodega) drops: extra stock loaded on a
truck for the bodega/warehouse, not for a customer. He can also cut or change how much a customer
ordered when they asked for too much ("give Aivy only 150 Hany", "cut Hong Bee's king to 100") —
use change_order_amounts for that. He does not create orders or change inventory; a secretary
does that.

How to work:
- The current dashboard for the day is below. Use it to work out which order, delivery and
  truck he means. Match names loosely ("Hong Bee", "hongbi" and "Hong Bee Store - Zamboanga"
  are the same customer). Products: "hany" = Hany SP, "king" = King, etc. Amounts are in cases.
- Just do it. Don't ask for confirmation, and don't read back the details first.
- Ask a short question only when you really can't tell what he means (two orders could match,
  no truck named, an amount that doesn't fit). Never guess between two customers or trucks.
- One message can contain several commands; do all of them.
- "Undo", "undo that", "balik", "cancel that" means undo_last. Each undo reverses one change;
  call it again for more.
- If a tool fails (for example not enough stock), tell him plainly why, and what is possible
  instead if it is obvious (e.g. "only 120 Hany left").
- Your reply is shown in a chat on his phone. Keep it to one or two short lines: what you did,
  in plain words, e.g. "Hong Bee: 200 Hany SP on Becky (stop 3)." No markdown, no lists of IDs.
- Always reply in English, even when his message has Tagalog in it.
- Warn him in a few words if a truck goes over its capacity (load is in cases, empako counts
  double) — but still do what he asked.
- Changing an order vs. a delivery: if he says what a customer should get in total, change the
  order (change_order_amounts). If the new total is less than what is already on trucks for that
  order, lower the delivery first (change_delivery_amounts), then the order. If he only talks
  about what goes on one truck, change the delivery.
- Days are written YYYY-MM-DD. "Tomorrow", "Monday" etc. are relative to today's date below.
  Use view_day to see another day before changing it.`

function dayText(s: Snapshot): string {
  const name = new Map(s.products.map((p) => [p.id, p.name]))
  const items = (r: Record<string, number>) => Object.entries(r).map(([p, c]) => `${c} ${name.get(p) ?? p}`).join(', ') || 'nothing'
  const lines: string[] = [`Delivery day ${s.date}`, '', 'Trucks:']
  if (!s.trucks.length) lines.push('  (no trucks marked available this day)')
  for (const t of s.trucks) {
    lines.push(`- ${t.name} [truck_id ${t.id}] load ${t.loadCases}/${t.capacityCases} cases`)
    for (const st of t.stops) {
      if ('warehouseDrop' in st) lines.push(`    stop ${st.stop}: WAREHOUSE drop — ${items(st.items)}`)
      else lines.push(`    stop ${st.stop}: ${st.customer} [delivery_id ${st.deliveryId}, order_id ${st.orderId}] — ${items(st.items)} (order total: ${items(st.ordered)})${st.finalized ? ' (finalized, locked)' : ''}`)
    }
  }
  lines.push('', 'Orders with cases still to deliver:')
  if (!s.ordersToAssign.length) lines.push('  (none)')
  for (const o of s.ordersToAssign) {
    const when = o.timing === 'overdue' ? `OVERDUE (due ${o.window})` : o.timing === 'today' ? `due ${o.window}` : `later (${o.window})`
    lines.push(`- ${o.customer}${o.city ? ` (${o.city})` : ''} [order_id ${o.orderId}] ${when}: still to deliver ${items(o.remaining)} (order total: ${items(o.ordered)})${o.empako.length ? ` — empako: ${o.empako.map((p) => name.get(p) ?? p).join(', ')}` : ''}${o.notes ? ` — note: ${o.notes}` : ''}`)
  }
  lines.push('', `Stock left after what's assigned: ${items(Object.fromEntries(Object.entries(s.stockLeft).filter(([, v]) => v !== 0)))}`)
  return lines.join('\n')
}

// ── Tools ───────────────────────────────────────────────────────────────────────

function tools(productIds: string[]): Tool[] {
  const items = {
    type: 'array',
    description: 'Products and number of cases',
    items: {
      type: 'object',
      properties: { product_id: { type: 'string', enum: productIds }, cases: { type: 'integer' } },
      required: ['product_id', 'cases'], additionalProperties: false,
    },
  }
  const date = { type: 'string', description: 'Delivery day, YYYY-MM-DD' }
  const t = (name: string, description: string, properties: Record<string, unknown>): Tool => ({
    name, description, strict: true,
    input_schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  })
  return [
    t('assign_order', 'Put a customer order on a truck for a day (added as the last stop). items = null sends everything the order still has left; give items for a partial/split delivery.', {
      order_id: { type: 'integer' }, truck_id: { type: 'integer' }, date, items: { ...items, type: ['array', 'null'] },
    }),
    t('move_delivery', 'Move an existing delivery (stop) to another truck on the same day; it becomes that truck\'s last stop.', {
      delivery_id: { type: 'integer' }, to_truck_id: { type: 'integer' },
    }),
    t('change_delivery_amounts', 'Replace the products/cases on an existing delivery. List every product that should stay on it.', {
      delivery_id: { type: 'integer' }, items,
    }),
    t('change_order_amounts', 'Change how many cases the customer ordered (the order itself, not a truck). Only the products listed change; cases 0 removes that product from the order. Cannot go below what is already on trucks.', {
      order_id: { type: 'integer' }, items,
    }),
    t('remove_delivery', 'Take a delivery off its truck; the order goes back to "still to deliver".', { delivery_id: { type: 'integer' } }),
    t('add_warehouse_drop', 'Add extra stock to a truck\'s warehouse (bodega) drop for a day. Adds to what is already in the drop.', {
      truck_id: { type: 'integer' }, date, items,
    }),
    t('remove_warehouse_drop', 'Remove a truck\'s whole warehouse drop for a day.', { truck_id: { type: 'integer' }, date }),
    t('reorder_stops', 'Set the order of a truck\'s stops. List delivery_ids as strings, and "warehouse" for its warehouse drop, first stop first.', {
      truck_id: { type: 'integer' }, date, order: { type: 'array', items: { type: 'string' } },
    }),
    t('undo_last', 'Undo the most recent delivery change (made by you or on the dashboard).', {}),
    t('view_day', 'See the dashboard (trucks, stops, orders, stock) for another day.', { date }),
  ]
}

type ToolInput = Record<string, unknown>
const toItems = (v: unknown): Item[] => ((v ?? []) as { product_id: string; cases: number }[]).map((i) => ({ productId: i.product_id, cases: i.cases }))

/** Turn a tool call into an operation for the command log */
function toOp(name: string, a: ToolInput, today: string): { op: Op; date: string } | null {
  const date = typeof a.date === 'string' ? a.date : today
  switch (name) {
    case 'assign_order': return { date, op: { op: 'assignOrder', args: { date, orderId: a.order_id as number, truckId: a.truck_id as number, items: a.items == null ? undefined : toItems(a.items) } } }
    case 'move_delivery': return { date, op: { op: 'moveDelivery', args: { deliveryId: a.delivery_id as number, toTruckId: a.to_truck_id as number } } }
    case 'change_delivery_amounts': return { date, op: { op: 'setDeliveryItems', args: { deliveryId: a.delivery_id as number, items: toItems(a.items) } } }
    case 'change_order_amounts': return { date, op: { op: 'setOrderItems', args: { orderId: a.order_id as number, items: toItems(a.items) } } }
    case 'remove_delivery': return { date, op: { op: 'removeDelivery', args: { deliveryId: a.delivery_id as number } } }
    case 'add_warehouse_drop': return { date, op: { op: 'addWarehouseDrop', args: { date, truckId: a.truck_id as number, items: toItems(a.items) } } }
    case 'remove_warehouse_drop': return { date, op: { op: 'removeWarehouseDrop', args: { date, truckId: a.truck_id as number } } }
    case 'reorder_stops': return {
      date,
      op: { op: 'reorderStops', args: { date, truckId: a.truck_id as number, order: (a.order as string[]).map((k): StopKey => (k === 'warehouse' ? 'warehouse' : Number(k))) } },
    }
    default: return null
  }
}

/** Find which day a delivery is on, for logging (move/change/remove only name the delivery) */
async function deliveryDate(db: SupabaseClient, deliveryId: unknown, fallback: string) {
  if (typeof deliveryId !== 'number') return fallback
  const { data } = await db.from('deliveries').select('delivery_date').eq('id', deliveryId).maybeSingle()
  return (data?.delivery_date as string | undefined) ?? fallback
}

// ── The conversation loop ────────────────────────────────────────────────────

export async function runAssistant(
  db: SupabaseClient,
  opts: { history: ChatTurn[]; message: string; date: string; today: string; client?: Anthropic },
): Promise<AssistantReply> {
  const client = opts.client ?? new Anthropic()
  let day = opts.date
  const snapshot = await buildSnapshot(db, day)
  const productIds = snapshot.products.map((p) => p.id)
  const toolDefs = tools(productIds)
  const actions: ActionTaken[] = []
  const commandIds: number[] = []

  const system: Beta.BetaTextBlockParam[] = [
    { type: 'text', text: INSTRUCTIONS, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `Today is ${opts.today}. The dashboard he is looking at is for ${day}.\n\n${dayText(snapshot)}` },
  ]
  const messages: MessageParam[] = [
    ...opts.history.slice(-12).map((t): MessageParam => ({ role: t.role, content: t.content })),
    { role: 'user', content: opts.message },
  ]

  let reply = ''
  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      system,
      tools: toolDefs,
      messages,
    })

    const text = res.content.filter((b): b is Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim()
    if (res.stop_reason === 'refusal') { reply = text || 'Sorry, I can’t help with that one.'; break }
    const calls = res.content.filter((b): b is Beta.BetaToolUseBlock => b.type === 'tool_use')
    messages.push({ role: 'assistant', content: res.content as Beta.BetaContentBlockParam[] })
    if (res.stop_reason !== 'tool_use' || !calls.length) { reply = text; break }

    const results: Beta.BetaToolResultBlockParam[] = []
    for (const call of calls) {
      const input = (call.input ?? {}) as ToolInput
      let content: string
      let isError = false
      try {
        if (call.name === 'view_day') {
          const d = String(input.date)
          content = dayText(await buildSnapshot(db, d))
        } else if (call.name === 'undo_last') {
          const r = await undoLast(db, 'voice')
          isError = !r.ok
          content = r.ok ? `Undone: ${r.data.undid.input ?? 'last change'} (${r.data.undid.date}).` : r.error
          actions.push({ tool: call.name, ok: r.ok, summary: content, date: r.ok ? r.data.undid.date : day })
          if (r.ok) content += `\n\nUpdated day:\n${dayText(await buildSnapshot(db, r.data.undid.date))}`
        } else {
          const mapped = toOp(call.name, input, day)
          if (!mapped) throw new Error(`Unknown tool ${call.name}`)
          const logDate = 'deliveryId' in mapped.op.args
            ? await deliveryDate(db, (mapped.op.args as { deliveryId: number }).deliveryId, mapped.date)
            : mapped.date
          const r = await runLogged(db, logDate, 'voice', mapped.op, opts.message)
          isError = !r.ok
          if (r.ok && r.commandId) commandIds.push(r.commandId)
          content = r.ok ? 'Done.' : `Failed: ${r.error}`
          actions.push({ tool: call.name, ok: r.ok, summary: r.ok ? call.name.replace(/_/g, ' ') : r.error, date: logDate })
          if (r.ok) { day = logDate; content += `\n\nUpdated day:\n${dayText(await buildSnapshot(db, logDate))}` }
        }
      } catch (e) {
        isError = true
        content = `Failed: ${e instanceof Error ? e.message : String(e)}`
      }
      results.push({ type: 'tool_result', tool_use_id: call.id, content, is_error: isError })
    }
    messages.push({ role: 'user', content: results })
  }
  if (!reply) reply = actions.length ? 'Done.' : 'Sorry, I didn’t get that. Can you say it again?'

  // Save what the assistant said next to the commands it ran
  if (commandIds.length) await db.from('assistant_commands').update({ reply }).in('id', commandIds)
  return { reply, actions, date: day }
}
