import type { SupabaseClient } from '@supabase/supabase-js'
import { getWeekEnd } from './payroll'
import { fetchAllRows } from './fetchAll'
import {
  getLastWeekStartOfMonth,
  getSSSPeriodForDate,
  getSSSPeriodForMonth,
  daysBetween,
} from './sssPeriods'

// Naming distinction (important):
//   weekly_records.sss     → EMPLOYEE share only (5% of the salary bracket; EC is the employer's). Stored in DB.
//   SSSTableRow.sss_contribution → COMBINED remittance (sss_total + ec). Display only.

const r2 = (n: number) => Math.round(n * 100) / 100
const clamp = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi)

export type Contributions = { philhealth: number; sss: number; pagibig: number }
const CONTRIBUTION_ORDER = ['philhealth', 'pagibig', 'sss'] as const

/** Which contributions a week's pay can cover: PhilHealth, then Pag-IBIG, then SSS, each taken
 *  in full only if what's left of the pay covers it. The rest is held over to the next week
 *  with enough pay (as the payroll sheets do). */
export function fitContributions(owed: Contributions, available: number): Contributions {
  const out: Contributions = { philhealth: 0, sss: 0, pagibig: 0 }
  let left = available
  for (const k of CONTRIBUTION_ORDER) {
    if (owed[k] > 0 && owed[k] <= left + 0.005) { out[k] = owed[k]; left -= owed[k] }
  }
  return out
}

const otherDeductions = (w?: { sss_loan: number; pagibig_loan: number; cash_advance: number; canteen: number; others: number }) =>
  w ? Number(w.sss_loan) + Number(w.pagibig_loan) + Number(w.cash_advance) + Number(w.canteen) + Number(w.others) : 0

export type SSSDerivedValues = {
  // Stored on weekly_records:
  philhealth: number
  sss: number
  pagibig: number
  total_gross: number
  // Display-only (SSS page):
  monthly_total: number
  total_mcr: number
  mcrCapped: number
  mcr_employer: number
  mcr_employee: number
  mcr_total: number
  sssCapped: number
  sss_employer: number
  sss_employee: number
  sss_total: number
  sss_combined: number
  ec: number
  pagibig_employer: number
  pagibig_employee: number
  pagibig_total: number
}

export function computeSSSValues(
  daily_salary: number,
  monthly_total: number,
  weekly_gross: number,
): SSSDerivedValues {
  // PhilHealth base: daily rate × 313 working days ÷ 12 months (as in the payroll sheets)
  const total_mcr = (daily_salary * 313) / 12
  const mcrCapped = clamp(total_mcr, 10_000, 100_000)
  const mcr_total = mcrCapped * 0.05
  const mcr_employer = mcr_total / 2
  const mcr_employee = mcr_total / 2

  // SSS salary bracket: the month's pay rounded to the nearest ₱500, between ₱5,000 and ₱35,000
  const sssCapped = clamp(Math.round(monthly_total / 500) * 500, 5_000, 35_000)
  const sss_employee = sssCapped * 0.05
  const sss_employer = sssCapped * 0.10
  const sss_total = sssCapped * 0.15
  // EC is paid by the employer only
  const ec = sssCapped < 15_000 ? 10 : 30
  const sss_combined = sss_total + ec

  return {
    philhealth: r2(mcr_employee),
    sss: r2(sss_employee),
    pagibig: 200,
    total_gross: r2(weekly_gross),
    monthly_total: r2(monthly_total),
    total_mcr: r2(total_mcr),
    mcrCapped: r2(mcrCapped),
    mcr_employer: r2(mcr_employer),
    mcr_employee: r2(mcr_employee),
    mcr_total: r2(mcr_total),
    sssCapped: r2(sssCapped),
    sss_employer: r2(sss_employer),
    sss_employee: r2(sss_employee),
    sss_total: r2(sss_total),
    sss_combined: r2(sss_combined),
    ec,
    pagibig_employer: 200,
    pagibig_employee: 200,
    pagibig_total: 400,
  }
}

