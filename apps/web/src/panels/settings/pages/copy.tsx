// Something to copy into another program: a value or a block of text with a Copy button.
import { useState } from 'react';
import { copyText } from '../../../ui/index.tsx';
import { Button, cx } from '../ui.tsx';

export function Copy({ label, value, block }: { label: string; value: string; block?: boolean }) {
  const [said, setSaid] = useState('');
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-[12px] font-semibold text-text-2">{label}</span>
      <div className="flex items-start gap-2 rounded-[10px] border border-line bg-ground py-1.5 pr-1.5 pl-3">
        <span className={cx('min-w-0 flex-1 self-center font-mono text-[12px] text-text', block ? 'overflow-x-auto whitespace-pre' : 'break-all')}>{value}</span>
        <Button kind="ghost" small aria-label={`Copy: ${label}`} onClick={() => {
          void copyText(value).then((ok) => { setSaid(ok ? 'Copied' : 'Not copied'); setTimeout(() => setSaid(''), 1500); });
        }}>{said || 'Copy'}</Button>
      </div>
    </div>
  );
}
