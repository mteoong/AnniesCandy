import type { Employee, PayrollConfig, HolidayType, ConfigRow, PiecewiseType } from './types'
import { HOLIDAY_MULTIPLIER } from './types'

export function parseConfig(rows: ConfigRow[]): PayrollConfig {
  const map = Object.fromEntries(rows.map((r) => [r.key, parseFloat(r.value)]))
  return map as PayrollConfig
}

function nightshiftBonus(employee: Employee, cfg: PayrollConfig, wage = employee.daily_salary): number {
  return employee.nightshift ? wage * cfg.NIGHTSHIFT_BONUS_RATE : 0
}

function holidayBonus(employee: Employee, holiday: HolidayType, wage = employee.daily_salary): number {
  return wage * HOLIDAY_MULTIPLIER[holiday]
}

/** Candy and combo workers: night shift and holiday bonuses use the fixed BONUS_WAGE
 *  (the sheet's Variables!B4), not the worker's own daily salary. */
function pieceBonuses(employee: Employee, holiday: HolidayType, cfg: PayrollConfig): number {
  const wage = cfg.BONUS_WAGE || employee.daily_salary
  return nightshiftBonus(employee, cfg, wage) + holidayBonus(employee, holiday, wage)
}

function kingJrSpQuota(cpp: number, cfg: PayrollConfig): number {
  const threshold = cfg.KING_JR_SP_QUOTA_THRESHOLD || 340
  return cpp >= threshold ? (cfg.KING_JR_SP_QUOTA_HIGH || 367) : (cfg.KING_JR_SP_QUOTA_LOW || 351)
}

/** Overtime: the hourly rate (daily salary ÷ 8) × hours. No night shift or holiday bonus on top. */
export function calcOvertimePay(employee: Employee, hours: number): number {
  return hours > 0 ? (employee.daily_salary / 8) * hours : 0
}

/** An absent worker on a 100% holiday is still paid their base rate (30% holidays pay nothing).
 *  Daily workers: their daily salary. Candy and combo workers: BONUS_WAGE. */
export function calcAbsentHolidayPay(
  employee: Employee,
  holiday: HolidayType,
  cfg: PayrollConfig,
  isGroupWorker: boolean,
): number {
  if (holiday !== '100%') return 0
  return isGroupWorker ? (cfg.BONUS_WAGE || employee.daily_salary) : employee.daily_salary
}

/** Base rate, plus night shift (base × rate) and holiday (base × %) bonuses — each taken
 *  from the base separately, never from each other. Extra and overtime are added on top. */
export function calcDailyPay(
  employee: Employee,
  extra: number,
  holiday: HolidayType,
  cfg: PayrollConfig,
): number {
  return employee.daily_salary + extra + nightshiftBonus(employee, cfg) + holidayBonus(employee, holiday)
}

export function calcComboPay(
  employee: Employee,
  boxes: number,
  presentCount: number,
  holiday: HolidayType,
  cfg: PayrollConfig,
): number {
  if (presentCount === 0) return 0
  const base = (boxes - presentCount * 10) / 2 + cfg.COMBO_CONSTANT
  return base + pieceBonuses(employee, holiday, cfg)
}

export function calcKingPay(
  employee: Employee,
  totalCandy: number,
  presentCount: number,
  holiday: HolidayType,
  cfg: PayrollConfig,
): number {
  if (presentCount === 0) return 0
  const cpp = totalCandy / presentCount
  const base = cpp < cfg.KING_THRESHOLD ? cpp * cfg.KING_RATE_LOW : cpp * cfg.KING_RATE_HIGH
  return base + kingJrSpQuota(cpp, cfg) + pieceBonuses(employee, holiday, cfg)
}

