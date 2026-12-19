/**
 * Command log: every change to deliveries (from the dashboard or the voice assistant) is
 * recorded with how to reverse it and a snapshot of the dashboard just before it, so
 * "undo that" works and the dispatcher's decisions can be learned from later.
 *
 * Table: assistant_commands (created by the SQL in docs/delivery-assistant.sql).
 * If logging fails (e.g. the table doesn't exist yet), the change itself still goes through.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { runOp, runUndo, type Op, type OpResult } from '@/lib/delivery/ops'
import { buildSnapshot, type Snapshot } from '@/lib/delivery/snapshot'

export type CommandSource = 'dashboard' | 'voice'

export type CommandRow = {
  id: number
  created_at: string
  date: string
  source: CommandSource
  input: string | null
  reply: string | null
  ops: Op[]
  undo: Op[]
  undone_at: string | null
  undo_of: number | null
  snapshot: Snapshot | null
  error: string | null
}

type NewCommand = {
  date: string
  source: CommandSource
  input?: string | null
  reply?: string | null
  ops: Op[]
  undo: Op[]
  undoOf?: number | null
  snapshot?: Snapshot | null
  error?: string | null
}

export async function logCommand(db: SupabaseClient, c: NewCommand): Promise<number | null> {
  const { data, error } = await db.from('assistant_commands').insert({
    date: c.date, source: c.source, input: c.input ?? null, reply: c.reply ?? null,
    ops: c.ops, undo: c.undo, undo_of: c.undoOf ?? null, snapshot: c.snapshot ?? null, error: c.error ?? null,
  }).select('id').single()
  if (error) {
    console.warn('[command log] not saved:', error.message)
    return null
  }
  return data.id as number
}

async function safeSnapshot(db: SupabaseClient, date: string): Promise<Snapshot | null> {
  try {
    return await buildSnapshot(db, date)
  } catch (e) {
    console.warn('[command log] snapshot failed:', e instanceof Error ? e.message : e)
    return null
  }
}

/** Run one operation and log it (with the dashboard state just before it) */
export async function runLogged<T>(
  db: SupabaseClient, date: string, source: CommandSource, op: Op, input?: string,
): Promise<OpResult<T> & { commandId?: number | null }> {
  const snapshot = await safeSnapshot(db, date)
  const res = (await runOp(db, op)) as OpResult<T>
  if (!res.ok) return res // refused changes aren't logged as commands
  const commandId = await logCommand(db, { date, source, input, ops: [op], undo: res.undo, snapshot })
  return { ...res, commandId }
}

/** Reverse the most recent change that hasn't been undone yet */
export async function undoLast(db: SupabaseClient, source: CommandSource): Promise<OpResult<{ undid: CommandRow }>> {
  const { data, error } = await db.from('assistant_commands')
    .select('*').is('undone_at', null).is('undo_of', null)
    .order('id', { ascending: false }).limit(20)
  if (error) return { ok: false, error: `Couldn't read the command log: ${error.message}` }
  const rows = ((data ?? []) as CommandRow[]).filter((c) => c.undo.length > 0)
  const last = rows[0]
  if (!last) return { ok: false, error: 'Nothing to undo' }
  // Changes made by one spoken message (e.g. lower the delivery, then the order) undo together
  const group = [last]
  if (last.source === 'voice' && last.input) {
    for (const c of rows.slice(1)) {
      const close = Math.abs(Date.parse(last.created_at) - Date.parse(c.created_at)) < 3 * 60_000
      if (c.source !== 'voice' || c.input !== last.input || c.date !== last.date || !close) break
      group.push(c)
    }
  }
  const undoOps = group.flatMap((c) => c.undo) // newest change first

  const snapshot = await safeSnapshot(db, last.date)
  const res = await runUndo(db, undoOps)
  if (!res.ok) return { ok: false, error: `Couldn't undo: ${res.error}` }

  await db.from('assistant_commands').update({ undone_at: new Date().toISOString() }).in('id', group.map((c) => c.id))
  await logCommand(db, { date: last.date, source, input: 'undo', ops: undoOps, undo: res.undo, undoOf: last.id, snapshot })
  return { ok: true, data: { undid: last }, undo: res.undo }
}
