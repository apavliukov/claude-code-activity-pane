import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Command, Entry, Hunk, Offsets } from '../types'

const PANE = 'activity'
const TITLE = 'Activity'
// ponytail: fixed caps keep the pane's tree small (Code takes 10000 chars at most);
// page through history instead if older diffs are ever needed
const MAX_ENTRIES = 20
const MAX_DIFF_CHARS = 4000
const MAX_COMMANDS = 30
const OUTPUT_LINES = 6
const MAX_COMMAND_CHARS = 2000
const QUIET = ['Edit', 'Write', 'Read', 'Grep', 'Glob']

const entries = atom({ plugin: 'activity-pane', key: 'entries' } as const, [])
const commands = atom({ plugin: 'activity-pane', key: 'commands' } as const, [])
// Only the person's own close turns the mod off: a state that starts over (a /clear,
// a reload) must not bring tool rows back into the transcript.
const isClosed = atom({ plugin: 'activity-pane', key: 'isClosed' } as const, false)
const offsets = atom({ plugin: 'activity-pane', key: 'offsets' } as const, { diffs: 0, commands: 0 })
// Whether the pane is drawn now. Tool rows leave the transcript only while it is: a pane waiting for a
// wider terminal must not take them along. The engine raises nothing when a pane loses its seat, so it is polled.
const isVisible = atom({ plugin: 'activity-pane', key: 'isVisible' } as const, false)

// File content and file names are untrusted: no control character (ESC, C1 CSI) reaches the terminal.
const clean = (text: string) => text.replace(/[\x00-\x08\x0a-\x1f\x7f-\x9f]/g, '')

const count = (hunks: readonly Hunk[], mark: string) =>
  hunks.reduce((sum, hunk) => sum + hunk.lines.filter(line => line.startsWith(mark)).length, 0)

// Cuts whole lines to fit the budget and writes each header from the lines kept,
// so a truncated diff still parses.
export const toDiff = (hunks: readonly Hunk[], budget = MAX_DIFF_CHARS): string => {
  const parts: string[] = []
  let room = budget

  for (const hunk of hunks) {
    const kept: string[] = []

    for (const raw of hunk.lines) {
      const line = clean(raw)

      if (line.length + 1 > room - 40) {
        break
      }

      kept.push(line)
      room -= line.length + 1
    }

    if (kept.length === 0) {
      break
    }

    const oldLines = kept.filter(line => !line.startsWith('+')).length
    const newLines = kept.filter(line => !line.startsWith('-')).length
    parts.push(`@@ -${hunk.oldStart},${oldLines} +${hunk.newStart},${newLines} @@`, ...kept)
    room -= 40
  }

  return parts.join('\n')
}

// A new file's Write carries no patch: its content is the diff, every line added.
const hunksOf = (output: unknown): Hunk[] | undefined => {
  const out = output as { structuredPatch?: Hunk[]; type?: string; content?: string } | undefined

  if (out?.structuredPatch?.length || out?.type !== 'create' || !out.content) {
    return out?.structuredPatch
  }

  const lines = out.content.replace(/\n$/, '').split('\n').map(line => `+${line}`)

  return [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines }]
}

// Inside the session's folder a path shows from that folder on; outside it, whole.
const relative = async ($: EngineInterface, path: string) => {
  const root = `${(await $.session.cwd()).replace(/\/$/, '')}/`

  return path.startsWith(root) ? path.slice(root.length) : path
}

const pad = (n: number) => String(n).padStart(2, '0')

