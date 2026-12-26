// The Settings panel: grouped pages and a search over single settings; narrow (side area, phone) it
// drills down, wide it shows list and page side by side.
import { useEffect, useRef, useState } from 'react';
import type { ComponentType, KeyboardEvent, RefObject } from 'react';
import { useConfig } from './model.ts';
import { useNav } from './nav.ts';
import type { PageId, Seek } from './nav.ts';
import { findSettings } from './search.ts';
import type { Setting } from './search.ts';
import { cx } from './ui.tsx';
import { StartPage } from './pages/start.tsx';
import { CorePage } from './pages/core.tsx';
import { ModelsPage } from './pages/models.tsx';
import { AgentsPage } from './pages/agents.tsx';
import { ConnectionsPage } from './pages/connections.tsx';
import { RulesPage } from './pages/rules.tsx';
import { PlacesPage } from './pages/places.tsx';
import { AppsPage } from './pages/apps.tsx';
import { ResourcesPage } from './pages/resources.tsx';
import { KnowledgePage } from './pages/knowledge.tsx';
import { MachinesPage } from './pages/machines.tsx';
import { AccessPage } from './pages/access.tsx';
import { NotificationsPage } from './pages/notifications.tsx';
import { StoragePage } from './pages/storage.tsx';
import { AdvancedPage } from './pages/advanced.tsx';

interface PageDef { id: PageId; title: string; hint: string; component: ComponentType }

export const GROUPS: { title?: string; pages: PageDef[] }[] = [
  { pages: [{ id: 'start', title: 'Start here', hint: 'What is set up and what is left', component: StartPage }] },
  {
    title: 'AI',
    pages: [
      { id: 'core', title: 'Atlas', hint: 'Where it runs, language, what it may do', component: CorePage },
      { id: 'models', title: 'Models', hint: 'Claude, Codex and the local model', component: ModelsPage },
      { id: 'agents', title: 'Agents & chats', hint: 'What opens on its own, languages, and where a run pauses', component: AgentsPage },
      { id: 'connections', title: 'Connections', hint: 'Services that use Atlas, and services Atlas uses', component: ConnectionsPage },
      { id: 'rules', title: 'Rules', hint: 'What agents may and may not do', component: RulesPage },
    ],
  },
  {
    title: 'Content',
    pages: [
      { id: 'places', title: 'Folders', hint: 'Your projects and files; editor and git', component: PlacesPage },
      { id: 'apps', title: 'Apps', hint: 'Apps to start, stop and open', component: AppsPage },
      { id: 'resources', title: 'Resources', hint: 'Download models and Wikipedia; where they lie', component: ResourcesPage },
      { id: 'knowledge', title: 'Knowledge', hint: 'Offline Wikipedia and other archives', component: KnowledgePage },
      { id: 'machines', title: 'Machines', hint: 'This computer and others', component: MachinesPage },
    ],
  },
  {
    title: 'System',
    pages: [
      { id: 'access', title: 'Access', hint: 'Password, devices, HTTPS, port', component: AccessPage },
      { id: 'notifications', title: 'Notifications', hint: 'Push messages to this device', component: NotificationsPage },
      { id: 'storage', title: 'Storage', hint: 'What takes space, and how long runs are kept', component: StoragePage },
      { id: 'advanced', title: 'Advanced', hint: 'Autostart, restart, stop, settings file', component: AdvancedPage },
    ],
  },
];

export const PAGES: PageDef[] = GROUPS.flatMap((g) => g.pages);

const titleOf = (id: PageId) => PAGES.find((p) => p.id === id)?.title ?? '';
const groupOf = (id: PageId) => GROUPS.find((g) => g.pages.some((p) => p.id === id))?.title;
/** "AI › Atlas", for a search result */
const trail = (id: PageId) => [groupOf(id), titleOf(id)].filter(Boolean).join(' › ');

/** Scroll to the card the search asked for and mark it for a moment. Cards may arrive after their data. */
function useSeek(seek: Seek | null, scroller: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const box = scroller.current;
    if (!seek || !box) return;
    let marked: HTMLElement | null = null;
    let ticks = 0;
    let follow = true;
    const stop = () => { follow = false; };
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const e of events) box.addEventListener(e, stop, { passive: true });
    const tick = () => {
      const card = box.querySelector<HTMLElement>(`[data-card="${seek.card}"]`);
      if (card) {
        if (card !== marked) { marked?.removeAttribute('data-found'); card.setAttribute('data-found', ''); marked = card; }
        // cards above may still grow while their lists load, so the position is kept for a while
        if (follow && ticks < 15) box.scrollTop += card.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
      }
      if (++ticks > 30) end();
    };
    const timer = setInterval(tick, 100);
    const end = () => { clearInterval(timer); useNav.getState().found(); };
    tick();
    return () => {
      clearInterval(timer);
      marked?.removeAttribute('data-found');
      for (const e of events) box.removeEventListener(e, stop);
    };
  }, [seek?.n]);
}

