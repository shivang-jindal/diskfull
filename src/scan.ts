/**
 * Streamed, cancellable disk usage scan.
 *
 * The DiskFs interface has no delete operation on purpose: this tool can
 * measure and suggest, but it cannot remove anything.
 */
import { createHash } from "node:crypto";

export interface DirEntry {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

export interface FileStat {
  isDirectory(): boolean;
  isFile(): boolean;
  size: number;
  mtimeMs: number;
}

export interface DiskFs {
  readdir(path: string): Promise<DirEntry[]>;
  lstat(path: string): Promise<FileStat>;
  /** File contents as chunks. Only the --duplicates pass reads them. */
  open(path: string): AsyncIterable<Uint8Array>;
}

export interface ScanOptions {
  root: string;
  minSize?: number;
  top?: number;
  signal?: AbortSignal;
  clock?: () => number;
  oldLogDays?: number;
  platform?: NodeJS.Platform;
  maxDepth?: number;
  /** Also hash same-size files and report identical ones. */
  duplicates?: boolean;
}

export interface FileRecord {
  path: string;
  size: number;
}

export interface DirRecord {
  path: string;
  size: number;
  files: number;
}

export interface ExtensionRecord {
  extension: string;
  bytes: number;
  files: number;
}

export interface JunkRecord {
  path: string;
  kind: string;
  note: string;
  bytes: number;
  files: number;
  suggestion: string;
}

export interface ScanIssue {
  path: string;
  message: string;
}

export interface DuplicateGroup {
  /** sha256 of the file contents, identical for every path in the group. */
  hash: string;
  size: number;
  paths: string[];
  /** Bytes reclaimable by keeping one copy: size * (paths.length - 1). */
  wasted: number;
}

export interface ScanReport {
  root: string;
  files: number;
  directories: number;
  totalBytes: number;
  elapsedMs: number;
  cancelled: boolean;
  topFiles: FileRecord[];
  topDirs: DirRecord[];
  extensions: ExtensionRecord[];
  junk: JunkRecord[];
  issues: ScanIssue[];
  symlinksSkipped: number;
  /** Present only when the scan was asked for duplicates. */
  duplicates?: DuplicateGroup[];
}

interface JunkDirPattern {
  name: string;
  kind: string;
  note: string;
}

/** Directory names that are usually safe to re-create or delete after review. */
export const JUNK_DIRS: JunkDirPattern[] = [
  { name: "node_modules", kind: "dependencies", note: "reinstallable with npm install" },
  { name: ".git", kind: "vcs", note: "deleting this removes the repository history" },
  { name: ".cache", kind: "cache", note: "safe to rebuild" },
  { name: ".npm", kind: "cache", note: "npm cache, safe to rebuild" },
  { name: ".pnpm-store", kind: "cache", note: "pnpm store, safe to rebuild" },
  { name: "__pycache__", kind: "cache", note: "Python bytecode, safe to rebuild" },
  { name: ".pytest_cache", kind: "cache", note: "test cache, safe to rebuild" },
  { name: ".mypy_cache", kind: "cache", note: "type-check cache, safe to rebuild" },
  { name: ".ruff_cache", kind: "cache", note: "lint cache, safe to rebuild" },
  { name: ".parcel-cache", kind: "cache", note: "build cache, safe to rebuild" },
  { name: ".gradle", kind: "cache", note: "Gradle cache, safe to rebuild" },
  { name: ".next", kind: "build-output", note: "Next.js build output, safe to rebuild" },
  { name: "dist", kind: "build-output", note: "build output, safe to rebuild if you do not ship it as-is" },
];

function separator(platform: NodeJS.Platform): string {
  return platform === "win32" ? "\\" : "/";
}

function join(dir: string, name: string, platform: NodeJS.Platform): string {
  const sep = separator(platform);
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

function baseName(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return path.slice(cut + 1);
}

function dirName(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut <= 0 ? path.slice(0, cut + 1) : path.slice(0, cut);
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "(none)";
  return name.slice(dot).toLowerCase();
}

function depthOf(path: string): number {
  return path.split(/[\\/]/).filter((part) => part !== "").length;
}

export function removalSuggestion(path: string, platform: NodeJS.Platform, isDir: boolean): string {
  if (platform === "win32") {
    return isDir ? `Remove-Item -Recurse -Force "${path}"` : `Remove-Item -Force "${path}"`;
  }
  return isDir ? `rm -rf -- "${path}"` : `rm -- "${path}"`;
}

function isJunkName(name: string): JunkDirPattern | null {
  const lower = name.toLowerCase();
  for (const pattern of JUNK_DIRS) {
    if (pattern.name.toLowerCase() === lower) return pattern;
  }
  return null;
}

function isLogName(name: string): boolean {
  return /\.log(\.\d+)?$/i.test(name);
}

/**
 * Walk `root` without following symlinks, aggregating sizes per directory,
 * extension and junk candidate. Returns partial results when aborted.
 */
export async function scanDisk(fs: DiskFs, options: ScanOptions): Promise<ScanReport> {
  const platform = options.platform ?? process.platform;
  const top = Math.max(1, options.top ?? 15);
  const minSize = Math.max(0, options.minSize ?? 0);
  const oldLogDays = options.oldLogDays ?? 30;
  const maxDepth = options.maxDepth ?? 64;
  const clock = options.clock ?? (() => Date.now());
  const started = clock();
  const now = clock();
  const signal = options.signal;

  const report: ScanReport = {
    root: options.root,
    files: 0,
    directories: 0,
    totalBytes: 0,
    elapsedMs: 0,
    cancelled: false,
    topFiles: [],
    topDirs: [],
    extensions: [],
    junk: [],
    issues: [],
    symlinksSkipped: 0,
  };

  let rootStat: FileStat;
  try {
    rootStat = await fs.lstat(options.root);
  } catch (error) {
    report.issues.push({ path: options.root, message: errorMessage(error) });
    report.elapsedMs = clock() - started;
    return report;
  }
  if (!rootStat.isDirectory()) {
    report.issues.push({ path: options.root, message: "not a directory" });
    report.elapsedMs = clock() - started;
    return report;
  }

  const dirTotals = new Map<string, { size: number; files: number }>();
  const parentOf = new Map<string, string>();
  const junkDirs: Array<{ path: string; pattern: JunkDirPattern }> = [];
  const oldLogs = new Map<string, { bytes: number; files: number }>();
  const extensions = new Map<string, { bytes: number; files: number }>();
  // Only files whose size repeats can be duplicates, so group by size and hash later.
  const bySize = options.duplicates ? new Map<number, string[]>() : null;
  let topFiles: FileRecord[] = [];
  const oldLogCutoff = now - oldLogDays * 86_400_000;

  const stack: Array<{ path: string; depth: number }> = [{ path: options.root, depth: 0 }];
  dirTotals.set(options.root, { size: 0, files: 0 });

  while (stack.length > 0) {
    if (signal?.aborted) {
      report.cancelled = true;
      break;
    }
    const current = stack.pop()!;
    report.directories += 1;
    let entries: DirEntry[];
    try {
      entries = await fs.readdir(current.path);
    } catch (error) {
      report.issues.push({ path: current.path, message: errorMessage(error) });
      continue;
    }
    const totals = dirTotals.get(current.path) ?? { size: 0, files: 0 };
    dirTotals.set(current.path, totals);

    for (const entry of entries) {
      if (signal?.aborted) {
        report.cancelled = true;
        break;
      }
      const full = join(current.path, entry.name, platform);
      if (entry.isSymbolicLink()) {
        report.symlinksSkipped += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (current.depth + 1 > maxDepth) {
          report.issues.push({ path: full, message: `maximum depth ${maxDepth} reached; not descending` });
          continue;
        }
        parentOf.set(full, current.path);
        dirTotals.set(full, { size: 0, files: 0 });
        const junk = isJunkName(entry.name);
        if (junk && full !== options.root) junkDirs.push({ path: full, pattern: junk });
        stack.push({ path: full, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;

      let stat: FileStat;
      try {
        stat = await fs.lstat(full);
      } catch (error) {
        report.issues.push({ path: full, message: errorMessage(error) });
        continue;
      }
      if (!stat.isFile()) continue;

      report.files += 1;
      report.totalBytes += stat.size;
      totals.size += stat.size;
      totals.files += 1;

      if (bySize) {
        const sameSize = bySize.get(stat.size);
        if (sameSize) sameSize.push(full);
        else bySize.set(stat.size, [full]);
      }

      const ext = extensionOf(entry.name);
      const extTotals = extensions.get(ext) ?? { bytes: 0, files: 0 };
      extTotals.bytes += stat.size;
      extTotals.files += 1;
      extensions.set(ext, extTotals);

      topFiles.push({ path: full, size: stat.size });
      if (topFiles.length > top * 4) {
        topFiles.sort((a, b) => b.size - a.size);
        topFiles = topFiles.slice(0, top);
      }

      if (isLogName(entry.name) && stat.mtimeMs < oldLogCutoff) {
        const dir = dirName(full);
        const logs = oldLogs.get(dir) ?? { bytes: 0, files: 0 };
        logs.bytes += stat.size;
        logs.files += 1;
        oldLogs.set(dir, logs);
      }
    }
    if (report.cancelled) break;
  }

  // Propagate child directory sizes up to their parents, deepest first.
  const dirsByDepth = [...dirTotals.keys()].sort((a, b) => depthOf(b) - depthOf(a));
  for (const dir of dirsByDepth) {
    const parent = parentOf.get(dir);
    if (!parent) continue;
    const child = dirTotals.get(dir);
    const parentTotals = dirTotals.get(parent);
    if (!child || !parentTotals) continue;
    parentTotals.size += child.size;
    parentTotals.files += child.files;
  }

  topFiles.sort((a, b) => b.size - a.size);
  report.topFiles = topFiles.filter((record) => record.size >= minSize).slice(0, top);

  report.topDirs = [...dirTotals.entries()]
    .map(([path, totals]) => ({ path, size: totals.size, files: totals.files }))
    .filter((record) => record.size >= minSize)
    .sort((a, b) => b.size - a.size)
    .slice(0, top);

  report.extensions = [...extensions.entries()]
    .map(([extension, totals]) => ({ extension, bytes: totals.bytes, files: totals.files }))
    .sort((a, b) => b.bytes - a.bytes);

  const junkRecords: JunkRecord[] = [];
  const keptJunkPaths: string[] = [];
  const junkCandidates = junkDirs
    .map((candidate) => ({ ...candidate, totals: dirTotals.get(candidate.path) ?? { size: 0, files: 0 } }))
    .sort((a, b) => a.path.length - b.path.length);
  for (const candidate of junkCandidates) {
    const nested = keptJunkPaths.some((kept) => candidate.path.startsWith(kept + separator(platform)) || candidate.path.startsWith(`${kept}/`) || candidate.path.startsWith(`${kept}\\`));
    if (nested) continue;
    keptJunkPaths.push(candidate.path);
    junkRecords.push({
      path: candidate.path,
      kind: candidate.pattern.kind,
      note: candidate.pattern.note,
      bytes: candidate.totals.size,
      files: candidate.totals.files,
      suggestion: removalSuggestion(candidate.path, platform, true),
    });
  }
  for (const [dir, logs] of oldLogs) {
    junkRecords.push({
      path: dir,
      kind: "old-logs",
      note: `*.log files older than ${oldLogDays} days`,
      bytes: logs.bytes,
      files: logs.files,
      suggestion: removalSuggestion(join(dir, "*.log", platform), platform, false),
    });
  }
  report.junk = junkRecords.sort((a, b) => b.bytes - a.bytes);

  if (bySize) {
    const groups: DuplicateGroup[] = [];
    const candidates = [...bySize.entries()].filter(([size, paths]) => size > 0 && paths.length > 1);
    for (const [size, paths] of candidates) {
      if (signal?.aborted) {
        report.cancelled = true;
        break;
      }
      const byHash = new Map<string, string[]>();
      for (const file of paths) {
        if (signal?.aborted) {
          report.cancelled = true;
          break;
        }
        const digest = await hashFile(fs, file);
        if (typeof digest !== "string") {
          report.issues.push({ path: file, message: `cannot hash for duplicate check: ${digest.error}` });
          continue;
        }
        const same = byHash.get(digest);
        if (same) same.push(file);
        else byHash.set(digest, [file]);
      }
      if (report.cancelled) break;
      for (const [hash, same] of byHash) {
        if (same.length < 2) continue;
        groups.push({ hash, size, paths: same, wasted: size * (same.length - 1) });
      }
    }
    report.duplicates = groups.sort((a, b) => b.wasted - a.wasted || b.size - a.size);
  }

  report.elapsedMs = clock() - started;
  return report;
}

/** Stream a file through sha256 without ever holding it whole in memory. */
async function hashFile(fs: DiskFs, path: string): Promise<string | { error: string }> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of fs.open(path)) hash.update(chunk);
  } catch (error) {
    return { error: errorMessage(error) };
  }
  return hash.digest("hex");
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code ? `${code}: ${error.message}` : error.message;
  }
  return String(error);
}
