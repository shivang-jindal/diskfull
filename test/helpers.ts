import type { DiskFs } from "../src/scan.ts";

export type VNode =
  | { type: "dir"; children: Record<string, VNode> }
  | { type: "file"; size: number; mtimeMs?: number; content?: string }
  | { type: "link" };

export function dir(children: Record<string, VNode>): VNode {
  return { type: "dir", children };
}

export function file(size: number, mtimeMs?: number): VNode {
  return { type: "file", size, mtimeMs };
}

/** A file whose size is the UTF-8 length of `content`, so hashing can tell copies apart. */
export function fileWithContent(content: string, mtimeMs?: number): VNode {
  return { type: "file", size: new TextEncoder().encode(content).length, content, mtimeMs };
}

export function link(): VNode {
  return { type: "link" };
}

/** Build a tree where `node` is mounted at an absolute path like "/data" or "C:\\d". */
export function mountAt(path: string, node: VNode): VNode {
  const parts = path.split(/[\\/]/).filter((part) => part !== "");
  let out: VNode = node;
  for (let i = parts.length - 1; i >= 0; i--) out = dir({ [parts[i]!]: out });
  return out;
}

export interface FakeFsOptions {
  fail?: string[];
  onReaddir?: (path: string) => void;
}

export function makeDiskFs(tree: VNode, options: FakeFsOptions = {}): DiskFs {
  function lookup(path: string): VNode | null {
    const parts = path.split(/[\\/]/).filter((part) => part !== "");
    let node: VNode = tree;
    for (const part of parts) {
      if (node.type !== "dir") return null;
      const child = node.children[part];
      if (!child) return null;
      node = child;
    }
    return node;
  }
  return {
    async readdir(path) {
      options.onReaddir?.(path);
      if (options.fail?.includes(path)) {
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      }
      const node = lookup(path);
      if (!node || node.type !== "dir") {
        throw Object.assign(new Error(`ENOENT: no such directory '${path}'`), { code: "ENOENT" });
      }
      return Object.entries(node.children).map(([name, child]) => ({
        name,
        isDirectory: () => child.type === "dir",
        isFile: () => child.type === "file",
        isSymbolicLink: () => child.type === "link",
      }));
    },
    async lstat(path) {
      const node = lookup(path);
      if (!node) throw Object.assign(new Error(`ENOENT: no such file '${path}'`), { code: "ENOENT" });
      if (node.type === "dir") {
        return { isDirectory: () => true, isFile: () => false, size: 0, mtimeMs: 0 };
      }
      if (node.type === "link") {
        return { isDirectory: () => false, isFile: () => false, size: 0, mtimeMs: 0 };
      }
      return {
        isDirectory: () => false,
        isFile: () => true,
        size: node.size,
        mtimeMs: node.mtimeMs ?? 0,
      };
    },
    async *open(path) {
      const node = lookup(path);
      if (!node || node.type !== "file") {
        throw Object.assign(new Error(`ENOENT: no such file '${path}'`), { code: "ENOENT" });
      }
      yield new TextEncoder().encode(node.content ?? "");
    },
  };
}
