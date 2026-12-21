// The Settings panel: a list of pages; narrow (side area, phone) it drills down, wide it shows both.
import { useEffect, useRef } from 'react';
import type { ComponentType } from 'react';
import { useConfig } from './model.ts';
import { useNav } from './nav.ts';
import type { PageId } from './nav.ts';
import { cx } from './ui.tsx';
import { StartPage } from './pages/start.tsx';
import { PlacesPage } from './pages/places.tsx';
import { MachinesPage } from './pages/machines.tsx';
import { AppsPage } from './pages/apps.tsx';
import { AgentsPage } from './pages/agents.tsx';
import { CorePermissionsPage } from './pages/corepermissions.tsx';
import { KnowledgePage } from './pages/knowledge.tsx';
import { AccessPage } from './pages/access.tsx';
import { NotificationsPage } from './pages/notifications.tsx';
import { RulesPage } from './pages/rules.tsx';
import { ModulesPage } from './pages/modules.tsx';
import { FilePage } from './pages/file.tsx';

interface PageDef { id: PageId; title: string; hint: string; component: ComponentType }

export const PAGES: PageDef[] = [
  { id: 'start', title: 'Start here', hint: 'What a fresh installation needs', component: StartPage },
  { id: 'places', title: 'Places', hint: 'Folders on the map', component: PlacesPage },
  { id: 'machines', title: 'Machines', hint: 'This computer and others', component: MachinesPage },
  { id: 'apps', title: 'Apps', hint: 'Hosted apps to start and open', component: AppsPage },
  { id: 'agents', title: 'Agents and models', hint: 'Claude, Codex, local model, Core', component: AgentsPage },
  { id: 'corepermissions', title: 'Core permissions', hint: 'What Core may do for you', component: CorePermissionsPage },
  { id: 'knowledge', title: 'Knowledge', hint: 'Offline Wikipedia and other archives', component: KnowledgePage },
  { id: 'access', title: 'Access', hint: 'Password, devices, HTTPS', component: AccessPage },
  { id: 'notifications', title: 'Notifications', hint: 'Push to this device', component: NotificationsPage },
  { id: 'rules', title: 'Rules', hint: 'Charter, policy, zones', component: RulesPage },
  { id: 'modules', title: 'Modules', hint: 'What is loaded', component: ModulesPage },
  { id: 'file', title: 'File', hint: 'atlas.config.json as it is', component: FilePage },
];

export function Settings() {
  useConfig();
  const page = useNav((s) => s.page);
  const go = useNav((s) => s.go);
  const scroller = useRef<HTMLDivElement>(null);
  const current = PAGES.find((p) => p.id === page) ?? PAGES[0];
  const Body = current.component;
  useEffect(() => { scroller.current?.scrollTo({ top: 0 }); }, [page]);

  return (
    <div className="@container flex h-full min-h-0 flex-col text-text">
      <div className="flex min-h-0 flex-1 @3xl:grid @3xl:grid-cols-[210px_minmax(0,1fr)]">
        <nav aria-label="Settings pages" className={cx('min-h-0 flex-1 overflow-y-auto border-line p-2 @3xl:block @3xl:flex-none @3xl:border-r', page ? 'hidden' : 'block')}>
          <div className="label px-2.5 pt-2 pb-2">Settings</div>
          {PAGES.map((p) => {
            const on = p.id === current.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => go(p.id)}
                aria-current={on && page ? 'page' : undefined}
                className={cx(
                  'flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-2.5 py-2 text-left pointer-coarse:py-3',
                  on && page ? '@3xl:bg-teal-soft' : '', 'hover:bg-card-2',
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className={cx('block text-[13px] font-semibold', on && page ? '@3xl:text-teal' : 'text-text')}>{p.title}</span>
                  <span className="block truncate text-[12px] text-muted">{p.hint}</span>
                </span>
                <svg className="shrink-0 text-muted @3xl:hidden" width="8" height="12" viewBox="0 0 8 12" aria-hidden>
                  <path d="m2 1.5 4.5 4.5L2 10.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
                </svg>
              </button>
            );
          })}
        </nav>
        <div ref={scroller} className={cx('min-h-0 flex-1 overflow-y-auto px-4 pt-3 @3xl:block @3xl:px-6 @3xl:pt-5', page ? 'block' : 'hidden')}>
          <button
            type="button"
            onClick={() => go(null)}
            className="mb-2 flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-line pr-3 pl-2 text-[12px] text-text-2 hover:border-line-2 hover:text-text @3xl:hidden pointer-coarse:h-10"
          >
            <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden><path d="M6 1.5 1.5 6 6 10.5" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
            Settings
          </button>
          <div className="max-w-[760px]">
            <Body key={current.id} />
          </div>
        </div>
      </div>
    </div>
  );
}
