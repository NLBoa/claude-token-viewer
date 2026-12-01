// Reads token usage from the transcripts Claude keeps on this machine.
//
// Every assistant row of a transcript carries the API's usage for its message.
// One message is written as several rows (one per content block) and copied
// into forks and resumed sessions, so a row counts once, by its message id.
// Claude's own stats cache counts every row, which is why it runs high: it is
// used only for days whose transcripts are gone, scaled down by how far it
// overshoots on the days both sources cover.

import type { EngineInterface } from 'claude-code'

import type { TokenRow, TokenSummary } from '../types'

export type Engine = Pick<EngineInterface, 'fs' | 'store' | 'env' | 'clock'>

/** What is kept between sessions: the counts, and how far each file is read. */
export type Ledger = {
  days: Record<string, Record<string, TokenRow>>
  /** Counted tokens by UTC date, to line up with the stats cache's dates. */
  utc: Record<string, number>
  sessions: Record<string, number>
  files: Record<string, [size: number, offset: number]>
}

/** Message and session ids already counted; a message's value is its epoch day. */
export type Seen = {
  ids: Record<string, number>
  sessions: Record<string, number>
}

type StatsCache = {
  dailyModelTokens?: { date: string; tokensByModel: Record<string, number> }[]
  dailyActivity?: { date: string; sessionCount?: number }[]
  modelUsage?: Record<
    string,
    {
      inputTokens?: number
      outputTokens?: number
      cacheCreationInputTokens?: number
      cacheReadInputTokens?: number
    }
  >
}

type Transcript = { path: string; size: number }

const LEDGER_KEY = 'ledger-1'
const SEEN_KEY = 'seen-1'
const CHUNK = 3 * 1024 * 1024
const MARK = '"usage":{'
const MAX_IDS = 40_000
const KEPT_IDS = 30_000
const DAY_MS = 86_400_000
/** How far the stats cache overshoots when no day is in both sources. */
const USUAL_OVERSHOOT = 2.3

export const EMPTY_SUMMARY: TokenSummary = {
  days: {},
  estimated: [],
  sessions: {},
  updatedAt: 0,
  progress: 0,
  isReading: false,
}

const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`)

/** The local calendar date of a moment, as YYYY-MM-DD. */
export const dayOf = (moment: Date): string =>
  `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function addRow(
  days: Record<string, Record<string, TokenRow>>,
  day: string,
  model: string,
  row: TokenRow,
): void {
  const models = (days[day] ??= {})
  const have = models[model]
  if (have === undefined) {
    models[model] = [row[0], row[1], row[2], row[3]]

    return
  }
  have[0] += row[0]
  have[1] += row[1]
  have[2] += row[2]
  have[3] += row[3]
}

/**
 * Counts one transcript line if it is an assistant message not counted before.
 */
export function countLine(line: string, ledger: Ledger, seen: Seen): void {
  let entry: unknown
  try {
    entry = JSON.parse(line)
  } catch {
    return
  }
  if (!isRecord(entry) || entry.type !== 'assistant') return
  const message = entry.message
  if (!isRecord(message) || !isRecord(message.usage)) return
  const { id, model, usage } = message
  if (typeof id !== 'string' || typeof model !== 'string') return
  if (model.startsWith('<') || seen.ids[id] !== undefined) return
  const at = new Date(typeof entry.timestamp === 'string' ? entry.timestamp : NaN)
  if (Number.isNaN(at.getTime())) return

  const row: TokenRow = [
    count(usage.input_tokens),
    count(usage.output_tokens),
    count(usage.cache_creation_input_tokens),
    count(usage.cache_read_input_tokens),
  ]
  const day = dayOf(at)
  const utcDay = at.toISOString().slice(0, 10)
  seen.ids[id] = Math.floor(at.getTime() / DAY_MS)
  addRow(ledger.days, day, model, row)
  ledger.utc[utcDay] = (ledger.utc[utcDay] ?? 0) + row[0] + row[1] + row[2] + row[3]

  const session = entry.sessionId
  if (typeof session === 'string' && seen.sessions[session] === undefined) {
    seen.sessions[session] = 1
    ledger.sessions[day] = (ledger.sessions[day] ?? 0) + 1
  }
}

/**
 * Hands every whole line of `blob` that holds a usage record to `take`, and
 * returns the unfinished line at its end. Lines without one are never copied,
 * so a tool result of several megabytes costs a search and nothing else.
 */
