import { test } from "node:test";
import assert from "node:assert/strict";
import { main } from "../src/main.ts";
import type { DiskIO } from "../src/main.ts";
import { dir, file, makeDiskFs } from "./helpers.ts";
import type { VNode } from "./helpers.ts";

const NOW = 1_700_000_000_000;

function capture(tree: VNode, options: { cwd?: string; signal?: AbortSignal } = {}): {
  io: DiskIO;
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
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
