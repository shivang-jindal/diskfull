#!/usr/bin/env node
import { createReadStream, promises as fsp, writeFileSync } from "node:fs";
import { main } from "./main.ts";
import type { DiskFs } from "./scan.ts";

const diskFs: DiskFs = {
  readdir: (path) => fsp.readdir(path, { withFileTypes: true }),
  lstat: async (path) => {
    const stats = await fsp.lstat(path);
    return {
      isDirectory: () => stats.isDirectory(),
      isFile: () => stats.isFile(),
      size: stats.size,
      mtimeMs: stats.mtimeMs,
    };
  },
  open: (path) => createReadStream(path),
};

const controller = new AbortController();
process.once("SIGINT", () => {
  controller.abort();
  process.stderr.write("\ndiskfull: cancelling, printing partial results (press Ctrl+C again to force quit)\n");
});
process.once("SIGINT", () => process.exit(130));

process.stdout.on("error", (error) => {
  if ((error as NodeJS.ErrnoException).code === "EPIPE") process.exit(0);
  throw error;
});

process.exitCode = await main(process.argv.slice(2), diskFs, {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
  writeFile: (path, content) => writeFileSync(path, content),
  platform: process.platform,
  clock: () => Date.now(),
  cwd: process.cwd(),
  signal: controller.signal,
});