const stamp = (ms: number) => {
  const at = new Date(ms)

  return `${pad(at.getDate())}.${pad(at.getMonth() + 1)} ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
}

// The pane's body is two windows the mod scrolls itself, each under a one-row rule,
// with a blank row above the commands' rule and one below it.
const CHROME = 4

export const split = (bodyRows: number) => {
  const bottom = Math.max(3, Math.floor(bodyRows / 3))

  return { top: Math.max(1, bodyRows - bottom - CHROME), bottom }
}

// Cuts a line into pieces of at most width cells, so every piece is one drawn row.
const chunks = (line: string, width: number): string[] =>
  line.length <= width ? [line] : Array.from({ length: Math.ceil(line.length / width) }, (_, i) => line.slice(i * width, (i + 1) * width))

// One drawn row per command piece and per kept output line: the commands' window is cut from these, exactly.
// The whole command is shown, wrapped, since its transcript row is hidden: nothing it runs stays out of sight.
const commandRows = (runs: readonly Command[], columns: number) =>
  runs.flatMap(run => {
    const width = Math.max(10, columns - 3 - run.at.length)
    const pieces = run.command.split('\n').flatMap(line => chunks(line, width))

    return [
      ...pieces.map((text, index) => ({ key: `${run.id}-c${index}`, run, first: index === 0, text })),
      ...(run.output
        ? run.output.split('\n').map((text, index) => ({ key: `${run.id}-o${index}`, run: undefined, first: false, text }))
        : []),
    ]
  })

// Keeps the command's lines, drops control characters, and says so when it had to cut.
export const commandText = (command: string): string => {
  const text = command.split('\n').map(clean).join('\n')

  return text.length <= MAX_COMMAND_CHARS ? text : `${text.slice(0, MAX_COMMAND_CHARS)}\n[cut: ${text.length - MAX_COMMAND_CHARS} more chars]`
}

// How many rows the diffs draw: a header and a gap per entry, each diff line wrapped at the pane's width;
// compact, one header row per entry.
// ponytail: an estimate (7 cells of gutter, hunk headers not drawn); measure if a window drifts
const diffRows = (list: readonly Entry[], columns: number, isCompact = false) => {
  if (isCompact) {
    return list.length
  }

  return list.reduce(
    (sum, one) =>
      sum +
      2 +
      one.diff
        .split('\n')
        .filter(line => line !== '' && !line.startsWith('@@'))
        .reduce((rows, line) => rows + Math.max(1, Math.ceil((line.length + 7) / columns)), 0),
    0,
  )
}

// The files an `rm` in the command names, resolved against the session's folder and any `cd` before it.
// ponytail: plain arguments only (no globs, variables or subshells); each is checked to be gone before it is listed
export const removed = (command: string, cwd: string): string[] => {
  const paths: string[] = []
  let base = cwd

  for (const part of command.split(/&&|\|\||[;|\n]/)) {
    const [name, ...args] = (part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(arg => arg.replace(/^(['"])(.*)\1$/, '$2'))
    const plain = args.filter(arg => arg !== '' && !arg.startsWith('-') && !/[*?$`(){}]/.test(arg))
    const resolve = (arg: string) => (arg.startsWith('/') ? arg : `${base.replace(/\/$/, '')}/${arg.replace(/^\.\//, '')}`)

    if (name === 'cd' && plain[0] !== undefined) {
      base = resolve(plain[0])
    } else if (name === 'rm') {
      paths.push(...plain.map(resolve))
    }
  }

  return paths
}

const sync = async ($: EngineInterface) => {
  const visible =
    !(await read($, isClosed)) && (await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced && pane.isShown)

  if ((await read($, isVisible)) !== visible) {
    await update($, isVisible, () => visible)
  }
}

const show = async ($: EngineInterface, openOnStart: boolean) => {
  if (openOnStart && !(await read($, isClosed))) {
    // an open id is only retitled: this seats the pane again after a /clear or a reload dropped it
    void $.ui
      .open({ id: PANE, title: TITLE })
      .then(() => sync($))
      .catch(() => undefined)
  }
}

const record = async (
  $: EngineInterface,
  id: string,
  path: string,
  hunks: readonly Hunk[] | undefined,
  openOnStart: boolean,
  note = '',
) => {
  // a deletion is listed by name alone: its old content as red lines would be noise
  if (note === 'deleted') {
    hunks = []
  } else if (hunks === undefined || hunks.length === 0) {
    return
  }

  const entry: Entry = {
    id,
    path: clean(await relative($, path)),
    abs: clean(path),
    line: hunks[0]?.newStart || 1,
    note,
    at: stamp(await $.clock.now()),
    diff: toDiff(hunks),
    added: count(hunks, '+'),
    removed: count(hunks, '-'),
  }

  await update($, entries, list => [...list, entry].slice(-MAX_ENTRIES))
  // newest at the bottom, like the transcript: a new entry brings its window back to it
  await update($, offsets, at => ({ ...at, diffs: 0 }))
  await show($, openOnStart)
}

