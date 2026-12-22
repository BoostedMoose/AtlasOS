// Connections, both ways: services that use Core with a key of their own, and services Core uses.
import type { ReactNode } from 'react';
import { Page } from '../ui.tsx';
import { CoreServices } from './coreservices.tsx';
import { ServiceAccess } from './serviceaccess.tsx';

export function ConnectionsPage() {
  return (
    <Page title="Connections" intro="Two directions, independent of each other: other services can use Core, and Core can use other services. Nothing is connected until you do it here.">
      <Direction title="Other services use Core" text="Home Assistant, Open WebUI or a script of yours asks Core. Each service gets its own key, and the key decides what it may do.">
        <ServiceAccess />
      </Direction>
      <Direction title="Core uses other services" text="Core controls something for you, such as your lights or your calendar. You decide for every single tool whether Core may use it.">
        <CoreServices />
      </Direction>
    </Page>
  );
}

function Direction({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3 not-first:mt-3 not-first:border-t not-first:border-line-2 not-first:pt-4">
      <div>
        <h3 className="m-0 text-[16px] font-semibold leading-tight">{title}</h3>
        <p className="mt-1 mb-0 text-[12.5px] leading-snug text-muted">{text}</p>
      </div>
      {children}
    </section>
  );
}
