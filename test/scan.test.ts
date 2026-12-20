import { test } from "node:test";
import assert from "node:assert/strict";
import { scanDisk } from "../src/scan.ts";
import type { DiskFs, ScanOptions } from "../src/scan.ts";
import { formatSize, parseSize } from "../src/size.ts";
import { dir, file, fileWithContent, link, makeDiskFs, mountAt } from "./helpers.ts";
import type { VNode } from "./helpers.ts";

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

function scan(tree: VNode, root: string, options: Partial<ScanOptions> = {}) {
  return scanDisk(makeDiskFs(mountAt(root, tree)), { root, clock: () => NOW, platform: "linux", ...options });
}

function sampleTree(): VNode {
  return dir({
    "big.bin": file(1000),
    "small.txt": file(10),
    app: dir({
      "index.js": file(100),
      node_modules: dir({
        "dep.js": file(500),
      }),
    }),
  });
}

test("parseSize understands MB", () => {
  assert.equal(parseSize("50MB"), 50 * 1024 * 1024);
});

test("parseSize understands fractional GB", () => {
  assert.equal(parseSize("1.5GB"), Math.round(1.5 * 1024 ** 3));
});

test("parseSize accepts a raw byte count", () => {
  assert.equal(parseSize("1024"), 1024);
});

test("parseSize accepts KiB with a space", () => {
  assert.equal(parseSize("10 kib"), 10 * 1024);
});

test("parseSize rejects garbage", () => {
  assert.throws(() => parseSize("banana"), /invalid size/);
});

test("parseSize rejects unknown units", () => {
  assert.throws(() => parseSize("10 parsecs"), /invalid size|unknown size unit/);
});

test("formatSize uses binary units", () => {
  assert.equal(formatSize(0), "0 B");
  assert.equal(formatSize(1023), "1023 B");
  assert.equal(formatSize(1024), "1.0 KB");
  assert.equal(formatSize(1024 ** 3), "1.0 GB");
});

test("scanDisk totals files and bytes", async () => {
  const report = await scan(sampleTree(), "/data");
  assert.equal(report.files, 4);
  assert.equal(report.totalBytes, 1610);
});

test("scanDisk returns the biggest files in order", async () => {
  const report = await scan(sampleTree(), "/data", { top: 3 });
  assert.deepEqual(
    report.topFiles.map((record) => record.path),
    ["/data/big.bin", "/data/app/node_modules/dep.js", "/data/app/index.js"],
  );
});

test("scanDisk aggregates folder sizes recursively", async () => {
  const report = await scan(sampleTree(), "/data");
  const byPath = new Map(report.topDirs.map((record) => [record.path, record]));
  assert.equal(byPath.get("/data")!.size, 1610);
  assert.equal(byPath.get("/data/app")!.size, 600);
  assert.equal(byPath.get("/data/app/node_modules")!.size, 500);
});

test("scanDisk groups by extension", async () => {
  const report = await scan(sampleTree(), "/data");
  const byExt = new Map(report.extensions.map((record) => [record.extension, record]));
  assert.equal(byExt.get(".bin")!.bytes, 1000);
  assert.equal(byExt.get(".js")!.files, 2);
  assert.equal(byExt.get(".txt")!.bytes, 10);
});

test("scanDisk extension grouping is case-insensitive", async () => {
  const report = await scan(dir({ "A.TXT": file(5), "b.txt": file(7) }), "/d");
  const txt = report.extensions.find((record) => record.extension === ".txt")!;
  assert.equal(txt.files, 2);
  assert.equal(txt.bytes, 12);
});

test("scanDisk applies --min-size to top files and folders", async () => {
  const report = await scan(sampleTree(), "/data", { minSize: 1000 });
  assert.deepEqual(report.topFiles.map((record) => record.path), ["/data/big.bin"]);
  assert.deepEqual(report.topDirs.map((record) => record.path), ["/data"]);
});

