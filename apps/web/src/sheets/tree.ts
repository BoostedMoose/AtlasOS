// Builds the structure template's tree from a flat list of paths ("src/bus", "src/bus/motion.c").
// Missing parents are added, order of first mention is kept.
import type { StructureItem } from './types.ts';

export interface TreeNode {
  name: string;
  /** full path from the top, without trailing slash */
  path: string;
  /** written with a trailing slash or has children */
  dir: boolean;
  note?: string;
  size?: string | number;
  ref?: string;
  /** added only because a child needed it */
  implicit: boolean;
  children: TreeNode[];
}

export function buildTree(items: StructureItem[], root?: string): TreeNode[] {
  const top: TreeNode[] = [];
  const index = new Map<string, TreeNode>();
  const rootPrefix = root ? root.replace(/\\/g, '/').replace(/\/+$/, '') + '/' : '';
  for (const it of items) {
    let p = it.path.replace(/\\/g, '/').replace(/^\.?\//, '');
    if (rootPrefix && p.startsWith(rootPrefix)) p = p.slice(rootPrefix.length);
    const dir = /\/$/.test(p);
    const parts = p.split('/').filter(Boolean);
    if (!parts.length) continue;
    let siblings = top;
    let path = '';
    parts.forEach((name, i) => {
      path = path ? `${path}/${name}` : name;
      let node = index.get(path);
      if (!node) {
        node = { name, path, dir: i < parts.length - 1, implicit: true, children: [] };
        index.set(path, node);
        siblings.push(node);
      }
      if (i === parts.length - 1) {
        node.implicit = false;
        node.dir = node.dir || dir;
        if (it.note !== undefined) node.note = it.note;
        if (it.size !== undefined) node.size = it.size;
        if (it.ref !== undefined) node.ref = it.ref;
      } else node.dir = true;
      siblings = node.children;
    });
  }
  return top;
}

/** Number of nodes in a tree. */
export function countNodes(nodes: TreeNode[]): number {
  return nodes.reduce((n, x) => n + 1 + countNodes(x.children), 0);
}

/** Largest numeric size, for the size bars. */
export function maxSize(nodes: TreeNode[]): number {
  let m = 0;
  for (const n of nodes) {
    if (typeof n.size === 'number') m = Math.max(m, n.size);
    m = Math.max(m, maxSize(n.children));
  }
  return m;
}
