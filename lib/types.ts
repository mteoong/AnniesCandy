export type Employee = {
  employee_id: number
  first_name: string
  middle_name: string | null
  last_name: string
  company: string
  job: string
  daily_salary: number
  nightshift: boolean
  is_active: boolean
  sss_num: string | null
  pagibig_num: string | null
  philhealth_num: string | null
  tin_num: string | null
  birthday: string | null
  date_hired: string | null
  created_at: string
}

/** "Last, First Middle" — for table rows */
export function nameTableFormat(e: { first_name: string; middle_name?: string | null; last_name: string }): string {
  return [e.last_name, [e.first_name, e.middle_name].filter(Boolean).join(' ')].join(', ')
}

/** "First Middle Last" — for inline display */
export function nameInlineFormat(e: { first_name: string; middle_name?: string | null; last_name: string }): string {
  return [e.first_name, e.middle_name, e.last_name].filter(Boolean).join(' ')
}

export const CANDY_TYPES = ['KING', 'JR', 'SP', 'COMBO', 'COINS', 'XL'] as const
export type CandyType = (typeof CANDY_TYPES)[number]

export const UNASSIGNED_JOB = 'FACTORY'

export function getCandyType(job: string): CandyType | null {
  for (const type of CANDY_TYPES) {
    if (job.startsWith(type + ' #')) return type
  }
  return null
}

export type HolidayType = 'Regular Day' | '30%' | '100%'

export const HOLIDAY_MULTIPLIER: Record<HolidayType, number> = {
  'Regular Day': 0,
  '30%': 0.3,
  '100%': 1.0,
}

export type DailyRecord = {
  id: number
  employee_id: number
  date: string
  job: string
  hours: number
  pieces: number
  daily_pay: number
  nightshift: boolean
  holiday: HolidayType
  created_at: string
}

export type WeeklyRecord = {
  id: number
  employee_id: number
  week_start: string
  week_end: string
  total_gross: number
  sss: number
  philhealth: number
  pagibig: number
  sss_loan: number
  pagibig_loan: number
  cash_advance: number
  canteen: number
  others: number
  created_at: string
  updated_at: string
}

export type ConfigRow = {
  key: string
  value: string
  description: string | null
  updated_at: string
}

export type PayrollConfig = {
  COMBO_CONSTANT: number
  KING_THRESHOLD: number
  KING_RATE_LOW: number
  KING_RATE_HIGH: number
  SP_THRESHOLD_1: number
  SP_THRESHOLD_2: number
  SP_RATE_1: number
  SP_RATE_2: number
  SP_RATE_3: number
  COIN_RATE: number
  NIGHTSHIFT_BONUS_RATE: number
  KING_JR_SP_QUOTA_THRESHOLD: number
  KING_JR_SP_QUOTA_HIGH: number
  KING_JR_SP_QUOTA_LOW: number
  COIN_QUOTA_THRESHOLD: number
  COIN_QUOTA_HIGH: number
  COIN_QUOTA_LOW: number
  /** Wage that candy and combo workers' night shift and holiday bonuses are based on */
  BONUS_WAGE: number
  XL_THRESHOLD_1: number
  XL_THRESHOLD_2: number
  XL_RATE_1: number
  XL_RATE_2: number
  XL_RATE_3: number
}

export const PIECEWISE_PREFIXES = ['KING', 'JR', 'SP', 'XL', 'COINS'] as const
export type PiecewiseType = (typeof PIECEWISE_PREFIXES)[number]

export const COMBO_PREFIX = 'COMBO'
export const DAILY_EXCLUDED_PREFIXES = ['KING', 'JR', 'SP', 'XL', 'COINS', 'COMBO']

export type JobColorType = CandyType | 'OFFICE' | 'PRODUCTION'

type ColorConfig = {
  dot: string
  text: string
  border: string
  headerBg: string
  badge: string
  ringColor: string
}