test("scanDisk finds node_modules as junk", async () => {
  const report = await scan(sampleTree(), "/data", { platform: "linux" });
  const junk = report.junk.find((record) => record.kind === "dependencies");
  assert.ok(junk);
  assert.equal(junk.path, "/data/app/node_modules");
  assert.equal(junk.bytes, 500);
  assert.match(junk.suggestion, /rm -rf/);
});

test("scanDisk marks .git as a dangerous junk candidate", async () => {
  const report = await scan(dir({ repo: dir({ ".git": dir({ objects: file(42) }) }) }), "/d");
  const git = report.junk.find((record) => record.kind === "vcs");
  assert.ok(git);
  assert.match(git.note, /history/);
});

test("scanDisk finds cache directories", async () => {
  const report = await scan(dir({ ".cache": dir({ blob: file(99) }) }), "/d");
  assert.equal(report.junk[0]!.kind, "cache");
  assert.equal(report.junk[0]!.bytes, 99);
});

test("scanDisk finds old logs", async () => {
  const report = await scan(dir({ "old.log": file(300, NOW - 40 * DAY) }), "/d");
  const logs = report.junk.find((record) => record.kind === "old-logs");
  assert.ok(logs);
  assert.equal(logs.bytes, 300);
});

test("scanDisk ignores fresh logs", async () => {
  const report = await scan(dir({ "fresh.log": file(300, NOW - DAY) }), "/d");
  assert.equal(report.junk.length, 0);
});

test("scanDisk groups old logs per directory", async () => {
  const report = await scan(dir({ "a.log": file(10, NOW - 40 * DAY), "b.log": file(20, NOW - 50 * DAY) }), "/d");
  const logs = report.junk.find((record) => record.kind === "old-logs")!;
  assert.equal(logs.files, 2);
  assert.equal(logs.bytes, 30);
});

test("scanDisk does not double count nested junk directories", async () => {
  const report = await scan(
    dir({ node_modules: dir({ a: file(10), nested: dir({ node_modules: dir({ b: file(20) }) }) }) }),
    "/d",
  );
  const nodeModules = report.junk.filter((record) => record.kind === "dependencies");
  assert.equal(nodeModules.length, 1);
  assert.equal(nodeModules[0]!.bytes, 30);
});

test("scanDisk skips symlinks instead of following them", async () => {
  const report = await scan(dir({ real: file(10), link: link() }), "/d");
  assert.equal(report.symlinksSkipped, 1);
  assert.equal(report.files, 1);
});

test("scanDisk records unreadable directories as issues and continues", async () => {
  const fs = makeDiskFs(mountAt("/d", dir({ locked: dir({ x: file(5) }), ok: file(7) })), { fail: ["/d/locked"] });
  const report = await scanDisk(fs, { root: "/d", platform: "linux", clock: () => NOW });
  assert.equal(report.issues.length, 1);
  assert.match(report.issues[0]!.message, /EACCES/);
  assert.equal(report.files, 1);
});

test("scanDisk reports a missing root", async () => {
  const report = await scanDisk(makeDiskFs(dir({})), { root: "/nope", platform: "linux", clock: () => NOW });
  assert.equal(report.issues.length, 1);
  assert.equal(report.files, 0);
});

test("scanDisk rejects a file as root", async () => {
  const fs = makeDiskFs(dir({ d: dir({ "a.txt": file(3) }) }));
  const report = await scanDisk(fs, { root: "/d/a.txt", platform: "linux", clock: () => NOW });
  assert.equal(report.issues[0]!.message, "not a directory");
});

test("scanDisk cancels on an aborted signal", async () => {
  const controller = new AbortController();
  const fs = makeDiskFs(mountAt("/d", dir({ a: file(1), sub: dir({ b: file(2) }) })), {
    onReaddir: () => controller.abort(),
  });
  const report = await scanDisk(fs, { root: "/d", clock: () => NOW, signal: controller.signal });
  assert.equal(report.cancelled, true);
  assert.equal(report.files, 0);
});

