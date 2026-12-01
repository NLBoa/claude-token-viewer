import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { blocks, columnChart, scaleOf } from '../hooks/charts'
import { compact, modelLabel, report, share } from '../hooks/stats'
import { countLine, summarise, takeLines } from '../hooks/usage'
import type { Ledger, Seen } from '../hooks/usage'

const HOME = '/home/me'
const PROJECT = `${HOME}/.claude/projects/-work-app`
const NOW = Date.parse('2026-12-01T17:00:00Z')

const row = (id: string, usage: [number, number, number, number], session = 's1') =>
  JSON.stringify({
    type: 'assistant',
    sessionId: session,
    timestamp: '2026-11-20T15:00:00.000Z',
    message: {
      id,
      model: 'claude-opus-5-5',
      usage: {
        input_tokens: usage[0],
        output_tokens: usage[1],
        cache_creation_input_tokens: usage[2],
        cache_read_input_tokens: usage[3],
      },
    },
  })

// One message written as two rows, a second message, a user row that quotes a
// usage record inside its text, and a row still being written.
const TRANSCRIPT = [
  row('msg_a', [10, 200, 3000, 40000]),
  row('msg_a', [10, 200, 3000, 40000]),
  JSON.stringify({ type: 'user', message: { content: '{"usage":{"input_tokens":999}}' } }),
  row('msg_b', [5, 100, 0, 60000]),
  '{"type":"assistant","message":{"id":"msg_c","usage":{"input_tok',
].join('\n')

const PANE = {
  plugin: 'token-viewer',
  component: 'Pane',
  requestId: 'tokens',
  props: {
    title: 'Tokens',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

/** A disk of one project with one transcript, a clock, a store and a home. */
function world(on: On, opened: unknown[] = []) {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  mock.env(on, { HOME })
  on('command.register', () => ({ value: { command: 'tokens' } }))
  on('ui.open', (_, e) => {
    opened.push({ placement: e.placement, columns: e.columns })

    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.list', (_, e) => {
    const file = { kind: 'file', size: TRANSCRIPT.length, mtimeMs: NOW, isLink: false } as const
    const dir = { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } as const
    if (e.path === `${HOME}/.claude/projects`) return { value: [{ name: '-work-app', ...dir }] }
    if (e.path === PROJECT) return { value: [{ name: 'one.jsonl', ...file }] }

    return { value: [] }
  })
  on('fs.read', (_, e) => {
    if (e.path !== `${PROJECT}/one.jsonl`) return { value: '{}' }
    const from = e.offset ?? 0

    return { value: TRANSCRIPT.slice(from, from + (e.length ?? TRANSCRIPT.length)) }
  })

  return clock
}

test('figures read at a glance', () => {
  expect(compact(842)).toBe('842')
  expect(compact(12_940)).toBe('12.9K')
  expect(compact(413_000_000)).toBe('413M')
  expect(compact(5_610_000_000)).toBe('5.61B')
  expect(compact(999_960)).toBe('1M')
  expect(share(1, 10_000)).toBe('<0.1%')
  expect(share(42, 1000)).toBe('4.2%')
  expect(modelLabel('claude-opus-5-5')).toBe('Opus 5.5')
  expect(modelLabel('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5')
  expect(scaleOf(243_000_000)).toEqual({ top: 300_000_000, step: 100_000_000 })
  expect(blocks([0, 1, 8])).toBe(' ▁█')
})

test('a message counts once, whatever rows and files repeat it', () => {
  const ledger: Ledger = { days: {}, utc: {}, sessions: {}, files: {} }
  const seen: Seen = { ids: {}, sessions: {} }
  const rest = takeLines(`${TRANSCRIPT}`, line => countLine(line, ledger, seen))
  takeLines(`${row('msg_a', [10, 200, 3000, 40000], 's2')}\n`, line =>
    countLine(line, ledger, seen),
  )

  expect(rest.startsWith('{"type":"assistant","message":{"id":"msg_c"')).toBe(true)
  expect(ledger.utc['2026-11-20']).toBe(103_315)
  expect(Object.values(ledger.sessions)).toEqual([1])

  const figures = report(summarise(ledger, {}, NOW, 1, false), 'all', '2026-12-01')
  expect(figures.total).toBe(103_315)
  expect(figures.byType).toEqual([15, 300, 3000, 100_000])
  expect(figures.activeDays).toBe(1)
  expect(figures.daily).toHaveLength(30)
  expect(report(summarise(ledger, {}, NOW, 1, false), 'fresh', '2026-12-01').total).toBe(3315)
})

test('days only the stats cache knows are scaled down to estimates', () => {
  const ledger: Ledger = {
    days: { '2026-11-20': { 'claude-opus-5-5': [0, 0, 0, 100] } },
    utc: { '2026-11-20': 100 },
    sessions: {},
    files: {},
  }
  const summary = summarise(
    ledger,
    {
      dailyModelTokens: [
        { date: '2026-10-10', tokensByModel: { 'claude-opus-5-5': 500 } },
        { date: '2026-11-20', tokensByModel: { 'claude-opus-5-5': 250 } },
      ],
      dailyActivity: [{ date: '2026-10-10', sessionCount: 2 }],
      modelUsage: { 'claude-opus-5-5': { outputTokens: 1, cacheReadInputTokens: 3 } },
    },
    NOW,
    1,
    false,
  )

  // The cache says 250 where 100 were counted, so its 500 stand for 200.
  expect(summary.estimated).toEqual(['2026-10-10'])
  expect(summary.days['2026-10-10']).toEqual({ 'claude-opus-5-5': [0, 50, 0, 150] })
  expect(summary.sessions['2026-10-10']).toBe(2)
})

test('a chart is one bounded SVG with a tooltip for each column', () => {
  const svg = columnChart({
    width: 400,
    height: 160,
    columns: [
      { tick: 'Nov 1', title: 'Sun, Nov 1', detail: '5 <tokens>', value: 5, isEstimated: false },
      { tick: '', title: 'Mon, Nov 2', detail: 'No usage', value: 0, isEstimated: false },
    ],
  })

  expect(svg.startsWith('<svg ')).toBe(true)
  expect(svg.length).toBeLessThan(131_072)
  expect(svg.match(/class="col"/g)).toHaveLength(2)
  expect(svg.match(/class="bar"/g)).toHaveLength(1)
  expect(svg.includes('5 &lt;tokens&gt;')).toBe(true)
})

test('the pane shows what the transcripts add up to, on every surface', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1000)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(await ui.find({ type: 'Text', text: /103,315/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Last 30 days/ })).toBeDefined()
    await ui.unmount()
  }
})