const tail = (text: string) =>
  text
    .split('\n')
    .map(line => clean(line).slice(0, 200))
    .filter(line => line.trim() !== '')
    .slice(-OUTPUT_LINES)
    .join('\n')

const open = async ($: EngineInterface) => {
  const placed = await $.ui.open({ id: PANE, title: TITLE })
  await update($, isClosed, () => false)
  await sync($)

  return placed.isPlaced
}

// Files the system opener shows rather than runs: text, source and documents. Any other file is not handed
// to it; it is revealed in its folder instead. An allowlist, since no list of what runs can be complete.
const VIEWABLE =
  /\.(c|cc|conf|cpp|cs|css|csv|dart|env|go|h|hpp|htm|html|ini|java|jpeg|jpg|json|kt|less|lock|log|lua|md|mdx|pdf|php|png|rb|rs|sass|scss|sql|svg|swift|toml|ts|tsx|txt|vue|webp|xml|yaml|yml)$/i

// Editors a bare name in the Editor command stands for, with the flags that open a file at a line.
const JETBRAINS = ['phpstorm', 'idea', 'webstorm', 'pycharm', 'goland', 'rubymine', 'clion', 'rider', 'datagrip', 'rustrover']
const EDITORS: Readonly<Record<string, readonly string[]>> = {
  code: ['code', '-g', '{file}:{line}'],
  cursor: ['cursor', '-g', '{file}:{line}'],
  zed: ['zed', '{file}:{line}'],
  subl: ['subl', '{file}:{line}'],
  ...Object.fromEntries(JETBRAINS.map(name => [name, [name, '--line', '{line}', '{file}']])),
}

// What the environment says about the terminal the session runs in, read once per click.
export type Hints = {
  termProgram?: string
  terminalEmulator?: string
  vscodeAskpass?: string
  cursorTrace?: string
  // what launched the terminal's app: the desktop entry or startup id on Linux, the bundle id on macOS
  launchedBy?: string
}

// The editor whose built-in terminal the session runs in: its name above and the launchers to try, the one
// on PATH first, then (VS Code, Cursor) the one shipped beside the running app, found from its git helper's
// path, as an AppImage keeps it off PATH. Never the other editor: Cursor's terminal must not open VS Code.
export const detect = (hints: Hints): { name: string; launchers: string[] }[] => {
  if (hints.termProgram === 'vscode') {
    const name = hints.cursorTrace !== undefined || /cursor/i.test(hints.vscodeAskpass ?? '') ? 'cursor' : 'code'
    const app = hints.vscodeAskpass ?? ''
    // `/usr/share/code/code` ships `/usr/share/code/bin/code`; only a plain absolute path of that shape is used
    const beside = /^\/[^\0]*\/[^/]+$/.test(app) && !app.includes('/../') ? `${app.replace(/\/[^/]+$/, '')}/bin/${name}` : undefined

    return [{ name, launchers: beside === undefined ? [name] : [name, beside] }]
  }

  if (hints.termProgram === 'zed') {
    return [{ name: 'zed', launchers: ['zed'] }]
  }

  if (hints.terminalEmulator?.startsWith('JetBrains') === true) {
    const launchedBy = (hints.launchedBy ?? '').toLowerCase()
    const product = JETBRAINS.find(name => launchedBy.includes(name)) ?? (/intellij/.test(launchedBy) ? 'idea' : undefined)

    return product === undefined ? [] : [{ name: product, launchers: [product] }]
  }

  return []
}

