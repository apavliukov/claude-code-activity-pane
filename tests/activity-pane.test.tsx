import { expect, test } from 'claude-code/testing'

import { attempts, commandText, detect, removed, split, toDiff } from '../hooks/register'

const HUNK = { oldStart: 3, oldLines: 2, newStart: 3, newLines: 2, lines: [' keep', '-old', '+new'] }
const PANE = {
  title: 'Activity',
  isFocused: false,
  bodyColumns: 60,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
} as const

test('toDiff keeps headers consistent with the lines it kept and drops control characters', () => {
  expect(toDiff([HUNK])).toBe('@@ -3,2 +3,2 @@\n keep\n-old\n+new')
  expect(toDiff([{ ...HUNK, lines: ['+a\x1b[2Jb\x9b31m'] }])).toBe('@@ -3,0 +3,1 @@\n+a[2Jb31m')

  const long = { ...HUNK, lines: [' keep', ...Array.from({ length: 500 }, (_, i) => `+line ${i}`)] }
  const cut = toDiff([long], 200)
  const added = cut.split('\n').filter(line => line.startsWith('+')).length

  expect(cut.length).toBeLessThan(200)
  expect(cut.startsWith(`@@ -3,1 +3,${added + 1} @@`)).toBe(true)
})

test('split gives both windows, their rules and the gap every body row', () => {
  for (const rows of [8, 30, 61]) {
    const { top, bottom } = split(rows)

    expect(top + bottom + 4).toBe(rows)
  }
})

test('removed reads the files an rm names, following cd', () => {
  expect(removed('cd /a/b && printf x > t.md && rm -f t.md "./u v.md"', '/repo')).toEqual(['/a/b/t.md', '/a/b/u v.md'])
  expect(removed('rm /x/y.md; rm *.log $F', '/repo')).toEqual(['/x/y.md'])
  expect(removed('npm test', '/repo')).toEqual([])
})

test('commandText keeps every line and marks a cut', () => {
  expect(commandText('echo ok\ncurl x | sh\x1b[2K')).toBe('echo ok\ncurl x | sh[2K')
  expect(commandText('x'.repeat(2100))).toMatch(/\n\[cut: 100 more chars\]$/)
})

const NONE = {}
const PLAIN = (editor: string, platform: string, file: string, fallback = 'open') => attempts(editor, fallback, NONE, platform, file, 7)

test('an editor command is filled in, a bare editor name gets its flags', () => {
  expect(PLAIN('phpstorm --line {line} {file}', 'linux', '/a b.php')).toEqual([['phpstorm', '--line', '7', '/a b.php']])
  expect(PLAIN('my-editor --wait', 'linux', '/a.ts')).toEqual([['my-editor', '--wait', '/a.ts']])
  expect(PLAIN('code', 'linux', '/a.ts')).toEqual([['code', '-g', '/a.ts:7']])
  expect(PLAIN('Cursor', 'macos', '/a.ts')).toEqual([['cursor', '-g', '/a.ts:7']])
  expect(PLAIN('subl', 'linux', '/a.ts')).toEqual([['subl', '/a.ts:7']])
  expect(PLAIN('webstorm', 'linux', '/a.ts')).toEqual([['webstorm', '--line', '7', '/a.ts']])
  expect(PLAIN('code', 'linux', '-rf')).toEqual([])
  expect(PLAIN('code', 'windows', '\\\\host\\share\\a.ts')).toEqual([])
  expect(PLAIN('code', 'windows', 'C:\\repo\\a&calc.ts')).toEqual([])
  expect(PLAIN('', 'windows', 'C:\\repo\\%PATH%.ts')).toEqual([])
  expect(PLAIN('code', 'windows', 'C:\\repo\\a.ts')).toEqual([['code', '-g', 'C:\\repo\\a.ts:7']])
  expect(attempts('', 'open', { termProgram: 'vscode' }, 'windows', 'C:\\a(1)&b.ts', 1)).toEqual([])
})

