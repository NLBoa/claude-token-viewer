// The charts, as SVG documents. A surface draws an Svg isolated from its page,
// so the app's own colors never reach the markup: the ink of the axis and the
// bars is one gray that reads on a light and a dark surface alike, and the
// tooltip carries its own ground (dark where the frame reports dark). Clay is
// Claude's color and is held back for one mark: the column that is now.

import { compact } from './stats'

export type Column = {
  /** The tick under the column; empty for none. */
  tick: string
  /** The tooltip's two lines. */
  title: string
  detail: string
  value: number
  isEstimated: boolean
  /** The column for today or this month: the one drawn in clay. */
  isCurrent?: boolean
}

export type ColumnChart = {
  columns: Column[]
  /** CSS pixels. */
  width: number
  height: number
  /** The widest a column's slot may be; absent, the plot is shared evenly. */
  maxSlot?: number
  /** Prints each value on its column's cap: for a handful of columns only. */
  hasValueLabels?: boolean
}

const INK = '#898781'
const ACCENT = '#d97757'
const FONT = 'system-ui,-apple-system,"Segoe UI",sans-serif'
const BAR_MAX = 24
const CORNER = 4

const STYLE =
  `<style>` +
  `text{font:11px ${FONT};fill:${INK}}` +
  `.grid{stroke:${INK};stroke-opacity:.2}` +
  `.base{stroke:${INK};stroke-opacity:.55}` +
  `.bar{fill:${INK}}` +
  `.est{fill:${INK};fill-opacity:.45}` +
  `.now{fill:${ACCENT}}` +
  `.band{fill:${INK};fill-opacity:0}` +
  `.col:hover .band{fill-opacity:.14}` +
  `.tip{visibility:hidden;pointer-events:none}` +
  `.col:hover .tip{visibility:visible}` +
  `.ground{fill:#fff;stroke:#0b0b0b;stroke-opacity:.14}` +
  `.tip .title{fill:#52514e}` +
  `.tip .detail{fill:#0b0b0b;font-weight:600}` +
  `@media (prefers-color-scheme:dark){` +
  `.ground{fill:#30302e;stroke:#fff;stroke-opacity:.16}` +
  `.tip .title{fill:#c3c2b7}` +
  `.tip .detail{fill:#f0efec}}` +
  `</style>`

const escape = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const px = (n: number): string => `${Math.round(n * 10) / 10}`

/** The top of a scale of at most three clean steps that holds `max`. */
export function scaleOf(max: number): { top: number; step: number } {
  if (max <= 0) return { top: 1, step: 1 }
  const magnitude = 10 ** Math.floor(Math.log10(max))
  for (const factor of [0.5, 1, 2, 2.5, 5, 10]) {
    const step = factor * magnitude
    if (max / step <= 3) return { top: Math.ceil(max / step) * step, step }
  }

  return { top: 10 * magnitude, step: 10 * magnitude }
}

/** A column that is square on the baseline and rounded at its data end. */
function bar(x: number, y: number, width: number, height: number, kind: string): string {
  const r = Math.min(CORNER, width / 2, height)
  const d =
    `M${px(x)} ${px(y + height)}V${px(y + r)}Q${px(x)} ${px(y)} ${px(x + r)} ${px(y)}` +
    `H${px(x + width - r)}Q${px(x + width)} ${px(y)} ${px(x + width)} ${px(y + r)}V${px(y + height)}Z`

  return `<path class="${kind}" d="${d}"/>`
}

