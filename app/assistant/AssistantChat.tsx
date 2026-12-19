'use client'

/**
 * Phone chat for the delivery assistant. The dispatcher speaks (mic button, or the mic on the
 * keyboard) or types a command; the assistant makes the change and the dashboard updates live.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

type Action = { tool: string; ok: boolean; summary: string; date: string }
type Msg =
  | { id: string; role: 'user'; text: string }
  | { id: string; role: 'assistant'; text: string; actions?: Action[]; error?: boolean }

const STORE = 'delivery-assistant-chat'
const EXAMPLES = ['Put 200 Hany for Aivy on Becky', 'Move Hong Bee to 687', 'Add 50 King to Gerry for the bodega', 'Undo that']

// Minimal typing for the browser's speech recognition (Safari/Chrome prefix it)
type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null
  start(): void; stop(): void
}
const getRecognition = (): (new () => Recognition) | null => {
  if (typeof window === 'undefined') return null
  const w = window as unknown as Record<string, unknown>
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null) as (new () => Recognition) | null
}

const uid = () => Math.random().toString(36).slice(2)
const manila = (offset = 0) => new Date(Date.now() + offset * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
const shiftDate = (d: string, days: number) => {
  const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + days); return x.toLocaleDateString('en-CA')
}
function dayLabel(d: string) {
  const nice = new Date(d + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
  if (d === manila(0)) return `Today · ${nice}`
  if (d === manila(1)) return `Tomorrow · ${nice}`
  if (d === manila(-1)) return `Yesterday · ${nice}`
  return nice
}

export function AssistantChat({ initialDate }: { initialDate?: string | null }) {
  const [messages, setMessages] = useState<Msg[]>([])
  const [date, setDate] = useState(() => initialDate ?? manila(1))
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const [canListen, setCanListen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const recRef = useRef<Recognition | null>(null)
  const heardRef = useRef('')

  // Restore the conversation (same day only) and check for a mic
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? 'null') as { day: string; messages: Msg[] } | null
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore from storage after mount
      if (saved && saved.day === manila(0)) setMessages(saved.messages)
    } catch { /* ignore */ }
    setCanListen(!!getRecognition())
  }, [])
  useEffect(() => {
    localStorage.setItem(STORE, JSON.stringify({ day: manila(0), messages: messages.slice(-40) }))
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, busy])

  // Grow the text box with its contents
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [input])

  const send = useCallback(async (raw: string) => {
    const text = raw.trim()
    if (!text || busy) return
    setInput('')
    setHint(null)
    const history = messages
      .filter((m) => !(m.role === 'assistant' && m.error))
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.text }))
    setMessages((prev) => [...prev, { id: uid(), role: 'user', text }])
    setBusy(true)
    try {
      const res = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: text, history, date }),
      })
      const data = await res.json().catch(() => ({ error: 'No answer from the server' }))
      setMessages((prev) => [...prev, data.error
        ? { id: uid(), role: 'assistant', text: data.error, error: true }
        : { id: uid(), role: 'assistant', text: data.reply, actions: data.actions }])
    } catch {
      setMessages((prev) => [...prev, { id: uid(), role: 'assistant', text: 'No connection. Check the signal and try again.', error: true }])
    } finally {
      setBusy(false)
    }
  }, [busy, messages, date])

  const toggleMic = useCallback(() => {
    if (listening) { recRef.current?.stop(); return }
    const Rec = getRecognition()
    if (!Rec) {
      inputRef.current?.focus()
      setHint('Tap the 🎤 on the keyboard and speak, then tap Send.')
      return
    }
    const rec = new Rec()
    rec.lang = 'en-PH'
    rec.interimResults = true
    rec.continuous = false
    heardRef.current = ''
    rec.onresult = (e) => {
      const text = Array.from(e.results).map((r) => r[0].transcript).join(' ')
      heardRef.current = text
      setInput(text)
    }
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') setHint('The microphone is blocked here. Allow it for this site in the browser’s settings, or use the 🎤 on the keyboard instead.')
      else if (e.error === 'network') setHint('Voice needs an internet connection. Check the signal, or use the 🎤 on the keyboard.')
      else if (e.error === 'no-speech') setHint('Didn’t hear anything. Tap the mic and speak.')
      else if (e.error !== 'aborted') setHint('Didn’t catch that. Try again.')
    }
    rec.onend = () => {
      setListening(false)
      recRef.current = null
      if (heardRef.current.trim()) send(heardRef.current) // send as soon as he stops talking
      else setHint((h) => h ?? 'Didn’t hear anything. Tap the mic and start talking right away.')
    }
    recRef.current = rec
    setHint(null)
    setListening(true)
    rec.start()
  }, [listening, send])

  const newChat = () => { setMessages([]); setHint(null) }

  return (
    <div className="fixed inset-0 flex flex-col bg-white text-stone-900" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      {/* Header */}
      <header className="flex-shrink-0 flex items-center justify-between gap-2 px-3 h-14 border-b border-stone-200">
        <div className="flex items-center gap-1">
          <button aria-label="Previous day" onClick={() => setDate((d) => shiftDate(d, -1))} className="w-10 h-10 rounded-full text-xl text-stone-500 active:bg-stone-100">‹</button>
          <div className="text-[15px] font-semibold min-w-[150px] text-center">{dayLabel(date)}</div>
          <button aria-label="Next day" onClick={() => setDate((d) => shiftDate(d, 1))} className="w-10 h-10 rounded-full text-xl text-stone-500 active:bg-stone-100">›</button>
        </div>
        <button onClick={newChat} className="px-3 h-9 rounded-full text-[13px] font-medium text-stone-600 border border-stone-200 active:bg-stone-100">New chat</button>
      </header>

      {/* Messages */}
      <div ref={listRef} className="flex-1 overflow-y-auto px-3 py-4 space-y-3">
        {messages.length === 0 && (
          <div className="pt-6 text-center">
            <div className="text-[17px] font-semibold">Deliveries assistant</div>
            <p className="text-[14px] text-stone-500 mt-1">Tap the mic and say what to put on the trucks.</p>
            <div className="mt-5 flex flex-col items-center gap-2">
              {EXAMPLES.map((ex) => (
                <button key={ex} onClick={() => setInput(ex)} className="px-4 py-2 rounded-full bg-stone-100 text-[14px] text-stone-700 active:bg-stone-200">
                  “{ex}”
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => m.role === 'user' ? (
          <div key={m.id} className="flex justify-end">
            <div className="max-w-[85%] rounded-2xl rounded-br-md bg-at-primary text-white px-4 py-2.5 text-[16px] leading-snug whitespace-pre-wrap">{m.text}</div>
          </div>
        ) : (
          <div key={m.id} className="flex justify-start">
            <div className={cn('max-w-[88%] rounded-2xl rounded-bl-md px-4 py-2.5 text-[16px] leading-snug whitespace-pre-wrap',
              m.error ? 'bg-red-50 text-red-800 border border-red-200' : 'bg-stone-100 text-stone-900')}>
              {m.text}
              {!!m.actions?.length && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {m.actions.map((a, i) => (
                    <span key={i} className={cn('text-[11px] font-medium px-2 py-0.5 rounded-full',
                      a.ok ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700')}>
                      {a.ok ? '✓' : '✕'} {a.tool.replace(/_/g, ' ')}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && (
          <div className="flex justify-start">
            <div className="rounded-2xl rounded-bl-md bg-stone-100 px-4 py-3 flex gap-1" aria-label="Working">
              {[0, 1, 2].map((i) => <span key={i} className="w-2 h-2 rounded-full bg-stone-400 animate-bounce" style={{ animationDelay: `${i * 150}ms` }} />)}
            </div>
          </div>
        )}
      </div>

      {/* Input */}
      <div className="flex-shrink-0 border-t border-stone-200 bg-white px-3 pt-2" style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}>
        {hint && <div className="text-[13px] text-stone-600 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-2">{hint}</div>}
        <div className="flex items-center gap-2 mb-2">
          <button onClick={() => send('undo that')} disabled={busy} className="px-3 h-8 rounded-full text-[13px] font-medium text-stone-700 bg-stone-100 active:bg-stone-200 disabled:opacity-40">↶ Undo</button>
          {listening && <span className="text-[13px] text-red-600 font-medium">● Listening… tap the mic when done</span>}
        </div>
        <div className="flex items-end gap-2">
          <button
            onClick={toggleMic}
            disabled={busy}
            aria-label={listening ? 'Stop listening' : 'Speak'}
            className={cn('flex-shrink-0 w-12 h-12 rounded-full flex items-center justify-center text-white disabled:opacity-40 transition-colors',
              listening ? 'bg-red-500 animate-pulse' : canListen ? 'bg-at-primary' : 'bg-stone-400')}
          >
            <MicIcon />
          </button>
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input) } }}
            rows={1}
            placeholder="Say or type a command…"
            enterKeyHint="send"
            className="flex-1 resize-none rounded-3xl border border-stone-300 px-4 py-3 text-[16px] leading-snug outline-none focus:border-at-primary"
          />
          <button
            onClick={() => send(input)}
            disabled={busy || !input.trim()}
            className="flex-shrink-0 h-12 px-4 rounded-full bg-at-primary text-white text-[15px] font-semibold disabled:opacity-30"
          >
            Send
          </button>
        </div>
      </div>
    </div>
  )
}

function MicIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4M8 22h8" />
    </svg>
  )
}
