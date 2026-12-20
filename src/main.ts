import type { ScanReport } from "./scan.ts";
import { scanDisk } from "./scan.ts";
import type { DiskFs } from "./scan.ts";
import { formatCount, formatSize, parseSize } from "./size.ts";
import { renderHtml } from "./html.ts";

export interface DiskIO {
  stdout(text: string): void;
  stderr(text: string): void;
  writeFile(path: string, content: string): void;
  platform: NodeJS.Platform;
  clock(): number;
  cwd: string;
  signal?: AbortSignal;
}

export interface ParsedArgs {
  path: string | null;
  top: number;
  minSize: number;
  json: boolean;
  html: string | null;
  duplicates: boolean;
  help: boolean;
  version: boolean;
}

export const HELP = `diskfull - find out what is eating your disk

Usage:
  diskfull [path] [--top 15] [--min-size 50MB] [--json | --html report.html]
  diskfull [path] --duplicates [--json | --html report.html]

Scans a directory (never following symlinks), aggregating sizes per folder
and per extension, and lists junk candidates (node_modules, .git, caches,
old logs) with cleanup suggestions.

--duplicates also hashes files that share a size (sha256, streamed) and
groups the identical ones, so you can see what is stored twice and how much
space keeping one copy would reclaim.

This tool never deletes anything. It prints what it found and a command you
could review and run yourself.

Options:
  --duplicates     Report identical files by content hash.
  --top <n>        How many files and folders to list. Default 15.
  --min-size <n>   Only list files/folders at least this large. Accepts
                   B, KB, MB, GB, TB (binary units) or a raw byte count.
  --json           Print a machine-readable report.
  --html <file>    Write a standalone HTML dashboard instead. Use - for stdout.
  -h, --help       Show this help.
  -v, --version    Show the version.

Exit codes:
  0  scan completed
  1  scan completed with issues, was cancelled, or the path is unusable
  2  invalid usage, or the report could not be written
`;

export const VERSION = "0.1.0";

export class UsageError extends Error {}

function parseTop(value: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1) throw new UsageError(`invalid --top value: ${value} (expected a positive integer)`);
  return Number(value);
}

