// Turns the summary into the figures the pane shows, and formats them.

import type { TokenMetric, TokenRow, TokenSummary } from '../types'

export type DayPoint = { day: string; value: number; isEstimated: boolean }

export type MonthPoint = {
  /** YYYY-MM */
  key: string
  total: number
  activeDays: number
  sessions: number
  isEstimated: boolean
}

export type ModelPoint = { model: string; total: number }

export type Report = {
  total: number
  /** Input, output, cache write, cache read; cache read is 0 under `fresh`. */
  byType: TokenRow
  activeDays: number
  sessions: number
  firstDay: string | undefined
  perActiveDay: number
  perSession: number
  /** The last 30 calendar days, today last, quiet days included. */
  daily: DayPoint[]
  peak: DayPoint | undefined
  /** Every month from the first with usage to this one. */
  months: MonthPoint[]
  thisMonth: MonthPoint
  lastMonth: MonthPoint | undefined
  /** Most used first; past six, the rest are one `Other`. */
  models: ModelPoint[]
  /** The latest date whose figures are an estimate. */
  estimatedThrough: string | undefined
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const UNITS = ['', 'K', 'M', 'B', 'T']
const DAY_MS = 86_400_000
const MODELS_SHOWN = 6

const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`)

/** A row's tokens under the metric: all of them, or all but cache reads. */
export const amount = (row: TokenRow, metric: TokenMetric): number =>
  row[0] + row[1] + row[2] + (metric === 'all' ? row[3] : 0)

const utcOf = (day: string): number => {
  const [year = 1970, month = 1, date = 1] = day.split('-').map(Number)

  return Date.UTC(year, month - 1, date)
}

const dayFromUtc = (ms: number): string => {
  const at = new Date(ms)

  return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`
}

/** `day` moved by a number of calendar days. */
export const shiftDay = (day: string, by: number): string => dayFromUtc(utcOf(day) + by * DAY_MS)

const nextMonth = (key: string): string => {
  const [year = 1970, month = 1] = key.split('-').map(Number)

  return month === 12 ? `${year + 1}-01` : `${year}-${pad(month + 1)}`
}

/** `Nov 21` */
export const dayLabel = (day: string): string => {
  const [, month = 1, date = 1] = day.split('-').map(Number)

  return `${MONTHS[month - 1] ?? ''} ${date}`
}

/** `Sat, Nov 21` */
export const longDayLabel = (day: string): string =>
  `${WEEKDAYS[new Date(utcOf(day)).getUTCDay()] ?? ''}, ${dayLabel(day)}`

/** `Nov`, or `Nov 2026` with the year. */
export const monthLabel = (key: string, withYear = false): string => {
  const [year = 1970, month = 1] = key.split('-').map(Number)
  const name = MONTHS[month - 1] ?? ''

  return withYear ? `${name} ${year}` : name
}

/** `3:42 PM` */
export const timeLabel = (ms: number): string => {
  const at = new Date(ms)
  const hours = at.getHours()

  return `${hours % 12 === 0 ? 12 : hours % 12}:${pad(at.getMinutes())} ${hours < 12 ? 'AM' : 'PM'}`
}

/** A count a person reads at a glance: 842, 12.9K, 413M, 5.61B. */
export function compact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  let value = n
  let unit = 0
  while (value >= 999.5 && unit < UNITS.length - 1) {
    value /= 1000
    unit += 1
  }
  if (unit === 0) return `${Math.round(value)}`
  const digits = value >= 99.95 ? 0 : value >= 9.995 ? 1 : 2
  const text = value.toFixed(digits)

  return `${text.includes('.') ? text.replace(/\.?0+$/, '') : text}${UNITS[unit] ?? ''}`
}

/** The whole count with separators: 5,612,004,311. */
export const exact = (n: number): string =>
  `${Math.round(n)}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/** A share of a whole: 98%, 4.2%, <0.1%. */
export function share(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return '0%'
  const percent = (part / whole) * 100
  if (percent < 0.1) return '<0.1%'

  return percent < 10 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`
}

