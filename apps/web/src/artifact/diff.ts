// Two texts line by line: what goes, what comes, and the unchanged lines around it.

export interface DiffLine { kind: 'same' | 'old' | 'new' | 'gap'; text: string; a?: number; b?: number }

/** above this many cells the middle part counts as replaced as a whole */
const MAX_CELLS = 4_000_000;

export function diffLines(old: string, now: string): DiffLine[] {
  const A = old.split('\n'), B = now.split('\n');
  let head = 0;
  while (head < A.length && head < B.length && A[head] === B[head]) head++;
  let tail = 0;
  while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++;
  const a = A.slice(head, A.length - tail), b = B.slice(head, B.length - tail);
  const out: DiffLine[] = A.slice(0, head).map((text, i) => ({ kind: 'same', text, a: i + 1, b: i + 1 }));
  const gone = (i: number) => out.push({ kind: 'old', text: a[i], a: head + i + 1 });
  const came = (j: number) => out.push({ kind: 'new', text: b[j], b: head + j + 1 });
  if (a.length * b.length > MAX_CELLS) {
    a.forEach((_, i) => gone(i));
    b.forEach((_, j) => came(j));
  } else {
    // longest common subsequence, filled from the end so that it can be read from the start
    const w = b.length + 1, len = new Uint32Array((a.length + 1) * w);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) len[i * w + j] = a[i] === b[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ kind: 'same', text: a[i], a: head + i + 1, b: head + j + 1 }); i++; j++; }
      else if (i < a.length && (j >= b.length || len[(i + 1) * w + j] >= len[i * w + j + 1])) gone(i++);
      else came(j++);
    }
  }
  for (let k = tail; k > 0; k--) out.push({ kind: 'same', text: A[A.length - k], a: A.length - k + 1, b: B.length - k + 1 });
  return out;
}

/** Only the changes with `around` unchanged lines beside them; the rest becomes a gap that says how much it is. */
export function folded(lines: DiffLine[], around = 3): DiffLine[] {
  const near = new Uint8Array(lines.length);
  lines.forEach((l, i) => { if (l.kind !== 'same') for (let k = Math.max(0, i - around); k <= Math.min(lines.length - 1, i + around); k++) near[k] = 1; });
  const out: DiffLine[] = [];
  for (let i = 0; i < lines.length;) {
    if (near[i]) { out.push(lines[i++]); continue; }
    let n = 0;
    while (i < lines.length && !near[i]) { n++; i++; }
    out.push({ kind: 'gap', text: `${n} unchanged line${n === 1 ? '' : 's'}` });
  }
  return out;
}