export function takeLines(blob: string, take: (line: string) => void): string {
  const lastNewline = blob.lastIndexOf('\n')
  if (lastNewline < 0) return blob
  let from = 0
  for (;;) {
    const hit = blob.indexOf(MARK, from)
    if (hit < 0 || hit > lastNewline) break
    const start = blob.lastIndexOf('\n', hit) + 1
    const end = blob.indexOf('\n', hit)
    take(blob.slice(start, end))
    from = end + 1
  }

  return blob.slice(lastNewline + 1)
}

async function entriesOf($: Engine, dir: string) {
  try {
    return await $.fs.list(dir)
  } catch {
    return []
  }
}

async function transcriptsUnder(
  $: Engine,
  dir: string,
  depth: number,
  found: Transcript[],
): Promise<void> {
  const entries = await entriesOf($, dir)
  const below: Promise<void>[] = []
  for (const entry of entries) {
    const path = `${dir}/${entry.name}`
    if (entry.kind === 'dir') {
      if (depth > 0) below.push(transcriptsUnder($, path, depth - 1, found))
    } else if (entry.kind === 'file' && entry.name.endsWith('.jsonl')) {
      found.push({ path, size: entry.size })
    }
  }
  await Promise.all(below)
}

async function foldersUnder($: Engine, dir: string): Promise<string[]> {
  const entries = await entriesOf($, dir)

  return entries.filter(one => one.kind === 'dir').map(one => `${dir}/${one.name}`)
}

/**
 * Every transcript on this machine: Claude Code's (a project's sessions and
 * their subagents), and those of Cowork tasks the desktop app ran here.
 */
async function findTranscripts($: Engine, home: string, config: string): Promise<Transcript[]> {
  const found: Transcript[] = []
  await transcriptsUnder($, `${config}/projects`, 3, found)

  const cowork = `${home}/Library/Application Support/Claude/local-agent-mode-sessions`
  for (const account of await foldersUnder($, cowork)) {
    for (const workspace of await foldersUnder($, account)) {
      for (const task of await foldersUnder($, workspace)) {
        await transcriptsUnder($, `${task}/.claude/projects`, 3, found)
      }
    }
  }

  return found
}

async function readStats($: Engine, config: string): Promise<StatsCache> {
  try {
    const parsed: unknown = JSON.parse(await $.fs.read(`${config}/stats-cache.json`))

    return isRecord(parsed) ? (parsed as StatsCache) : {}
  } catch {
    return {}
  }
}

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  const upper = sorted[middle] ?? 0

  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? upper) + upper) / 2
}

/**
 * The ledger as the pane reads it, with the days only the stats cache knows
 * added as estimates.
 */
export function summarise(
  ledger: Ledger,
  stats: StatsCache,
  now: number,
  progress: number,
  isReading: boolean,
): TokenSummary {
  const days: Record<string, Record<string, TokenRow>> = {}
  for (const [day, models] of Object.entries(ledger.days)) {
    for (const [model, row] of Object.entries(models)) addRow(days, day, model, row)
  }
  const sessions = { ...ledger.sessions }
  const estimated: string[] = []
  const cached = stats.dailyModelTokens ?? []

  const overshoots: number[] = []
  for (const day of cached) {
    const counted = ledger.utc[day.date]
    const raw = Object.values(day.tokensByModel ?? {}).reduce((sum, n) => sum + count(n), 0)
    if (counted !== undefined && counted > 0 && raw >= counted) overshoots.push(raw / counted)
  }
  const overshoot = median(overshoots) ?? USUAL_OVERSHOOT

  const sessionsOn = new Map<string, number>()
  for (const day of stats.dailyActivity ?? []) sessionsOn.set(day.date, count(day.sessionCount))

  for (const day of cached) {
    if (ledger.utc[day.date] !== undefined) continue
    let hasTokens = false
    for (const [model, raw] of Object.entries(day.tokensByModel ?? {})) {
      const total = count(raw) / overshoot
      if (total <= 0 || model.startsWith('<')) continue
      const mix = stats.modelUsage?.[model]
      const parts: TokenRow = [
        count(mix?.inputTokens),
        count(mix?.outputTokens),
        count(mix?.cacheCreationInputTokens),
        count(mix?.cacheReadInputTokens),
      ]
      const whole = parts[0] + parts[1] + parts[2] + parts[3]
      const row: TokenRow =
        whole > 0
          ? [
              Math.round((total * parts[0]) / whole),
              Math.round((total * parts[1]) / whole),
              Math.round((total * parts[2]) / whole),
              Math.round((total * parts[3]) / whole),
            ]
          : [0, 0, 0, Math.round(total)]
      addRow(days, day.date, model, row)
      hasTokens = true
    }
    if (!hasTokens) continue
    estimated.push(day.date)
    sessions[day.date] = (sessions[day.date] ?? 0) + (sessionsOn.get(day.date) ?? 0)
  }

  return { days, estimated, sessions, updatedAt: now, progress, isReading }
}