export function calcSpPay(
  employee: Employee,
  totalCandy: number,
  presentCount: number,
  holiday: HolidayType,
  cfg: PayrollConfig,
): number {
  if (presentCount === 0) return 0
  const cpp = totalCandy / presentCount
  const base =
    cpp < cfg.SP_THRESHOLD_1
      ? cpp * cfg.SP_RATE_1
      : cpp < cfg.SP_THRESHOLD_2
        ? cpp * cfg.SP_RATE_2
        : cpp * cfg.SP_RATE_3
  return base + kingJrSpQuota(cpp, cfg) + pieceBonuses(employee, holiday, cfg)
}

export function calcCoinsPay(
  employee: Employee,
  totalCandy: number,
  presentCount: number,
  holiday: HolidayType,
  cfg: PayrollConfig,
): number {
  if (presentCount === 0) return 0
  const cpp = totalCandy / presentCount
  const base = cpp * cfg.COIN_RATE
  const threshold = cfg.COIN_QUOTA_THRESHOLD || 540
  const quota = cpp >= threshold ? (cfg.COIN_QUOTA_HIGH || 476) : (cfg.COIN_QUOTA_LOW || 460)
  return base + quota + pieceBonuses(employee, holiday, cfg)
}

export function calcXlPay(
  employee: Employee,
  totalCandy: number,
  presentCount: number,
  holiday: HolidayType,
  cfg: PayrollConfig,
): number {
  if (presentCount === 0) return 0
  const cpp = totalCandy / presentCount
  const base =
    cpp < (cfg.XL_THRESHOLD_1 || 425)
      ? cpp * (cfg.XL_RATE_1 || 0.69)
      : cpp < (cfg.XL_THRESHOLD_2 || 475)
        ? cpp * (cfg.XL_RATE_2 || 0.75)
        : cpp * (cfg.XL_RATE_3 || 0.78)
  return base + kingJrSpQuota(cpp, cfg) + pieceBonuses(employee, holiday, cfg)
}

/** Pay for one present candy worker, by group type (JR uses King's formula) */
export function calcPiecewisePay(
  type: PiecewiseType,
  employee: Employee,
  totalCandy: number,
  presentCount: number,
  holiday: HolidayType,
  cfg: PayrollConfig,
): number {
  if (type === 'KING' || type === 'JR') return calcKingPay(employee, totalCandy, presentCount, holiday, cfg)
  if (type === 'SP') return calcSpPay(employee, totalCandy, presentCount, holiday, cfg)
  if (type === 'XL') return calcXlPay(employee, totalCandy, presentCount, holiday, cfg)
  return calcCoinsPay(employee, totalCandy, presentCount, holiday, cfg)
}

export function candyPerPerson(totalCandy: number, presentCount: number): number {
  if (presentCount === 0) return 0
  return totalCandy / presentCount
}

export function formatPeso(amount: number): string {
  return '₱' + amount.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

export function todayString(): string {
  return new Date().toLocaleDateString('en-CA')
}

export function getWeekStart(date?: Date): string {
  const d = date ? new Date(date) : new Date()
  const offset = (d.getDay() + 4) % 7 // days since last Wednesday (Sun=0 → 4, Wed=3 → 0)
  d.setDate(d.getDate() - offset)
  return d.toLocaleDateString('en-CA')
}

export function getWeekEnd(weekStart: string): string {
  const d = new Date(weekStart + 'T00:00:00')
  d.setDate(d.getDate() + 6)
  return d.toLocaleDateString('en-CA')
}

export function getWeekDates(weekStart: string): string[] {
  const dates: string[] = []
  const d = new Date(weekStart + 'T00:00:00')
  for (let i = 0; i < 7; i++) {
    dates.push(d.toLocaleDateString('en-CA'))
    d.setDate(d.getDate() + 1)
  }
  return dates
}

export function listWednesdays(count: number): string[] {
  const result: string[] = []
  const d = new Date(getWeekStart() + 'T00:00:00')
  for (let i = 0; i < count; i++) {
    result.push(d.toLocaleDateString('en-CA'))
    d.setDate(d.getDate() - 7)
  }
  return result
}
