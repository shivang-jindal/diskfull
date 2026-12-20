# diskfull

[![CI](https://github.com/shivang-jindal/diskfull/actions/workflows/ci.yml/badge.svg)](https://github.com/shivang-jindal/diskfull/actions/workflows/ci.yml)

A zero-dependency disk usage scanner for Node 24. Point it at a folder and it shows the biggest files, the biggest folders, size grouped by extension, junk candidates (node_modules, .git, caches, old logs) with cleanup suggestions, and with `--duplicates` the files stored more than once.

It never deletes anything.

No build step, no install step: the source is TypeScript that Node 24 runs directly.

## What it solves

"What is eating my disk" needs three answers at once, and usually gets none:

- which files are big
- which folders are big
- which of those folders are things you can safely regenerate

`du` is fast but blunt; WinDirStat is a GUI. `diskfull` prints all of it, with the actual byte totals, in one pass - and `--duplicates` finds the same file stored in three places by hashing content, not by trusting names.

## Before / after

Before - the disk is full and `du -sh *` is a wall of numbers:

```
$ du -sh ~/Projects/*
1.2G    ~/Projects/app
890M    ~/Projects/app-old
```

After - one scan names the big files, the regenerable folders and the copies:

```
$ diskfull ~/Projects
diskfull: /home/me/Projects
  scanned 18,204 files in 3,102 directories, 2.1 GB in 1.4s
biggest files
  320.0 MB  /home/me/Projects/app/dist/bundle.js
  ...
junk candidates (review before deleting - nothing was deleted)
  1.1 GB  dependencies  /home/me/Projects/app/node_modules
          reinstallable with npm install
          suggestion: rm -rf -- "/home/me/Projects/app/node_modules"
```

And for copies:

```
$ diskfull ~/Projects --duplicates
  ...
duplicate files (1 group, 320.0 MB could be reclaimed)
  320.0 MB  x2  sha256 9f2c1ab34d55  (320.0 MB reclaimable)
             /home/me/Projects/app/dist/bundle.js
             /home/me/Projects/app-old/dist/bundle.js
```

## When to use it

- A drive or CI cache is full and you need to know what to clean first.
- You want to know which folders are regenerable before deleting anything.
- After a failed build: is `dist`/`node_modules`/`.next` taking gigabytes?
- You suspect the same big file is stored several times (`--duplicates`).
- You need a shareable report for someone else (`--html`).

## Install

Requires Node.js 24 or newer.

```sh
git clone https://github.com/shivang-jindal/diskfull.git
cd diskfull
node src/cli.ts --help
```

Optionally make the command global:

```sh
npm link
diskfull --help
```

There are no runtime or development dependencies.

## Usage

```sh
diskfull [path] [--top 15] [--min-size 50MB] [--json | --html report.html]
diskfull [path] --duplicates [--json | --html report.html]
```

Scan the current directory:

```sh
node src/cli.ts
```

Scan a drive, showing only things over 100 MB:

```sh
node src/cli.ts D:\ --min-size 100MB --top 20
```

Find files stored more than once:

```sh
node src/cli.ts ~/Projects --duplicates
```

Machine-readable output:

```sh
node src/cli.ts ~/Projects --json
```

A shareable HTML dashboard with size bars (`-` for stdout):

```sh
node src/cli.ts ~/Projects --html report.html
node src/cli.ts ~/Projects --html -
```

### Options

| Option | Meaning |
| --- | --- |
| `--duplicates` | Also report identical files: same-size files are streamed through sha256 and grouped. Exposes `duplicates` in the JSON/HTML report. |
| `--top <n>` | How many files and folders to list. Default `15`. |
| `--min-size <n>` | Only list files and folders at least this large. Accepts `B`, `KB`, `MB`, `GB`, `TB` (binary units) or a raw byte count. Default `0`. |
| `--json` | Print JSON instead of text. |
| `--html <file>` | Write a standalone HTML dashboard instead (summary chips, biggest files/folders/extensions with proportional bars, junk cards, issues). `-` prints it to stdout. |
| `-h`, `--help` | Show help. |
| `-v`, `--version` | Show the version. |

Both `--opt value` and `--opt=value` work. `--json` and `--html` are mutually
exclusive.

## What the report contains

- **Totals:** files, directories, total bytes and elapsed time.
- **Biggest files:** the largest regular files, with full paths.
- **Biggest folders:** recursive size per directory, including every descendant.
- **By extension:** bytes and file count per extension, biggest first.
- **Junk candidates:** directories that are usually regenerable (`node_modules`, `.git`, `.cache`, `.npm`, `.pnpm-store`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.parcel-cache`, `.gradle`, `.next`, `dist`) and `*.log` files older than 30 days, each with its real size, a note and a suggested removal command.
- **Duplicate files** (with `--duplicates`): groups of byte-identical files (sha256, streamed - never the whole file in memory), each with its size, paths and the bytes reclaimable by keeping one copy. Empty files and files with a unique size are skipped.
- **Issues:** directories that could not be read, with the error code.

Suggestions are printed for review only. Nothing is executed, and the scanner's filesystem interface has no delete operation at all.

## Safety

- Symlinks are never followed, so a scan cannot escape the root or loop forever.
- The maximum depth is 64 by default; deeper trees are reported as issues instead of being descended.
- Ctrl+C cancels the scan and prints the partial report.
- Junk suggestions are commands you can review and run yourself. There is no `--delete`, no `--yes`, and no hidden cleanup.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Scan completed |
| `1` | Scan completed with issues, was cancelled, or the path is unusable |
| `2` | Invalid usage, or the report could not be written |

## Limits

- Sizes come from `lstat`. Hard links are counted once per path, so totals can exceed the space actually used.
- Sparse files report their logical size, not the blocks allocated.
- Permission errors are collected as issues and the scan continues, but the affected subtrees are missing from the totals.
- Junk detection is name based. A `node_modules` that is not a dependency folder will still be labelled one; the path and size are always printed so you can judge it.
- Old-log detection uses the file modification time and only matches `*.log` / `*.log.1`.
- No caching: every run re-walks the tree.
- `--duplicates` reads every file whose size repeats, so it is much slower than a plain scan and needs read permission on those files. A file that changes while it is being hashed can be grouped wrongly. Hard links are reported as duplicates even though deleting one of them frees no space.
- The scan is single-process and sequential. It is built for clarity and cancellation, not for saturating a fast NVMe drive.

## Development

```sh
npm test
node src/cli.ts . --top 5
```

Tests run against an injected in-memory filesystem, so they need no real disk and no network. CI runs on Node 24.

## Layout

```
src/size.ts   size parsing and formatting
src/scan.ts   the streamed walker: per-directory totals, extensions, junk
              candidates, size-grouped sha256 duplicate detection
src/main.ts   argument parsing, text rendering, injectable IO
src/cli.ts    the executable entry point
test/         node:test suites plus an in-memory filesystem helper
```

## License

MIT. See [LICENSE](LICENSE).
