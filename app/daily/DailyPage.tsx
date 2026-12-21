'use client'

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { supabase } from '@/lib/supabase'
import { cn } from '@/lib/utils'
import {
  calcDailyPay, calcComboPay, calcPiecewisePay, calcOvertimePay, calcAbsentHolidayPay,
  formatPeso, todayString,
} from '@/lib/payroll'
import { Toaster, toast } from '@/components/ui/toast'
import {
  JOB_COLOR_CONFIG, CANDY_CONFIG, PIECEWISE_PREFIXES, getPiecewiseTypeFromJob,
  getDailyJobColor, nameTableFormat,
  type Employee, type PayrollConfig, type HolidayType, type PiecewiseType,
} from '@/lib/types'
import { useCompany } from '@/lib/company-context'
import { ManageGroupsDialog, type GroupChange } from './ManageGroupsDialog'
import { WorkerRowMenu, EditWorkerDialog, DeactivateWorkerDialog, type EmployeeEdits } from './WorkerRowMenu'

type Attendance = 'present' | 'absent' | null
type DailyRate = '0' | 'Half' | 'Full'
/** holiday: a per-person override of the day's holiday setting (null/undefined = follow the day) */
type WorkerState = {
  attendance: Attendance; extra: number; dailyRate: DailyRate; holiday?: HolidayType | null
  /** Overtime hours (daily workers only) */
  overtime?: number
}

const isGroupJob = (job: string) => getPiecewiseTypeFromJob(job) !== null || job.startsWith('COMBO #')

/** A daily (office/production) worker's pay for the day */
function dailyWorkerPay(worker: Employee, state: WorkerState, day: HolidayType, config: PayrollConfig): number {
  const eh = state.holiday ?? day
  const mult = getDailyMultiplier(state.dailyRate)
  const base = mult > 0
    ? calcDailyPay({ ...worker, daily_salary: worker.daily_salary * mult }, 0, eh, config)
    : state.attendance === 'absent' ? calcAbsentHolidayPay(worker, eh, config, false) : 0
  return base + state.extra + calcOvertimePay(worker, state.overtime ?? 0)
}

/** A candy/combo worker who is absent: only their 100% holiday pay plus any extra */
function absentGroupPay(worker: Employee, state: WorkerState | undefined, day: HolidayType, config: PayrollConfig): number {
  const eh = state?.holiday ?? day
  return (state?.attendance === 'absent' ? calcAbsentHolidayPay(worker, eh, config, true) : 0) + (state?.extra ?? 0)
}
type CompletionStatus = 'none' | 'partial' | 'full'

function getDailyMultiplier(rate: DailyRate): number {
  if (rate === 'Full') return 1
  if (rate === 'Half') return 0.5
  return 0
}
function hoursFromRate(rate: DailyRate): number {
  return rate === 'Full' ? 8 : rate === 'Half' ? 4 : 0
}
function rateFromHours(hours: number): DailyRate {
  return hours >= 8 ? 'Full' : hours >= 4 ? 'Half' : '0'
}

type Props = {
  dailyWorkers: Employee[]
  comboWorkers: Employee[]
  piecewiseWorkers: Employee[]
  config: PayrollConfig
  configError?: string | null
}

type SidebarEntry = { id: string; label: string; workers: Employee[] }
type SidebarMode  = { id: string; label: string; entries: SidebarEntry[] }
type Section = 'office' | 'production' | 'combo' | 'king' | 'jr' | 'sp' | 'coins'
const sectionOf = (mode: SidebarMode): Section => mode.label.toLowerCase() as Section

const HOLIDAY_OPTIONS: { value: HolidayType; label: string }[] = [
  { value: 'Regular Day', label: 'Regular day' },
  { value: '30%', label: '30% holiday' },
  { value: '100%', label: '100% holiday' },
]
// Airtable-style chip colors for the rate select
const RATE_CHIP: Record<DailyRate, string> = {
  '0': 'bg-stone-100 text-stone-500 border-transparent',
  Half: 'bg-at-yellow-100 text-at-yellow-700 border-transparent',
  Full: 'bg-at-green-100 text-at-green-700 border-transparent',
}

// ── Rate dropdown: None / Half / Full / 30% / 100% ───────────────────────────
// 30% and 100% are a full day with that holiday bonus. The header's holiday setting is the
// default for everyone; picking a different option for one person stores it as their override.
type RateChoice = '0' | 'Half' | 'Full' | '30%' | '100%'
const RATE_CHOICES: { value: RateChoice; label: string }[] = [
  { value: '0', label: 'None' },
  { value: 'Half', label: 'Half day' },
  { value: 'Full', label: 'Full day' },
  { value: '30%', label: '30% holiday' },
  { value: '100%', label: '100% holiday' },
]
const PIECE_RATE_CHOICES = RATE_CHOICES.filter((c) => c.value !== '0' && c.value !== 'Half')
const CHOICE_CHIP: Record<RateChoice, string> = {
  '0': RATE_CHIP['0'], Half: RATE_CHIP.Half, Full: RATE_CHIP.Full,
  '30%': 'bg-at-peach-100 text-at-peach-700', '100%': 'bg-at-pink-100 text-at-pink-700',
}

/** What the dropdown shows for a full-day person: their holiday (override or the day's) */
function fullDayChoice(override: HolidayType | null | undefined, day: HolidayType): RateChoice {
  const h = override ?? day
  return h === 'Regular Day' ? 'Full' : h
}
function rateChoice(s: WorkerState, day: HolidayType): RateChoice {
  return s.dailyRate === 'Full' ? fullDayChoice(s.holiday, day) : s.dailyRate
}
/** Holiday override for a full-day choice: null when it matches the day's setting */
function overrideFor(choice: RateChoice, day: HolidayType): HolidayType | null {
  const h: HolidayType = choice === '30%' || choice === '100%' ? choice : 'Regular Day'
  return h === day ? null : h
}

const SECTION_LABELS: Record<PiecewiseType, string> = { KING: 'King', JR: 'JR', SP: 'SP', XL: 'XL', COINS: 'Coins' }

function toScrollId(company: string, scope: string) {
  return `scroll-${company}-${scope}`.replace(/[^a-zA-Z0-9-]/g, '-')
}

function getStatus(workers: Employee[], states: Map<number, WorkerState>): CompletionStatus {
  const inputted = workers.filter((w) => states.get(w.employee_id)?.attendance !== null).length
  if (inputted === 0) return 'none'
  if (inputted === workers.length) return 'full'
  return 'partial'
}

function rollupStatus(statuses: CompletionStatus[]): CompletionStatus {
  if (!statuses.length) return 'none'
  if (statuses.every((s) => s === 'full')) return 'full'
  if (statuses.every((s) => s === 'none')) return 'none'
  return 'partial'
}

// ── Spinner ───────────────────────────────────────────────────────────────────
function Spinner({ className }: { className?: string }) {
  return (
    <svg className={cn('animate-spin', className)} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
      <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
    </svg>
  )
}

// ── Status indicator ──────────────────────────────────────────────────────────
function StatusIndicator({ status }: { status: CompletionStatus }) {
  if (status === 'full') {
    return (
      <span className="w-3.5 h-3.5 rounded-full bg-emerald-500 flex items-center justify-center flex-shrink-0">
        <svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 6l3 3 5-5" />
        </svg>
      </span>
    )
  }
  if (status === 'partial') {
    return (
      <span className="w-3.5 h-3.5 rounded-full border-2 border-amber-400 bg-amber-50 flex items-center justify-center flex-shrink-0">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
      </span>
    )
  }
  return <span className="w-3.5 h-3.5 rounded-full border-2 border-stone-200 flex-shrink-0" />
}

// ── Select — plain native dropdown with a chevron ─────────────────────────────
function SelectField({ value, onChange, options, className }: {
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
  className?: string
}) {
  return (
    <div className="relative" onPointerDown={(e) => e.stopPropagation()}>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          'appearance-none w-full rounded-md border border-stone-200 bg-white py-1 pl-2 pr-6 text-xs text-stone-800',
          'hover:border-stone-300 focus:outline-none focus:ring-2 focus:ring-at-primary/30 focus:border-at-primary cursor-pointer',
          className,
        )}
      >
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <svg className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-stone-400" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
        <path d="M6 9l6 6 6-6" />
      </svg>
    </div>
  )
}

