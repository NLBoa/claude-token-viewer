/** Tokens of one model on one day: input, output, cache write, cache read. */
export type TokenRow = [
  input: number,
  output: number,
  cacheWrite: number,
  cacheRead: number,
]

/** What the pane draws from: usage by local day and model. */
export type TokenSummary = {
  /** Local date (YYYY-MM-DD), then model id. */
  days: Record<string, Record<string, TokenRow>>
  /** Dates whose figures are estimates from Claude's stats cache. */
  estimated: string[]
  /** Sessions first seen on each date. */
  sessions: Record<string, number>
  /** When the figures were last read, in epoch milliseconds; 0 before any read. */
  updatedAt: number
  /** How much of a running read is done, from 0 to 1. */
  progress: number
  isReading: boolean
}

export type TokenView = 'overview' | 'monthly' | 'models'

/** `all` counts every token; `fresh` leaves out cache reads. */
export type TokenMetric = 'all' | 'fresh'

declare module 'claude-code' {
  interface PluginState {
    'token-viewer': {
      summary: Shaped<TokenSummary>
      view: TokenView
      metric: TokenMetric
    }
  }
}
