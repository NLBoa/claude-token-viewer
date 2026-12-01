# Token viewer for Claude

A mod for Claude Code and the Claude desktop app that adds a **Tokens** pane beside the chat. It shows how many tokens your sessions on this computer have used: the total, this month so far, the average per active day and per session, a 30-day chart, a month-by-month view and a split by model.

Everything is read from the transcripts Claude already keeps on your computer. Nothing is sent anywhere.

## Install

At the prompt of a terminal session:

```
/plugin install token-viewer --marketplace NLBoa/claude-token-viewer
```

From a shell:

```
claude plugin install token-viewer --marketplace NLBoa/claude-token-viewer
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `NLBoa/claude-token-viewer`, then Add plugin.

Answer `y` to add the marketplace, then pick a scope (the user scope loads the mod in every session).

## Use

- Type `/tokens` to open the pane. In the desktop app it opens beside the chat when a session starts.
- **Overview** shows the totals, the last 30 days and the split by kind of token. **Monthly** and **Models** are at the bottom of the pane.
- **Cache reads: counted / left out** switches every figure between all tokens and tokens without cache reads. In a long session cache reads are most of the total, so the second measure is closer to the work actually done.
- Figures update after each turn, and **Refresh** reads them again.

## Settings

| Setting | Values | Default |
| --- | --- | --- |
| Show at session start | `panel`, `widget`, `closed` | `panel` |
| Default view | `overview`, `monthly`, `models` | `overview` |
| Count cache reads | on, off | on |

## How the numbers are counted

Each assistant message in a transcript carries the API's own usage figures. One message is written as several rows and is copied into forked and resumed sessions, so the viewer counts each message once, by its id. This is why its totals are lower than Claude's `stats-cache.json`, which counts every row.

Claude deletes old transcripts. The viewer keeps its own running counts, so history is kept from the day it is installed. For earlier days whose transcripts are already gone it falls back to the stats cache, scaled down by how far that cache overshoots on days both sources cover. Those days are marked as estimates.

Covered: Claude Code sessions (terminal and the desktop app's Code tab) and Cowork tasks run on this computer. Not covered: chats on claude.ai and anything done on other devices, which leave no local record.

Token counts are not a bill. They say nothing about cost.

## Develop

```
claude plugin validate .
claude plugin test .
```

`hooks/usage.ts` reads the transcripts, `hooks/stats.ts` turns them into figures, `hooks/charts.ts` draws the charts, and `hooks/register.tsx` is the pane.
