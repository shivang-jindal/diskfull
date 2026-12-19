/** Size parsing and formatting. Binary units (1 KB = 1024 bytes). */

const UNITS: Array<{ suffix: string; multiplier: number }> = [
  { suffix: "tb", multiplier: 1024 ** 4 },
  { suffix: "tib", multiplier: 1024 ** 4 },
  { suffix: "gb", multiplier: 1024 ** 3 },
  { suffix: "gib", multiplier: 1024 ** 3 },
  { suffix: "mb", multiplier: 1024 ** 2 },
  { suffix: "mib", multiplier: 1024 ** 2 },
  { suffix: "kb", multiplier: 1024 },
  { suffix: "kib", multiplier: 1024 },
  { suffix: "b", multiplier: 1 },
];

/**
 * Parse "50MB", "1.5GB", "1024", "10 kib" into bytes.
 * Throws for anything that is not a non-negative number with an optional unit.
 */
export function parseSize(value: string): number {
  const text = value.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/.exec(text);
  if (!match) throw new Error(`invalid size: "${value}" (expected something like 50MB, 1.5GB or 123)`);
  const amount = Number(match[1]);
  const suffix = match[2]!;
  if (!Number.isFinite(amount) || amount < 0) throw new Error(`invalid size: "${value}"`);
  if (suffix === "") return Math.round(amount);
  const unit = UNITS.find((candidate) => candidate.suffix === suffix);
  if (!unit) throw new Error(`unknown size unit "${suffix}" in "${value}" (use B, KB, MB, GB or TB)`);
  return Math.round(amount * unit.multiplier);
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB", "PB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

export function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}