// ── Pill toggle — iOS-style segmented control ─────────────────────────────────
function PillToggle({ options, value, onChange }: {
  options: { value: string; label: string; activeClass: string }[]
  value: string
  onChange: (v: string) => void
}) {
  return (
    <div
      className="flex items-center p-0.5 rounded-full bg-white border border-stone-200 gap-0.5 flex-shrink-0"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {options.map((opt) => (
        <button
          key={opt.value}
          onClick={() => onChange(opt.value)}
          className={cn(
            'px-2.5 py-1 rounded-full text-xs font-medium font-sans transition-all leading-none cursor-pointer whitespace-nowrap',
            value === opt.value ? opt.activeClass : 'text-stone-400 hover:text-stone-600',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

// ── Attendance control — stops propagation so clicks don't start a drag ───────
function AttendanceControl({ value, onChange }: { value: Attendance; onChange: (v: Attendance) => void }) {
  return (
    <div className="flex items-center gap-0.5 flex-shrink-0" onPointerDown={(e) => e.stopPropagation()}>
      <button
        onClick={() => onChange(value === 'absent' ? null : 'absent')}
        className={cn(
          'w-7 h-6 rounded-md text-xs font-medium font-sans transition-colors',
          value === 'absent'
            ? 'bg-at-red-100 text-at-red-700'
            : 'bg-stone-100 text-stone-400 hover:bg-at-red-50 hover:text-at-red-600',
        )}
      >
        A
      </button>
      <button
        onClick={() => onChange(value === 'present' ? null : 'present')}
        className={cn(
          'w-7 h-6 rounded-md text-xs font-medium font-sans transition-colors',
          value === 'present'
            ? 'bg-at-green-100 text-at-green-700'
            : 'bg-stone-100 text-stone-400 hover:bg-at-green-50 hover:text-at-green-600',
        )}
      >
        P
      </button>
    </div>
  )
}

// ── Worker row for combo / piecewise cards ────────────────────────────────────
function CandyWorkerRow({
  worker, attendance, override, holiday, pay, extra, onAttendance, onHoliday, onExtra, onNightshift, menu,
}: {
  worker: Employee
  attendance: Attendance
  override: HolidayType | null
  holiday: HolidayType
  pay: number
  extra: number
  onHoliday: (h: HolidayType | null) => void
  onAttendance: (v: Attendance) => void
  onExtra: (x: number) => void
  onNightshift: (nightshift: boolean) => void
  menu: React.ReactNode
}) {
  const [extraInput, setExtraInput] = useState(extra === 0 ? '' : extra.toString())
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => setExtraInput(extra === 0 ? '' : extra.toString()), [extra])

  const handleExtraInput = (val: string) => {
    setExtraInput(val)
    clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => onExtra(parseFloat(val) || 0), 500)
  }

  const isPresent = attendance === 'present'

  return (
    <div className="flex items-center gap-3 px-4 py-2 border-b border-stone-50 last:border-0 transition-colors bg-white hover:bg-stone-50">
      <AttendanceControl value={attendance} onChange={onAttendance} />
      <span className={cn(
        'flex-1 min-w-0 text-sm font-medium font-sans truncate',
        isPresent ? 'text-stone-800' : 'text-stone-400',
      )}>
        {nameTableFormat(worker)}
      </span>
      <div className="w-[112px] flex-shrink-0 flex justify-center">
        <SelectField
          value={fullDayChoice(override, holiday)}
          onChange={(v) => onHoliday(overrideFor(v as RateChoice, holiday))}
          options={PIECE_RATE_CHOICES}
          className={cn('w-full rounded-full font-medium', attendance === 'present' ? CHOICE_CHIP[fullDayChoice(override, holiday)] : RATE_CHIP['0'])}
        />
      </div>
      <div className="w-[88px] flex-shrink-0 flex justify-center">
        <PillToggle
          options={[
            { value: 'day',   label: 'Day',   activeClass: 'bg-at-yellow-100 text-at-yellow-700' },
            { value: 'night', label: 'Night', activeClass: 'bg-at-blue-100 text-at-blue-700' },
          ]}
          value={worker.nightshift ? 'night' : 'day'}
          onChange={(v) => onNightshift(v === 'night')}
        />
      </div>
      <div className="w-20 flex-shrink-0 flex items-center justify-center gap-0.5" onPointerDown={(e) => e.stopPropagation()}>
        <span className="text-stone-400 text-xs flex-shrink-0">₱</span>
        <input
          type="number" value={extraInput} onChange={(e) => handleExtraInput(e.target.value)}
          min={0}
          className="w-[68px] pr-1 py-1 text-sm font-sans text-right rounded-lg border border-stone-200 bg-white text-stone-700 focus:outline-none focus:ring-2 focus:ring-stone-300"
        />
      </div>
      <div className="w-20 flex-shrink-0 text-right">
        <span className={cn('text-sm font-mono font-semibold', pay > 0 ? 'text-stone-800' : 'text-stone-300')}>
          {formatPeso(pay)}
        </span>
      </div>
      <div className="w-6 flex-shrink-0 flex justify-center">{menu}</div>
    </div>
  )
}

// ── Daily job card (no drag/drop) ─────────────────────────────────────────────
function DailyJobCard({
  job, workers, workerStates, config, holiday, saving, onAttendance, onRate, onExtra, onOvertime, onNightshift, onMarkAll, renderMenu,
}: {
  job: string
  workers: Employee[]
  workerStates: Map<number, WorkerState>
  config: PayrollConfig
  holiday: HolidayType
  saving: Set<number>
  onAttendance: (w: Employee, v: Attendance) => void
  onRate: (w: Employee, choice: RateChoice) => void
  onExtra: (w: Employee, x: number) => void
  onOvertime: (w: Employee, hours: number) => void
  onNightshift: (w: Employee, nightshift: boolean) => void
  onMarkAll: () => void
  renderMenu: (w: Employee) => React.ReactNode
}) {
  const cfg = JOB_COLOR_CONFIG[getDailyJobColor(job)]
  const inputtedCount = workers.filter((w) => workerStates.get(w.employee_id)?.attendance !== null).length

  return (
    <div className={cn('bg-white rounded-lg border overflow-hidden', cfg.border)}>
      <div className={cn('flex items-center justify-between px-4 py-3 border-b', cfg.headerBg, cfg.border)}>
        <div className="flex items-center gap-2">
          <div className={cn('w-2 h-2 rounded-full', cfg.dot)} />
          <span className={cn('text-sm font-medium', cfg.text)}>{job}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={onMarkAll}
            className={cn('text-xs font-medium font-sans px-2 py-0.5 rounded transition-colors', cfg.badge, 'hover:opacity-80 cursor-pointer')}
          >
            All present
          </button>
          <span className={cn('text-xs font-medium px-2 py-0.5 rounded-md font-sans', cfg.badge)}>
            {inputtedCount}/{workers.length}
          </span>
        </div>
      </div>
      <div className="flex items-center gap-3 px-4 py-1.5 bg-stone-50/60 border-b border-stone-50 text-xs font-medium text-stone-500 font-sans">
        <span className="w-[58px] flex-shrink-0" />
        <span className="flex-1 min-w-0">Name</span>
        <span className="w-16 flex-shrink-0 text-right">Daily rate</span>
        <span className="w-[112px] flex-shrink-0 text-center">Rate</span>
        <span className="w-[88px] flex-shrink-0 text-center">Shift</span>
        <span className="w-14 flex-shrink-0 text-center">OT hrs</span>
        <span className="w-20 flex-shrink-0 text-center">Extra</span>
        <span className="w-20 flex-shrink-0 text-right">Pay</span>
        <span className="w-6 flex-shrink-0" />
      </div>
      {workers.map((worker) => {
        const state = workerStates.get(worker.employee_id) ?? { attendance: null, extra: 0, dailyRate: '0' as DailyRate }
        const pay = dailyWorkerPay(worker, state, holiday, config)
        return (
          <DailyWorkerRow
            key={worker.employee_id}
            worker={worker}
            state={state}
            holiday={holiday}
            pay={pay}
            saving={saving.has(worker.employee_id)}
            onAttendance={(v) => onAttendance(worker, v)}
            onRate={(r) => onRate(worker, r)}
            onExtra={(x) => onExtra(worker, x)}
            onOvertime={(h) => onOvertime(worker, h)}
            onNightshift={(n) => onNightshift(worker, n)}
            menu={renderMenu(worker)}
          />
        )
      })}
    </div>
  )
}

function DailyWorkerRow({
  worker, state, holiday, pay, saving, onAttendance, onRate, onExtra, onOvertime, onNightshift, menu,
}: {
  worker: Employee
  state: WorkerState
  holiday: HolidayType
  pay: number
  saving: boolean
  onAttendance: (v: Attendance) => void
  onRate: (choice: RateChoice) => void
  onExtra: (x: number) => void
  onOvertime: (hours: number) => void
  onNightshift: (nightshift: boolean) => void
  menu: React.ReactNode
}) {
  const [extraInput, setExtraInput] = useState(state.extra === 0 ? '' : state.extra.toString())
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => setExtraInput(state.extra === 0 ? '' : state.extra.toString()), [state.extra])

  const handleExtra = (val: string) => {
    setExtraInput(val)
    clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => onExtra(parseFloat(val) || 0), 500)
  }

  const ot = state.overtime ?? 0
  const [otInput, setOtInput] = useState(ot === 0 ? '' : ot.toString())
  const otDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => setOtInput(ot === 0 ? '' : ot.toString()), [ot])

  const handleOvertime = (val: string) => {
    setOtInput(val)
    clearTimeout(otDebounceRef.current)
    otDebounceRef.current = setTimeout(() => onOvertime(Math.max(0, parseFloat(val) || 0)), 500)
  }

  const isPresent = state.attendance === 'present'

  return (
    <div className={cn(
      'flex items-center gap-3 px-4 py-2 border-b border-stone-50 last:border-0 transition-colors',
      'bg-white hover:bg-stone-50',
    )}>
      {/* A / P attendance buttons */}
      <AttendanceControl value={state.attendance} onChange={onAttendance} />
      {/* Name */}
      <span className={cn('flex-1 min-w-0 text-sm font-medium font-sans truncate',
        isPresent ? 'text-stone-800' : state.attendance === 'absent' ? 'text-stone-400' : 'text-stone-400',
      )}>
        {nameTableFormat(worker)}
      </span>
      {/* Daily rate (salary) */}
      <span className="w-16 flex-shrink-0 text-right text-xs font-mono text-stone-500 tabular-nums" title="Daily rate">
        {worker.daily_salary.toLocaleString('en-US', { maximumFractionDigits: 2 })}
      </span>
      {/* Rate dropdown */}
      <div className="w-[112px] flex-shrink-0 flex justify-center">
        <SelectField
          value={rateChoice(state, holiday)}
          onChange={(v) => onRate(v as RateChoice)}
          options={RATE_CHOICES}
          className={cn('w-full rounded-full font-medium', CHOICE_CHIP[rateChoice(state, holiday)])}
        />
      </div>
      {/* Nightshift pill toggle */}
      <div className="w-[88px] flex-shrink-0 flex justify-center">
        <PillToggle
          options={[
            { value: 'day',   label: 'Day',   activeClass: 'bg-at-yellow-100 text-at-yellow-700' },
            { value: 'night', label: 'Night', activeClass: 'bg-at-blue-100 text-at-blue-700' },
          ]}
          value={worker.nightshift ? 'night' : 'day'}
          onChange={(v) => onNightshift(v === 'night')}
        />
      </div>
      {/* Overtime hours: (daily rate ÷ 8) × hours */}
      <div className="w-14 flex-shrink-0 flex justify-center">
        <input
          type="number" value={otInput} onChange={(e) => handleOvertime(e.target.value)}
          min={0} step="0.5" aria-label="Overtime hours"
          title={ot > 0 ? `Overtime pay ${formatPeso(calcOvertimePay(worker, ot))}` : 'Overtime hours'}
          className="w-12 px-1 py-1 text-sm font-sans text-right rounded-lg border border-stone-200 bg-white text-stone-700 focus:outline-none focus:ring-2 focus:ring-stone-300"
        />
      </div>
      {/* Extra */}
      <div className="w-20 flex-shrink-0 flex items-center justify-center gap-0.5">
        <span className="text-stone-400 text-xs flex-shrink-0">₱</span>
        <input
          type="number" value={extraInput} onChange={(e) => handleExtra(e.target.value)}
          min={0}
          className="w-[68px] pr-1 py-1 text-sm font-sans text-right rounded-lg border border-stone-200 bg-white text-stone-700 focus:outline-none focus:ring-2 focus:ring-stone-300"
        />
      </div>
      {/* Pay */}
      <div className="w-20 flex-shrink-0 text-right">
        {saving
          ? <span className="text-stone-300 text-xs font-mono">saving…</span>
          : <span className={cn('text-sm font-mono font-semibold', pay > 0 ? 'text-stone-800' : 'text-stone-300')}>{formatPeso(pay)}</span>
        }
      </div>
      <div className="w-6 flex-shrink-0 flex justify-center">{menu}</div>
    </div>
  )
}

// ── Combo group card ──────────────────────────────────────────────────────────
function ComboCard({
  jobCode, workers, boxes, workerStates, config, holiday, saving,
  onBoxes, onAttendance, onHoliday, onMarkAll, onExtra, onNightshift, renderMenu,
}: {
  jobCode: string; workers: Employee[]; boxes: number
  workerStates: Map<number, WorkerState>; config: PayrollConfig
  holiday: HolidayType; saving: boolean
  onBoxes: (v: number) => void
  onAttendance: (id: number, v: Attendance) => void
  onHoliday: (id: number, h: HolidayType | null) => void
  onMarkAll: () => void
  onExtra: (id: number, x: number) => void
  onNightshift: (worker: Employee, nightshift: boolean) => void
  renderMenu: (w: Employee) => React.ReactNode
}) {
  const cfg = CANDY_CONFIG.COMBO

  const [boxInput, setBoxInput] = useState(boxes === 0 ? '' : boxes.toString())
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => setBoxInput(boxes === 0 ? '' : boxes.toString()), [boxes])

  const handleBoxInput = (val: string) => {
    setBoxInput(val)
    clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => onBoxes(parseFloat(val) || 0), 500)
  }

  const presentCount = workers.filter((w) => workerStates.get(w.employee_id)?.attendance === 'present').length
  const inputtedCount = workers.filter((w) => workerStates.get(w.employee_id)?.attendance !== null).length

  return (
    <div className={cn('h-full rounded-lg border overflow-hidden bg-white flex flex-col', cfg.border)}>
      <div className={cn('flex items-center justify-between pl-3 pr-1.5 py-2.5 border-b', cfg.headerBg, cfg.border)}>
        <span className={cn('text-sm font-medium', cfg.text)}>{jobCode}</span>
        <div className="flex items-center gap-1">
          {saving && <span className={cfg.text}><Spinner /></span>}
          <button onClick={onMarkAll} onPointerDown={(e) => e.stopPropagation()} className={cn('text-xs font-medium font-sans px-1.5 py-0.5 rounded hover:opacity-80 cursor-pointer transition-colors', cfg.badge)}>
            All
          </button>
          <span className={cn('text-xs font-medium px-1.5 py-0.5 rounded-md font-sans', cfg.badge)}>{inputtedCount}/{workers.length}</span>
        </div>
      </div>
      <div className="flex items-center gap-3 px-4 py-2.5 border-b border-stone-100">
        <label className="w-[58px] text-xs font-medium flex-shrink-0 text-stone-500">Boxes</label>
        <input
          type="number" value={boxInput} onChange={(e) => handleBoxInput(e.target.value)} min={0}
          onPointerDown={(e) => e.stopPropagation()}
          className="flex-1 min-w-0 px-2.5 py-1.5 text-sm font-mono border rounded-md focus:outline-none focus:ring-2 focus:ring-at-primary/30 focus:border-at-primary bg-white border-stone-200 text-stone-700"
        />
      </div>
      <div className="flex items-center gap-3 px-4 py-1.5 bg-stone-50/60 border-b border-stone-50 text-xs font-medium text-stone-500 font-sans">
        <span className="w-[58px] flex-shrink-0" />
        <span className="flex-1 min-w-0">Name</span>
        <span className="w-[112px] flex-shrink-0 text-center">Rate</span>
        <span className="w-[88px] flex-shrink-0 text-center">Shift</span>
        <span className="w-20 flex-shrink-0 text-center">Extra</span>
        <span className="w-20 flex-shrink-0 text-right">Pay</span>
        <span className="w-6 flex-shrink-0" />
      </div>
      <div className="flex flex-col flex-1">
        {workers.length === 0 ? (
          <div className="flex-1 flex items-center justify-center py-10 text-xs font-sans text-stone-300">
            No one in this group yet
          </div>
        ) : (
          workers.map((worker) => {
            const state = workerStates.get(worker.employee_id)
            const attendance = state?.attendance ?? null
            const extra = state?.extra ?? 0
            const pay = attendance === 'present'
              ? calcComboPay(worker, boxes, presentCount, state?.holiday ?? holiday, config) + extra
              : absentGroupPay(worker, state, holiday, config)
            return (
              <CandyWorkerRow
                key={worker.employee_id}
                worker={worker}
                attendance={attendance}
                override={state?.holiday ?? null}
                holiday={holiday}
                pay={pay}
                extra={extra}
                onAttendance={(v) => onAttendance(worker.employee_id, v)}
                onHoliday={(h) => onHoliday(worker.employee_id, h)}
                onExtra={(x) => onExtra(worker.employee_id, x)}
                onNightshift={(nightshift) => onNightshift(worker, nightshift)}
                menu={renderMenu(worker)}
              />
            )
          })
        )}
      </div>
    </div>
  )
}

