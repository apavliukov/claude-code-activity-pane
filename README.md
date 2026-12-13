# claude-code-activity-pane

A Claude Code mod that keeps the transcript to the conversation. File edits and shell commands move out of it into a side pane:

- **Files** (top): a diff for every Edit and Write, with a relative path, `+added -removed`, and a timestamp. Files removed with `rm` are listed as `deleted`. Click a path to open the file.
- **Commands** (bottom): every shell command in full, its status (`…` running, green `$` done, red `$` failed), and the last lines of its output.

The newest entries are at the bottom and the pane follows them. Each region scrolls on its own with the mouse wheel.

The transcript no longer shows rows for Edit, Write, Read, Grep, Glob and Bash. A failed Edit/Write/Read/Grep/Glob call stays in the transcript, so errors are not hidden.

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

The pane opens by itself when a session starts. `/activity` closes it and brings the tool rows back into the transcript; run it again to reopen the pane.

The pane docks beside the transcript in fullscreen mode (`/config` → fullscreen) when the terminal is wide enough: at least 144 columns when it opens on its own, 110 when you open it with `/activity`.

## Settings

`/config` → `activity-pane` → **Editor command**: the command that opens a file when you click its path. `{file}` and `{line}` are filled in (the file is appended if the command has no `{file}`):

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
- Files changed by other shell commands (`sed -i`, scripts) appear only where Claude Code itself reports the change.

## Development

```
claude --plugin-dir /path/to/claude-code-activity-pane   # run a session with the mod from disk
claude plugin validate .
claude plugin test .
```

## License

MIT
