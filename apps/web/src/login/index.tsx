// Sign-in, and the first start (setup code + new password). Shown by the shell while `connection` is login or setup.
import { useState } from 'react';
import type { FormEvent } from 'react';
import { connect, useAtlas } from '../state.ts';
import { Button, Field, TextInput } from '../panels/settings/ui.tsx';

const MIN = 8;

/** POST without the store's api(): a wrong code answers 401, which must not switch the screen to sign-in. */
async function post(path: string, body: unknown): Promise<{ ok: boolean; status: number; error?: string }> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
    let error: string | undefined;
    if (!res.ok) {
      const text = await res.text();
      try { error = (JSON.parse(text) as { error?: string }).error; } catch { error = text || undefined; }
      error ??= res.statusText || `The server answered ${res.status}.`;
    }
    return { ok: res.ok, status: res.status, error };
  } catch {
    return { ok: false, status: 0, error: 'The server cannot be reached. Is AtlasOS running?' };
  }
}

export function LoginScreen() {
  const connection = useAtlas((s) => s.connection);
  const setup = connection === 'setup';
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const short = setup && password.length > 0 && password.length < MIN;
  const differ = setup && again.length > 0 && again !== password;
  const ready = setup ? code.trim() && password.length >= MIN && password === again : password.length > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(undefined);
    const r = setup
      ? await post('/api/access/setup', { code: code.trim(), password })
      : await post('/api/access/login', { password });
    setBusy(false);
    if (r.ok) {
      setPassword('');
      setAgain('');
      void connect();
      return;
    }
    setError(r.error);
    if (r.status === 409) {
      useAtlas.setState({ connection: setup ? 'login' : 'setup' });
      setPassword('');
      setAgain('');
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-ground px-4 py-10 pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <form
        method="post"
        action={setup ? '/api/access/setup' : '/api/access/login'}
        onSubmit={submit}
        className="glass flex w-full max-w-[380px] flex-col gap-4 rounded-[16px] p-6"
      >
        <div className="flex items-center gap-2.5">
          <img src="/icon.svg" alt="" width={22} height={22} className="rounded-md" />
          <span className="text-[15px] font-semibold tracking-[-0.01em]">AtlasOS</span>
        </div>
        <div>
          <h1 className="m-0 text-[20px] font-semibold leading-tight tracking-[-0.01em]">{setup ? 'Set up AtlasOS' : 'Sign in'}</h1>
          <p className="mt-1.5 mb-0 text-[13px] leading-snug text-muted">
            {setup
              ? 'This is the first start, so AtlasOS has no password yet. Enter the setup code shown in the console window where the AtlasOS server runs, then choose your password.'
              : 'Enter your AtlasOS password. This device then stays signed in until you sign it out.'}
          </p>
        </div>

        <input type="text" name="username" autoComplete="username" value="AtlasOS" readOnly tabIndex={-1} aria-hidden className="sr-only" />

        {setup && (
          <Field label="Setup code">
            <TextInput name="code" value={code} onChange={setCode} autoComplete="one-time-code" autoCapitalize="off" autoCorrect="off" mono autoFocus required />
          </Field>
        )}
        <Field label={setup ? 'New password' : 'Password'} help={setup || short ? `At least ${MIN} characters.` : undefined}>
          <TextInput
            type="password"
            name="password"
            value={password}
            onChange={setPassword}
            autoComplete={setup ? 'new-password' : 'current-password'}
            minLength={setup ? MIN : undefined}
            autoFocus={!setup}
            required
          />
        </Field>
        {setup && (
          <Field label="New password again" help={differ ? 'The two do not match yet.' : undefined}>
            <TextInput type="password" name="password-again" value={again} onChange={setAgain} autoComplete="new-password" required />
          </Field>
        )}

        {error && (
          <div role="alert" className="relative rounded-[10px] border border-line bg-ground-2 py-2 pr-3 pl-4 text-[13px] leading-snug text-text-2">
            <span className="absolute top-2 bottom-2 left-0 w-[2px] rounded-full bg-bad" />
            {error}
          </div>
        )}

        <Button kind="pri" type="submit" disabled={!ready} busy={busy} className="h-10 text-[13px] pointer-coarse:h-12">
          {setup ? 'Set password and sign in' : 'Sign in'}
        </Button>
      </form>
    </div>
  );
}
