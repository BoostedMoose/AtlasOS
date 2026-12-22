// Markdown for notes sheets and briefing sections: marked (GFM) → DOMPurify → small touches:
// `[label](ref:src/bus)` links and path-like `code` become map refs, `> [!WARNING]` quotes become
// callouts, task-list items get their own class.
import { Marked } from 'marked';
import DOMPurify from 'dompurify';

const md = new Marked({ gfm: true, breaks: false });
md.use({
  renderer: {
    link(token) {
      if (!token.href?.startsWith('ref:')) return false;
      const ref = token.href.slice(4);
      return `<a class="sh-ref" data-ref="${escapeAttr(ref)}">${this.parser.parseInline(token.tokens)}</a>`;
    },
  },
});

function escapeAttr(s: string) {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** Inline code that names a file, folder or thing on the map. */
const REFLIKE = /^(?:[a-z]+:[\w.@/-]+|[\w.@-]+(?:\/[\w.@-]*)+|[\w@-]+\.[a-z0-9]{1,6})$/i;

const CALLOUT: Record<string, string> = { NOTE: 'info', INFO: 'info', TIP: 'info', IMPORTANT: 'info', WARNING: 'warn', CAUTION: 'bad', DANGER: 'bad' };

/** `picture`: where a picture of the text really is */
export function renderMarkdown(text: string, picture?: (src: string) => string): string {
  const html = md.parse(text, { async: false }) as string;
  const frag = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true, ADD_ATTR: ['data-ref', 'target'] });
  if (!frag) return '';
  for (const a of Array.from(frag.querySelectorAll('a[href]'))) {
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  }
  if (picture) for (const i of Array.from(frag.querySelectorAll('img[src]'))) i.setAttribute('src', picture(i.getAttribute('src')!));
  for (const c of Array.from(frag.querySelectorAll('code'))) {
    if (c.closest('pre')) continue;
    const t = c.textContent?.trim() ?? '';
    if (REFLIKE.test(t) && !/^https?:/.test(t)) { c.classList.add('sh-ref'); c.setAttribute('data-ref', t); }
  }
  for (const q of Array.from(frag.querySelectorAll('blockquote'))) {
    const first = q.firstElementChild;
    const m = first?.textContent?.match(/^\s*\[!(\w+)\]\s*/);
    if (!first || !m) continue;
    q.classList.add('sh-callout', CALLOUT[m[1].toUpperCase()] ?? 'info');
    const walker = document.createTreeWalker(first, NodeFilter.SHOW_TEXT);
    const node = walker.nextNode();
    if (node?.textContent) node.textContent = node.textContent.replace(/^\s*\[!\w+\]\s*/, '');
    if (!first.textContent?.trim()) first.remove();
  }
  for (const li of Array.from(frag.querySelectorAll('li'))) {
    const box = li.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]');
    if (!box) continue;
    li.classList.add('sh-task');
    if ((box as HTMLInputElement).checked) li.classList.add('done');
    li.parentElement?.classList.add('sh-tasks');
  }
  const div = document.createElement('div');
  div.appendChild(frag);
  return div.innerHTML;
}