type DailyRecordSlim = { employee_id: number; date: string; daily_pay: number }
type EmployeeSlim = {
  employee_id: number
  first_name: string
  middle_name: string | null
  last_name: string
  company: string
  job: string
  daily_salary: number
}
type WeeklyRecordExisting = {
  employee_id: number
  week_start: string
  sss_loan: number
  pagibig_loan: number
  cash_advance: number
  canteen: number
  others: number
}

function buildAggregates(
  daily: DailyRecordSlim[],
  weekStart: string,
  weekEnd: string,
): {
  monthlyTotalByEmp: Map<number, number>
  weekGrossByEmp: Map<number, number>
} {
  const monthlyTotalByEmp = new Map<number, number>()
  const weekGrossByEmp = new Map<number, number>()
  for (const r of daily) {
    monthlyTotalByEmp.set(r.employee_id, (monthlyTotalByEmp.get(r.employee_id) ?? 0) + r.daily_pay)
    if (r.date >= weekStart && r.date <= weekEnd) {
      weekGrossByEmp.set(r.employee_id, (weekGrossByEmp.get(r.employee_id) ?? 0) + r.daily_pay)
    }
  }
  return { monthlyTotalByEmp, weekGrossByEmp }
}

export async function recomputeSSSForWeek(
  client: SupabaseClient,
  sssWeekStart: string,
): Promise<{ rowsWritten: number }> {
  const period = getSSSPeriodForDate(sssWeekStart)
  const expectedSSSWeekStart = getLastWeekStartOfMonth(period.year, period.month)
  if (sssWeekStart !== expectedSSSWeekStart) {
    console.warn('[sss] recomputeSSSForWeek called with non-SSS-week start', {
      sssWeekStart, expected: expectedSSSWeekStart,
    })
    return { rowsWritten: 0 }
  }
  const weekEnd = getWeekEnd(sssWeekStart)
  console.log('[sss] recompute start', {
    sssWeekStart, weekEnd, period: { start: period.start, end: period.end, totalWeeks: period.totalWeeks },
  })

  const { data: daily, error: dailyErr } = await fetchAllRows<DailyRecordSlim>((from, to) => client
    .from('daily_records')
    .select('employee_id, date, daily_pay')
    .gte('date', period.start)
    .lte('date', period.end)
    .order('id')
    .range(from, to))
  if (dailyErr) {
    console.error('[sss] daily_records fetch failed', dailyErr)
    throw dailyErr
  }

  const { monthlyTotalByEmp, weekGrossByEmp } = buildAggregates(
    (daily ?? []) as DailyRecordSlim[],
    sssWeekStart,
    weekEnd,
  )

  const empIds = [...monthlyTotalByEmp.entries()]
    .filter(([, total]) => total > 0)
    .map(([id]) => id)
  if (empIds.length === 0) {
    console.log('[sss] recompute end — no employees with earnings in period')
    return { rowsWritten: 0 }
  }

  const [{ data: emps, error: empErr }, { data: existing, error: exErr }] = await Promise.all([
    client
      .from('employees')
      .select('employee_id, first_name, middle_name, last_name, company, job, daily_salary')
      .in('employee_id', empIds),
    client
      .from('weekly_records')
      .select('employee_id, week_start, sss_loan, pagibig_loan, cash_advance, canteen, others')
      .in('employee_id', empIds)
      .eq('week_start', sssWeekStart),
  ])
  if (empErr) { console.error('[sss] employees fetch failed', empErr); throw empErr }
  if (exErr) { console.error('[sss] existing weekly_records fetch failed', exErr); throw exErr }

  const empById = new Map<number, EmployeeSlim>()
  for (const e of (emps ?? []) as EmployeeSlim[]) empById.set(e.employee_id, e)
  const existingById = new Map<number, WeeklyRecordExisting>()
  for (const w of (existing ?? []) as WeeklyRecordExisting[]) existingById.set(w.employee_id, w)

  const rows = empIds.flatMap((id) => {
    const emp = empById.get(id)
    if (!emp) return []
    const monthly = monthlyTotalByEmp.get(id) ?? 0
    const weekly = weekGrossByEmp.get(id) ?? 0
    const v = computeSSSValues(emp.daily_salary, monthly, weekly)
    const ex = existingById.get(id)
    const paid = fitContributions(v, weekly - otherDeductions(ex))
    return [{
      employee_id: id,
      week_start: sssWeekStart,
      week_end: weekEnd,
      total_gross: v.total_gross,
      sss: paid.sss,
      philhealth: paid.philhealth,
      pagibig: paid.pagibig,
      sss_loan: ex?.sss_loan ?? 0,
      pagibig_loan: ex?.pagibig_loan ?? 0,
      cash_advance: ex?.cash_advance ?? 0,
      canteen: ex?.canteen ?? 0,
      others: ex?.others ?? 0,
      updated_at: new Date().toISOString(),
    }]
  })

  if (rows.length === 0) {
    console.log('[sss] recompute end — no rows to write')
    return { rowsWritten: 0 }
  }

  const { error: upErr } = await client
    .from('weekly_records')
    .upsert(rows, { onConflict: 'employee_id,week_start' })
  if (upErr) {
    console.error('[sss] weekly_records upsert failed', upErr)
    throw upErr
  }

  console.log('[sss] recompute end', { rowsWritten: rows.length })
  return { rowsWritten: rows.length }
}