export function Settings() {
  useConfig();
  const page = useNav((s) => s.page);
  const seek = useNav((s) => s.seek);
  const go = useNav((s) => s.go);
  const scroller = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const current = PAGES.find((p) => p.id === page) ?? PAGES[0];
  const Body = current.component;
  const searching = query.trim() !== '';
  const results = findSettings(query, titleOf);

  useEffect(() => { if (!useNav.getState().seek) scroller.current?.scrollTo({ top: 0 }); }, [page]);
  useSeek(seek, scroller);

  const open = (hit: Setting) => {
    setQuery('');
    (document.activeElement as HTMLElement | null)?.blur?.();
    go(hit.page, null, hit.card);
  };
  const show = (id: PageId) => { setQuery(''); go(id); };
  const type = (v: string) => { setQuery(v); setAt(0); };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); type(''); }
    else if (e.key === 'ArrowDown' && results.length) { e.preventDefault(); setAt((at + 1) % results.length); }
    else if (e.key === 'ArrowUp' && results.length) { e.preventDefault(); setAt((at - 1 + results.length) % results.length); }
    else if (e.key === 'Enter' && results[at]) { e.preventDefault(); open(results[at]); }
  };
  useEffect(() => { document.getElementById(`settings-hit-${at}`)?.scrollIntoView({ block: 'nearest' }); }, [at]);

  return (
    <div className="@container flex h-full min-h-0 flex-col text-text">
      <div className="flex items-center gap-2 border-b border-line px-2 py-2">
        {page && !searching && (
          <button
            type="button"
            onClick={() => go(null)}
            aria-label="All settings"
            className="flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-[10px] border border-line pr-3 pl-2.5 text-[12px] text-text-2 hover:border-line-2 hover:text-text @3xl:hidden pointer-coarse:h-11"
          >
            <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden><path d="M6 1.5 1.5 6 6 10.5" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
            All
          </button>
        )}
        <div className="relative min-w-0 flex-1 @3xl:max-w-[420px]">
          <svg className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" width="13" height="13" viewBox="0 0 13 13" aria-hidden>
            <circle cx="5.5" cy="5.5" r="4" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="m8.6 8.6 3 3" stroke="currentColor" strokeWidth="1.4" />
          </svg>
          <input
            value={query}
            onChange={(e) => type(e.target.value)}
            onKeyDown={keys}
            role="combobox"
            aria-expanded={searching}
            aria-controls="settings-results"
            aria-activedescendant={searching && results.length ? `settings-hit-${at}` : undefined}
            aria-label="Search settings"
            placeholder="Search settings: password, model, port…"
            enterKeyHint="go"
            autoComplete="off"
            spellCheck={false}
            className="h-9 w-full rounded-[10px] border border-line-2 bg-ground pr-9 pl-9 text-[13px] text-text placeholder:text-muted focus:border-teal focus:outline-none pointer-coarse:h-11 pointer-coarse:text-base"
          />
          {searching && (
            <button type="button" onClick={() => type('')} aria-label="Clear search" className="absolute top-0 right-0 grid h-full w-9 cursor-pointer place-items-center text-muted hover:text-text">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="m2 2 6 6M8 2 2 8" stroke="currentColor" strokeWidth="1.4" /></svg>
            </button>
          )}
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
        {searching && (
          <div id="settings-results" role="listbox" aria-label="Matching settings" className="absolute inset-0 z-20 overflow-y-auto bg-ground-2 p-2">
            {!results.length && <p className="m-0 px-2.5 py-2 text-[13px] text-muted">No setting matches “{query.trim()}”.</p>}
            {results.map((r, i) => (
              <button
                key={`${r.card}:${r.name}`}
                id={`settings-hit-${i}`}
                type="button"
                role="option"
                aria-selected={i === at}
                onClick={() => open(r)}
                onMouseMove={() => setAt(i)}
                className={cx('block w-full cursor-pointer rounded-[10px] px-2.5 py-2 text-left pointer-coarse:py-3', i === at && 'bg-card-2')}
              >
                <span className="block text-[13px] font-semibold text-text">{r.name}</span>
                <span className="block text-[12px] text-muted">{trail(r.page)}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex min-h-0 flex-1 @3xl:grid @3xl:grid-cols-[250px_minmax(0,1fr)] @3xl:grid-rows-1">
          <nav aria-label="Settings pages" className={cx('min-h-0 flex-1 overflow-y-auto border-line p-2 @3xl:block @3xl:flex-none @3xl:border-r', page ? 'hidden' : 'block')}>
            {GROUPS.map((g) => (
              <div key={g.title ?? 'top'} role="group" aria-label={g.title}>
                {g.title && <div className="label px-2.5 pt-3 pb-1" aria-hidden>{g.title}</div>}
                {g.pages.map((p) => {
                  const on = p.id === current.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => show(p.id)}
                      aria-current={on && page ? 'page' : undefined}
                      className={cx(
                        'flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-2.5 py-1.5 text-left pointer-coarse:py-2.5',
                        on && page ? '@3xl:bg-teal-soft' : '', 'hover:bg-card-2',
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className={cx('block text-[13px] font-semibold', on && page ? '@3xl:text-teal' : 'text-text')}>{p.title}</span>
                        <span className="block text-[12px] leading-snug text-muted">{p.hint}</span>
                      </span>
                      <svg className="shrink-0 text-muted @3xl:hidden" width="8" height="12" viewBox="0 0 8 12" aria-hidden>
                        <path d="m2 1.5 4.5 4.5L2 10.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
                      </svg>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
          <div ref={scroller} className={cx('popspace min-h-0 flex-1 overflow-y-auto px-4 pt-3 @3xl:block @3xl:px-6 @3xl:pt-5', page ? 'block' : 'hidden')}>
            <div className="max-w-[760px]">
              <Body key={current.id} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
