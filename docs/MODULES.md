# Building a module or panel for AtlasOS

For agents and people who add to AtlasOS. Short on purpose: read it whole, then only the contract files you need.

## What goes where

| You build | Folder | Found by |
|---|---|---|
| a new server feature (self-built) | `modules/<id>/index.ts` (top level of the repository) | the server loads every `modules/*/index.ts` at start |
| a new panel | `apps/web/src/panels/<id>/index.tsx` | the web app picks up every `panels/*/index.tsx` |
| built-in server modules | `apps/server/src/modules/<id>/` | change these only when the task is a change to existing code |

`<id>` is short, lowercase, unique (look at the folders that exist). Nothing else has to be edited to add a module or panel: no registry, no import list.

## A server module

```ts
// modules/hello/index.ts
import { defineModule } from '../../apps/server/src/kernel/module.ts';
import { ActionError } from '../../apps/server/src/kernel/actions.ts';
import { greeting } from './greeting.ts';

export default defineModule({
  id: 'hello',
  name: 'Hello',
  description: 'Says hello.',
  setup(ctx) {
    ctx.action({
      name: 'hello.say',
      description: 'Return a greeting for a name.',
      params: { type: 'object', properties: { name: { type: 'string', description: 'who to greet' } }, required: ['name'] },
      handler: (p) => {
        const name = String(p.name).trim();
        if (!name) throw new ActionError('Give a name to greet.');
        return { text: greeting(name) };
      },
    });
  },
});
```

```ts
// modules/hello/greeting.ts — logic in plain functions, so it can be tested without a server
export const greeting = (name: string) => `Hello, ${name}!`;
```

```ts
// modules/hello/greeting.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting } from './greeting.ts';

test('greets by name', () => {
  assert.equal(greeting('Ada'), 'Hello, Ada!');
});
```

What `ctx` offers (`apps/server/src/kernel/module.ts`):

- `ctx.action({ name, description, params, audience?, handler })`: the only way to expose a feature. The UI, Atlas and HTTP all call actions. Name it `<id>.<verb>`. The handler gets `(params, caller)` and returns JSON (or nothing). `audience: 'owner'` for anything that deletes, approves or changes settings; the default lets Atlas call it too.
- `ctx.store`: the model. `upsert(thing)`, `emit(type, { thing, text, data })`, `notice(title, detail)` (a message for the owner), `ask({...})` (an attention item with buttons), `sessions`, `things`, `byKind(kind)`.
- `ctx.config.value`: the settings (read only); `ctx.config.onChange(fn)` when they change.
- `ctx.use('localModel' | 'agents' | 'projects' | …)`: services of other modules (`kernel/services.ts`). Each may be missing: handle `undefined`.
- `ctx.call(name, params)`: call another module's action.
- `ctx.dataDir()`: a private folder for files that can be rebuilt. `ctx.log`, `ctx.onStop(fn)` (end timers, watchers, child processes).
- `ready(ctx)` (optional, next to `setup`): runs after every module is set up.

Errors the owner sees: `throw new ActionError('plain sentence saying what is wrong and what to do')`. Never a stack trace.

## A panel

```tsx
// apps/web/src/panels/hello/index.tsx
import { useState } from 'react';
import { definePanel } from '../../panels.ts';
import { Btn, call, Empty } from '../../ui/index.tsx';

function Hello() {
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="pb">
      {text ? <p>{text}</p> : <Empty>No greeting yet.</Empty>}
      <Btn kind="pri" onClick={async () => setText((await call<{ text: string }>('hello.say', { name: 'Ada' })).text)}>Greet</Btn>
    </div>
  );
}

export default definePanel({ id: 'hello', title: 'Hello', slot: 'dock', order: 80, icon: 'M5 12h14', component: Hello });
```

- Data comes only from actions: `call(name, params, okText?)` (shows failures as a toast), `fire(...)` for click handlers, or `act()` from `state.ts`. Live data (things, sessions, attention, events) is in `useAtlas` (`state.ts`).
- Use the shared components and classes of `apps/web/src/ui/index.tsx` and `ui.css` (`Btn`, `Empty`, `Confirm`, `Facts`, `Sec`, `Md`, `Dot`, `Pill`; classes `pb`, `cx`, `row`, `inp`, `field`, `seg`, `box`). Look at `apps/web/src/panels/apps/index.tsx` as an example.
- Colours only from `apps/web/src/tokens.css` (`var(--color-…)`), no hex values. UI text in English.

## Contract files

Read the parts you need, not whole files:

- `apps/server/src/kernel/module.ts`: the module contract.
- `apps/server/src/kernel/actions.ts`: `ActionDef`, `Caller`, `ActionError`.
- `apps/server/src/kernel/store.ts`: the model and its methods.
- `apps/server/src/kernel/services.ts`: services between modules.
- `packages/protocol/src/index.ts`: shared types (`Thing`, `Session`, `AttentionItem`, `Json`).
- `apps/web/src/panels.ts`, `apps/web/src/state.ts`: the panel contract and client state.
- `docs/BUILD.md`: the action catalogue (existing action names).

## Rules

1. Node runs the server's TypeScript directly: erasable syntax only. No `enum`, no parameter properties (`constructor(private x)`), no `namespace`. Use `import type` for types. Relative imports end in `.ts` (`.tsx` in the web app). Built-in modules come as `node:fs`, `node:path`.
2. No new dependencies; never run `npm install`. Available: Node's own modules; for the server also fastify, ws, chokidar; for the web react, zustand, marked, dompurify.
3. Works on Windows and Linux: paths through `node:path`, child processes through `node:child_process` with `windowsHide: true`, no shell-specific commands in code.
4. The disk is the truth: anything the owner would miss lives in files; SQLite and memory are an index only.
5. Everything the UI can do is an action. Settings have defaults and work with no configuration.
6. No comments that narrate the work, no placeholders that pretend to work.

## Check your work

Node is not always on PATH. The portable one is in `.tools/node` of the main AtlasOS folder (`.tools/node/node.exe` on Windows, `.tools/node/bin/node` on Linux). Never run `npm install`: dependencies come from the main checkout, and in an AtlasOS build worktree they are linked for you.

```
node apps/server/src/modules/selfimprove/check.ts --base <commit>    # all checks for what changed since <commit>; works in a worktree
node --test modules/hello/*.test.ts                                  # just the unit tests
```

In the main checkout you can also type-check directly: `node node_modules/typescript/bin/tsc -p apps/server --noEmit` (or `-p apps/web`).

The check script type-checks the server, `modules/` and (if touched) the web app, runs the tests in the folders you changed, imports each changed server module to see it loads, builds the web app into a scratch folder if you touched it, and warns about changes outside your own folders. AtlasOS runs the same checks itself before the owner reviews.

## Do not touch

`apps/server/src/kernel/`, `packages/protocol/`, other modules and panels, `package.json`, `package-lock.json`, `node_modules/`, `harness/`, `memory/`, `data/`, `atlas.config.json`, `.git/`, unless the task explicitly is a change there. Never push, never install anything system-wide.

## From branch to running code

An agent builds on its own branch in a git worktree; AtlasOS checks the branch and shows a review (changed files, check results, the agent's summary). Only the owner's accept merges it into the current branch. A new server module runs after AtlasOS restarts; a new panel after the web app is rebuilt (`npm run build`) and AtlasOS restarted (a running web dev server shows it at once).
