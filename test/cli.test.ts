import { test } from "node:test";
import assert from "node:assert/strict";
import { main } from "../src/main.ts";
import type { DiskIO } from "../src/main.ts";
import { dir, file, fileWithContent, makeDiskFs } from "./helpers.ts";
import type { VNode } from "./helpers.ts";

const NOW = 1_700_000_000_000;

function capture(tree: VNode, options: { cwd?: string; signal?: AbortSignal } = {}): {
  io: DiskIO;
  out: string[];
  err: string[];
  writes: Array<{ path: string; content: string }>;
} {
  const out: string[] = [];
  const err: string[] = [];
  const writes: Array<{ path: string; content: string }> = [];
  return {
    out,
    err,
    writes,
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
      writeFile: (path, content) => writes.push({ path, content }),
      platform: "linux",
      clock: () => NOW,
      cwd: options.cwd ?? "/work",
      signal: options.signal,
    },
  };
}

function tree(): VNode {
  return dir({
    work: dir({
      "big.bin": file(2048),
      "small.txt": file(5),
      node_modules: dir({ dep: file(1024) }),
    }),
  });
}

test("cli text report scans the cwd by default", async () => {
  const { io, out } = capture(tree());
  const code = await main([], makeDiskFs(tree()), io);
  assert.equal(code, 0);
  const text = out.join("");
  assert.match(text, /diskfull: \/work/);
  assert.match(text, /biggest files/);
  assert.match(text, /node_modules/);
  assert.match(text, /nothing was deleted/);
});

test("cli --json returns the scan report", async () => {
  const { io, out } = capture(tree());
  const code = await main(["/work", "--json"], makeDiskFs(tree()), io);
  assert.equal(code, 0);
  const report = JSON.parse(out.join(""));
  assert.equal(report.root, "/work");
  assert.equal(report.files, 3);
  assert.equal(report.totalBytes, 3077);
  assert.equal(report.junk.length, 1);
});

test("cli --top limits the file list", async () => {
  const { io, out } = capture(tree());
  await main(["/work", "--top", "1", "--json"], makeDiskFs(tree()), io);
  const report = JSON.parse(out.join(""));
  assert.equal(report.topFiles.length, 1);
  assert.equal(report.topFiles[0].path, "/work/big.bin");
});

test("cli --min-size filters by bytes", async () => {
  const { io, out } = capture(tree());
  await main(["/work", "--min-size", "1KB", "--json"], makeDiskFs(tree()), io);
  const report = JSON.parse(out.join(""));
  assert.deepEqual(report.topFiles.map((record: { path: string }) => record.path), ["/work/big.bin", "/work/node_modules/dep"]);
});

test("cli --min-size accepts the equals form", async () => {
  const { io, out } = capture(tree());
  await main(["/work", "--min-size=2KB", "--json"], makeDiskFs(tree()), io);
  const report = JSON.parse(out.join(""));
  assert.equal(report.topFiles.length, 1);
});

test("cli rejects an invalid --min-size", async () => {
  const { io, err } = capture(tree());
  assert.equal(await main(["/work", "--min-size", "banana"], makeDiskFs(tree()), io), 2);
  assert.match(err.join(""), /invalid size/);
});

test("cli rejects an invalid --top", async () => {
  const { io, err } = capture(tree());
  assert.equal(await main(["/work", "--top", "0"], makeDiskFs(tree()), io), 2);
  assert.match(err.join(""), /invalid --top/);
});

test("cli rejects --top without a value", async () => {
  const { io } = capture(tree());
  assert.equal(await main(["/work", "--top"], makeDiskFs(tree()), io), 2);
});

test("cli rejects an unknown option", async () => {
  const { io, err } = capture(tree());
  assert.equal(await main(["--wat"], makeDiskFs(tree()), io), 2);
  assert.match(err.join(""), /unknown option/);
});

test("cli rejects two paths", async () => {
  const { io } = capture(tree());
  assert.equal(await main(["/a", "/b"], makeDiskFs(tree()), io), 2);
});

test("cli exits 1 for an unusable root", async () => {
  const { io, out } = capture(tree());
  const code = await main(["/missing"], makeDiskFs(tree()), io);
  assert.equal(code, 1);
  assert.match(out.join(""), /issues/);
});

test("cli exits 1 when part of the scan had errors", async () => {
  const broken = dir({ locked: dir({ x: file(1) }), ok: file(2) });
  const { io } = capture(broken);
  const code = await main(["/d"], makeDiskFs(broken, { fail: ["/d/locked"] }), io);
  assert.equal(code, 1);
});

test("cli exits 1 when the scan was cancelled", async () => {
  const { io, out } = capture(tree(), { signal: AbortSignal.abort() });
  const code = await main(["/work"], makeDiskFs(tree()), io);
  assert.equal(code, 1);
  assert.match(out.join(""), /cancelled/);
});