// ── Piecewise group card ──────────────────────────────────────────────────────
function PiecewiseCard({
  jobCode, type, workers, candy, workerStates, config, holiday, saving,
  onCandy, onAttendance, onHoliday, onMarkAll, onExtra, onNightshift, renderMenu,
}: {
  jobCode: string; type: PiecewiseType; workers: Employee[]; candy: number
  workerStates: Map<number, WorkerState>; config: PayrollConfig
  holiday: HolidayType; saving: boolean
  onCandy: (v: number) => void
  onAttendance: (id: number, v: Attendance) => void
  onHoliday: (id: number, h: HolidayType | null) => void
  onMarkAll: () => void
  onExtra: (id: number, x: number) => void
  onNightshift: (worker: Employee, nightshift: boolean) => void
  renderMenu: (w: Employee) => React.ReactNode
}) {
  const cfg = CANDY_CONFIG[type]

  const [candyInput, setCandyInput] = useState(candy === 0 ? '' : candy.toString())
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => setCandyInput(candy === 0 ? '' : candy.toString()), [candy])

  const handleCandyInput = (val: string) => {
    setCandyInput(val)
    clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => onCandy(parseFloat(val) || 0), 500)
  }

  const presentCount = workers.filter((w) => workerStates.get(w.employee_id)?.attendance === 'present').length
  const inputtedCount = workers.filter((w) => workerStates.get(w.employee_id)?.attendance !== null).length

  function calcBasePay(worker: Employee, h: HolidayType) {
    return calcPiecewisePay(type, worker, candy, presentCount, h, config)
  }

  return (
    <div className={cn('h-full rounded-lg border overflow-hidden bg-white flex flex-col', cfg.border)}>
      <div className={cn('flex items-center justify-between pl-3 pr-1.5 py-2.5 border-b', cfg.headerBg, cfg.border)}>
        <span className={cn('text-sm font-medium', cfg.text)}>{jobCode}</span>
        <div className="flex items-center gap-1">
          {saving && <span className={cfg.text}><Spinner /></span>}
          <button onClick={onMarkAll} onPointerDown={(e) => e.stopPropagation()} className={cn('text-xs font-medium font-sans px-1.5 py-0.5 rounded hover:opacity-80 cursor-pointer transition-colors', cfg.badge)}>
            All
          </button>
          <span className={cn('text-xs font-medium px-1.5 py-0.5 rounded-md font-sans', cfg.badge)}>{inputtedCount}/{workers.length}</span>
        </div>
      </div>
      <div className="flex items-center gap-3 px-4 py-2.5 border-b border-stone-100">
        <label className="w-[58px] text-xs font-medium flex-shrink-0 text-stone-500">Candy</label>
        <input
          type="number" value={candyInput} onChange={(e) => handleCandyInput(e.target.value)} min={0}
          onPointerDown={(e) => e.stopPropagation()}
          className="flex-1 min-w-0 px-2.5 py-1.5 text-sm font-mono border rounded-md focus:outline-none focus:ring-2 focus:ring-at-primary/30 focus:border-at-primary bg-white border-stone-200 text-stone-700"
        />
      </div>
      <div className="flex items-center gap-3 px-4 py-1.5 bg-stone-50/60 border-b border-stone-50 text-xs font-medium text-stone-500 font-sans">
        <span className="w-[58px] flex-shrink-0" />
        <span className="flex-1 min-w-0">Name</span>
        <span className="w-[112px] flex-shrink-0 text-center">Rate</span>
        <span className="w-[88px] flex-shrink-0 text-center">Shift</span>
        <span className="w-20 flex-shrink-0 text-center">Extra</span>
        <span className="w-20 flex-shrink-0 text-right">Pay</span>
        <span className="w-6 flex-shrink-0" />
      </div>
      <div className="flex flex-col flex-1">
        {workers.length === 0 ? (
          <div className="flex-1 flex items-center justify-center py-10 text-xs font-sans text-stone-300">
            No one in this group yet
          </div>
        ) : (
          workers.map((worker) => {
            const state = workerStates.get(worker.employee_id)
            const attendance = state?.attendance ?? null
            const extra = state?.extra ?? 0
            const pay = attendance === 'present'
              ? calcBasePay(worker, state?.holiday ?? holiday) + extra
              : absentGroupPay(worker, state, holiday, config)
            return (
              <CandyWorkerRow
                key={worker.employee_id}
                worker={worker}
                attendance={attendance}
                override={state?.holiday ?? null}
                holiday={holiday}
                pay={pay}
                extra={extra}
                onAttendance={(v) => onAttendance(worker.employee_id, v)}
                onHoliday={(h) => onHoliday(worker.employee_id, h)}
                onExtra={(x) => onExtra(worker.employee_id, x)}
                onNightshift={(nightshift) => onNightshift(worker, nightshift)}
                menu={renderMenu(worker)}
              />
            )
          })
        )}
      </div>
    </div>
  )
}