test('the views and the measure switch from their buttons', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1000)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: 'view-monthly' })
    expect(await ui.find({ type: 'Text', text: /By month/ })).toBeDefined()
    await ui.press({ key: 'view-models' })
    expect(await ui.find({ type: 'Text', text: /By model/ })).toBeDefined()
    await ui.press({ key: 'view-overview' })
    await ui.press({ key: 'measure' })
    expect(await ui.find({ type: 'Text', text: /3,315/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Cache reads: left out/ })).toBeDefined()
    await ui.press({ key: 'measure' })
    await ui.unmount()
  }
})

test('minimized, the pane is a glance at this month', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1000)

  const ui = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, placement: 'widget', anchoredEdges: [] },
    surface: 'desktop',
  })

  expect(await ui.find({ type: 'Text', text: /Tokens in Dec/ })).toBeDefined()
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(0)
  await ui.unmount()
})

test('a summary an earlier version stored is declined', async ($, on) => {
  mock.clock(on, { now: NOW })
  on('state.get', () => ({ value: { value: { total: 5 }, version: 1 } }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect(await ui.find({ type: 'Text', text: /103,315/ })).toBeUndefined()
  await ui.unmount()
})

test('the settings choose how a session starts', { options: { startAs: 'widget', defaultView: 'models', countCacheReads: false } }, async ($, on) => {
  const opened: unknown[] = []
  const clock = world(on, opened)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  // An engine without widgets drops the placement; either way no dock width is asked for.
  expect(opened).toHaveLength(1)
  expect(opened[0]).toEqual(expect.objectContaining({ columns: undefined }))
  expect(await ui.find({ type: 'Text', text: /By model/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Cache reads: left out/ })).toBeDefined()
  await ui.unmount()
})

test('by default a session docks the pane beside the chat', async ($, on) => {
  const opened: unknown[] = []
  world(on, opened)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  expect(opened).toEqual([{ placement: undefined, columns: 56 }])
})