export const JOB_COLOR_CONFIG: Record<JobColorType, ColorConfig> = {
  KING:       { dot: 'bg-at-red-500',    text: 'text-at-red-700',    border: 'border-at-red-200',    headerBg: 'bg-at-red-50',    badge: 'bg-at-red-100 text-at-red-700',    ringColor: 'ring-at-red-400' },
  JR:         { dot: 'bg-at-blue-600',   text: 'text-at-blue-700',   border: 'border-at-blue-200',   headerBg: 'bg-at-blue-50',   badge: 'bg-at-blue-100 text-at-blue-700',   ringColor: 'ring-at-blue-400' },
  SP:         { dot: 'bg-at-green-600',text: 'text-at-green-700',border: 'border-at-green-200',headerBg: 'bg-at-green-50',badge: 'bg-at-green-100 text-at-green-700',ringColor: 'ring-at-green-400' },
  COMBO:      { dot: 'bg-at-pink-600', text: 'text-at-pink-700', border: 'border-at-pink-200', headerBg: 'bg-at-pink-50', badge: 'bg-at-pink-100 text-at-pink-700', ringColor: 'ring-at-pink-400' },
  COINS:      { dot: 'bg-at-yellow-500',  text: 'text-at-yellow-700',  border: 'border-at-yellow-200',  headerBg: 'bg-at-yellow-50',  badge: 'bg-at-yellow-100 text-at-yellow-700',  ringColor: 'ring-at-yellow-400' },
  XL:         { dot: 'bg-at-teal-600',   text: 'text-at-teal-700',   border: 'border-at-teal-200',   headerBg: 'bg-at-teal-50',   badge: 'bg-at-teal-100 text-at-teal-700',   ringColor: 'ring-at-teal-400' },
  OFFICE:     { dot: 'bg-at-cobalt-500', text: 'text-at-cobalt-700', border: 'border-at-cobalt-200', headerBg: 'bg-at-cobalt-50', badge: 'bg-at-cobalt-100 text-at-cobalt-700', ringColor: 'ring-at-cobalt-400' },
  PRODUCTION: { dot: 'bg-at-peach-400', text: 'text-at-peach-700', border: 'border-at-peach-200', headerBg: 'bg-at-peach-50', badge: 'bg-at-peach-100 text-at-peach-700', ringColor: 'ring-at-peach-400' },
}

export function getDailyJobColor(job: string): 'OFFICE' | 'PRODUCTION' {
  const lower = job.toLowerCase()
  if (lower.includes('office') || lower.includes('driver') || lower.includes('checker')) return 'OFFICE'
  return 'PRODUCTION'
}

export function getPiecewiseTypeFromJob(job: string): PiecewiseType | null {
  for (const p of PIECEWISE_PREFIXES) {
    if (job.startsWith(p + ' #')) return p
  }
  return null
}

export function getJobColorConfig(job: string): ColorConfig {
  const candyType = getCandyType(job)
  if (candyType) return JOB_COLOR_CONFIG[candyType]
  return JOB_COLOR_CONFIG[getDailyJobColor(job)]
}

export function classifyJob(job: string): 'piecewise' | 'office' | 'production' {
  if (PIECEWISE_PREFIXES.some((p) => job.startsWith(p + ' #')) || job.startsWith('COMBO #')) return 'piecewise'
  const lower = job.toLowerCase()
  if (lower.includes('office') || lower.includes('driver') || lower.includes('checker')) return 'office'
  return 'production'
}

export const CANDY_CONFIG: Record<
  CandyType,
  {
    dot: string
    text: string
    border: string
    headerBg: string
    badge: string
    cardBorderLeft: string
    ringColor: string
  }
> = {
  KING: {
    dot: 'bg-at-red-500',
    text: 'text-at-red-700',
    border: 'border-at-red-200',
    headerBg: 'bg-at-red-50',
    badge: 'bg-at-red-100 text-at-red-700',
    cardBorderLeft: 'border-l-at-red-500',
    ringColor: 'ring-at-red-400',
  },
  JR: {
    dot: 'bg-at-blue-600',
    text: 'text-at-blue-700',
    border: 'border-at-blue-200',
    headerBg: 'bg-at-blue-50',
    badge: 'bg-at-blue-100 text-at-blue-700',
    cardBorderLeft: 'border-l-at-blue-500',
    ringColor: 'ring-at-blue-400',
  },
  SP: {
    dot: 'bg-at-green-600',
    text: 'text-at-green-700',
    border: 'border-at-green-200',
    headerBg: 'bg-at-green-50',
    badge: 'bg-at-green-100 text-at-green-700',
    cardBorderLeft: 'border-l-at-green-500',
    ringColor: 'ring-at-green-400',
  },
  COMBO: {
    dot: 'bg-at-pink-600',
    text: 'text-at-pink-700',
    border: 'border-at-pink-200',
    headerBg: 'bg-at-pink-50',
    badge: 'bg-at-pink-100 text-at-pink-700',
    cardBorderLeft: 'border-l-at-pink-500',
    ringColor: 'ring-at-pink-400',
  },
  COINS: {
    dot: 'bg-at-yellow-500',
    text: 'text-at-yellow-700',
    border: 'border-at-yellow-200',
    headerBg: 'bg-at-yellow-50',
    badge: 'bg-at-yellow-100 text-at-yellow-700',
    cardBorderLeft: 'border-l-at-yellow-500',
    ringColor: 'ring-at-yellow-400',
  },
  XL: {
    dot: 'bg-at-teal-600',
    text: 'text-at-teal-700',
    border: 'border-at-teal-200',
    headerBg: 'bg-at-teal-50',
    badge: 'bg-at-teal-100 text-at-teal-700',
    cardBorderLeft: 'border-l-at-teal-500',
    ringColor: 'ring-at-teal-400',
  },
}