function asLedger(value: unknown): Ledger {
  if (isRecord(value) && isRecord(value.days) && isRecord(value.files)) {
    return {
      days: value.days as Ledger['days'],
      utc: isRecord(value.utc) ? (value.utc as Ledger['utc']) : {},
      sessions: isRecord(value.sessions) ? (value.sessions as Ledger['sessions']) : {},
      files: value.files as Ledger['files'],
    }
  }

  return { days: {}, utc: {}, sessions: {}, files: {} }
}

function asSeen(value: unknown): Seen {
  if (isRecord(value) && isRecord(value.ids) && isRecord(value.sessions)) {
    return { ids: value.ids as Seen['ids'], sessions: value.sessions as Seen['sessions'] }
  }

  return { ids: {}, sessions: {} }
}

/** Forgets the oldest message ids once there are too many to keep. */
function trim(seen: Seen): void {
  const ids = Object.entries(seen.ids)
  if (ids.length <= MAX_IDS) return
  ids.sort((a, b) => b[1] - a[1])
  seen.ids = Object.fromEntries(ids.slice(0, KEPT_IDS))
}

const encoder = new TextEncoder()

/** Reads `file` from `offset` to its end, and answers where the next read starts. */
async function readTranscript(
  $: Engine,
  file: Transcript,
  offset: number,
  ledger: Ledger,
  seen: Seen,
  onBytes: (bytes: number) => Promise<void>,
): Promise<number> {
  let at = offset
  let carry = ''
  const take = (line: string): void => countLine(line, ledger, seen)
  while (at < file.size) {
    const length = Math.min(CHUNK, file.size - at)
    const text = await $.fs.read(file.path, { offset: at, length })
    at += length
    carry = takeLines(carry === '' ? text : carry + text, take)
    await onBytes(length)
  }

  // A row still being written has no newline yet: read it again next time.
  return carry === '' ? file.size : Math.max(0, file.size - encoder.encode(carry).length)
}

/**
 * Brings the ledger up to date with the transcripts on disk, reading only what
 * was appended since the last scan, and answers the summary. `report` is handed
 * a partial summary about once a second while a long read runs.
 */
export async function scan(
  $: Engine,
  report: (partial: TokenSummary) => Promise<void>,
): Promise<TokenSummary> {
  const home = (await $.env.get('HOME')) ?? ''
  const config = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${home}/.claude`
  const ledger = asLedger(await $.store.get(LEDGER_KEY))
  const seen = asSeen(await $.store.get(SEEN_KEY))
  const stats = await readStats($, config)
  const transcripts = await findTranscripts($, home, config)

  const pending: { file: Transcript; offset: number }[] = []
  let bytesToRead = 0
  for (const file of transcripts) {
    const known = ledger.files[file.path]
    if (known !== undefined && known[0] === file.size) continue
    // A file shorter than it was has been rewritten: start it over. Its
    // messages are already in `seen`, so none counts twice.
    const offset = known !== undefined && file.size > known[0] ? known[1] : 0
    pending.push({ file, offset })
    bytesToRead += file.size - offset
  }

  let bytesRead = 0
  let reportedAt = await $.clock.now()
  let savedAt = reportedAt
  const save = async (): Promise<void> => {
    trim(seen)
    await $.store.set(LEDGER_KEY, ledger)
    await $.store.set(SEEN_KEY, seen)
  }

  for (const { file, offset } of pending) {
    const next = await readTranscript($, file, offset, ledger, seen, async bytes => {
      bytesRead += bytes
      const now = await $.clock.now()
      if (now - reportedAt < 1000) return
      reportedAt = now
      await report(summarise(ledger, stats, now, bytesRead / Math.max(1, bytesToRead), true))
    })
    ledger.files[file.path] = [file.size, next]
    const now = await $.clock.now()
    if (now - savedAt > 10_000) {
      savedAt = now
      await save()
    }
  }

  // A transcript Claude has cleaned up keeps its counts and loses its bookmark.
  const present = new Set(transcripts.map(one => one.path))
  let hasGone = false
  for (const path of Object.keys(ledger.files)) {
    if (present.has(path)) continue
    delete ledger.files[path]
    hasGone = true
  }
  if (pending.length > 0 || hasGone) await save()

  return summarise(ledger, stats, await $.clock.now(), 1, false)
}
