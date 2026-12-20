import type { ScanReport } from "./scan.ts";
import { formatCount, formatSize } from "./size.ts";

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function bar(value: number, max: number): string {
  const percent = max > 0 ? Math.max(1, Math.round((value / max) * 100)) : 0;
  return `<div class="track"><div class="bar" style="width: ${percent}%"></div></div>`;
}

function sizeTable(
  title: string,
  rows: Array<{ label: string; size: number; detail?: string }>,
  empty: string,
): string {
  if (rows.length === 0) {
    return `<section><h2>${escapeHtml(title)}</h2><p class="muted">${escapeHtml(empty)}</p></section>`;
  }
  const max = Math.max(...rows.map((row) => row.size));
  const body = rows
    .map(
      (row) =>
        `<tr><td class="path">${escapeHtml(row.label)}${row.detail ? `<div class="detail">${escapeHtml(row.detail)}</div>` : ""}</td><td class="num">${formatSize(row.size)}</td><td class="chart">${bar(row.size, max)}</td></tr>`,
    )
    .join("\n        ");
  return `<section>
    <h2>${escapeHtml(title)}</h2>
    <table>
      <thead><tr><th>Path</th><th>Size</th><th></th></tr></thead>
      <tbody>
        ${body}
      </tbody>
    </table>
  </section>`;
}

function junkSection(report: ScanReport): string {
  if (report.junk.length === 0) {
    return `<section><h2>Junk candidates</h2><p class="muted">None found.</p></section>`;
  }
  const cards = report.junk
    .map(
      (junk) => `<article class="junk">
        <header><span class="badge">${escapeHtml(junk.kind)}</span><strong>${formatSize(junk.bytes)}</strong><span class="muted">${formatCount(junk.files)} file${junk.files === 1 ? "" : "s"}</span></header>
        <p class="path">${escapeHtml(junk.path)}</p>
        <p class="muted">${escapeHtml(junk.note)}</p>
        <pre>${escapeHtml(junk.suggestion)}</pre>
      </article>`,
    )
    .join("\n      ");
  return `<section>
    <h2>Junk candidates <span class="muted">- review before deleting, nothing was deleted</span></h2>
    ${cards}
  </section>`;
}

function duplicatesSection(report: ScanReport): string {
  if (report.duplicates === undefined) return "";
  if (report.duplicates.length === 0) {
    return `<section><h2>Duplicate files</h2><p class="muted">None found.</p></section>`;
  }
  const wasted = report.duplicates.reduce((sum, group) => sum + group.wasted, 0);
  const rows = report.duplicates
    .map(
      (group) => `<tr>
          <td class="path">${group.paths.map((p) => escapeHtml(p)).join("<br>")}<div class="detail">sha256 ${escapeHtml(group.hash.slice(0, 16))}...</div></td>
          <td class="num">${formatSize(group.size)} x${group.paths.length}</td>
          <td class="num">${formatSize(group.wasted)}</td>
        </tr>`,
    )
    .join("\n        ");
  return `<section>
    <h2>Duplicate files <span class="muted">- ${formatSize(wasted)} could be reclaimed, nothing was deleted</span></h2>
    <table>
      <thead><tr><th>Paths</th><th>Size</th><th>Reclaimable</th></tr></thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  </section>`;
}

function issuesSection(report: ScanReport): string {
  if (report.issues.length === 0) return "";
  const items = report.issues.map((issue) => `<li><code>${escapeHtml(issue.path)}</code>: ${escapeHtml(issue.message)}</li>`).join("\n      ");
  return `<section>
    <h2>Issues</h2>
    <ul>
      ${items}
    </ul>
  </section>`;
}

