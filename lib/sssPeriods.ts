// SSS period and week-tag math.
// All dates are local-zone 'YYYY-MM-DD' strings (matching the codebase convention from
// lib/payroll.ts → toLocaleDateString('en-CA')). Months are 1-indexed at the public API
// (1 = January … 12 = December) and converted to 0-indexed only when feeding the JS Date
// constructor.

export function parseLocalDate(s: string): Date {
  return new Date(s + 'T00:00:00')
}

export function formatLocalDate(d: Date): string {
  return d.toLocaleDateString('en-CA')
}

export function addDays(s: string, n: number): string {
  const d = parseLocalDate(s)
  d.setDate(d.getDate() + n)
  return formatLocalDate(d)
}

export function daysBetween(a: string, b: string): number {
  const ms = parseLocalDate(b).getTime() - parseLocalDate(a).getTime()
  return Math.round(ms / 86_400_000)
}

/** Payroll weeks run Wednesday–Tuesday. A week belongs to the month its Tuesday falls in
 *  (matches the payroll sheets: November 2026 = the weeks of Oct 28, Nov 4, Nov 11, Nov 18;
 *  the week of Nov 25 ends Dec 1, so it is December's first week). */
export function getWeekStartsInMonth(year: number, month: number): string[] {
  const firstOfMonth = new Date(year, month - 1, 1)
  const offsetToTue = (2 - firstOfMonth.getDay() + 7) % 7
  const result: string[] = []
  const tue = new Date(year, month - 1, 1 + offsetToTue)
  while (tue.getMonth() === month - 1) {
    result.push(addDays(formatLocalDate(tue), -6))
    tue.setDate(tue.getDate() + 7)
  }
  return result
}

/** Start (Wednesday) of the month's last payroll week — its SSS + contributions week */
export function getLastWeekStartOfMonth(year: number, month: number): string {
  const weeks = getWeekStartsInMonth(year, month)
  return weeks[weeks.length - 1]
}

export type SSSPeriod = { start: string; end: string; totalWeeks: 4 | 5 }

export function getSSSPeriodForMonth(year: number, month: number): SSSPeriod {
  const weeks = getWeekStartsInMonth(year, month)
  const start = weeks[0]
  const end = addDays(weeks[weeks.length - 1], 6) // the month's last Tuesday
  const totalWeeks = (weeks.length === 5 ? 5 : 4) as 4 | 5
  return { start, end, totalWeeks }
}

export type SSSPeriodForDate = SSSPeriod & { year: number; month: number }

/** The payroll month a date belongs to: the month of the Tuesday that ends its week */
export function getSSSPeriodForDate(date: string): SSSPeriodForDate {
  const d = parseLocalDate(date)
  const toTue = (2 - d.getDay() + 7) % 7
  const tue = parseLocalDate(addDays(date, toTue))
  const y = tue.getFullYear()
  const m = tue.getMonth() + 1
  return { ...getSSSPeriodForMonth(y, m), year: y, month: m }
}

const TAGS_4: readonly string[] = [
  'Pag-IBIG Loan Week',
  'Calamity Loan Week',
  'SSS Loan + Calamity Loan Week',
  'SSS + Pag-IBIG Contributions Week',
]
// 5-week months (five Tuesdays): the extra week is a Bye Week, placed 3rd
const TAGS_5: readonly string[] = [TAGS_4[0], TAGS_4[1], 'Bye Week', TAGS_4[2], TAGS_4[3]]

/** weekly_records columns that are due in a week, by week label (highlighted on the Deductions page) */
export const DUE_FIELDS: Record<string, readonly string[]> = {
  'Pag-IBIG Loan Week': ['pagibig_loan'],
  'Calamity Loan Week': [],
  'Bye Week': [],
  'SSS Loan + Calamity Loan Week': ['sss_loan'],
  'SSS + Pag-IBIG Contributions Week': ['sss', 'philhealth', 'pagibig'],
}

export type WeekTagInfo = {
  label: string
  isSSSWeek: boolean
  isByeWeek: boolean
  /** weekly_records columns due this week */
  dueFields: readonly string[]
  weekIndex: number
  totalWeeks: 4 | 5
}

export function getWeekTagInfo(wedStartDate: string): WeekTagInfo {
  const period = getSSSPeriodForDate(wedStartDate)
  const weeks = getWeekStartsInMonth(period.year, period.month)
  const weekIndex = weeks.indexOf(wedStartDate)
  const totalWeeks = period.totalWeeks
  const tags = totalWeeks === 5 ? TAGS_5 : TAGS_4
  // weekIndex can be -1 if the input isn't actually one of this period's Wednesdays
  // (e.g. a non-Wednesday string snuck in). Fall back to a neutral label.
  const label = weekIndex >= 0 ? tags[weekIndex] : ''
  return {
    label,
    isSSSWeek: weekIndex === weeks.length - 1,
    isByeWeek: totalWeeks === 5 && weekIndex === 2,
    dueFields: DUE_FIELDS[label] ?? [],
    weekIndex,
    totalWeeks,
  }
}