/** Columns over time, with a tooltip on each. */
export function columnChart(chart: ColumnChart): string {
  const { columns, width, height } = chart
  const left = 38
  const right = 8
  const top = chart.hasValueLabels === true ? 22 : 10
  const bottom = 22
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const baseline = top + plotHeight
  const slot = Math.min(plotWidth / Math.max(1, columns.length), chart.maxSlot ?? Infinity)
  const barWidth = Math.max(2, Math.min(BAR_MAX, slot - 2))
  const { top: scaleTop, step } = scaleOf(Math.max(0, ...columns.map(one => one.value)))
  const yOf = (value: number): number => baseline - (value / scaleTop) * plotHeight

  let grid = ''
  for (let value = step; value <= scaleTop * 1.0001; value += step) {
    const y = px(yOf(value))
    grid +=
      `<line class="grid" x1="${left}" x2="${px(width - right)}" y1="${y}" y2="${y}"/>` +
      `<text x="${left - 6}" y="${y}" dy="3.5" text-anchor="end">${compact(value)}</text>`
  }
  grid +=
    `<text x="${left - 6}" y="${px(baseline)}" dy="3.5" text-anchor="end">0</text>` +
    `<line class="base" x1="${left}" x2="${px(width - right)}" y1="${px(baseline)}" y2="${px(baseline)}"/>`

  let bars = ''
  let ticks = ''
  let hovers = ''
  columns.forEach((column, index) => {
    const center = left + slot * (index + 0.5)
    const x = center - barWidth / 2
    // A day with any usage shows, however small it is beside the peak.
    const tall = column.value > 0 ? Math.max(2, baseline - yOf(column.value)) : 0
    if (tall > 0) {
      const kind = column.isCurrent === true ? 'now' : column.isEstimated ? 'est' : 'bar'
      bars += bar(x, baseline - tall, barWidth, tall, kind)
      if (chart.hasValueLabels === true) {
        bars += `<text x="${px(center)}" y="${px(baseline - tall - 6)}" text-anchor="middle">${compact(column.value)}</text>`
      }
    }
    if (column.tick !== '') {
      const isLast = index === columns.length - 1 && slot < 40
      ticks += `<text x="${px(isLast ? x + barWidth : center)}" y="${px(baseline + 15)}" text-anchor="${isLast ? 'end' : 'middle'}">${escape(column.tick)}</text>`
    }

    // The tooltip stands beside its column, never over it, and inside the frame.
    const tipWidth = Math.max(column.title.length, column.detail.length) * 6.4 + 20
    const tipHeight = 40
    const isLeftHalf = center < left + plotWidth / 2
    const wanted = isLeftHalf ? center + slot / 2 + 6 : center - slot / 2 - 6 - tipWidth
    const tipX = Math.max(2, Math.min(width - tipWidth - 2, wanted))
    const tipY = Math.max(2, Math.min(baseline - tipHeight - 4, baseline - tall - tipHeight / 2))
    hovers +=
      `<g class="col">` +
      `<rect class="band" x="${px(center - slot / 2)}" y="${top}" width="${px(slot)}" height="${px(plotHeight)}"/>` +
      `<g class="tip">` +
      `<rect class="ground" x="${px(tipX)}" y="${px(tipY)}" width="${px(tipWidth)}" height="${tipHeight}" rx="6"/>` +
      `<text class="title" x="${px(tipX + 10)}" y="${px(tipY + 16)}">${escape(column.title)}</text>` +
      `<text class="detail" x="${px(tipX + 10)}" y="${px(tipY + 31)}">${escape(column.detail)}</text>` +
      `</g></g>`
  })

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    STYLE +
    grid +
    bars +
    ticks +
    hovers +
    `</svg>`
  )
}

/** A row of bare columns, for a glance: no axis, no labels, the last in clay. */
export function sparkline(values: number[], width: number, height: number): string {
  const slot = width / Math.max(1, values.length)
  const barWidth = Math.max(2, Math.min(BAR_MAX, slot - 2))
  const max = Math.max(1, ...values)
  let bars = ''
  values.forEach((value, index) => {
    const tall = value > 0 ? Math.max(2, (value / max) * (height - 1)) : 0
    const x = slot * (index + 0.5) - barWidth / 2
    bars +=
      tall > 0
        ? bar(x, height - tall, barWidth, tall, index === values.length - 1 ? 'now' : 'bar')
        : `<rect x="${px(x)}" y="${height - 1}" width="${px(barWidth)}" height="1" fill="${INK}" fill-opacity=".35"/>`
  })

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    `<style>.bar{fill:${INK}}.now{fill:${ACCENT}}</style>${bars}</svg>`
  )
}

const BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']

/** The same columns in block characters, for a surface with no Svg. */
export function blocks(values: number[]): string {
  const max = Math.max(1, ...values)

  return values
    .map(value =>
      value <= 0 ? ' ' : (BLOCKS[Math.min(7, Math.floor((value / max) * 7.999))] ?? '█'),
    )
    .join('')
}
