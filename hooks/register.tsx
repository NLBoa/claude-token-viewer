// Token viewer: a pane inside Claude that shows token usage on this machine.
// `/tokens` opens it; the desktop app also keeps it as a small widget.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { TokenMetric, TokenView } from '../types'
import { blocks, columnChart, sparkline } from './charts'
import type { Column } from './charts'
import {
  compact,
  dayLabel,
  exact,
  longDayLabel,
  modelLabel,
  monthLabel,
  report,
  share,
  timeLabel,
} from './stats'
import type { Report } from './stats'
import { dayOf, EMPTY_SUMMARY, scan } from './usage'

const PANE = 'tokens'
const TITLE = 'Tokens'

// Change the tag when the summary's fields change: it declines what an
// earlier version stored, which outlives a reload.
const summary = atom({ plugin: 'token-viewer', key: 'summary' } as const, EMPTY_SUMMARY, {
  shape: 'summary-1',
})
const VIEW = { plugin: 'token-viewer', key: 'view' } as const
const METRIC = { plugin: 'token-viewer', key: 'metric' } as const

const VIEWS: { id: TokenView; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'models', label: 'Models' },
]
/** The body columns the pane asks for when it docks beside the chat. */
const PANEL_COLUMNS = 56
const TYPES = ['Input', 'Output', 'Cache write', 'Cache read'] as const
const METER_CELLS = 24

// One read at a time: a second ask while one runs is answered by that one.
let isScanning = false

async function refresh($: EngineInterface): Promise<void> {
  if (isScanning) return
  isScanning = true
  try {
    await update($, summary, was => ({ ...was, isReading: true }))
    const done = await scan($, async partial => {
      await update($, summary, () => partial)
    })
    await update($, summary, () => done)
  } catch {
    await update($, summary, was => ({ ...was, isReading: false }))
  } finally {
    isScanning = false
  }
}

const clamp = (n: number, low: number, high: number): number => Math.min(high, Math.max(low, n))

function dailyColumns(figures: Report): Column[] {
  const last = figures.daily.length - 1

  return figures.daily.map((point, index) => ({
    tick: (last - index) % 7 === 0 ? dayLabel(point.day) : '',
    title: longDayLabel(point.day),
    detail:
      point.value > 0
        ? `${compact(point.value)} tokens${point.isEstimated ? ' (est.)' : ''}`
        : 'No usage',
    value: point.value,
    isEstimated: point.isEstimated,
    isCurrent: index === last,
  }))
}

function monthlyColumns(figures: Report): Column[] {
  // A year of columns at most; the table under the chart lists every month.
  return figures.months.slice(-12).map(month => ({
    tick: monthLabel(month.key),
    title: monthLabel(month.key, true),
    detail: `${compact(month.total)} tokens${month.isEstimated ? ' (part est.)' : ''}`,
    value: month.total,
    isEstimated: false,
    isCurrent: month.key === figures.thisMonth.key,
  }))
}

