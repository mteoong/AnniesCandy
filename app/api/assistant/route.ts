/**
 * POST /api/assistant — one chat message from the dispatcher's phone.
 * Body: { message: string, history?: {role, content}[], date?: 'YYYY-MM-DD' }
 * Returns: { reply, actions, date }
 *
 * No login yet (owner's decision): anyone with the site's address can call this.
 */
import { createServerClient } from '@/lib/supabase-server'
import { runAssistant, type ChatTurn } from '@/lib/delivery/assistant'

export const maxDuration = 60

const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)

function manilaDate(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000)
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
}

export async function POST(request: Request) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json({ error: 'The assistant isn’t set up yet (missing ANTHROPIC_API_KEY).' }, { status: 503 })
  }
  let body: { message?: unknown; history?: unknown; date?: unknown }
  try { body = await request.json() } catch { return Response.json({ error: 'Bad request' }, { status: 400 }) }

  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : ''
  if (!message) return Response.json({ error: 'Say something first' }, { status: 400 })
  const history: ChatTurn[] = Array.isArray(body.history)
    ? body.history
        .filter((t): t is ChatTurn => !!t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
        .map((t) => ({ role: t.role, content: t.content.slice(0, 2000) }))
    : []
  // Default to tomorrow, like the dashboard
  const date = isDate(body.date) ? body.date : manilaDate(1)

  try {
    const result = await runAssistant(createServerClient(), { history, message, date, today: manilaDate() })
    return Response.json(result)
  } catch (e) {
    console.error('[assistant]', e)
    const msg = e instanceof Error ? e.message : 'Something went wrong'
    return Response.json({ error: `Sorry, something went wrong: ${msg}` }, { status: 500 })
  }
}
