export type Hunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

export type Entry = {
  id: string
  path: string
  abs: string
  line: number
  note: string
  at: string
  diff: string
  added: number
  removed: number
}

export type Command = {
  id: string
  command: string
  at: string
  status: 'running' | 'done' | 'failed'
  output: string
}

// Rows each region is scrolled back from its newest entry.
export type Offsets = { diffs: number; commands: number }

declare module 'claude-code' {
  interface PluginState {
    'activity-pane': { entries: Entry[]; commands: Command[]; isClosed: boolean; isVisible: boolean; offsets: Offsets }
  }
}