/** `claude-opus-5-5` reads `Opus 5.5`; an id of another form is left as it is. */
export function modelLabel(model: string): string {
  if (model === 'other') return 'Other'
  const parts = model
    .replace(/^claude-/, '')
    .replace(/-\d{8}$/, '')
    .split('-')
  const words = parts.filter(part => !/^\d+$/.test(part))
  const numbers = parts.filter(part => /^\d+$/.test(part))
  if (words.length === 0) return model
  const name = words.map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')

  return numbers.length > 0 ? `${name} ${numbers.join('.')}` : name
}

const emptyMonth = (key: string): MonthPoint => ({
  key,
  total: 0,
  activeDays: 0,
  sessions: 0,
  isEstimated: false,
})

/** Every figure the pane draws, under one metric, as of the local date `today`. */
export function report(summary: TokenSummary, metric: TokenMetric, today: string): Report {
  const estimated = new Set(summary.estimated)
  const byType: TokenRow = [0, 0, 0, 0]
  const byDay = new Map<string, number>()
  const byModel = new Map<string, number>()
  const byMonth = new Map<string, MonthPoint>()
  let total = 0

  for (const [day, models] of Object.entries(summary.days)) {
    let dayTotal = 0
    for (const [model, row] of Object.entries(models)) {
      const value = amount(row, metric)
      dayTotal += value
      byModel.set(model, (byModel.get(model) ?? 0) + value)
      byType[0] += row[0]
      byType[1] += row[1]
      byType[2] += row[2]
      if (metric === 'all') byType[3] += row[3]
    }
    if (dayTotal <= 0) continue
    total += dayTotal
    byDay.set(day, dayTotal)
    const key = day.slice(0, 7)
    const month = byMonth.get(key) ?? emptyMonth(key)
    month.total += dayTotal
    month.activeDays += 1
    month.isEstimated ||= estimated.has(day)
    byMonth.set(key, month)
  }

  let sessions = 0
  for (const [day, started] of Object.entries(summary.sessions)) {
    sessions += started
    const month = byMonth.get(day.slice(0, 7))
    if (month !== undefined) month.sessions += started
  }

  const activeDays = byDay.size
  const firstDay = [...byDay.keys()].sort()[0]

  const daily: DayPoint[] = []
  for (let back = 29; back >= 0; back -= 1) {
    const day = shiftDay(today, -back)
    daily.push({ day, value: byDay.get(day) ?? 0, isEstimated: estimated.has(day) })
  }
  let peak: DayPoint | undefined
  for (const point of daily) {
    if (point.value > 0 && (peak === undefined || point.value > peak.value)) peak = point
  }

  const thisKey = today.slice(0, 7)
  const months: MonthPoint[] = []
  for (let key = firstDay?.slice(0, 7) ?? thisKey; key <= thisKey; key = nextMonth(key)) {
    months.push(byMonth.get(key) ?? emptyMonth(key))
  }
  const thisMonth = months[months.length - 1] ?? emptyMonth(thisKey)
  const lastMonth = months[months.length - 2]

  const ranked = [...byModel.entries()]
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([model, value]) => ({ model, total: value }))
  const models = ranked.slice(0, MODELS_SHOWN)
  const rest = ranked.slice(MODELS_SHOWN).reduce((sum, one) => sum + one.total, 0)
  if (rest > 0) models.push({ model: 'other', total: rest })

  return {
    total,
    byType,
    activeDays,
    sessions,
    firstDay,
    perActiveDay: activeDays > 0 ? total / activeDays : 0,
    perSession: sessions > 0 ? total / sessions : 0,
    daily,
    peak,
    months,
    thisMonth,
    lastMonth,
    models,
    estimatedThrough: [...estimated].sort().pop(),
  }
}