function parseMinSize(value: string): number {
  try {
    return parseSize(value);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { path: null, top: 15, minSize: 0, json: false, html: null, duplicates: false, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") parsed.json = true;
    else if (arg === "--duplicates") parsed.duplicates = true;
    else if (arg === "-h" || arg === "--help") parsed.help = true;
    else if (arg === "-v" || arg === "--version") parsed.version = true;
    else if (arg === "--html") {
      const value = argv[i + 1];
      if (value === undefined) throw new UsageError("--html needs a file path (use - for stdout)");
      i += 1;
      parsed.html = value;
    } else if (arg.startsWith("--html=")) {
      parsed.html = arg.slice("--html=".length);
      if (!parsed.html) throw new UsageError("--html needs a file path (use - for stdout)");
    } else if (arg === "--top") {
      const value = argv[i + 1];
      if (value === undefined) throw new UsageError("--top needs a value");
      i += 1;
      parsed.top = parseTop(value);
    } else if (arg.startsWith("--top=")) {
      parsed.top = parseTop(arg.slice("--top=".length));
    } else if (arg === "--min-size") {
      const value = argv[i + 1];
      if (value === undefined) throw new UsageError("--min-size needs a value");
      i += 1;
      parsed.minSize = parseMinSize(value);
    } else if (arg.startsWith("--min-size=")) {
      parsed.minSize = parseMinSize(arg.slice("--min-size=".length));
    } else if (arg.startsWith("-")) throw new UsageError(`unknown option: ${arg}`);
    else if (parsed.path === null) parsed.path = arg;
    else throw new UsageError(`only one path can be scanned at a time (got "${parsed.path}" and "${arg}")`);
  }
  if (parsed.json && parsed.html !== null) throw new UsageError("--json and --html cannot be combined");
  return parsed;
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}

function plural(n: number, word: string): string {
  return `${formatCount(n)} ${word}${n === 1 ? "" : "s"}`;
}

export function renderText(report: ScanReport): string {
  const lines: string[] = [];
  lines.push(`diskfull: ${report.root}`);
  lines.push(
    `  scanned ${plural(report.files, "file")} in ${plural(report.directories, "directory")}, ${formatSize(report.totalBytes)} in ${(report.elapsedMs / 1000).toFixed(1)}s`,
  );
  if (report.cancelled) lines.push("  cancelled: results are partial");
  if (report.symlinksSkipped > 0) lines.push(`  skipped ${plural(report.symlinksSkipped, "symlink")}`);

  const allSizes = [
    ...report.topFiles.map((record) => record.size),
    ...report.topDirs.map((record) => record.size),
    ...report.junk.map((record) => record.bytes),
    ...(report.duplicates ?? []).map((group) => group.size),
  ];
  const sizeWidth = Math.max(4, ...allSizes.map((size) => formatSize(size).length));

  lines.push("biggest files");
  if (report.topFiles.length === 0) lines.push("  (none)");
  for (const file of report.topFiles) lines.push(`  ${pad(formatSize(file.size), sizeWidth)}  ${file.path}`);

  lines.push("biggest folders");
  if (report.topDirs.length === 0) lines.push("  (none)");
  for (const dir of report.topDirs) {
    lines.push(`  ${pad(formatSize(dir.size), sizeWidth)}  ${dir.path}  (${plural(dir.files, "file")})`);
  }

  lines.push("by extension");
  if (report.extensions.length === 0) lines.push("  (none)");
  for (const ext of report.extensions.slice(0, 15)) {
    lines.push(`  ${pad(ext.extension, 8)} ${pad(formatSize(ext.bytes), sizeWidth)}  (${plural(ext.files, "file")})`);
  }

  lines.push("junk candidates (review before deleting - nothing was deleted)");
  if (report.junk.length === 0) lines.push("  (none)");
  for (const junk of report.junk) {
    lines.push(`  ${pad(formatSize(junk.bytes), sizeWidth)}  ${junk.kind}  ${junk.path}`);
    lines.push(`  ${" ".repeat(sizeWidth)}  ${junk.note}`);
    lines.push(`  ${" ".repeat(sizeWidth)}  suggestion: ${junk.suggestion}`);
  }

  if (report.duplicates !== undefined) {
    const wasted = report.duplicates.reduce((sum, group) => sum + group.wasted, 0);
    lines.push(`duplicate files (${plural(report.duplicates.length, "group")}, ${formatSize(wasted)} could be reclaimed)`);
    if (report.duplicates.length === 0) lines.push("  (none)");
    for (const group of report.duplicates) {
      lines.push(`  ${pad(formatSize(group.size), sizeWidth)}  x${group.paths.length}  sha256 ${group.hash.slice(0, 12)}  (${formatSize(group.wasted)} reclaimable)`);
      for (const filePath of group.paths) lines.push(`  ${" ".repeat(sizeWidth)}  ${filePath}`);
    }
  }

  if (report.issues.length > 0) {
    lines.push("issues");
    for (const issue of report.issues) lines.push(`  ${issue.path}: ${issue.message}`);
  }
  return lines.join("\n");
}

export async function main(argv: string[], fs: DiskFs, io: DiskIO): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`diskfull: ${error.message}\nTry --help for usage.`);
      return 2;
    }
    throw error;
  }
  if (args.help) {
    io.stdout(HELP);
    return 0;
  }
  if (args.version) {
    io.stdout(`${VERSION}\n`);
    return 0;
  }

  const root = args.path ?? io.cwd;
  const report = await scanDisk(fs, {
    root,
    top: args.top,
    minSize: args.minSize,
    signal: io.signal,
    clock: io.clock,
    platform: io.platform,
    duplicates: args.duplicates,
  });

  if (args.html !== null) {
    const document = renderHtml(report);
    if (args.html === "-") {
      io.stdout(document);
    } else {
      try {
        io.writeFile(args.html, document);
      } catch (error) {
        io.stderr(`diskfull: cannot write ${args.html}: ${(error as Error).message}`);
        return 2;
      }
      io.stdout(`diskfull: wrote ${args.html}\n`);
    }
  } else if (args.json) io.stdout(`${JSON.stringify(report, null, 2)}\n`);
  else io.stdout(`${renderText(report)}\n`);

  if (report.cancelled) return 1;
  if (report.issues.length > 0 && report.files === 0 && report.directories <= 1) return 1;
  return report.issues.length > 0 ? 1 : 0;
}
