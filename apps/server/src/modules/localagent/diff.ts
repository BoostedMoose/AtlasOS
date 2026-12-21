// A compact line diff, shown to the agent before it finishes so it can spot unintended changes
// (a lost line in a rewritten block is the typical slip of a small model).

type Op = { kind: ' ' | '-' | '+'; text: string; oldNo: number; newNo: number };

/** Line operations from a to b: common prefix and suffix are skipped, the middle is diffed by LCS. */
function ops(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const ma = a.slice(start, endA);
  const mb = b.slice(start, endB);
  const out: Op[] = [];
  for (let i = 0; i < start; i++) out.push({ kind: ' ', text: a[i], oldNo: i + 1, newNo: i + 1 });
  if (ma.length * mb.length > 4_000_000) {
    // too large to align: show it as a replacement
    ma.forEach((t, i) => out.push({ kind: '-', text: t, oldNo: start + i + 1, newNo: 0 }));
    mb.forEach((t, i) => out.push({ kind: '+', text: t, oldNo: 0, newNo: start + i + 1 }));
  } else {
    const w = mb.length + 1;
    const lcs = new Uint32Array((ma.length + 1) * w);
    for (let i = ma.length - 1; i >= 0; i--) {
      for (let j = mb.length - 1; j >= 0; j--) {
        lcs[i * w + j] = ma[i] === mb[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < ma.length || j < mb.length) {
      if (i < ma.length && j < mb.length && ma[i] === mb[j]) { out.push({ kind: ' ', text: ma[i], oldNo: start + i + 1, newNo: start + j + 1 }); i++; j++; }
      else if (i < ma.length && (j >= mb.length || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) { out.push({ kind: '-', text: ma[i], oldNo: start + i + 1, newNo: 0 }); i++; }
      else { out.push({ kind: '+', text: mb[j], oldNo: 0, newNo: start + j + 1 }); j++; }
    }
  }
  const shift = b.length - a.length;
  for (let k = endA; k < a.length; k++) out.push({ kind: ' ', text: a[k], oldNo: k + 1, newNo: k + 1 + shift });
  return out;
}

/** Unified-style hunks with `context` lines around each change; '' when nothing changed. */
export function lineDiff(before: string, after: string, context = 2): string {
  if (before === after) return '';
  const a = before === '' ? [] : before.replace(/\n$/, '').split('\n');
  const b = after === '' ? [] : after.replace(/\n$/, '').split('\n');
  const list = ops(a, b);
  const show = new Array<boolean>(list.length).fill(false);
  list.forEach((o, k) => {
    if (o.kind === ' ') return;
    for (let d = Math.max(0, k - context); d <= Math.min(list.length - 1, k + context); d++) show[d] = true;
  });
  const out: string[] = [];
  let open = false;
  list.forEach((o, k) => {
    if (!show[k]) { open = false; return; }
    if (!open) {
      const at = o.newNo || list.slice(k).find((x) => x.newNo)?.newNo || b.length;
      out.push(`@@ near line ${at} @@`);
      open = true;
    }
    out.push(`${o.kind}${o.text}`);
  });
  return out.join('\n');
}