test("cli --help prints usage and exits 0", async () => {
  const { io, out } = capture(tree());
  assert.equal(await main(["--help"], makeDiskFs(tree()), io), 0);
  assert.match(out.join(""), /Usage:\n {2}diskfull/);
});

test("cli --version prints the version", async () => {
  const { io, out } = capture(tree());
  assert.equal(await main(["--version"], makeDiskFs(tree()), io), 0);
  assert.equal(out.join("").trim(), "0.1.0");
});

test("cli --duplicates reports identical files", async () => {
  const dup = dir({ work: dir({ a: fileWithContent("same"), b: fileWithContent("same"), c: fileWithContent("diff") }) });
  const { io, out } = capture(dup);
  assert.equal(await main(["/work", "--duplicates"], makeDiskFs(dup), io), 0);
  const text = out.join("");
  assert.match(text, /duplicate files \(1 group, 4 B could be reclaimed\)/);
  assert.match(text, /\/work\/a/);
  assert.match(text, /\/work\/b/);
  const duplicateSection = text.slice(text.indexOf("duplicate files"));
  assert.ok(!duplicateSection.includes("/work/c"));
});

test("cli --duplicates --json includes the groups", async () => {
  const dup = dir({ work: dir({ a: fileWithContent("same"), b: fileWithContent("same") }) });
  const { io, out } = capture(dup);
  await main(["/work", "--duplicates", "--json"], makeDiskFs(dup), io);
  const report = JSON.parse(out.join(""));
  assert.equal(report.duplicates.length, 1);
  assert.deepEqual(report.duplicates[0].paths.sort(), ["/work/a", "/work/b"]);
  assert.equal(report.duplicates[0].wasted, 4);
});

test("cli --json has no duplicates field unless asked", async () => {
  const { io, out } = capture(tree());
  await main(["/work", "--json"], makeDiskFs(tree()), io);
  assert.equal(JSON.parse(out.join("")).duplicates, undefined);
});

test("cli --duplicates --html includes the section", async () => {
  const dup = dir({ work: dir({ a: fileWithContent("same"), b: fileWithContent("same") }) });
  const { io, out } = capture(dup);
  await main(["/work", "--duplicates", "--html", "-"], makeDiskFs(dup), io);
  const html = out.join("");
  assert.match(html, /Duplicate files/);
  assert.match(html, /\/work\/a/);
});

test("cli --html - prints a self-contained dashboard", async () => {
  const { io, out } = capture(tree());
  const code = await main(["/work", "--html", "-"], makeDiskFs(tree()), io);
  assert.equal(code, 0);
  const html = out.join("");
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /<style>/);
  assert.ok(!html.includes("<link"));
  assert.match(html, /Biggest files/);
  assert.match(html, /big\.bin/);
  assert.match(html, /Biggest folders/);
  assert.match(html, /By extension/);
  assert.match(html, /Junk candidates/);
  assert.match(html, /nothing was deleted/);
});

test("cli --html <file> writes the dashboard and says where", async () => {
  const { io, out, writes } = capture(tree());
  const code = await main(["/work", "--html", "report.html"], makeDiskFs(tree()), io);
  assert.equal(code, 0);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.path, "report.html");
  assert.match(writes[0]!.content, /<!doctype html>/i);
  assert.match(out.join(""), /wrote report\.html/);
});

test("cli --html escapes paths", async () => {
  const hostile = dir({ "a<b>&c.txt": file(10) });
  const { io, out } = capture(hostile);
  await main(["/", "--html", "-"], makeDiskFs(hostile), io);
  const html = out.join("");
  assert.ok(!html.includes("<b>"));
  assert.match(html, /a&lt;b&gt;&amp;c\.txt/);
});

test("cli rejects --json with --html", async () => {
  const { io, err } = capture(tree());
  assert.equal(await main(["/work", "--json", "--html", "-"], makeDiskFs(tree()), io), 2);
  assert.match(err.join(""), /cannot be combined/);
});

test("cli --html without a value is a usage error", async () => {
  const { io, err } = capture(tree());
  assert.equal(await main(["/work", "--html"], makeDiskFs(tree()), io), 2);
  assert.match(err.join(""), /--html needs a file path/);
});

test("cli exits 2 when the dashboard cannot be written", async () => {
  const captured = capture(tree());
  const io: DiskIO = {
    ...captured.io,
    writeFile: () => {
      throw new Error("disk full");
    },
  };
  assert.equal(await main(["/work", "--html", "report.html"], makeDiskFs(tree()), io), 2);
  assert.match(captured.err.join(""), /cannot write report\.html: disk full/);
});
