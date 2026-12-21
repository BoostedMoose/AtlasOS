// File: atlas.config.json as it is, for those who prefer to edit it by hand.
import { useState } from 'react';
import { useSettings } from '../model.ts';
import { Button, Card, Note, Page } from '../ui.tsx';

export function FilePage() {
  const data = useSettings((s) => s.data);
  const [copied, setCopied] = useState(false);
  const text = data ? JSON.stringify(data.file, null, 2) : '';
  return (
    <Page
      title="File"
      intro="Everything on these pages is kept in one file. Edit it by hand if you prefer: AtlasOS picks up the change while it runs. What the file leaves out is detected."
    >
      {data?.path && (
        <div className="flex items-center gap-2 rounded-[10px] border border-line bg-ground-2 py-1.5 pr-1.5 pl-3">
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-text" title={data.path}>{data.path}</span>
          <Button kind="ghost" small onClick={() => { void navigator.clipboard?.writeText(data.path!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}>
            {copied ? 'Copied' : 'Copy path'}
          </Button>
        </div>
      )}
      {!data && <Note>Loading…</Note>}
      {data && (
        <Card title="atlas.config.json" right={<span className="text-[11px] text-muted">read only here</span>}>
          <pre className="m-0 max-h-[60vh] overflow-auto rounded-[10px] border border-line bg-ground p-3 font-mono text-[12px] leading-relaxed text-text-2">{text}</pre>
        </Card>
      )}
    </Page>
  );
}