test("scanDisk bounds the top file list", async () => {
  const children: Record<string, VNode> = {};
  for (let i = 0; i < 100; i++) children[`f${i}.bin`] = file(i);
  const report = await scan(dir(children), "/d", { top: 3 });
  assert.equal(report.topFiles.length, 3);
  assert.deepEqual(report.topFiles.map((record) => record.size), [99, 98, 97]);
});

test("scanDisk handles an empty directory", async () => {
  const report = await scan(dir({}), "/d");
  assert.equal(report.files, 0);
  assert.equal(report.totalBytes, 0);
  assert.equal(report.topDirs.length, 1);
  assert.deepEqual(report.issues, []);
});

test("scanDisk does not descend past maxDepth", async () => {
  const report = await scan(dir({ a: dir({ b: dir({ c: file(5) }) }) }), "/d", { maxDepth: 0 });
  assert.equal(report.files, 0);
  assert.ok(report.issues.some((issue) => /maximum depth/.test(issue.message)));
});

test("scanDisk uses platform-specific cleanup suggestions", async () => {
  const win = await scan(dir({ ".cache": dir({ x: file(1) }) }), "C:\\d", { platform: "win32" });
  assert.match(win.junk[0]!.suggestion, /Remove-Item -Recurse -Force/);
  const posix = await scan(dir({ ".cache": dir({ x: file(1) }) }), "/d", { platform: "linux" });
  assert.match(posix.junk[0]!.suggestion, /rm -rf/);
});

test("scanDisk finds duplicate files by content when asked", async () => {
  const tree = dir({
    a: fileWithContent("hello"),
    b: fileWithContent("hello"),
    c: fileWithContent("world"), // same size as a and b, different bytes
    d: fileWithContent("other"),
  });
  const report = await scan(tree, "/data", { duplicates: true });
  assert.equal(report.duplicates!.length, 1);
  const group = report.duplicates![0]!;
  assert.deepEqual([...group.paths].sort(), ["/data/a", "/data/b"]);
  assert.equal(group.size, 5);
  assert.equal(group.wasted, 5);
  assert.match(group.hash, /^[0-9a-f]{64}$/);
});

test("scanDisk leaves duplicates undefined without the option", async () => {
  const report = await scan(sampleTree(), "/data");
  assert.equal(report.duplicates, undefined);
});

test("scanDisk skips empty files in duplicate detection", async () => {
  const tree = dir({ e1: fileWithContent(""), e2: fileWithContent(""), u: fileWithContent("unique") });
  const report = await scan(tree, "/data", { duplicates: true });
  assert.deepEqual(report.duplicates, []);
});

test("scanDisk sorts duplicate groups by reclaimable bytes", async () => {
  const tree = dir({
    "big-a": fileWithContent("0123456789"),
    "big-b": fileWithContent("0123456789"),
    "big-c": fileWithContent("0123456789"),
    "small-a": fileWithContent("xy"),
    "small-b": fileWithContent("xy"),
  });
  const report = await scan(tree, "/data", { duplicates: true });
  assert.equal(report.duplicates!.length, 2);
  assert.equal(report.duplicates![0]!.paths.length, 3);
  assert.equal(report.duplicates![0]!.wasted, 20);
  assert.equal(report.duplicates![1]!.wasted, 2);
});

test("scanDisk reports a file it cannot hash and keeps the rest", async () => {
  const tree = mountAt("/data", dir({ a: fileWithContent("same"), b: fileWithContent("same") }));
  const base = makeDiskFs(tree);
  const fs: DiskFs = {
    ...base,
    open: (path) =>
      path === "/data/a"
        ? (async function* () {
            throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
          })()
        : base.open(path),
  };
  const report = await scanDisk(fs, { root: "/data", platform: "linux", clock: () => NOW, duplicates: true });
  assert.ok(report.issues.some((issue) => issue.path === "/data/a" && /cannot hash/.test(issue.message)));
  assert.equal(report.duplicates!.length, 0);
});