/** A self-contained HTML dashboard: inline CSS, no external assets, all text escaped. */
export function renderHtml(report: ScanReport): string {
  const title = `diskfull - ${report.root}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #1c2024; --muted: #667085; --bg: #ffffff; --card: #f6f7f9; --line: #dfe3e8; --accent: #0e7490; --warn: #b45309; }
  @media (prefers-color-scheme: dark) { :root { --fg: #e6e8eb; --muted: #98a2b3; --bg: #14171a; --card: #1c2024; --line: #2c3238; --accent: #67e8f9; --warn: #fbbf24; } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 1040px; margin: 0 auto; padding: 40px 24px 64px; }
  .eyebrow { margin: 0; color: var(--accent); font-weight: 600; letter-spacing: .08em; text-transform: uppercase; font-size: 12px; }
  h1 { margin: 4px 0 16px; font-size: 28px; word-break: break-all; }
  h2 { margin: 0 0 12px; font-size: 18px; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 28px; padding: 0; list-style: none; }
  .chips li { background: var(--card); border: 1px solid var(--line); border-radius: 999px; padding: 4px 12px; font-size: 13px; }
  section { margin: 0 0 32px; }
  table { width: 100%; border-collapse: collapse; background: var(--card); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid var(--line); vertical-align: middle; }
  th { font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); }
  tr:last-child td { border-bottom: 0; }
  td.num { font-variant-numeric: tabular-nums; white-space: nowrap; }
  td.chart { width: 32%; }
  .track { height: 8px; background: var(--line); border-radius: 999px; overflow: hidden; }
  .bar { height: 100%; background: var(--accent); border-radius: 999px; }
  .path { word-break: break-all; font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 13px; }
  .detail, .muted { color: var(--muted); font-size: 13px; }
  .junk { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 12px 16px; margin: 0 0 12px; }
  .junk header { display: flex; align-items: baseline; gap: 10px; }
  .junk p { margin: 4px 0; }
  .junk pre { margin: 8px 0 0; padding: 8px 10px; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; overflow-x: auto; font: 13px/1.4 ui-monospace, "Cascadia Code", Consolas, monospace; }
  .badge { background: var(--bg); border: 1px solid var(--line); border-radius: 999px; padding: 1px 9px; font-size: 12px; color: var(--muted); }
  .cancelled { border: 1px solid var(--warn); border-radius: 10px; padding: 10px 14px; margin: 0 0 24px; color: var(--warn); }
  footer { color: var(--muted); font-size: 12px; border-top: 1px solid var(--line); padding-top: 12px; }
</style>
</head>
<body>
<main>
  <header>
    <p class="eyebrow">diskfull</p>
    <h1>${escapeHtml(report.root)}</h1>
    <ul class="chips">
      <li>${formatCount(report.files)} files</li>
      <li>${formatCount(report.directories)} directories</li>
      <li>${formatSize(report.totalBytes)} total</li>
      <li>${(report.elapsedMs / 1000).toFixed(1)}s</li>
      ${report.symlinksSkipped > 0 ? `<li>${formatCount(report.symlinksSkipped)} symlinks skipped</li>` : ""}
    </ul>
  </header>

  ${report.cancelled ? `<p class="cancelled">Scan cancelled: the numbers below are partial.</p>` : ""}

  ${sizeTable("Biggest files", report.topFiles.map((file) => ({ label: file.path, size: file.size })), "No files matched.")}

  ${sizeTable(
    "Biggest folders",
    report.topDirs.map((dir) => ({ label: dir.path, size: dir.size, detail: `${formatCount(dir.files)} file${dir.files === 1 ? "" : "s"}` })),
    "No folders matched.",
  )}

  ${sizeTable(
    "By extension",
    report.extensions.map((ext) => ({ label: ext.extension, size: ext.bytes, detail: `${formatCount(ext.files)} file${ext.files === 1 ? "" : "s"}` })),
    "No extensions matched.",
  )}

  ${junkSection(report)}

  ${duplicatesSection(report)}

  ${issuesSection(report)}

  <footer>Generated by diskfull. Nothing was deleted: every suggestion is a command for you to review and run.</footer>
</main>
</body>
</html>
`;
}