const isPosixPath = (file: string) => file.startsWith('/') && !file.startsWith('//') && !file.endsWith('/')
// Windows: a drive path only (no UNC, no device paths), no comma or quote that explorer.exe would parse
const isWindowsPath = (file: string) => /^[A-Za-z]:\\[^,"]*$/.test(file) && !file.includes('\\\\')
const folderOf = (file: string) => file.replace(/\/[^/]*$/, '') || '/'
const fileUri = (file: string) => `file://${file.split('/').map(encodeURIComponent).join('/')}`

// Shows the file in its folder, selected where the file manager can: Finder, Explorer, or on Linux any
// file manager that answers the freedesktop FileManager1 call (Nautilus, Dolphin, Nemo...), else the folder.
const reveal = (platform: string | undefined, file: string): string[][] => {
  if (platform === 'macos') {
    return [['open', '-R', file]]
  }

  if (platform === 'windows') {
    return [['explorer.exe', `/select,${file}`]]
  }

  return [
    [
      'dbus-send',
      '--session',
      '--print-reply',
      '--dest=org.freedesktop.FileManager1',
      '--type=method_call',
      '/org/freedesktop/FileManager1',
      'org.freedesktop.FileManager1.ShowItems',
      // the URI percent-encodes commas, which dbus-send would split an array on
      `array:string:${fileUri(file)}`,
      'string:',
    ],
    ['xdg-open', folderOf(file)],
  ]
}

// Outside an editor: the system's default app for a viewable file, else the file revealed in its folder.
// Windows only ever reveals, since it runs more types than any list holds.
const system = (platform: string | undefined, file: string, fallback: string): string[][] => {
  if (platform === 'windows' ? !isWindowsPath(file) : !isPosixPath(file)) {
    return []
  }

  if (fallback === 'reveal' || platform === 'windows' || !VIEWABLE.test(file)) {
    return reveal(platform, file)
  }

  return [platform === 'macos' ? ['open', file] : ['xdg-open', file]]
}

// A path an editor may be handed. On Windows editor launchers are often .cmd shims that cmd.exe parses,
// so a drive path with none of cmd's special characters; elsewhere a plain absolute path.
const isEditorSafe = (platform: string | undefined, file: string) =>
  platform === 'windows' ? isWindowsPath(file) && !/[&|<>^%!()]/.test(file) : file.startsWith('/') && !file.startsWith('//')

const fill = (template: readonly string[], file: string, line: number) =>
  template.map(part => part.replaceAll('{file}', file).replaceAll('{line}', String(line)))

// The commands to try, in order, until one succeeds; none for a path that is not plainly absolute, so
// nothing can read it as an option. No shell runs any of them: each piece is one argument.
// The Editor command: a bare editor name, or a command with {file} and {line} (the file appended when it
// names neither). Empty: the editor whose terminal this is, then the system's way (fallback).
export const attempts = (
  editor: string,
  fallback: string,
  hints: Hints,
  platform: string | undefined,
  file: string,
  line: number,
): string[][] => {
  if (!isEditorSafe(platform, file)) {
    return []
  }

  const parts = editor.trim().split(/\s+/).filter(part => part !== '')
  const named = parts.length === 1 ? EDITORS[parts[0]!.toLowerCase()] : undefined

  if (named !== undefined) {
    return [fill(named, file, line)]
  }

  if (parts.length > 0) {
    return [editor.includes('{file}') ? fill(parts, file, line) : [...fill(parts, file, line), file]]
  }

  const found = detect(hints).flatMap(({ name, launchers }) =>
    launchers.map(launcher => fill([launcher, ...EDITORS[name]!.slice(1)], file, line)),
  )

  return [...found, ...system(platform, file, fallback)]
}

// Each variable named outright, so the variables the mod reads can be listed.
const readHints = async ($: EngineInterface): Promise<Hints> => {
  const first = (...values: (string | undefined)[]) => values.find(value => value !== undefined && value !== '')

  return {
    termProgram: await $.env.get('TERM_PROGRAM'),
    terminalEmulator: await $.env.get('TERMINAL_EMULATOR'),
    vscodeAskpass: await $.env.get('VSCODE_GIT_ASKPASS_NODE'),
    cursorTrace: first(await $.env.get('CURSOR_TRACE_ID')),
    launchedBy: first(
      await $.env.get('GIO_LAUNCHED_DESKTOP_FILE'),
      await $.env.get('DESKTOP_STARTUP_ID'),
      await $.env.get('XDG_ACTIVATION_TOKEN'),
      await $.env.get('__CFBundleIdentifier'),
    ),
  }
}

const openFile = async ($: EngineInterface, editor: string, fallback: string, entry: Entry) => {
  const { platform } = await $.session.info()

  for (const argv of attempts(editor, fallback, await readHints($), platform, entry.abs, entry.line)) {
    const ran = await $.process.run(argv, { timeoutMs: 15000 }).catch(() => undefined)

    // explorer.exe answers 1 even when it did what it was asked
    if (ran !== undefined && (ran.exitCode === 0 || argv[0] === 'explorer.exe')) {
      return
    }
  }

  $.ui.toast(`Could not open ${entry.path}`)
}

export const register: Register = (on, options) => {
  const editor = typeof options.editor === 'string' ? options.editor : ''
  const openOnStart = options.openOnStart !== false
  const fallback = options.outsideEditor === 'reveal' ? 'reveal' : 'open'
  let polling: Timer | undefined

  // the width the pane last drew at: a measurement for the scroll limit, not state a drawing reads
  let columns = 60
  // whether the pane last drew in its compact form (above the prompt, where a diff would not fit)
  let isCompact = false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'activity',
      description: 'Toggle the pane that shows file diffs and shell commands beside the transcript',
    })
    void show($, openOnStart)
    polling?.cancel()
    polling = $.clock.every(1000, () => void sync($).catch(() => undefined))

    return next(e)
  })

  on('command.run', { command: 'activity' }, async $ => {
    if (!(await read($, isClosed))) {
      const panes = await $.ui.panes()

      if (panes.some(pane => pane.id === PANE)) {
        await $.ui.close({ id: PANE })

        return { text: 'Activity pane closed; tool rows show inline again.' }
      }
    }

    return {
      text: (await open($)) ? 'Activity pane opened.' : 'Activity pane is waiting for a wider terminal.',
    }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)

    if (e.origin.kind !== 'unload') {
      await update($, isClosed, () => true)
    }

    await sync($)

    return closed
  })

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)

    if (ran.deny === undefined && ran.isError !== true) {
      await record($, e.tool_use_id, e.file_path, ran.result.structuredPatch, openOnStart)
    }

    return ran
  })

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const ran = await next(e)

    if (ran.deny === undefined && ran.isError !== true) {
      await record($, e.tool_use_id, e.file_path, hunksOf(ran.result), openOnStart, ran.result.type === 'create' ? 'created' : '')
    }

    return ran
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const id = e.tool_use_id
    const settle = (status: Command['status'], output: string) =>
      update($, commands, list => list.map(one => (one.id === id ? { ...one, status, output } : one)))
    const started: Command = {
      id,
      command: commandText(e.command),
      at: stamp(await $.clock.now()),
      status: 'running',
      output: '',
    }

    await update($, commands, list => [...list, started].slice(-MAX_COMMANDS))
    await update($, offsets, at => ({ ...at, commands: 0 }))
    await show($, openOnStart)

    let ran

    try {
      ran = await next(e)
    } catch (error) {
      await settle('failed', 'interrupted')
      throw error
    }

    if (ran.deny !== undefined) {
      await settle('failed', tail(ran.deny))
    } else if (ran.isError === true) {
      await settle('failed', tail(ran.text ?? ''))
    } else {
      await settle('done', tail([ran.result.stdout, ran.result.stderr].filter(Boolean).join('\n')))

      // bashEditDiff is an internal field of the Bash result: absent, sed and friends just go unrecorded
      const files = ran.result.bashEditDiff?.files ?? []

      for (const [index, file] of files.entries()) {
        await record($, `${id}:${index}`, file.filePath, file.hunks, openOnStart, file.deleted ? 'deleted' : file.created ? 'created' : '')
      }

      for (const [index, path] of removed(e.command, await $.session.cwd()).entries()) {
        const isGone = await $.fs.exists(path).then(found => !found, () => false)

        if (isGone && !files.some(file => file.filePath === path)) {
          await record($, `${id}:rm${index}`, path, [], openOnStart, 'deleted')
        }
      }
    }

    return ran
  })

  // Tool rows leave the transcript: edits and commands show in the pane. A failed
  // edit or read still shows inline; a failed command shows red in the pane.
  on('ui.render', { component: 'ToolUse', props: { tool: QUIET } }, async ($, e, next) => {
    const { Box } = $.ui.resolve(e)

    return e.props.isErrored || !(await read($, isVisible)) ? next(e) : <Box />
  })

  on('ui.render', { component: 'ToolResult', props: { tool: QUIET } }, async ($, e, next) => {
    const { Box } = $.ui.resolve(e)

    return e.props.isErrored || !(await read($, isVisible)) ? next(e) : <Box />
  })

  on('ui.render', { component: ['ToolUse', 'ToolResult'], props: { tool: 'Bash' } }, async ($, e, next) => {
    const { Box } = $.ui.resolve(e)

    return !(await read($, isVisible)) ? next(e) : <Box />
  })

  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const { Box } = $.ui.resolve(e)
    const hasFailed = e.props.calls.some(call => call.isErrored && call.tool !== 'Bash')

    return hasFailed || !(await read($, isVisible)) ? next(e) : <Box />
  })

  // The wheel moves the window it is over; the keys, the diffs.
  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    if (e.origin.kind !== 'person') {
      return next(e)
    }

    const isOverCommands = e.pointer !== undefined && e.pointer.row >= split(e.bodyRows).top + CHROME - 1
    const { top, bottom } = split(e.bodyRows)
    // A window scrolls back only until its first row reaches its top edge.
    const limit = isOverCommands
      ? Math.max(0, commandRows(await read($, commands), columns).length - bottom)
      : Math.max(0, diffRows(await read($, entries), columns, isCompact) - top)
    const move = (rows: number) => Math.min(Math.max(0, rows - e.by), limit)

    await update($, offsets, (at: Offsets) =>
      isOverCommands ? { ...at, commands: move(at.commands) } : { ...at, diffs: move(at.diffs) },
    )

    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Code, Text } = $.ui.resolve(e)
    const list = await read($, entries)
    const runs = await read($, commands)
    const at = await read($, offsets)
    const rows = e.props.scroll.bodyRows
    columns = Math.max(20, e.props.bodyColumns)
    isCompact = e.props.placement === 'inline'
    const { top, bottom } = split(rows)
    const lines = commandRows(runs, columns)
    const end = lines.length - Math.min(at.commands, Math.max(0, lines.length - bottom))
    const back = Math.min(at.diffs, Math.max(0, diffRows(list, columns, isCompact) - top))
    const rule = (title: string) => (
      <Text dimColor wrap="truncate-end">
        {'─'.repeat(3)} {title} {'─'.repeat(Math.max(0, e.props.bodyColumns - title.length - 5))}
      </Text>
    )

    return (
      <Box flexDirection="column" height={rows}>
        {rule('Files')}
        <Box height={top} flexDirection="column" justifyContent="flex-end" overflow="hidden">
          <Box flexDirection="column" flexShrink={0} position="relative" top={back}>
            {list.length === 0 && <Text dimColor>No file changes yet.</Text>}
            {list.map(entry => (
              <Box key={entry.id} flexDirection="column" flexShrink={0} marginTop={isCompact ? 0 : 1}>
                {entry.diff === '' ? (
                  <Text wrap="truncate-end">
                    <Text bold>{entry.path}</Text> <Text color="red">{entry.note}</Text> · {entry.at}
                  </Text>
                ) : (
                  // a pressable header, not a hyperlink: terminals without OSC 8 (Zed's) draw a link as plain text
                  <Button
                    key={`open-${entry.id}`}
                    plain
                    label={entry.path}
                    onPress={() => openFile($, editor, fallback, entry)}
                  >
                    <Text bold color="blue">
                      {entry.path}
                    </Text>
                    <Text>
                      {` +${entry.added} -${entry.removed}${entry.note ? ` · ${entry.note}` : ''} · ${entry.at}`}
                    </Text>
                  </Button>
                )}
                {entry.diff !== '' && !isCompact && <Code source={entry.diff} format="diff" path={entry.path} />}
              </Box>
            ))}
          </Box>
        </Box>
        <Text> </Text>
        {rule('Commands')}
        <Text> </Text>
        <Box height={bottom} flexDirection="column" justifyContent="flex-end" overflow="hidden">
          {lines.length === 0 && <Text dimColor>No shell commands yet.</Text>}
          {lines.slice(Math.max(0, end - bottom), end).map(({ key, run, first, text }) =>
            run === undefined ? (
              <Text key={key} dimColor wrap="truncate-end">
                {text}
              </Text>
            ) : first ? (
              <Text key={key} wrap="truncate-end">
                <Text color={run.status === 'failed' ? 'red' : run.status === 'done' ? 'green' : 'yellow'}>
                  {run.status === 'running' ? '…' : '$'}
                </Text>{' '}
                {text} <Text dimColor>{run.at}</Text>
              </Text>
            ) : (
              <Text key={key} wrap="truncate-end">
                {'  '}
                {text}
              </Text>
            ),
          )}
        </Box>
      </Box>
    )
  })
}