export const register: Register = (on, options) => {
  // The settings are where a session starts from; the pane's own controls
  // change the view and the measure for the session.
  const startAs = options.startAs === 'widget' || options.startAs === 'closed' ? options.startAs : 'panel'
  const firstView: TokenView =
    options.defaultView === 'monthly' || options.defaultView === 'models'
      ? options.defaultView
      : 'overview'
  const firstMetric: TokenMetric = options.countCacheReads === false ? 'fresh' : 'all'
  const view = atom<'token-viewer', 'view'>(VIEW, firstView)
  const metric = atom<'token-viewer', 'metric'>(METRIC, firstMetric)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tokens',
      description: 'Show token usage: totals, averages, monthly and charts',
    })
    // A terminal would draw the pane above the prompt unasked. Elsewhere it
    // starts as the person set it: docked beside the chat, or as a widget.
    if (e.surface !== 'terminal' && startAs !== 'closed') {
      void $.ui.open(
        startAs === 'widget'
          ? { id: PANE, title: TITLE, placement: 'widget' }
          : { id: PANE, title: TITLE, columns: PANEL_COLUMNS },
      )
    }
    $.clock.after(300, () => void refresh($))

    return next(e)
  })

  on('command.run', { command: 'tokens' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE, columns: PANEL_COLUMNS })
    $.clock.after(0, () => void refresh($))

    return { text: 'Token usage is open in the Tokens pane.' }
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    $.clock.after(500, () => void refresh($))

    return done
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button } = table
    const Svg = 'Svg' in table ? table.Svg : undefined
    // An older Claude Code has no Progress: its rows are drawn in characters.
    const Progress: typeof table.Progress | undefined = table.Progress
    const data = await read($, summary)
    const shown = await read($, view)
    const measure = await read($, metric)
    const today = dayOf(new Date(data.updatedAt > 0 ? data.updatedAt : await $.clock.now()))
    const figures = report(data, measure, today)
    const chartWidth = clamp(Math.round(e.props.bodyColumns * 7.5), 280, 720)
    const thisMonthName = monthLabel(figures.thisMonth.key)

    if (e.props.placement === 'widget') {
      const recent = figures.daily.slice(-14).map(point => point.value)

      return (
        <Box flexDirection="column">
          <Text size="caption" dimColor>
            Tokens in {thisMonthName}
          </Text>
          <Text size="heading" weight="medium">
            {data.updatedAt === 0 ? '...' : compact(figures.thisMonth.total)}
          </Text>
          {Svg !== undefined && data.updatedAt > 0 && (
            <Svg
              source={sparkline(recent, 132, 28)}
              alt={`Daily tokens over the last 14 days, ${compact(figures.total)} in all.`}
            />
          )}
        </Box>
      )
    }

    if (figures.total === 0) {
      return (
        <Box flexDirection="column" gap="md" paddingX="sm">
          {data.isReading || data.updatedAt === 0 ? (
            Progress !== undefined ? (
              <Progress
                label="Reading your usage history"
                value={data.isReading && data.progress > 0 ? data.progress : undefined}
              />
            ) : (
              <Text dimColor>Reading your usage history...</Text>
            )
          ) : (
            <Text dimColor>No token usage found on this machine yet.</Text>
          )}
        </Box>
      )
    }

    // Quiet by design: one headline figure, labels in dim captions, two weights
    // of type, no frames. The figures are the only thing that stands out.
    const label = (text: string) => (
      <Text size="caption" dimColor>
        {text}
      </Text>
    )

    const stat = (name: string, value: string) => (
      <Box flexDirection="column" flexGrow={1} minWidth={12}>
        {label(name)}
        <Text size="heading" weight="medium" tabular>
          {value}
        </Text>
      </Box>
    )

    const meter = (name: string, value: number) => {
      const figure = `${compact(value)} (${share(value, figures.total)})`
      if (Progress !== undefined) {
        return (
          <Progress label={name} value={value} max={Math.max(1, figures.total)} valueText={figure} />
        )
      }
      const filled = figures.total > 0 ? Math.round((value / figures.total) * METER_CELLS) : 0

      return (
        <Box flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" gap="sm">
            <Text>{name}</Text>
            <Text tabular dimColor>
              {figure}
            </Text>
          </Box>
          <Text>
            {'█'.repeat(filled)}
            <Text dimColor>{'░'.repeat(METER_CELLS - filled)}</Text>
          </Text>
        </Box>
      )
    }

    // The controls sit under the figures, quiet: the view in words, the one in
    // use in full ink, and the measure and a refresh beside them.
    const controls = (
      <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" gap="sm">
        <Box flexDirection="row" gap="sm">
          {VIEWS.map(one => (
            <Button key={`view-${one.id}`} plain onPress={() => update($, view, () => one.id)}>
              {shown === one.id ? (
                <Text weight="medium">{one.label}</Text>
              ) : (
                <Text dimColor>{one.label}</Text>
              )}
            </Button>
          ))}
        </Box>
        <Box flexDirection="row" gap="sm">
          <Button
            key="measure"
            plain
            onPress={() => update($, metric, was => (was === 'all' ? 'fresh' : 'all'))}
          >
            <Text dimColor>Cache reads: {measure === 'all' ? 'counted' : 'left out'}</Text>
          </Button>
          <Button key="refresh" plain onPress={() => void $.clock.after(0, () => void refresh($))}>
            <Text dimColor>Refresh</Text>
          </Button>
        </Box>
      </Box>
    )

    const headline = (
      <Box flexDirection="column">
        {label('Total tokens')}
        <Text size="title" weight="medium">
          {compact(figures.total)}
        </Text>
        {label(`${exact(figures.total)} over ${figures.activeDays} active days`)}
      </Box>
    )

    const overview = (
      <Box flexDirection="column" gap="md">
        {headline}
        <Box flexDirection="row" flexWrap="wrap" gap="md">
          {stat(`${thisMonthName} so far`, compact(figures.thisMonth.total))}
          {stat('Per active day', compact(figures.perActiveDay))}
          {stat('Per session', compact(figures.perSession))}
        </Box>
        <Box flexDirection="column" gap="xs">
          {label('Last 30 days')}
          {Svg !== undefined ? (
            <Svg
              source={columnChart({
                columns: dailyColumns(figures),
                width: chartWidth,
                height: 168,
              })}
              alt={
                figures.peak !== undefined
                  ? `Column chart of tokens per day over the last 30 days, peaking at ${compact(figures.peak.value)} on ${dayLabel(figures.peak.day)}.`
                  : 'Column chart of tokens per day over the last 30 days, with no usage.'
              }
              isInteractive
            />
          ) : (
            <Text>{blocks(figures.daily.map(point => point.value))}</Text>
          )}
          {label(
            figures.peak !== undefined
              ? `Peak ${compact(figures.peak.value)} on ${dayLabel(figures.peak.day)}`
              : 'No usage in this period',
          )}
        </Box>
        <Box flexDirection="column" gap="xs">
          {label('By type')}
          {TYPES.slice(0, measure === 'fresh' ? 3 : 4).map((name, index) =>
            meter(name, figures.byType[index] ?? 0),
          )}
        </Box>
      </Box>
    )

    // A row of the months list: the name takes the room, the figures line up.
    const hasPerDay = e.props.bodyColumns >= 50
    const figureCell = (text: string, isHead: boolean) => (
      <Box width={9} justifyContent="flex-end">
        {isHead ? (
          label(text)
        ) : (
          <Text tabular>{text}</Text>
        )}
      </Box>
    )
    const monthRow = (name: string, cells: string[], isHead: boolean) => (
      <Box flexDirection="row" gap="sm">
        <Box flexGrow={1}>{isHead ? label(name) : <Text>{name}</Text>}</Box>
        {cells.map(text => figureCell(text, isHead))}
      </Box>
    )

    const monthly = (
      <Box flexDirection="column" gap="md">
        {headline}
        <Box flexDirection="column" gap="xs">
          {label('By month')}
          {Svg !== undefined ? (
            <Svg
              source={columnChart({
                columns: monthlyColumns(figures),
                width: chartWidth,
                height: 188,
                maxSlot: 64,
                hasValueLabels: true,
              })}
              alt={`Column chart of tokens per month: ${figures.months
                .slice(-12)
                .map(month => `${monthLabel(month.key)} ${compact(month.total)}`)
                .join(', ')}.`}
              isInteractive
            />
          ) : (
            <Text>{blocks(figures.months.map(month => month.total))}</Text>
          )}
        </Box>
        <Box flexDirection="column">
          {monthRow(
            'Month',
            hasPerDay ? ['Tokens', 'Days', 'Per day', 'Sessions'] : ['Tokens', 'Days', 'Sessions'],
            true,
          )}
          {[...figures.months].reverse().map(month => {
            const perDay = month.activeDays > 0 ? compact(month.total / month.activeDays) : '-'
            const cells = [compact(month.total), `${month.activeDays}`, perDay, `${month.sessions}`]

            return monthRow(
              `${monthLabel(month.key, true)}${month.isEstimated ? ' *' : ''}`,
              hasPerDay ? cells : cells.filter((_, index) => index !== 2),
              false,
            )
          })}
        </Box>
        {figures.months.some(month => month.isEstimated) && label('* Includes estimated days.')}
      </Box>
    )

    const models = (
      <Box flexDirection="column" gap="md">
        {headline}
        <Box flexDirection="column" gap="xs">
          {label('By model')}
          {figures.models.map(one => meter(modelLabel(one.model), one.total))}
        </Box>
      </Box>
    )

    const since = figures.firstDay !== undefined ? ` since ${dayLabel(figures.firstDay)}` : ''
    const estimate =
      figures.estimatedThrough !== undefined
        ? ` Days up to ${dayLabel(figures.estimatedThrough)} without transcripts are estimated.`
        : ''
    const status = data.isReading
      ? data.progress > 0 && data.progress < 1
        ? ` Reading history, ${Math.round(data.progress * 100)}%.`
        : ' Updating.'
      : ` Updated ${timeLabel(data.updatedAt)}.`

    return (
      <Box flexDirection="column" gap="md" paddingX="sm">
        {shown === 'monthly' ? monthly : shown === 'models' ? models : overview}
        {controls}
        <Text size="caption" dimColor>
          Claude Code and Cowork sessions on this computer{since}.{estimate}
          {status}
        </Text>
      </Box>
    )
  })
}