// ── Skeleton ──────────────────────────────────────────────────────────────────
function Skeleton() {
  return (
    <div className="animate-pulse space-y-3">
      <div className="h-10 bg-stone-100 rounded-lg" />
      {[1, 2, 3].map((r) => (
        <div key={r} className="flex items-center gap-3 px-4 py-3">
          <div className="h-4 bg-stone-100 rounded flex-1" />
          <div className="h-7 w-24 bg-stone-100 rounded-lg" />
          <div className="h-4 w-20 bg-stone-100 rounded" />
          <div className="h-6 w-16 bg-stone-100 rounded-md" />
        </div>
      ))}
    </div>
  )
}

// ── Sidebar ───────────────────────────────────────────────────────────────────
function Sidebar({
  modes, activeId, workerStates, onSelectEntry,
}: {
  modes: SidebarMode[]
  activeId: string | null
  workerStates: Map<number, WorkerState>
  onSelectEntry: (id: string) => void
}) {
  return (
    <aside className="fixed top-12 left-0 bottom-0 w-52 bg-white border-r border-stone-200 overflow-y-auto z-40 flex flex-col">
      <div className="py-3 flex-1 overflow-y-auto">
        {modes.map((modeItem) => (
          <div key={modeItem.id} className="mb-3">
            <div className="px-4 py-1 mb-0.5">
              <span className="text-xs font-medium text-stone-500">
                {modeItem.label}
              </span>
            </div>
            {modeItem.entries.map((entry) => {
              const status = getStatus(entry.workers, workerStates)
              const isActive = activeId === entry.id
              return (
                <button
                  key={entry.id}
                  onClick={() => onSelectEntry(entry.id)}
                  className={cn(
                    'w-full flex items-center gap-2.5 px-4 py-1.5 text-left transition-colors',
                    isActive ? 'bg-stone-100' : 'hover:bg-stone-50',
                  )}
                >
                  <StatusIndicator status={status} />
                  <span className={cn('text-xs font-mono truncate', isActive ? 'font-semibold text-stone-800' : 'text-stone-500')}>
                    {entry.label}
                  </span>
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </aside>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────
export function DailyPage({
  dailyWorkers: initialDailyWorkers,
  comboWorkers: initialComboWorkers,
  piecewiseWorkers: initialPiecewiseWorkers,
  config,
  configError,
}: Props) {
  const [date, setDate] = useState(todayString())
  const [holiday, setHoliday] = useState<HolidayType>('Regular Day')
  const [workerStates, setWorkerStates] = useState<Map<number, WorkerState>>(new Map())
  const [boxesMap, setBoxesMap] = useState<Map<string, number>>(new Map())
  const [candyMap, setCandyMap] = useState<Map<string, number>>(new Map())
  const [savingWorkers, setSavingWorkers] = useState<Set<number>>(new Set())
  const [savingGroups, setSavingGroups] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [section, setSection] = useState<Section>('office')
  const [manageOpen, setManageOpen] = useState(false)

  // Mutable worker list — group and shift changes update this
  const [allWorkers, setAllWorkers] = useState<Employee[]>(() => [
    ...initialDailyWorkers, ...initialComboWorkers, ...initialPiecewiseWorkers,
  ])

  // Ref so fetchRecords can read current workers without being a dependency
  const allWorkersRef = useRef(allWorkers)
  useEffect(() => { allWorkersRef.current = allWorkers }, [allWorkers])

  // Employees with a saved record on the selected date (set by fetchRecords)
  const [recordIds, setRecordIds] = useState<Set<number>>(new Set())
  // Inactive employees only show on dates where they already have a record
  const shownWorkers = useMemo(
    () => allWorkers.filter((e) => e.is_active || recordIds.has(e.employee_id)),
    [allWorkers, recordIds],
  )

  // Derive categories from mutable list
  const dailyWorkers = useMemo(() =>
    shownWorkers.filter((e) => !getPiecewiseTypeFromJob(e.job) && !e.job.startsWith('COMBO #')),
    [shownWorkers],
  )
  const comboWorkers = useMemo(() =>
    shownWorkers.filter((e) => e.job.startsWith('COMBO #')),
    [shownWorkers],
  )
  const piecewiseWorkers = useMemo(() =>
    shownWorkers.filter((e) => getPiecewiseTypeFromJob(e.job) !== null),
    [shownWorkers],
  )

  const { selectedCompany } = useCompany()

  // ── Manage groups: apply saved changes locally (already written to the database) ──
  const handleGroupsSaved = (changes: GroupChange[]) => {
    const byId = new Map(changes.map((c) => [c.employee_id, c]))
    setAllWorkers((prev) => prev.map((w) => {
      const c = byId.get(w.employee_id)
      return c ? { ...w, job: c.job, nightshift: c.nightshift } : w
    }))
  }

  // ── Row ⋯ menu: edit details, move to a group, deactivate ─────────────────────
  const [editingWorker, setEditingWorker] = useState<Employee | null>(null)
  const [deactivatingWorker, setDeactivatingWorker] = useState<Employee | null>(null)

  const companyJobs = useMemo(
    () => [...new Set(allWorkers.filter((w) => w.company === selectedCompany && w.is_active).map((w) => w.job))],
    [allWorkers, selectedCompany],
  )

  const handleMoveWorker = async (worker: Employee, job: string) => {
    // Candy and combo groups share a shift: join the group's shift if it already has people
    const member = allWorkersRef.current.find((w) =>
      w.job === job && w.company === worker.company && w.is_active && w.employee_id !== worker.employee_id)
    const nightshift = isGroupJob(job) && member ? member.nightshift : worker.nightshift
    const { error } = await supabase.from('employees').update({ job, nightshift }).eq('employee_id', worker.employee_id)
    if (error) { toast(`Couldn't move ${worker.first_name}: ${error.message}`, 'error'); return }
    setAllWorkers((prev) => prev.map((w) => w.employee_id === worker.employee_id ? { ...w, job, nightshift } : w))
    toast(`Moved ${worker.first_name} ${worker.last_name} to ${job}`)
  }

  const handleEditWorker = async (worker: Employee, edits: EmployeeEdits): Promise<string | null> => {
    const { error } = await supabase.from('employees').update(edits).eq('employee_id', worker.employee_id)
    if (error) return `Couldn't save: ${error.message}`
    const updated = { ...worker, ...edits }
    setAllWorkers((prev) => prev.map((w) => w.employee_id === worker.employee_id ? updated : w))
    // A daily worker's pay depends on salary and shift: re-save the open date's record
    const state = workerStates.get(worker.employee_id)
    if (!isGroupJob(worker.job) && state && state.attendance !== null
      && (edits.daily_salary !== worker.daily_salary || edits.nightshift !== worker.nightshift)) {
      await upsertDailyWorker(updated, state, holiday)
    }
    toast(`Saved ${updated.first_name} ${updated.last_name}`)
    return null
  }

  const handleDeactivateWorker = async (worker: Employee): Promise<string | null> => {
    const { error } = await supabase.from('employees').update({ is_active: false }).eq('employee_id', worker.employee_id)
    if (error) return `Couldn't deactivate: ${error.message}`
    setAllWorkers((prev) => prev.map((w) => w.employee_id === worker.employee_id ? { ...w, is_active: false } : w))
    toast(`Deactivated ${worker.first_name} ${worker.last_name}`)
    return null
  }

  const renderMenu = (worker: Employee) => (
    <WorkerRowMenu
      worker={worker}
      jobs={companyJobs}
      onEdit={() => setEditingWorker(worker)}
      onMove={(job) => handleMoveWorker(worker, job)}
      onDeactivate={() => setDeactivatingWorker(worker)}
    />
  )

  // ── Flip shifts (piecewise + combo for selected company) ─────────────────────
  const handleFlipShifts = async () => {
    const targets = allWorkersRef.current.filter((w) =>
      w.company === selectedCompany && w.is_active &&
      (getPiecewiseTypeFromJob(w.job) !== null || w.job.startsWith('COMBO #')),
    )
    const toNightIds = targets.filter((w) => !w.nightshift).map((w) => w.employee_id)
    const toDayIds = targets.filter((w) => w.nightshift).map((w) => w.employee_id)
    const allTargetIds = targets.map((w) => w.employee_id)

    setAllWorkers((prev) =>
      prev.map((w) => allTargetIds.includes(w.employee_id) ? { ...w, nightshift: !w.nightshift } : w),
    )
    if (toNightIds.length) await supabase.from('employees').update({ nightshift: true }).in('employee_id', toNightIds)
    if (toDayIds.length) await supabase.from('employees').update({ nightshift: false }).in('employee_id', toDayIds)
  }

  // ── Groupings for selected company ───────────────────────────────────────────
  const officeGroups = useMemo(() => {
    const map = new Map<string, Employee[]>()
    for (const e of dailyWorkers) {
      if (e.company !== selectedCompany) continue
      if (getDailyJobColor(e.job) !== 'OFFICE') continue
      if (!map.has(e.job)) map.set(e.job, [])
      map.get(e.job)!.push(e)
    }
    return map
  }, [dailyWorkers, selectedCompany])

  const productionGroups = useMemo(() => {
    const map = new Map<string, Employee[]>()
    for (const e of dailyWorkers) {
      if (e.company !== selectedCompany) continue
      if (getDailyJobColor(e.job) !== 'PRODUCTION') continue
      if (!map.has(e.job)) map.set(e.job, [])
      map.get(e.job)!.push(e)
    }
    return map
  }, [dailyWorkers, selectedCompany])

  const comboGroups = useMemo(() => {
    const map = new Map<string, Employee[]>()
    for (const e of comboWorkers) {
      if (e.company !== selectedCompany) continue
      if (!map.has(e.job)) map.set(e.job, [])
      map.get(e.job)!.push(e)
    }
    return map
  }, [comboWorkers, selectedCompany])

  const piecewiseGroups = useMemo(() => {
    const byType = new Map<PiecewiseType, Map<string, Employee[]>>()
    for (const e of piecewiseWorkers) {
      if (e.company !== selectedCompany) continue
      const type = getPiecewiseTypeFromJob(e.job)
      if (!type) continue
      if (!byType.has(type)) byType.set(type, new Map())
      const byJob = byType.get(type)!
      if (!byJob.has(e.job)) byJob.set(e.job, [])
      byJob.get(e.job)!.push(e)
    }
    return byType
  }, [piecewiseWorkers, selectedCompany])

  // ── Sidebar data (selected company only) ─────────────────────────────────────
  const sidebarData = useMemo<SidebarMode[]>(() => {
    const modes: SidebarMode[] = []

    const officeByJob = new Map<string, Employee[]>()
    const productionByJob = new Map<string, Employee[]>()
    for (const e of dailyWorkers) {
      if (e.company !== selectedCompany) continue
      const bucket = getDailyJobColor(e.job) === 'OFFICE' ? officeByJob : productionByJob
      if (!bucket.has(e.job)) bucket.set(e.job, [])
      bucket.get(e.job)!.push(e)
    }
    if (officeByJob.size > 0) {
      modes.push({
        id: toScrollId(selectedCompany, 'section-office'),
        label: 'Office',
        entries: Array.from(officeByJob.entries()).map(([job, workers]) => ({ id: toScrollId(selectedCompany, job), label: job, workers })),
      })
    }
    if (productionByJob.size > 0) {
      modes.push({
        id: toScrollId(selectedCompany, 'section-production'),
        label: 'Production',
        entries: Array.from(productionByJob.entries()).map(([job, workers]) => ({ id: toScrollId(selectedCompany, job), label: job, workers })),
      })
    }

    // Combo and each piece-rate type get their own tab
    const comboByJob = new Map<string, Employee[]>()
    for (const e of comboWorkers) {
      if (e.company !== selectedCompany) continue
      if (!comboByJob.has(e.job)) comboByJob.set(e.job, [])
      comboByJob.get(e.job)!.push(e)
    }
    if (comboByJob.size > 0) {
      modes.push({
        id: toScrollId(selectedCompany, 'section-combo'),
        label: 'Combo',
        entries: [...comboByJob.entries()].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
          .map(([job, workers]) => ({ id: toScrollId(selectedCompany, job), label: job, workers })),
      })
    }
    for (const type of PIECEWISE_PREFIXES) {
      const byJob = new Map<string, Employee[]>()
      for (const e of piecewiseWorkers) {
        if (e.company !== selectedCompany || !e.job.startsWith(type + ' #')) continue
        if (!byJob.has(e.job)) byJob.set(e.job, [])
        byJob.get(e.job)!.push(e)
      }
      if (byJob.size === 0) continue
      modes.push({
        id: toScrollId(selectedCompany, `section-${type}`),
        label: SECTION_LABELS[type],
        entries: [...byJob.entries()].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
          .map(([job, workers]) => ({ id: toScrollId(selectedCompany, job), label: job, workers })),
      })
    }

    return modes
  }, [selectedCompany, dailyWorkers, comboWorkers, piecewiseWorkers])

  // ── IntersectionObserver ─────────────────────────────────────────────────────
  useEffect(() => {
    if (loading) return
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting)
        if (visible.length > 0) setActiveId(visible[0].target.id)
      },
      { rootMargin: '-10% 0px -80% 0px', threshold: 0 },
    )
    sidebarData.forEach((m) =>
      m.entries.forEach((e) => {
        const el = document.getElementById(e.id)
        if (el) observer.observe(el)
      }),
    )
    return () => observer.disconnect()
  }, [sidebarData, loading, section])

  // ── Fetch records — uses ref so changing allWorkers doesn't re-trigger ────────
  const fetchRecords = useCallback(async (d: string) => {
    setLoading(true)
    const workers = allWorkersRef.current
    const ids = workers.map((e) => e.employee_id)
    if (!ids.length) { setLoading(false); return }

    const { data } = await supabase
      .from('daily_records')
      .select('*')
      .eq('date', d)
      .in('employee_id', ids)

    const next = new Map<number, WorkerState>()
    workers.forEach((e) => next.set(e.employee_id, { attendance: null, extra: 0, dailyRate: '0' }))
    const candySums = new Map<string, number>()
    // The day's holiday is the one most records share; anyone different has a personal override
    let dayHoliday: HolidayType | null = null
    if (data && data.length) {
      const counts = new Map<HolidayType, number>()
      data.forEach((r: { holiday: HolidayType }) => { if (r.holiday) counts.set(r.holiday, (counts.get(r.holiday) ?? 0) + 1) })
      dayHoliday = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
      if (dayHoliday) setHoliday(dayHoliday)
    }
    if (data) {
      type Row = {
        employee_id: number; daily_pay: number; holiday: HolidayType; pieces: number; job: string; hours: number
        overtime_hours: number | null; attendance: 'present' | 'absent' | null
      }
      data.forEach((r: Row) => {
        const override = r.holiday && r.holiday !== dayHoliday ? r.holiday : null
        // Older rows have no attendance: then paid means present
        const attendance: Attendance = r.attendance ?? (r.daily_pay > 0 ? 'present' : 'absent')
        const overtime = Number(r.overtime_hours) || 0
        const emp = workers.find((e) => e.employee_id === r.employee_id)
        if (r.job && isGroupJob(r.job)) {
          // Group workers: extra is not reconstructed on load (combo/piecewise pay can't be reversed),
          // except for absent workers, whose pay is only holiday pay + extra
          const absentExtra = attendance === 'absent' && emp
            ? Math.max(0, r.daily_pay - calcAbsentHolidayPay(emp, r.holiday, config, true)) : 0
          next.set(r.employee_id, {
            attendance, extra: Math.round(absentExtra * 100) / 100,
            dailyRate: attendance === 'present' ? 'Full' : '0', holiday: override,
          })
          // Reconstruct candy per group: pieces = Math.round(candy / presentCount) per worker,
          // so summing all present workers' pieces gives back ≈ total candy
          if (attendance === 'present' && r.pieces > 0 && getPiecewiseTypeFromJob(r.job)) {
            candySums.set(r.job, (candySums.get(r.job) ?? 0) + r.pieces)
          }
        } else {
          const dailyRate = r.daily_pay > 0 || r.attendance ? rateFromHours(r.hours ?? 8) : '0'
          const state: WorkerState = { attendance, extra: 0, dailyRate, holiday: override, overtime }
          const base = emp ? dailyWorkerPay(emp, { ...state, holiday: r.holiday }, r.holiday, config) : 0
          const extra = Math.max(0, r.daily_pay - base)
          next.set(r.employee_id, { ...state, extra: Math.round(extra * 100) / 100 })
        }
      })
    }
    setRecordIds(new Set((data ?? []).map((r: { employee_id: number }) => r.employee_id)))
    setWorkerStates(next)
    setCandyMap(candySums)
    setLoading(false)
  }, [config]) // intentionally omits allWorkers — reads via ref to avoid re-fetch on drag

  useEffect(() => { fetchRecords(date) }, [date, fetchRecords])

  // ── Upsert helpers ───────────────────────────────────────────────────────────
  const upsertDailyWorker = useCallback(async (worker: Employee, state: WorkerState, h: HolidayType) => {
    setSavingWorkers((p) => new Set(p).add(worker.employee_id))
    // Only delete if nothing has been set at all
    if (state.attendance === null && state.dailyRate === '0' && state.extra === 0 && !state.overtime) {
      await supabase.from('daily_records').delete().match({ employee_id: worker.employee_id, date })
    } else {
      const eh = state.holiday ?? h
      const pay = dailyWorkerPay(worker, state, h, config)
      await supabase.from('daily_records').upsert({
        employee_id: worker.employee_id, date, job: worker.job,
        hours: hoursFromRate(state.dailyRate), pieces: 0,
        daily_pay: pay, nightshift: worker.nightshift, holiday: eh,
        overtime_hours: state.overtime ?? 0, attendance: state.attendance ?? 'absent',
      }, { onConflict: 'employee_id,date' })
    }
    setSavingWorkers((p) => { const s = new Set(p); s.delete(worker.employee_id); return s })
  }, [config, date])

  const upsertComboGroup = useCallback(async (
    jobCode: string, workers: Employee[], boxes: number, states: Map<number, WorkerState>, h: HolidayType,
  ) => {
    setSavingGroups((p) => new Set(p).add(jobCode))
    const presentCount = workers.filter((w) => states.get(w.employee_id)?.attendance === 'present').length
    const toUpsert = workers.filter((w) => (states.get(w.employee_id)?.attendance ?? null) !== null)
    const toDelete = workers.filter((w) => (states.get(w.employee_id)?.attendance ?? null) === null)

    if (toUpsert.length > 0) {
      await supabase.from('daily_records').upsert(
        toUpsert.map((w) => ({
          employee_id: w.employee_id, date, job: w.job, hours: 8, pieces: 0,
          daily_pay: states.get(w.employee_id)?.attendance === 'present'
            ? calcComboPay(w, boxes, presentCount, states.get(w.employee_id)?.holiday ?? h, config) + (states.get(w.employee_id)?.extra ?? 0)
            : absentGroupPay(w, states.get(w.employee_id), h, config),
          nightshift: w.nightshift, holiday: states.get(w.employee_id)?.holiday ?? h,
          attendance: states.get(w.employee_id)?.attendance ?? 'absent',
        })),
        { onConflict: 'employee_id,date' },
      )
    }
    if (toDelete.length > 0) {
      await supabase.from('daily_records').delete().eq('date', date).in('employee_id', toDelete.map((w) => w.employee_id))
    }
    setSavingGroups((p) => { const s = new Set(p); s.delete(jobCode); return s })
  }, [config, date])

  const upsertPiecewiseGroup = useCallback(async (
    jobCode: string, type: PiecewiseType, workers: Employee[], candy: number,
    states: Map<number, WorkerState>, h: HolidayType,
  ) => {
    setSavingGroups((p) => new Set(p).add(jobCode))
    const presentCount = workers.filter((w) => states.get(w.employee_id)?.attendance === 'present').length
    const toUpsert = workers.filter((w) => (states.get(w.employee_id)?.attendance ?? null) !== null)
    const toDelete = workers.filter((w) => (states.get(w.employee_id)?.attendance ?? null) === null)

    if (toUpsert.length > 0) {
      await supabase.from('daily_records').upsert(
        toUpsert.map((w) => {
          const isPresent = states.get(w.employee_id)?.attendance === 'present'
          const eh = states.get(w.employee_id)?.holiday ?? h
          const pay = isPresent
            ? calcPiecewisePay(type, w, candy, presentCount, eh, config) + (states.get(w.employee_id)?.extra ?? 0)
            : absentGroupPay(w, states.get(w.employee_id), h, config)
          return {
            employee_id: w.employee_id, date, job: w.job, hours: 8,
            pieces: isPresent ? Math.round(candy / Math.max(presentCount, 1)) : 0,
            daily_pay: pay, nightshift: w.nightshift, holiday: eh,
            attendance: isPresent ? 'present' : 'absent',
          }
        }),
        { onConflict: 'employee_id,date' },
      )
    }
    if (toDelete.length > 0) {
      await supabase.from('daily_records').delete().eq('date', date).in('employee_id', toDelete.map((w) => w.employee_id))
    }
    setSavingGroups((p) => { const s = new Set(p); s.delete(jobCode); return s })
  }, [config, date])

  // ── Event handlers ───────────────────────────────────────────────────────────
  const handleDailyAttendance = (worker: Employee, v: Attendance) => {
    const cur = workerStates.get(worker.employee_id) ?? { attendance: null, extra: 0, dailyRate: '0' as DailyRate }
    const next = { ...cur, attendance: v, dailyRate: (v === 'present' ? 'Full' : '0') as DailyRate }
    setWorkerStates((m) => new Map(m).set(worker.employee_id, next))
    upsertDailyWorker(worker, next, holiday)
  }

  const handleDailyRate = (worker: Employee, choice: RateChoice) => {
    const rate: DailyRate = choice === '0' || choice === 'Half' ? choice : 'Full'
    const override = rate === 'Full' ? overrideFor(choice, holiday) : null
    const cur = workerStates.get(worker.employee_id) ?? { attendance: null, extra: 0, dailyRate: '0' as DailyRate }
    // Promote null → absent so the record gets saved rather than deleted
    const next = { ...cur, dailyRate: rate, holiday: override, attendance: cur.attendance ?? 'absent' } as WorkerState
    setWorkerStates((m) => new Map(m).set(worker.employee_id, next))
    upsertDailyWorker(worker, next, holiday)
  }

  const handleDailyExtra = (worker: Employee, extra: number) => {
    const cur = workerStates.get(worker.employee_id) ?? { attendance: null, extra: 0, dailyRate: '0' as DailyRate }
    const next = { ...cur, extra, attendance: cur.attendance ?? 'absent' } as WorkerState
    setWorkerStates((m) => new Map(m).set(worker.employee_id, next))
    upsertDailyWorker(worker, next, holiday)
  }

  const handleDailyOvertime = (worker: Employee, overtime: number) => {
    const cur = workerStates.get(worker.employee_id) ?? { attendance: null, extra: 0, dailyRate: '0' as DailyRate }
    const next = { ...cur, overtime, attendance: cur.attendance ?? 'absent' } as WorkerState
    setWorkerStates((m) => new Map(m).set(worker.employee_id, next))
    upsertDailyWorker(worker, next, holiday)
  }

  const handleDailyNightshift = async (worker: Employee, nightshift: boolean) => {
    setAllWorkers((prev) => prev.map((w) => w.employee_id === worker.employee_id ? { ...w, nightshift } : w))
    await supabase.from('employees').update({ nightshift }).eq('employee_id', worker.employee_id)
    const state = workerStates.get(worker.employee_id)
    if (state?.attendance !== null && state !== undefined) {
      await upsertDailyWorker({ ...worker, nightshift }, state, holiday)
    }
  }

  const handleDailyMarkAll = (workers: Employee[]) => {
    const next = new Map(workerStates)
    workers.forEach((w) => {
      const cur = next.get(w.employee_id) ?? { attendance: null, extra: 0, dailyRate: '0' as DailyRate }
      next.set(w.employee_id, { ...cur, attendance: 'present', dailyRate: 'Full' })
    })
    setWorkerStates(next)
    workers.forEach((w) => upsertDailyWorker(w, next.get(w.employee_id)!, holiday))
  }

  const handleComboAttendance = (jobCode: string, workers: Employee[], empId: number, v: Attendance) => {
    const cur = workerStates.get(empId) ?? { attendance: null, extra: 0, dailyRate: 'Full' as DailyRate }
    const next = new Map(workerStates).set(empId, { ...cur, attendance: v })
    setWorkerStates(next)
    upsertComboGroup(jobCode, workers, boxesMap.get(jobCode) ?? 0, next, holiday)
  }

  const handleComboHoliday = (jobCode: string, workers: Employee[], empId: number, h: HolidayType | null) => {
    const cur = workerStates.get(empId) ?? { attendance: null, extra: 0, dailyRate: 'Full' as DailyRate }
    const next = new Map(workerStates).set(empId, { ...cur, holiday: h })
    setWorkerStates(next)
    upsertComboGroup(jobCode, workers, boxesMap.get(jobCode) ?? 0, next, holiday)
  }

  const handlePiecewiseHoliday = (jobCode: string, type: PiecewiseType, workers: Employee[], empId: number, h: HolidayType | null) => {
    const cur = workerStates.get(empId) ?? { attendance: null, extra: 0, dailyRate: 'Full' as DailyRate }
    const next = new Map(workerStates).set(empId, { ...cur, holiday: h })
    setWorkerStates(next)
    upsertPiecewiseGroup(jobCode, type, workers, candyMap.get(jobCode) ?? 0, next, holiday)
  }

  const handleComboBoxes = (jobCode: string, workers: Employee[], val: number) => {
    setBoxesMap((m) => new Map(m).set(jobCode, val))
    upsertComboGroup(jobCode, workers, val, workerStates, holiday)
  }

  const handleComboMarkAll = (jobCode: string, workers: Employee[]) => {
    const next = new Map(workerStates)
    workers.forEach((w) => {
      const cur = next.get(w.employee_id) ?? { attendance: null, extra: 0, dailyRate: 'Full' as DailyRate }
      next.set(w.employee_id, { ...cur, attendance: 'present' })
    })
    setWorkerStates(next)
    upsertComboGroup(jobCode, workers, boxesMap.get(jobCode) ?? 0, next, holiday)
  }

  const handlePiecewiseAttendance = (jobCode: string, type: PiecewiseType, workers: Employee[], empId: number, v: Attendance) => {
    const cur = workerStates.get(empId) ?? { attendance: null, extra: 0, dailyRate: 'Full' as DailyRate }
    const next = new Map(workerStates).set(empId, { ...cur, attendance: v })
    setWorkerStates(next)
    upsertPiecewiseGroup(jobCode, type, workers, candyMap.get(jobCode) ?? 0, next, holiday)
  }

  const handlePiecewiseCandy = (jobCode: string, type: PiecewiseType, workers: Employee[], val: number) => {
    setCandyMap((m) => new Map(m).set(jobCode, val))
    upsertPiecewiseGroup(jobCode, type, workers, val, workerStates, holiday)
  }

  const handlePiecewiseMarkAll = (jobCode: string, type: PiecewiseType, workers: Employee[]) => {
    const next = new Map(workerStates)
    workers.forEach((w) => {
      const cur = next.get(w.employee_id) ?? { attendance: null, extra: 0, dailyRate: 'Full' as DailyRate }
      next.set(w.employee_id, { ...cur, attendance: 'present' })
    })
    setWorkerStates(next)
    upsertPiecewiseGroup(jobCode, type, workers, candyMap.get(jobCode) ?? 0, next, holiday)
  }

  const handleComboExtra = (jobCode: string, workers: Employee[], empId: number, extra: number) => {
    const cur = workerStates.get(empId) ?? { attendance: null, extra: 0, dailyRate: 'Full' as DailyRate }
    const next = new Map(workerStates).set(empId, { ...cur, extra, attendance: cur.attendance ?? 'absent' })
    setWorkerStates(next)
    upsertComboGroup(jobCode, workers, boxesMap.get(jobCode) ?? 0, next, holiday)
  }

  const handlePiecewiseExtra = (jobCode: string, type: PiecewiseType, workers: Employee[], empId: number, extra: number) => {
    const cur = workerStates.get(empId) ?? { attendance: null, extra: 0, dailyRate: 'Full' as DailyRate }
    const next = new Map(workerStates).set(empId, { ...cur, extra, attendance: cur.attendance ?? 'absent' })
    setWorkerStates(next)
    upsertPiecewiseGroup(jobCode, type, workers, candyMap.get(jobCode) ?? 0, next, holiday)
  }

  const handleComboWorkerNightshift = async (jobCode: string, groupWorkers: Employee[], worker: Employee, nightshift: boolean) => {
    const updatedWorker = { ...worker, nightshift }
    setAllWorkers((prev) => prev.map((w) => w.employee_id === worker.employee_id ? updatedWorker : w))
    await supabase.from('employees').update({ nightshift }).eq('employee_id', worker.employee_id)
    const state = workerStates.get(worker.employee_id)
    if (state?.attendance !== null && state !== undefined) {
      const updatedWorkers = groupWorkers.map((w) => w.employee_id === worker.employee_id ? updatedWorker : w)
      await upsertComboGroup(jobCode, updatedWorkers, boxesMap.get(jobCode) ?? 0, workerStates, holiday)
    }
  }

  const handlePiecewiseWorkerNightshift = async (jobCode: string, type: PiecewiseType, groupWorkers: Employee[], worker: Employee, nightshift: boolean) => {
    const updatedWorker = { ...worker, nightshift }
    setAllWorkers((prev) => prev.map((w) => w.employee_id === worker.employee_id ? updatedWorker : w))
    await supabase.from('employees').update({ nightshift }).eq('employee_id', worker.employee_id)
    const state = workerStates.get(worker.employee_id)
    if (state?.attendance !== null && state !== undefined) {
      const updatedWorkers = groupWorkers.map((w) => w.employee_id === worker.employee_id ? updatedWorker : w)
      await upsertPiecewiseGroup(jobCode, type, updatedWorkers, candyMap.get(jobCode) ?? 0, workerStates, holiday)
    }
  }

  const handleHolidayChange = async (h: HolidayType) => {
    setHoliday(h)
    // Personal overrides stay; an override equal to the new day setting is no longer an override
    const states = new Map(workerStates)
    for (const [id, st] of states) if (st.holiday === h) states.set(id, { ...st, holiday: null })
    setWorkerStates(states)
    for (const [jobCode, workers] of comboGroups) {
      if (workers.some((w) => states.get(w.employee_id)?.attendance !== null))
        await upsertComboGroup(jobCode, workers, boxesMap.get(jobCode) ?? 0, states, h)
    }
    for (const [, byJob] of piecewiseGroups) {
      for (const [jobCode, workers] of byJob) {
        const type = getPiecewiseTypeFromJob(workers[0].job)!
        if (workers.some((w) => states.get(w.employee_id)?.attendance !== null))
          await upsertPiecewiseGroup(jobCode, type, workers, candyMap.get(jobCode) ?? 0, states, h)
      }
    }
    for (const worker of dailyWorkers) {
      const state = states.get(worker.employee_id)
      if (state?.attendance !== null && state?.attendance !== undefined)
        await upsertDailyWorker(worker, state, h)
    }
  }

  // If the chosen section has no groups (e.g. after switching company), fall back to the first one that does
  const availableSections = sidebarData.map(sectionOf)
  const currentSection: Section = availableSections.includes(section) ? section : (availableSections[0] ?? 'office')

  const handleSelectEntry = (id: string) => {
    setActiveId(id)
    const mode = sidebarData.find((m) => m.id === id || m.entries.some((e) => e.id === id))
    const target = mode ? sectionOf(mode) : currentSection
    if (target !== currentSection) {
      setSection(target)
      // wait for the new tab to render before scrolling to the group
      setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
    } else {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  const handleSelectSection = (next: Section) => {
    setSection(next)
    window.scrollTo({ top: 0 })
  }

  return (
    <div className="min-h-screen bg-canvas">
      <Toaster />

      <Sidebar
        modes={sidebarData}
        activeId={activeId}
        workerStates={workerStates}
        onSelectEntry={handleSelectEntry}
      />

      <div className="ml-52">
        <div className="sticky top-12 z-30 bg-white border-b border-stone-200">
          <div className="px-8 py-3 flex flex-wrap items-center gap-3">
            <h1 className="text-[21px] leading-7 font-medium text-stone-800">Daily Entry</h1>
            <div className="flex items-center gap-2 ml-auto flex-wrap">
              <button
                onClick={() => setManageOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium font-sans rounded-lg border border-stone-200 bg-white text-stone-600 hover:bg-stone-50 hover:text-stone-800 transition-colors"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M17.5 14v7M14 17.5h7" />
                </svg>
                Manage groups
              </button>
              <button
                onClick={handleFlipShifts}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium font-sans rounded-lg border border-stone-200 bg-white text-stone-600 hover:bg-stone-50 hover:text-stone-800 transition-colors"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M7 16V4m0 0L3 8m4-4l4 4M17 8v12m0 0l4-4m-4 4l-4-4" />
                </svg>
                Flip shifts
              </button>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
                className="px-3 py-1.5 text-sm font-sans border border-stone-200 rounded-lg bg-white text-stone-700 focus:outline-none focus:ring-2 focus:ring-stone-300 cursor-pointer" />
              <SelectField
                value={holiday}
                onChange={(v) => handleHolidayChange(v as HolidayType)}
                options={HOLIDAY_OPTIONS}
                className="py-1.5 pl-3 text-sm"
              />
            </div>
          </div>
          <div className="flex px-8">
            {sidebarData.map((mode) => {
              const key = sectionOf(mode)
              const done = mode.entries.filter((e) => getStatus(e.workers, workerStates) === 'full').length
              return (
                <button
                  key={mode.id}
                  onClick={() => handleSelectSection(key)}
                  className={cn(
                    'flex items-center gap-2 px-4 py-2 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors',
                    key === currentSection
                      ? 'border-stone-800 text-stone-900'
                      : 'border-transparent text-stone-500 hover:text-stone-800',
                  )}
                >
                  {mode.label}
                  <span className={cn(
                    'text-xs tabular-nums px-1.5 rounded-full',
                    done === mode.entries.length ? 'bg-at-green-100 text-at-green-700' : 'bg-stone-100 text-stone-500',
                  )}>
                    {done}/{mode.entries.length}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        {configError && (
          <div className="px-8 pt-4">
            <div className="flex items-center gap-2 px-4 py-3 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-700 font-sans">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="flex-shrink-0">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <span><strong>Config table error:</strong> {configError}</span>
            </div>
          </div>
        )}

        <div>
          <div className="px-8 py-6 space-y-10">
            {loading ? (
              <Skeleton />
            ) : (
              <>
                {currentSection === 'office' && officeGroups.size > 0 && (
                  <div id={toScrollId(selectedCompany, 'section-office')} className="scroll-mt-36">
                    <div className="space-y-4">
                      {Array.from(officeGroups.entries()).map(([job, workers]) => (
                        <div key={job} id={toScrollId(selectedCompany, job)} className="scroll-mt-36">
                          <DailyJobCard
                            job={job} workers={workers} workerStates={workerStates}
                            config={config} holiday={holiday} saving={savingWorkers}
                            onAttendance={handleDailyAttendance}
                            onRate={handleDailyRate}
                            onExtra={handleDailyExtra}
                            onOvertime={handleDailyOvertime}
                            onNightshift={handleDailyNightshift}
                            renderMenu={renderMenu}
                            onMarkAll={() => handleDailyMarkAll(workers)}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {currentSection === 'production' && productionGroups.size > 0 && (
                  <div id={toScrollId(selectedCompany, 'section-production')} className="scroll-mt-36">
                    <div className="space-y-4">
                      {Array.from(productionGroups.entries()).map(([job, workers]) => (
                        <div key={job} id={toScrollId(selectedCompany, job)} className="scroll-mt-36">
                          <DailyJobCard
                            job={job} workers={workers} workerStates={workerStates}
                            config={config} holiday={holiday} saving={savingWorkers}
                            onAttendance={handleDailyAttendance}
                            onRate={handleDailyRate}
                            onExtra={handleDailyExtra}
                            onOvertime={handleDailyOvertime}
                            onNightshift={handleDailyNightshift}
                            renderMenu={renderMenu}
                            onMarkAll={() => handleDailyMarkAll(workers)}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {currentSection === 'combo' && comboGroups.size > 0 && (
                  <div id={toScrollId(selectedCompany, 'section-combo')} className="scroll-mt-36 space-y-4">
                    {Array.from(comboGroups.entries()).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([jobCode, workers]) => (
                      <div key={jobCode} id={toScrollId(selectedCompany, jobCode)} className="scroll-mt-36">
                        <ComboCard
                          jobCode={jobCode} workers={workers} boxes={boxesMap.get(jobCode) ?? 0}
                          workerStates={workerStates} config={config} holiday={holiday}
                          saving={savingGroups.has(jobCode)}
                          onBoxes={(v) => handleComboBoxes(jobCode, workers, v)}
                          onAttendance={(id, v) => handleComboAttendance(jobCode, workers, id, v)}
                          onHoliday={(id, h) => handleComboHoliday(jobCode, workers, id, h)}
                          onMarkAll={() => handleComboMarkAll(jobCode, workers)}
                          onExtra={(id, x) => handleComboExtra(jobCode, workers, id, x)}
                          onNightshift={(worker, nightshift) => handleComboWorkerNightshift(jobCode, workers, worker, nightshift)}
                          renderMenu={renderMenu}
                        />
                      </div>
                    ))}
                  </div>
                )}

                {PIECEWISE_PREFIXES.map((type) => {
                  const byJob = piecewiseGroups.get(type)
                  if (currentSection !== type.toLowerCase() || !byJob || byJob.size === 0) return null
                  return (
                    <div key={type} id={toScrollId(selectedCompany, `section-${type}`)} className="scroll-mt-36 space-y-4">
                      {Array.from(byJob.entries()).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([jobCode, workers]) => (
                        <div key={jobCode} id={toScrollId(selectedCompany, jobCode)} className="scroll-mt-36">
                          <PiecewiseCard
                            jobCode={jobCode} type={type} workers={workers}
                            candy={candyMap.get(jobCode) ?? 0}
                            workerStates={workerStates} config={config} holiday={holiday}
                            saving={savingGroups.has(jobCode)}
                            onCandy={(v) => handlePiecewiseCandy(jobCode, type, workers, v)}
                            onAttendance={(id, v) => handlePiecewiseAttendance(jobCode, type, workers, id, v)}
                            onHoliday={(id, h) => handlePiecewiseHoliday(jobCode, type, workers, id, h)}
                            onMarkAll={() => handlePiecewiseMarkAll(jobCode, type, workers)}
                            onExtra={(id, x) => handlePiecewiseExtra(jobCode, type, workers, id, x)}
                            onNightshift={(worker, nightshift) => handlePiecewiseWorkerNightshift(jobCode, type, workers, worker, nightshift)}
                            renderMenu={renderMenu}
                          />
                        </div>
                      ))}
                    </div>
                  )
                })}

                {officeGroups.size === 0 && productionGroups.size === 0 && comboGroups.size === 0 && piecewiseGroups.size === 0 && (
                  <div className="text-center py-20 text-stone-300 font-sans text-sm">
                    No workers found for {selectedCompany}.
                  </div>
                )}
              </>
            )}
          </div>

        </div>

        <ManageGroupsDialog
          open={manageOpen}
          onOpenChange={setManageOpen}
          workers={allWorkers.filter((w) => w.company === selectedCompany && w.is_active)}
          company={selectedCompany}
          onSaved={handleGroupsSaved}
        />
        <EditWorkerDialog worker={editingWorker} onClose={() => setEditingWorker(null)} onSave={handleEditWorker} />
        <DeactivateWorkerDialog worker={deactivatingWorker} onClose={() => setDeactivatingWorker(null)} onConfirm={handleDeactivateWorker} />
      </div>
    </div>
  )
}
