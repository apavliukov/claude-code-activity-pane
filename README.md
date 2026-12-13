# claude-code-activity-pane

A Claude Code mod that keeps the transcript to the conversation. File edits and shell commands move out of it into a side pane:

- **Files** (top): a diff for every Edit and Write, with a relative path, `+added -removed`, and a timestamp. Files removed with `rm` are listed as `deleted`. Click a path to open the file.
- **Commands** (bottom): every shell command in full, its status (`…` running, green `$` done, red `$` failed), and the last lines of its output.

![The pane after a task: file diffs and a deleted file on top, shell commands with their output below](docs/screenshot.png)

The newest entries are at the bottom and the pane follows them. Each region scrolls on its own with the mouse wheel.

While the pane is on screen, the transcript no longer shows rows for Edit, Write, Read, Grep, Glob and Bash. A failed Edit/Write/Read/Grep/Glob call stays in the transcript, so errors are not hidden. When the pane is closed or not drawn (the terminal is too narrow), the rows come back.

## Install

At the prompt of a terminal session:

```
/plugin install activity-pane --marketplace apavliukov/claude-code-activity-pane
```

Answer `y` to add the marketplace, then pick a scope (user scope loads it in every session).

From a shell:

```
claude plugin install activity-pane --marketplace apavliukov/claude-code-activity-pane
```

## Usage

The pane opens by itself when a session starts (see **Open on start** below). `/activity` closes it and brings the tool rows back into the transcript; run it again to reopen the pane.

![The pane at the start of a session](docs/empty.png)

Where it shows is up to Claude Code, not the mod:

- A pane that opens by itself waits until the terminal is at least 144 columns wide (110 if you have opened it yourself before).
- A pane you open with `/activity` shows at any width: beside the transcript in fullscreen mode (`/config` → fullscreen) from 110 columns, otherwise above the prompt. Above the prompt there is little room, so Files lists one line per file (path, `+added -removed`, time) without the diff.

## Settings

In `/config` → `activity-pane`:

**Open on start** (on by default): open the pane when a session starts and on the first file change. Turn it off to open the pane only with `/activity`, which also avoids the 144-column wait.

**Editor command**: the command that opens a file when you click its path. `{file}` and `{line}` are filled in (the file is appended if the command has no `{file}`):

| Editor | Command |
| --- | --- |
| PhpStorm / IntelliJ | `phpstorm --line {line} {file}` |
| VS Code | `code -g {file}:{line}` |
| Sublime Text | `subl {file}:{line}` |
| Zed | `zed {file}:{line}` |

Empty (the default) uses the system's default app (`xdg-open` on Linux, `open` on macOS) for text, source, image and PDF files only; any other file, which the system might run instead of show, opens its folder (on macOS it is revealed in Finder). On Windows the file is only revealed in Explorer; set an editor command to open it. No command goes through a shell.

## Limits

- Only the last 20 file entries and 30 commands are kept; a diff is cut at 4000 characters, a command at 2000 (with a `[cut: N more chars]` marker).
- Deleted files are detected from plain `rm` commands (it follows `cd`; globs and variables are skipped) and only if the file is actually gone afterwards.
- Files changed by other shell commands (`sed -i`, scripts) are listed only when the session runs inside a git repository: Claude Code reports such changes from the working tree. Outside git only Edit, Write and `rm` show up.

## What it runs

- **Reads** what Claude Code reports about its own Edit, Write and Bash calls (paths, diffs, commands, output), the session's working directory, and, after an `rm`, whether the named files still exist.
- **Runs** a program only when you click a file path in the pane: your **Editor command**, or the system opener (`xdg-open` / `open` / `explorer.exe /select,`). The command is run directly, never through a shell, with the path as one argument. Nothing runs on its own.
- **Writes** nothing to disk: the entries live in the session's memory and are gone when it ends.
- **Network**: none.

## Development

```
claude --plugin-dir /path/to/claude-code-activity-pane   # run a session with the mod from disk
claude plugin validate .
claude plugin test .
```

## License

MIT