/** Refresh the auto-computed contributions for any week: the month's SSS week gets the month's
 *  contributions; the weeks after it get whatever that SSS week (or a later week) couldn't cover. */
export async function refreshContributionsForWeek(client: SupabaseClient, weekStart: string) {
  const period = getSSSPeriodForDate(weekStart)
  if (weekStart === getLastWeekStartOfMonth(period.year, period.month)) return recomputeSSSForWeek(client, weekStart)
  return recomputeHeldOverForWeek(client, weekStart)
}

/** A week before this month's SSS week: deduct last month's contributions that haven't been
 *  taken yet, if this week's pay covers them. An item counts as taken once any amount of it
 *  was deducted since last month's SSS week, so hand-entered amounts are never charged twice. */
export async function recomputeHeldOverForWeek(
  client: SupabaseClient,
  weekStart: string,
): Promise<{ rowsWritten: number }> {
  const period = getSSSPeriodForDate(weekStart)
  const prevY = period.month === 1 ? period.year - 1 : period.year
  const prevM = period.month === 1 ? 12 : period.month - 1
  const prev = getSSSPeriodForMonth(prevY, prevM)
  const prevSSSWeek = getLastWeekStartOfMonth(prevY, prevM)
  const weekEnd = getWeekEnd(weekStart)

  const { data: daily, error: dErr } = await fetchAllRows<DailyRecordSlim>((from, to) => client
    .from('daily_records')
    .select('employee_id, date, daily_pay')
    .gte('date', prev.start)
    .lte('date', prev.end)
    .order('id')
    .range(from, to))
  if (dErr) throw dErr
  const { monthlyTotalByEmp, weekGrossByEmp: prevSSSWeekGross } = buildAggregates(daily, prevSSSWeek, getWeekEnd(prevSSSWeek))
  const empIds = [...monthlyTotalByEmp.entries()].filter(([, t]) => t > 0).map(([id]) => id)
  if (empIds.length === 0) return { rowsWritten: 0 }

  type Paid = Contributions & WeeklyRecordExisting
  const [{ data: emps, error: eErr }, { data: since, error: sErr }, { data: thisWeek, error: tErr }] = await Promise.all([
    client.from('employees').select('employee_id, daily_salary').in('employee_id', empIds),
    fetchAllRows<Paid>((from, to) => client.from('weekly_records')
      .select('employee_id, week_start, sss, philhealth, pagibig, sss_loan, pagibig_loan, cash_advance, canteen, others')
      .in('employee_id', empIds).gte('week_start', prevSSSWeek).lt('week_start', weekStart)
      .order('id').range(from, to)),
    fetchAllRows<DailyRecordSlim>((from, to) => client.from('daily_records')
      .select('employee_id, date, daily_pay').in('employee_id', empIds)
      .gte('date', weekStart).lte('date', weekEnd).order('id').range(from, to)),
  ])
  if (eErr) throw eErr
  if (sErr) throw sErr
  if (tErr) throw tErr

  const takenSince = new Map<number, Contributions>()
  for (const w of since) {
    const t = takenSince.get(w.employee_id) ?? { philhealth: 0, sss: 0, pagibig: 0 }
    for (const k of CONTRIBUTION_ORDER) t[k] += Number(w[k]) || 0
    takenSince.set(w.employee_id, t)
  }
  const gross = new Map<number, number>()
  for (const r of thisWeek) gross.set(r.employee_id, (gross.get(r.employee_id) ?? 0) + r.daily_pay)

  // Who still owes something
  const owing = new Map<number, Contributions>()
  for (const e of (emps ?? []) as { employee_id: number; daily_salary: number }[]) {
    const v = computeSSSValues(e.daily_salary, monthlyTotalByEmp.get(e.employee_id) ?? 0, prevSSSWeekGross.get(e.employee_id) ?? 0)
    const t = takenSince.get(e.employee_id)
    const left: Contributions = { philhealth: 0, sss: 0, pagibig: 0 }
    for (const k of CONTRIBUTION_ORDER) if (!t || t[k] < 0.01) left[k] = v[k]
    if (left.philhealth || left.sss || left.pagibig) owing.set(e.employee_id, left)
  }
  if (owing.size === 0) return { rowsWritten: 0 }

  const { data: existing, error: xErr } = await client.from('weekly_records')
    .select('employee_id, week_start, sss_loan, pagibig_loan, cash_advance, canteen, others')
    .in('employee_id', [...owing.keys()]).eq('week_start', weekStart)
  if (xErr) throw xErr
  const exById = new Map((existing ?? []).map((w: WeeklyRecordExisting) => [w.employee_id, w]))

  const rows = [...owing.entries()].flatMap(([id, left]) => {
    const ex = exById.get(id)
    const g = r2(gross.get(id) ?? 0)
    const paid = fitContributions(left, g - otherDeductions(ex))
    if (!ex && !paid.philhealth && !paid.sss && !paid.pagibig) return []
    return [{
      employee_id: id, week_start: weekStart, week_end: weekEnd, total_gross: g,
      sss: paid.sss, philhealth: paid.philhealth, pagibig: paid.pagibig,
      sss_loan: ex?.sss_loan ?? 0, pagibig_loan: ex?.pagibig_loan ?? 0, cash_advance: ex?.cash_advance ?? 0,
      canteen: ex?.canteen ?? 0, others: ex?.others ?? 0, updated_at: new Date().toISOString(),
    }]
  })
  if (rows.length === 0) return { rowsWritten: 0 }
  const { error: upErr } = await client.from('weekly_records').upsert(rows, { onConflict: 'employee_id,week_start' })
  if (upErr) throw upErr
  return { rowsWritten: rows.length }
}