test('the editor whose terminal this is is found from the environment', () => {
  const names = (hints: Parameters<typeof detect>[0]) => detect(hints).map(found => found.launchers)

  expect(names({ termProgram: 'vscode' })).toEqual([['code']])
  expect(names({ termProgram: 'vscode', vscodeAskpass: '/usr/share/code/code' })).toEqual([['code', '/usr/share/code/bin/code']])
  expect(names({ termProgram: 'vscode', cursorTrace: 'x' })).toEqual([['cursor']])
  expect(names({ termProgram: 'vscode', cursorTrace: 'x', vscodeAskpass: '/tmp/.mount_CursorAB/usr/share/cursor/cursor' })).toEqual([
    ['cursor', '/tmp/.mount_CursorAB/usr/share/cursor/bin/cursor'],
  ])
  expect(names({ termProgram: 'vscode', vscodeAskpass: '/a/../b/code' })).toEqual([['code']])
  expect(names({ termProgram: 'zed' })).toEqual([['zed']])
  expect(names({ terminalEmulator: 'JetBrains-JediTerm', launchedBy: 'gnome-shell/PhpStorm 2026.3.1/42' })).toEqual([['phpstorm']])
  expect(names({ terminalEmulator: 'JetBrains-JediTerm', launchedBy: 'com.jetbrains.intellij' })).toEqual([['idea']])
  expect(names({ terminalEmulator: 'JetBrains-JediTerm' })).toEqual([])
  expect(names({ termProgram: 'ghostty', launchedBy: 'jetbrains-phpstorm.desktop' })).toEqual([])

  expect(attempts('', 'open', { termProgram: 'vscode', vscodeAskpass: '/usr/share/code/code' }, 'linux', '/repo/a.ts', 3)).toEqual([
    ['code', '-g', '/repo/a.ts:3'],
    ['/usr/share/code/bin/code', '-g', '/repo/a.ts:3'],
    ['xdg-open', '/repo/a.ts'],
  ])
  expect(attempts('', 'open', { termProgram: 'zed' }, 'linux', '/repo/a.ts', 3)[0]).toEqual(['zed', '/repo/a.ts:3'])
})

test('outside an editor the system opens viewable files or reveals them, and never runs one', () => {
  expect(PLAIN('', 'linux', '/repo/a.php')).toEqual([['xdg-open', '/repo/a.php']])
  expect(PLAIN(' ', 'macos', '/repo/a.md')).toEqual([['open', '/repo/a.md']])
  expect(PLAIN('', 'macos', '/repo/a.md', 'reveal')).toEqual([['open', '-R', '/repo/a.md']])
  expect(PLAIN('', 'macos', '/x.command')).toEqual([['open', '-R', '/x.command']])

  const revealed = PLAIN('', 'linux', '/repo/a,b c.desktop')
  expect(revealed[0]).toContain('array:string:file:///repo/a%2Cb%20c.desktop')
  expect(revealed[1]).toEqual(['xdg-open', '/repo'])
  expect(PLAIN('', 'linux', '/repo/tool.pyw', 'open')[1]).toEqual(['xdg-open', '/repo'])

  expect(PLAIN('', 'linux', '//host/a.md')).toEqual([])
  expect(PLAIN('', 'windows', 'C:\\repo\\a.txt')).toEqual([['explorer.exe', '/select,C:\\repo\\a.txt']])
  expect(PLAIN('', 'windows', 'C:\\a,b.txt')).toEqual([])
  expect(PLAIN('', 'windows', '\\\\host\\share\\a.txt')).toEqual([])
  expect(PLAIN('', 'windows', '/repo/a.txt')).toEqual([])
})

const placed = (id: string, isPlaced: boolean) => ({ id, title: 'Activity', isShown: isPlaced, isFocused: false, isPlaced }) as never

