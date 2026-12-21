'use client'

import { useMemo, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { supabase } from '@/lib/supabase'
import { cn } from '@/lib/utils'
import {
  type Employee, CANDY_CONFIG, JOB_COLOR_CONFIG,
  getDailyJobColor, getPiecewiseTypeFromJob, nameTableFormat,
} from '@/lib/types'

// ── Group kinds ───────────────────────────────────────────────────────────────
export type Kind = 'office' | 'production' | 'COMBO' | 'KING' | 'JR' | 'SP' | 'XL' | 'COINS'

export const KINDS: { id: Kind; label: string }[] = [
  { id: 'office', label: 'Office' },
  { id: 'production', label: 'Production' },
  { id: 'COMBO', label: 'Combo' },
  { id: 'KING', label: 'King' },
  { id: 'JR', label: 'JR' },
  { id: 'SP', label: 'SP' },
  { id: 'XL', label: 'XL' },
  { id: 'COINS', label: 'Coins' },
]

/** Roles (office/production) are named; piece-rate groups are numbered and share a shift. */
export const isNumbered = (k: Kind) => k !== 'office' && k !== 'production'

export function kindOf(job: string): Kind {
  if (job.startsWith('COMBO #')) return 'COMBO'
  const p = getPiecewiseTypeFromJob(job)
  if (p) return p
  return getDailyJobColor(job) === 'OFFICE' ? 'office' : 'production'
}

export function colorsFor(k: Kind) {
  if (k === 'office') return JOB_COLOR_CONFIG.OFFICE
  if (k === 'production') return JOB_COLOR_CONFIG.PRODUCTION
  if (k === 'COMBO') return JOB_COLOR_CONFIG.COMBO
  return CANDY_CONFIG[k]
}

const byJobName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

type Draft = { job: string; nightshift: boolean }
export type GroupChange = { employee_id: number; job: string; nightshift: boolean }

// ── Dialog ────────────────────────────────────────────────────────────────────
export function ManageGroupsDialog({
  open, onOpenChange, workers, company, onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Active workers for the selected company */
  workers: Employee[]
  company: string
  onSaved: (changes: GroupChange[]) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton
        className="sm:max-w-none w-[min(1200px,95vw)] h-[85vh] p-0 gap-0 flex flex-col overflow-hidden rounded-lg"
      >
        {/* Remount on every open so the draft starts from the current data */}
        {open && <ManageGroupsBody workers={workers} company={company} onClose={() => onOpenChange(false)} onSaved={onSaved} />}
      </DialogContent>
    </Dialog>
  )
}

function ManageGroupsBody({
  workers, company, onClose, onSaved,
}: {
  workers: Employee[]
  company: string
  onClose: () => void
  onSaved: (changes: GroupChange[]) => void
}) {
  const original = useMemo(
    () => new Map(workers.map((w) => [w.employee_id, { job: w.job, nightshift: w.nightshift }])),
    [workers],
  )
  const [draft, setDraft] = useState<Map<number, Draft>>(() => new Map(original))
  const [newGroups, setNewGroups] = useState<string[]>([])      // created here, still empty
  const [removed, setRemoved] = useState<Set<string>>(new Set()) // emptied groups the user deleted
  const [emptyShift, setEmptyShift] = useState<Map<string, boolean>>(new Map()) // shift chosen for empty groups
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [filter, setFilter] = useState<Kind | 'all'>('all')
  const [search, setSearch] = useState('')
  const [dragOver, setDragOver] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const originalJobs = useMemo(() => new Set([...original.values()].map((o) => o.job)), [original])
  const workerById = useMemo(() => new Map(workers.map((w) => [w.employee_id, w])), [workers])

  // job -> members (from the draft), plus new empty groups, minus deleted ones
  const groups = useMemo(() => {
    const map = new Map<string, Employee[]>()
    for (const [id, d] of draft) {
      const w = workerById.get(id)
      if (!w) continue
      if (!map.has(d.job)) map.set(d.job, [])
      map.get(d.job)!.push(w)
    }
    // groups that existed originally stay visible after being emptied, until deleted
    for (const d of original.values()) if (!map.has(d.job)) map.set(d.job, [])
    for (const g of newGroups) if (!map.has(g)) map.set(g, [])
    for (const g of removed) if ((map.get(g)?.length ?? 0) === 0) map.delete(g)
    for (const list of map.values()) list.sort((a, b) => nameTableFormat(a).localeCompare(nameTableFormat(b)))
    return map
  }, [draft, original, newGroups, removed, workerById])

  const groupsByKind = useMemo(() => {
    const out = new Map<Kind, string[]>()
    for (const job of [...groups.keys()].sort(byJobName)) {
      const k = kindOf(job)
      if (!out.has(k)) out.set(k, [])
      out.get(k)!.push(job)
    }
    return out
  }, [groups])

  const groupShift = (job: string): boolean => {
    const members = groups.get(job) ?? []
    if (members.length === 0) return emptyShift.get(job) ?? false
    return draft.get(members[0].employee_id)?.nightshift ?? false
  }

  const changes: GroupChange[] = useMemo(() => {
    const out: GroupChange[] = []
    for (const [id, d] of draft) {
      const o = original.get(id)
      if (o && (o.job !== d.job || o.nightshift !== d.nightshift)) out.push({ employee_id: id, ...d })
    }
    return out
  }, [draft, original])

  const emptyCount = [...groups.values()].filter((m) => m.length === 0).length

  // ── Actions ──
  const moveTo = (ids: number[], target: string) => {
    if (!ids.length) return
    const numbered = isNumbered(kindOf(target))
    const shift = groupShift(target)
    setDraft((prev) => {
      const next = new Map(prev)
      for (const id of ids) {
        const cur = next.get(id)
        if (!cur) continue
        // piece-rate groups share one shift; roles keep each person's own shift
        next.set(id, { job: target, nightshift: numbered ? shift : cur.nightshift })
      }
      return next
    })
    setRemoved((prev) => { const s = new Set(prev); s.delete(target); return s })
    setSelected(new Set())
  }

  const setShift = (job: string, night: boolean) => {
    const members = groups.get(job) ?? []
    if (members.length === 0) {
      setEmptyShift((prev) => new Map(prev).set(job, night))
      return
    }
    setDraft((prev) => {
      const next = new Map(prev)
      for (const m of members) next.set(m.employee_id, { ...next.get(m.employee_id)!, nightshift: night })
      return next
    })
  }

  const deleteGroup = (job: string) => {
    setNewGroups((prev) => prev.filter((g) => g !== job))
    setRemoved((prev) => new Set(prev).add(job))
  }

  const toggle = (id: number) =>
    setSelected((prev) => { const s = new Set(prev); if (s.has(id)) s.delete(id); else s.add(id); return s })

  const selectAll = (job: string) => setSelected(new Set((groups.get(job) ?? []).map((m) => m.employee_id)))

  const addGroup = (kind: Kind, name?: string) => {
    let job: string
    if (isNumbered(kind)) {
      const max = [...groups.keys()]
        .filter((g) => g.startsWith(kind + ' #'))
        .reduce((m, g) => Math.max(m, parseInt(g.split('#')[1]) || 0), 0)
      job = `${kind} #${max + 1}`
    } else {
      job = (name ?? '').trim().toUpperCase()
      if (!job) return 'Enter a name for the role.'
      if (groups.has(job)) return 'That role already exists.'
      if (kindOf(job) !== kind) {
        return kind === 'office'
          ? 'Office role names need "office", "checker" or "driver" in them.'
          : 'That name would be treated as an office role.'
      }
    }
    setNewGroups((prev) => [...prev, job])
    setRemoved((prev) => { const s = new Set(prev); s.delete(job); return s })
    setFilter(kind)
    return null
  }

  const save = async () => {
    setSaving(true)
    setError(null)
    // one update per distinct (job, shift) target
    const batches = new Map<string, { job: string; nightshift: boolean; ids: number[] }>()
    for (const c of changes) {
      const key = `${c.job}|${c.nightshift}`
      if (!batches.has(key)) batches.set(key, { job: c.job, nightshift: c.nightshift, ids: [] })
      batches.get(key)!.ids.push(c.employee_id)
    }
    for (const b of batches.values()) {
      const { error: err } = await supabase
        .from('employees')
        .update({ job: b.job, nightshift: b.nightshift })
        .in('employee_id', b.ids)
      if (err) {
        setSaving(false)
        setError(`Couldn't save some changes: ${err.message}. Nothing after that was saved; try again.`)
        return
      }
    }
    setSaving(false)
    onSaved(changes)
    onClose()
  }

  const q = search.trim().toLowerCase()
  const visibleKinds = KINDS.filter((k) => (filter === 'all' || filter === k.id) && groupsByKind.has(k.id))
  const allJobs = [...groups.keys()].sort(byJobName)

  return (
    <>
      {/* Header */}
      <div className="flex items-center px-5 py-3.5 border-b border-stone-200">
        <DialogTitle className="text-[17px] font-medium text-stone-800">Manage groups</DialogTitle>
        <span className="ml-2 text-xs text-stone-500">{company}</span>
      </div>

      {/* Toolbar */}
      <div className="flex items-center gap-1.5 px-5 py-2.5 border-b border-stone-200 flex-wrap">
        <FilterChip active={filter === 'all'} onClick={() => setFilter('all')} activeClass="bg-stone-800 text-white">All</FilterChip>
        {KINDS.filter((k) => groupsByKind.has(k.id) || newGroups.some((g) => kindOf(g) === k.id)).map((k) => (
          <FilterChip key={k.id} active={filter === k.id} onClick={() => setFilter(k.id)} activeClass={colorsFor(k.id).badge}>
            {k.label}
            <span className="ml-1 opacity-70 tabular-nums">{groupsByKind.get(k.id)?.length ?? 0}</span>
          </FilterChip>
        ))}
        <div className="ml-auto flex items-center gap-2">
          <div className="relative">
            <svg className="absolute left-2 top-1/2 -translate-y-1/2 text-stone-400" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
            <input
              value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find person"
              className="w-44 pl-7 pr-2 py-1.5 text-sm rounded-md border border-stone-200 focus:outline-none focus:ring-2 focus:ring-at-primary/30 focus:border-at-primary"
            />
          </div>
          <NewGroupButton defaultKind={filter === 'all' ? 'KING' : filter} onAdd={addGroup} />
        </div>
      </div>

      {/* Columns */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6 bg-stone-50">
        {visibleKinds.map((k) => {
          const cfg = colorsFor(k.id)
          return (
            <section key={k.id}>
              <div className="flex items-center gap-2 mb-2.5">
                <span className={cn('w-2.5 h-2.5 rounded-full', cfg.dot)} />
                <h3 className="text-[15px] font-medium text-stone-800">{k.label}</h3>
                <span className={cn('text-xs font-medium px-2 py-0.5 rounded-full', cfg.badge)}>
                  {groupsByKind.get(k.id)!.length} {groupsByKind.get(k.id)!.length === 1 ? 'group' : 'groups'}
                </span>
              </div>
              <div className="grid gap-3 items-start grid-cols-[repeat(auto-fill,minmax(210px,1fr))]">
                {groupsByKind.get(k.id)!.map((job) => {
                  const members = groups.get(job) ?? []
                  const isNew = !originalJobs.has(job)
                  const night = groupShift(job)
                  return (
                    <div
                      key={job}
                      onDragOver={(e) => { e.preventDefault(); setDragOver(job) }}
                      onDragLeave={() => setDragOver((d) => (d === job ? null : d))}
                      onDrop={(e) => {
                        e.preventDefault(); setDragOver(null)
                        const ids = (e.dataTransfer.getData('text/plain') || '').split(',').map(Number).filter(Boolean)
                        moveTo(ids, job)
                      }}
                      className={cn(
                        'bg-white rounded-md border overflow-hidden transition-shadow',
                        members.length === 0 ? 'border-dashed border-stone-300' : cfg.border,
                        dragOver === job && 'ring-2 ring-at-primary',
                      )}
                    >
                      <div className={cn('flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 border-b', members.length === 0 ? 'border-dashed border-stone-300' : cn(cfg.headerBg, cfg.border))}>
                        <span className={cn('text-sm font-medium truncate', cfg.text)}>{job}</span>
                        {isNew && <span className="text-[11px] text-stone-500 bg-stone-100 rounded px-1">new</span>}
                        <span className="ml-auto text-xs text-stone-500 tabular-nums">{members.length}</span>
                        {isNumbered(k.id) && (
                          <button
                            onClick={() => setShift(job, !night)}
                            title="Switch day or night shift for the whole group"
                            className={cn('text-[11px] font-medium px-1.5 py-0.5 rounded-full',
                              night ? 'bg-at-blue-100 text-at-blue-700' : 'bg-at-yellow-100 text-at-yellow-700')}
                          >
                            {night ? 'Night' : 'Day'}
                          </button>
                        )}
                        {members.length > 0 ? (
                          <IconButton title="Select everyone in this group" onClick={() => selectAll(job)}>
                            <path d="M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V5a2 2 0 012-2h9" />
                          </IconButton>
                        ) : (
                          <IconButton title="Delete group" onClick={() => deleteGroup(job)}>
                            <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
                          </IconButton>
                        )}
                      </div>
                      <div className="p-1.5 flex flex-col gap-1 h-64 overflow-y-auto">
                        {members.length === 0 && (
                          <p className="m-auto text-center text-xs text-stone-400">Empty. Drag people here.</p>
                        )}
                        {members.map((m) => {
                          const isSel = selected.has(m.employee_id)
                          const moved = original.get(m.employee_id)?.job !== job
                          const match = q && nameTableFormat(m).toLowerCase().includes(q)
                          return (
                            <button
                              key={m.employee_id}
                              draggable
                              onDragStart={(e) => {
                                const ids = isSel ? [...selected] : [m.employee_id]
                                e.dataTransfer.setData('text/plain', ids.join(','))
                                e.dataTransfer.effectAllowed = 'move'
                              }}
                              onClick={() => toggle(m.employee_id)}
                              className={cn(
                                'flex items-center gap-1.5 text-left text-xs px-2 py-1 rounded border cursor-grab active:cursor-grabbing',
                                isSel ? 'border-at-primary bg-at-primary/10 text-stone-800'
                                  : match ? 'border-at-yellow-400 bg-at-yellow-50 text-stone-800'
                                  : 'border-stone-200 bg-white text-stone-700 hover:border-stone-300',
                                q && !match && !isSel && 'opacity-40',
                              )}
                            >
                              {isSel && (
                                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" className="text-at-primary flex-shrink-0"><path d="M20 6L9 17l-5-5" /></svg>
                              )}
                              <span className="truncate">{nameTableFormat(m)}</span>
                              {moved && <span className="ml-auto flex-shrink-0 w-1.5 h-1.5 rounded-full bg-at-primary" title="Moved — not saved yet" />}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>

      {/* Footer */}
      <div className="flex items-center gap-2 px-5 py-3 border-t border-stone-200 bg-white flex-wrap">
        {selected.size > 0 ? (
          <>
            <span className="text-sm text-stone-700">{selected.size} selected</span>
            <select
              value=""
              onChange={(e) => e.target.value && moveTo([...selected], e.target.value)}
              className="text-sm rounded-md border border-stone-200 bg-white px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-at-primary/30"
            >
              <option value="">Move to…</option>
              {KINDS.filter((k) => groupsByKind.has(k.id)).map((k) => (
                <optgroup key={k.id} label={k.label}>
                  {allJobs.filter((j) => kindOf(j) === k.id).map((j) => <option key={j} value={j}>{j}</option>)}
                </optgroup>
              ))}
            </select>
            <button onClick={() => setSelected(new Set())} className="text-sm text-stone-500 hover:text-stone-800 px-1">Clear</button>
          </>
        ) : (
          <span className="text-xs text-stone-500">Click names to select, or drag them between groups.</span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {error && <span className="text-xs text-red-600 max-w-80">{error}</span>}
          {!error && emptyCount > 0 && <span className="text-xs text-stone-500">Empty groups aren&apos;t kept after saving.</span>}
          {!error && changes.length > 0 && (
            <span className="text-xs text-stone-500">{changes.length} {changes.length === 1 ? 'person' : 'people'} changed</span>
          )}
          <button onClick={onClose} className="text-sm px-3 py-1.5 rounded-md border border-stone-200 bg-white text-stone-700 hover:bg-stone-50">
            Cancel
          </button>
          <button
            onClick={save}
            disabled={saving || changes.length === 0}
            className="text-sm px-3 py-1.5 rounded-md bg-at-primary text-white hover:bg-at-primary-hover disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </>
  )
}

// ── Small pieces ──────────────────────────────────────────────────────────────
function FilterChip({ active, onClick, activeClass, children }: {
  active: boolean; onClick: () => void; activeClass: string; children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      className={cn('text-xs font-medium px-2.5 py-1 rounded-full transition-colors',
        active ? activeClass : 'text-stone-600 hover:bg-stone-100')}
    >
      {children}
    </button>
  )
}

function IconButton({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} title={title} aria-label={title} className="p-1 rounded text-stone-400 hover:text-stone-700 hover:bg-stone-100">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
    </button>
  )
}

function NewGroupButton({ defaultKind, onAdd }: { defaultKind: Kind; onAdd: (k: Kind, name?: string) => string | null }) {
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<Kind>(defaultKind)
  const [name, setName] = useState('')
  const [err, setErr] = useState<string | null>(null)

  const submit = () => {
    const e = onAdd(kind, name)
    if (e) { setErr(e); return }
    setOpen(false); setName(''); setErr(null)
  }

  return (
    <div className="relative">
      <button
        onClick={() => { setKind(defaultKind); setOpen((v) => !v); setErr(null) }}
        className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md border border-stone-200 bg-white text-stone-700 hover:bg-stone-50"
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
        New group
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1.5 z-50 w-64 bg-white border border-stone-200 rounded-lg shadow-card p-3 space-y-2.5">
          <label className="block text-xs font-medium text-stone-500">
            Type
            <select
              value={kind} onChange={(e) => { setKind(e.target.value as Kind); setErr(null) }}
              className="mt-1 w-full text-sm rounded-md border border-stone-200 px-2 py-1.5 text-stone-800 focus:outline-none focus:ring-2 focus:ring-at-primary/30"
            >
              {KINDS.map((k) => <option key={k.id} value={k.id}>{isNumbered(k.id) ? `${k.label} group` : `${k.label} role`}</option>)}
            </select>
          </label>
          {isNumbered(kind) ? (
            <p className="text-xs text-stone-500">Gets the next free number automatically.</p>
          ) : (
            <label className="block text-xs font-medium text-stone-500">
              Role name
              <input
                autoFocus value={name}
                onChange={(e) => { setName(e.target.value); setErr(null) }}
                onKeyDown={(e) => e.key === 'Enter' && submit()}
                placeholder={kind === 'office' ? 'Office clerk' : 'Packer'}
                className="mt-1 w-full text-sm rounded-md border border-stone-200 px-2 py-1.5 text-stone-800 focus:outline-none focus:ring-2 focus:ring-at-primary/30"
              />
            </label>
          )}
          {err && <p className="text-xs text-red-600">{err}</p>}
          <div className="flex justify-end gap-2">
            <button onClick={() => setOpen(false)} className="text-xs px-2.5 py-1 rounded-md text-stone-600 hover:bg-stone-100">Cancel</button>
            <button onClick={submit} className="text-xs px-2.5 py-1 rounded-md bg-at-primary text-white hover:bg-at-primary-hover">Add group</button>
          </div>
        </div>
      )}
    </div>
  )
}

