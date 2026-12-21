'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { type Employee, nameInlineFormat } from '@/lib/types'
import { KINDS, isNumbered, kindOf, colorsFor, type Kind } from './ManageGroupsDialog'

const byJobName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

/** Next numbered group name for a kind, e.g. "KING #4" */
export function nextGroupName(kind: Kind, jobs: string[]): string {
  const max = jobs
    .filter((g) => g.startsWith(kind + ' #'))
    .reduce((m, g) => Math.max(m, parseInt(g.split('#')[1]) || 0), 0)
  return `${kind} #${max + 1}`
}

/** Validates a new office/production role name; returns the job or an error */
export function roleName(kind: Kind, name: string, jobs: string[]): { job?: string; error?: string } {
  const job = name.trim().toUpperCase()
  if (!job) return { error: 'Enter a name for the role.' }
  if (jobs.includes(job)) return { job } // already exists: just move there
  if (kindOf(job) !== kind) {
    return {
      error: kind === 'office'
        ? 'Office role names need "office", "checker" or "driver" in them.'
        : 'That name would be treated as an office role.',
    }
  }
  return { job }
}

// ── ⋯ menu on each Daily row ──────────────────────────────────────────────────
export function WorkerRowMenu({
  worker, jobs, onEdit, onMove, onDeactivate,
}: {
  worker: Employee
  /** Every group in the worker's company */
  jobs: string[]
  onEdit: () => void
  onMove: (job: string) => void
  onDeactivate: () => void
}) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'main' | 'move'>('main')
  const [newRole, setNewRole] = useState('')
  const [roleError, setRoleError] = useState<string | null>(null)
  const [pos, setPos] = useState<{ top: number; left: number; hidden: boolean } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const kind = kindOf(worker.job)

  const close = () => { setOpen(false); setView('main'); setNewRole(''); setRoleError(null) }

  // Place the menu under the button, flipping up / left when it would leave the window.
  // Runs again on scroll and resize, so the menu stays attached to its row.
  const place = () => {
    if (!btnRef.current) return
    const b = btnRef.current.getBoundingClientRect()
    const m = menuRef.current?.getBoundingClientRect()
    const w = m?.width ?? 240, h = m?.height ?? 200
    let top = b.bottom + 4
    if (top + h > window.innerHeight - 8 && b.top - h - 4 >= 8) top = b.top - h - 4
    const left = Math.max(8, Math.min(b.right - w, window.innerWidth - w - 8))
    // Hide (but keep open) while the row is scrolled out of sight or under a sticky header
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
    const hidden = !hit || !btnRef.current.contains(hit)
    setPos({ top, left, hidden })
  }

  useLayoutEffect(() => {
    if (open) place()
  }, [open, view])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (!menuRef.current?.contains(t) && !btnRef.current?.contains(t)) close()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    let frame = 0
    const follow = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place) }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', follow, true)
    window.addEventListener('resize', follow)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', follow, true)
      window.removeEventListener('resize', follow)
    }
  }, [open])

  // Same kind first, then the rest
  const kindsInOrder = [KINDS.find((k) => k.id === kind)!, ...KINDS.filter((k) => k.id !== kind)]
  const jobsByKind = new Map<Kind, string[]>()
  for (const j of [...jobs].sort(byJobName)) {
    const k = kindOf(j)
    if (!jobsByKind.has(k)) jobsByKind.set(k, [])
    jobsByKind.get(k)!.push(j)
  }

  const move = (job: string) => { close(); if (job !== worker.job) onMove(job) }

  const addRole = () => {
    const r = roleName(kind, newRole, jobs)
    if (r.error) { setRoleError(r.error); return }
    move(r.job!)
  }

  const kindLabel = KINDS.find((k) => k.id === kind)?.label ?? ''

  return (
    <>
      <button
        ref={btnRef}
        onClick={() => (open ? close() : setOpen(true))}
        aria-label={`More actions for ${nameInlineFormat(worker)}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn(
          'w-6 h-6 flex items-center justify-center rounded-md text-stone-400 hover:text-stone-700 hover:bg-stone-100 transition-colors',
          open && 'bg-stone-100 text-stone-700',
        )}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          role="menu"
          style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos?.hidden ? 'hidden' : undefined }}
          className="fixed z-[60] w-60 bg-white border border-stone-200 rounded-lg shadow-xl py-1 text-sm font-sans"
        >
          {view === 'main' ? (
            <>
              <MenuItem onClick={() => { close(); onEdit() }} icon={<path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" />}>
                Edit details…
              </MenuItem>
              <MenuItem onClick={() => setView('move')} icon={<path d="M5 12h14M13 6l6 6-6 6" />} trailing="›">
                Move to group
              </MenuItem>
              <div className="my-1 border-t border-stone-100" />
              <MenuItem onClick={() => { close(); onDeactivate() }} danger icon={<><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" /></>}>
                Deactivate…
              </MenuItem>
            </>
          ) : (
            <>
              <button onClick={() => setView('main')} className="w-full flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-stone-500 hover:text-stone-800">
                ‹ Move {worker.first_name} to…
              </button>
              <div className="border-t border-stone-100" />
              {isNumbered(kind) ? (
                <MenuItem onClick={() => move(nextGroupName(kind, jobs))} icon={<path d="M12 5v14M5 12h14" />}>
                  New {kindLabel} group ({nextGroupName(kind, jobs)})
                </MenuItem>
              ) : (
                <div className="px-3 py-2 space-y-1">
                  <div className="flex gap-1.5">
                    <input
                      value={newRole}
                      onChange={(e) => { setNewRole(e.target.value); setRoleError(null) }}
                      onKeyDown={(e) => { if (e.key === 'Enter') addRole() }}
                      placeholder={`New ${kindLabel.toLowerCase()} role`}
                      className="flex-1 min-w-0 px-2 py-1 text-xs rounded-md border border-stone-200 focus:outline-none focus:ring-2 focus:ring-at-primary/30"
                    />
                    <button onClick={addRole} className="px-2 py-1 text-xs font-medium rounded-md bg-at-primary text-white hover:bg-at-primary-hover">Add</button>
                  </div>
                  {roleError && <p className="text-[11px] text-red-600 leading-tight">{roleError}</p>}
                </div>
              )}
              <div className="max-h-72 overflow-y-auto border-t border-stone-100">
                {kindsInOrder.filter((k) => jobsByKind.has(k.id)).map((k) => (
                  <div key={k.id}>
                    <div className="px-3 pt-2 pb-0.5 text-[11px] font-medium text-stone-400 uppercase tracking-wide">{k.label}</div>
                    {jobsByKind.get(k.id)!.map((j) => (
                      <button
                        key={j}
                        role="menuitem"
                        disabled={j === worker.job}
                        onClick={() => move(j)}
                        className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-stone-50 disabled:opacity-50 disabled:hover:bg-transparent"
                      >
                        <span className={cn('w-2 h-2 rounded-full flex-shrink-0', colorsFor(k.id).dot)} />
                        <span className="truncate text-stone-700">{j}</span>
                        {j === worker.job && <span className="ml-auto text-[11px] text-stone-400">current</span>}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}

function MenuItem({ children, onClick, icon, danger, trailing }: {
  children: React.ReactNode; onClick: () => void; icon: React.ReactNode; danger?: boolean; trailing?: string
}) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className={cn(
        'w-full flex items-center gap-2 px-3 py-1.5 text-left transition-colors',
        danger ? 'text-red-600 hover:bg-red-50' : 'text-stone-700 hover:bg-stone-50',
      )}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0 opacity-70">{icon}</svg>
      <span className="flex-1">{children}</span>
      {trailing && <span className="text-stone-400">{trailing}</span>}
    </button>
  )
}

// ── Edit details dialog ───────────────────────────────────────────────────────
export type EmployeeEdits = Pick<Employee,
  'first_name' | 'middle_name' | 'last_name' | 'daily_salary' | 'nightshift'
  | 'sss_num' | 'philhealth_num' | 'pagibig_num' | 'tin_num' | 'birthday' | 'date_hired'>

const INPUT = 'px-3 py-1.5 text-sm font-sans border border-stone-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-stone-300 bg-white text-stone-700 w-full'
const LABEL = 'block text-xs font-medium text-stone-500 font-sans mb-1'

export function EditWorkerDialog({ worker, onClose, onSave }: {
  worker: Employee | null
  onClose: () => void
  onSave: (worker: Employee, edits: EmployeeEdits) => Promise<string | null>
}) {
  return (
    <Dialog open={!!worker} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent showCloseButton className="sm:max-w-2xl p-6 gap-4 rounded-lg">
        {worker && <EditWorkerBody key={worker.employee_id} worker={worker} onClose={onClose} onSave={onSave} />}
      </DialogContent>
    </Dialog>
  )
}

function EditWorkerBody({ worker, onClose, onSave }: {
  worker: Employee
  onClose: () => void
  onSave: (worker: Employee, edits: EmployeeEdits) => Promise<string | null>
}) {
  const [f, setF] = useState({
    first_name: worker.first_name, middle_name: worker.middle_name ?? '', last_name: worker.last_name,
    daily_salary: String(worker.daily_salary ?? ''), nightshift: worker.nightshift,
    sss_num: worker.sss_num ?? '', philhealth_num: worker.philhealth_num ?? '',
    pagibig_num: worker.pagibig_num ?? '', tin_num: worker.tin_num ?? '',
    birthday: worker.birthday ?? '', date_hired: worker.date_hired ?? '',
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof typeof f, v: string | boolean) => setF((p) => ({ ...p, [k]: v }))

  const submit = async () => {
    if (!f.first_name.trim() || !f.last_name.trim()) { setError('First and last name are required.'); return }
    setSaving(true)
    setError(null)
    const err = await onSave(worker, {
      first_name: f.first_name.trim(), middle_name: f.middle_name.trim() || null, last_name: f.last_name.trim(),
      daily_salary: parseFloat(f.daily_salary) || 0, nightshift: f.nightshift,
      sss_num: f.sss_num.trim() || null, philhealth_num: f.philhealth_num.trim() || null,
      pagibig_num: f.pagibig_num.trim() || null, tin_num: f.tin_num.trim() || null,
      birthday: f.birthday || null, date_hired: f.date_hired || null,
    })
    setSaving(false)
    if (err) setError(err)
    else onClose()
  }

  return (
    <>
      <DialogTitle className="text-[17px] font-medium text-stone-900">Edit {nameInlineFormat(worker)}</DialogTitle>
      <p className="text-xs text-stone-500 -mt-2">{worker.job} · {worker.company}</p>

      <div className="grid grid-cols-3 gap-3">
        <div><label className={LABEL}>First Name *</label><input value={f.first_name} onChange={(e) => set('first_name', e.target.value)} className={INPUT} /></div>
        <div><label className={LABEL}>Middle Name</label><input value={f.middle_name} onChange={(e) => set('middle_name', e.target.value)} className={INPUT} /></div>
        <div><label className={LABEL}>Last Name *</label><input value={f.last_name} onChange={(e) => set('last_name', e.target.value)} className={INPUT} /></div>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <div><label className={LABEL}>Daily Salary</label><input type="number" min={0} step="any" value={f.daily_salary} onChange={(e) => set('daily_salary', e.target.value)} className={INPUT} /></div>
        <div>
          <label className={LABEL}>Shift</label>
          <select value={f.nightshift ? 'night' : 'day'} onChange={(e) => set('nightshift', e.target.value === 'night')} className={INPUT}>
            <option value="day">Day</option>
            <option value="night">Night</option>
          </select>
        </div>
        <div><label className={LABEL}>Date Hired</label><input type="date" value={f.date_hired} onChange={(e) => set('date_hired', e.target.value)} className={INPUT} /></div>
      </div>
      <div className="grid grid-cols-4 gap-3">
        <div><label className={LABEL}>SSS No.</label><input value={f.sss_num} onChange={(e) => set('sss_num', e.target.value)} className={INPUT} /></div>
        <div><label className={LABEL}>PhilHealth No.</label><input value={f.philhealth_num} onChange={(e) => set('philhealth_num', e.target.value)} className={INPUT} /></div>
        <div><label className={LABEL}>Pag-IBIG No.</label><input value={f.pagibig_num} onChange={(e) => set('pagibig_num', e.target.value)} className={INPUT} /></div>
        <div><label className={LABEL}>TIN</label><input value={f.tin_num} onChange={(e) => set('tin_num', e.target.value)} className={INPUT} /></div>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <div><label className={LABEL}>Birthday</label><input type="date" value={f.birthday} onChange={(e) => set('birthday', e.target.value)} className={INPUT} /></div>
      </div>
      <p className="text-xs text-stone-500">
        A new daily salary or shift re-saves this person&apos;s pay for the date you have open. Other days keep the pay they were saved with.
      </p>

      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button onClick={onClose} className="px-4 py-1.5 text-sm font-medium rounded-xl border border-stone-200 text-stone-600 hover:bg-stone-50">Cancel</button>
        <button onClick={submit} disabled={saving} className="px-5 py-1.5 text-sm font-semibold rounded-xl bg-at-primary text-white hover:bg-at-primary-hover disabled:opacity-50">
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </>
  )
}

// ── Deactivate confirmation ───────────────────────────────────────────────────
export function DeactivateWorkerDialog({ worker, onClose, onConfirm }: {
  worker: Employee | null
  onClose: () => void
  onConfirm: (worker: Employee) => Promise<string | null>
}) {
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const confirm = async () => {
    if (!worker) return
    setWorking(true)
    setError(null)
    const err = await onConfirm(worker)
    setWorking(false)
    if (err) setError(err)
    else onClose()
  }
  return (
    <Dialog open={!!worker} onOpenChange={(o) => { if (!o) { setError(null); onClose() } }}>
      <DialogContent className="sm:max-w-sm p-6 gap-4 rounded-lg">
        {worker && (
          <>
            <DialogTitle className="text-[17px] font-medium text-stone-900">Deactivate {nameInlineFormat(worker)}?</DialogTitle>
            <p className="text-sm text-stone-600">
              They won&apos;t appear for new entries on the Daily and Deductions pages. Their past pay stays in the
              weekly summaries, SSS reports and payslips. You can reactivate them from the Employees page.
            </p>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={onClose} className="px-4 py-1.5 text-sm font-medium rounded-xl border border-stone-200 text-stone-600 hover:bg-stone-50">Cancel</button>
              <button onClick={confirm} disabled={working} className="px-5 py-1.5 text-sm font-semibold rounded-xl bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">
                {working ? 'Deactivating…' : 'Deactivate'}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