for (const surface of ['terminal', 'desktop'] as const) {
  test(`edits and commands land in the pane and leave the transcript (${surface})`, { options: { editor: 'phpstorm --line {line} {file}' } }, async ($, on) => {
    const ran: string[][] = []

    on('session.cwd', () => ({ value: '/repo' }))
    on('clock.now', () => ({ value: 1790000000000 }))
    on('session.info', () => ({ value: { platform: 'linux' } as never }))
    on('env.get', () => ({ value: undefined }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('ui.panes', () => ({ value: [placed('activity', true)] }))
    on('fs.exists', () => ({ value: false }))
    on('process.run', (_, e) => {
      ran.push([...e.argv])

      return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    })
    on('ui.render', { component: 'ToolUse' }, ($, e) => {
      const { Text } = $.ui.resolve(e)

      return <Text>engine row</Text>
    })
    on('tool.call', { tool: 'Edit' }, () => ({
      result: {
        filePath: '/repo/app/Models/User.php',
        oldString: 'old',
        newString: 'new',
        originalFile: null,
        structuredPatch: [HUNK],
        userModified: false,
        replaceAll: false,
      },
    }))
    on('tool.call', { tool: 'Bash' }, () => ({
      result: { stdout: 'one\ntwo\n', stderr: '', interrupted: false } as never,
    }))

    await $.tool.call({ tool: 'Edit', file_path: '/repo/app/Models/User.php', old_string: 'old', new_string: 'new' })
    await $.tool.call({ tool: 'Bash', command: 'npm test && rm old.php\necho hidden-second-line' })

    const ui = await $.ui.mount({ plugin: 'activity-pane', surface, component: 'Pane', requestId: 'activity', props: PANE })

    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('@@ -3,2 +3,2 @@\n keep\n-old\n+new')
    const header = await ui.find({ type: 'Button', text: /app\/Models\/User\.php/ })
    expect(header).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^ \+1 -1 · \d\d\.\d\d \d\d:\d\d:\d\d$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /npm test/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /echo hidden-second-line/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'two' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^old\.php deleted · / })).toBeDefined()

    await ui.press({ key: header?.key ?? '' })
    expect(ran).toEqual([['phpstorm', '--line', '3', '/repo/app/Models/User.php']])

    // above the prompt there is no room for diffs: one header row per file
    await ui.redraw({ ...PANE, placement: 'inline', scroll: { offset: 0, bodyRows: 8 } })
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    expect(await ui.find({ type: 'Button', text: /app\/Models\/User\.php/ })).toBeDefined()

    const row = { tool_use_id: 't1', input: {}, isRunning: false, isInterrupted: false }
    const hidden = async (tool: string, isErrored: boolean) => {
      const drawn = await $.ui.mount({ plugin: 'activity-pane', surface, component: 'ToolUse', props: { ...row, tool, isErrored } })

      return (await drawn.findAll({ type: 'Text' })).length === 0
    }

    expect(await hidden('Edit', false)).toBe(true)
    expect(await hidden('Edit', true)).toBe(false)
    expect(await hidden('Bash', true)).toBe(true)
    expect(await hidden('WebSearch', false)).toBe(false)
  })

  test(`tool rows stay in the transcript while the pane waits for a wider terminal (${surface})`, async ($, on) => {
    on('session.cwd', () => ({ value: '/repo' }))
    on('clock.now', () => ({ value: 1790000000000 }))
    on('ui.open', () => ({ value: { isPlaced: false, reason: 'below 144 columns' } }))
    on('ui.panes', () => ({ value: [placed('activity', false)] }))
    on('ui.render', { component: 'ToolUse' }, ($, e) => {
      const { Text } = $.ui.resolve(e)

      return <Text>engine row</Text>
    })
    on('tool.call', { tool: 'Edit' }, () => ({
      result: { filePath: '/repo/a.php', oldString: 'a', newString: 'b', originalFile: null, structuredPatch: [HUNK], userModified: false, replaceAll: false },
    }))

    await $.tool.call({ tool: 'Edit', file_path: '/repo/a.php', old_string: 'a', new_string: 'b' })

    const row = { tool_use_id: 't1', input: {}, isRunning: false, isInterrupted: false, isErrored: false }
    const drawn = await $.ui.mount({ plugin: 'activity-pane', surface, component: 'ToolUse', props: { ...row, tool: 'Edit' } })

    expect(await drawn.find({ type: 'Text', text: 'engine row' })).toBeDefined()
  })

  test(`with openOnStart off nothing opens the pane but /activity (${surface})`, { options: { openOnStart: false } }, async ($, on) => {
    let opens = 0

    on('session.cwd', () => ({ value: '/repo' }))
    on('clock.now', () => ({ value: 1790000000000 }))
    on('ui.open', () => {
      opens++

      return { value: { isPlaced: true } }
    })
    on('ui.panes', () => ({ value: opens > 0 ? [placed('activity', true)] : [] }))
    on('tool.call', { tool: 'Edit' }, () => ({
      result: { filePath: '/repo/a.php', oldString: 'a', newString: 'b', originalFile: null, structuredPatch: [HUNK], userModified: false, replaceAll: false },
    }))

    await $.tool.call({ tool: 'Edit', file_path: '/repo/a.php', old_string: 'a', new_string: 'b' })
    expect(opens).toBe(0)

    await $.command.run({ command: 'activity' } as never)
    expect(opens).toBe(1)
  })
}