export type SSSTableRow = {
  employee_id: number
  first_name: string
  middle_name: string | null
  last_name: string
  company: string
  job: string
  sss_num: string | null
  pagibig_num: string | null
  philhealth_num: string | null
  tin_num: string | null
  period_start: string
  period_end: string
  daily_salary: number
  /** Gross pay for each payroll week of the month (4 or 5 entries) */
  weekly_totals: number[]
  monthly_total: number
  total_mcr: number
  mcr_employer: number
  mcr_employee: number
  mcr_total: number
  sss_employer: number
  sss_employee: number
  sss_total: number
  ec: number
  // Combined SSS remittance (employer + employee + EC). Different from weekly_records.sss
  // which stores employee-only.
  sss_contribution: number
  pagibig_employer: number
  pagibig_employee: number
  pagibig_total: number
}

export async function getSSSTableView(
  client: SupabaseClient,
  year: number,
  month: number,
): Promise<SSSTableRow[]> {
  const period = getSSSPeriodForMonth(year, month)
  const sssWeekStart = getLastWeekStartOfMonth(year, month)
  const weekEnd = getWeekEnd(sssWeekStart)

  const { data: daily, error: dailyErr } = await fetchAllRows<DailyRecordSlim>((from, to) => client
    .from('daily_records')
    .select('employee_id, date, daily_pay')
    .gte('date', period.start)
    .lte('date', period.end)
    .order('id')
    .range(from, to))
  if (dailyErr) throw dailyErr

  const { monthlyTotalByEmp, weekGrossByEmp } = buildAggregates(
    (daily ?? []) as DailyRecordSlim[],
    sssWeekStart,
    weekEnd,
  )
  // Gross per payroll week of the month (1st week, 2nd week, …)
  const weeklyByEmp = new Map<number, number[]>()
  for (const r of (daily ?? []) as DailyRecordSlim[]) {
    const i = Math.floor(daysBetween(period.start, r.date) / 7)
    if (i < 0 || i >= period.totalWeeks) continue
    const arr = weeklyByEmp.get(r.employee_id) ?? new Array(period.totalWeeks).fill(0)
    arr[i] += r.daily_pay
    weeklyByEmp.set(r.employee_id, arr)
  }

  const empIds = [...monthlyTotalByEmp.entries()]
    .filter(([, t]) => t > 0)
    .map(([id]) => id)
  if (empIds.length === 0) return []

  const { data: emps, error: empErr } = await client
    .from('employees')
    .select('employee_id, first_name, middle_name, last_name, company, job, daily_salary, sss_num, pagibig_num, philhealth_num, tin_num')
    .in('employee_id', empIds)
  if (empErr) throw empErr

  type EmployeeWithIds = EmployeeSlim & Pick<SSSTableRow, 'sss_num' | 'pagibig_num' | 'philhealth_num' | 'tin_num'>
  const out: SSSTableRow[] = []
  for (const e of (emps ?? []) as EmployeeWithIds[]) {
    const monthly = monthlyTotalByEmp.get(e.employee_id) ?? 0
    const weekly = weekGrossByEmp.get(e.employee_id) ?? 0
    const v = computeSSSValues(e.daily_salary, monthly, weekly)
    out.push({
      employee_id: e.employee_id,
      first_name: e.first_name,
      middle_name: e.middle_name,
      last_name: e.last_name,
      company: e.company,
      job: e.job,
      sss_num: e.sss_num, pagibig_num: e.pagibig_num, philhealth_num: e.philhealth_num, tin_num: e.tin_num,
      period_start: period.start,
      period_end: period.end,
      daily_salary: e.daily_salary,
      weekly_totals: (weeklyByEmp.get(e.employee_id) ?? new Array(period.totalWeeks).fill(0)).map((x) => r2(x)),
      monthly_total: v.monthly_total,
      total_mcr: v.total_mcr,
      mcr_employer: v.mcr_employer,
      mcr_employee: v.mcr_employee,
      mcr_total: v.mcr_total,
      sss_employer: v.sss_employer,
      sss_employee: v.sss_employee,
      sss_total: v.sss_total,
      ec: v.ec,
      sss_contribution: v.sss_combined,
      pagibig_employer: v.pagibig_employer,
      pagibig_employee: v.pagibig_employee,
      pagibig_total: v.pagibig_total,
    })
  }
  return out
}
