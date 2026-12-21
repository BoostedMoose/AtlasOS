# Building AtlasOS: rules for every worker

You are one of several agents building AtlasOS at the same time, each in its own folder. Read this page, then `PLAN.md` (the product), then the contract files below. The plan says what the product does; this page says how we build it together.

## Contract files (read before writing)

| File | What it fixes |
|---|---|
| `packages/protocol/src/index.ts` | Things, relations, events, sessions, items, attention, sheets, wire messages |
| `apps/server/src/kernel/module.ts` | How a server module is written and found |
| `apps/server/src/kernel/services.ts` | Services modules offer each other (interfaces) |
| `apps/server/src/kernel/store.ts` | The model: `upsert`, `sync`, `relate`, `emit`, `ask`, `saveSession`, `saveItem` |
| `apps/server/src/kernel/actions.ts`, `http.ts`, `config.ts`, `db.ts` | Actions, routes, settings, SQLite |
| `apps/server/src/modules/agents/index.ts` | Example of a module; the agent runtime |
| `apps/web/src/state.ts`, `panels.ts`, `atlas/api.ts`, `tokens.css` | Client state, `act()`, panel contract, renderer contract, colours |

## Rules

1. **Stay in your folder.** Your brief names the folders you own. Do not edit other modules, the kernel, `app.tsx` (unless you own it) or any `package.json`.
2. **Contract changes are additive and small.** If you need a new config key, service method or protocol field, add it (never rename or remove), re-reading the file right before the edit because others edit it too. Say so in your report.
3. **No new dependencies.** Installed for the server: fastify, @fastify/static, @fastify/cookie, @fastify/websocket, ws, chokidar, ignore, systeminformation, selfsigned, web-push, @vscode/ripgrep, @anthropic-ai/claude-agent-sdk, @openai/codex. For the web: react, react-dom, zustand, marked, dompurify, tailwindcss. Do not run `npm install`: parallel installs break the lockfile. If something is truly missing, work without it and name it in your report.
4. **Node.** Not on PATH. Use `.tools/node/node.exe` (prepend `.tools/node` to PATH in your shell calls). Node 24 runs the server's TypeScript directly, so server code uses erasable syntax only: no `enum`, no parameter properties, no namespaces; `import type` for types; relative imports end in `.ts`.
5. **Platform-neutral.** The owner moves from Windows to Linux on this machine soon. No Windows-only mechanism without a Linux branch next to it. Paths through `node:path`, tool paths from config, child processes through `node:child_process` with `windowsHide: true`.
6. **Easy to configure. This matters to the owner.** Everything works with no configuration, by detection. Whatever can be set lives in one section of `atlas.config.json` (see `Config` in `kernel/config.ts`), has a default, and applies while the server runs (`ctx.config.onChange`). Where a setting can be found automatically or tested, offer an action for it (`*.detect`, `*.test`) so the Settings panel can show a "Detect" and a "Test" button. Problems are reported in plain words with what to do (`store.notice`), never as a stack trace.
7. **The disk stays the truth.** SQLite holds an index only. Deleting `data/` must lose nothing but login sessions and history.
8. **Everything the UI can do is an action** (`ctx.action`), so Core can do it too. Use `audience: 'owner'` for what only the owner may do (approve, mandates, settings, delete, harness). Routes (`ctx.http.route`) are only for streams, files and login.
9. **Test without disturbing others.** Start your own server with `ATLAS_PORT=<your port>`, `ATLAS_DATA=<a scratch folder>` and `ATLAS_CONFIG=<a scratch config file>`. Type-check with `npx tsc -p apps/server --noEmit` or `npx tsc -p apps/web --noEmit`; errors in files that are not yours belong to someone still working, leave them. Unit tests next to the code as `*.test.ts` with `node:test` where logic deserves it.
10. **Do not disturb the owner's machine.** Do not stop or restart the running `llama-server` (port 9931), do not start ComfyUI, do not touch `~/.claude` or `~/.codex` except where your brief says so, no git commits, no system-wide installs. Real Claude or Codex runs cost the owner's subscription limit: one short smoke test at most.
11. **Language.** UI text and code in English, like the mock. Core answers in the owner's language (German by default).
12. **No comments that narrate the work**, no TODO placeholders that pretend to work. If a part is not built, say so in the report.

## Your report

End with a short report: what works and how you tested it, what is not done, every contract change, and anything another worker must know.

## Things: attributes per kind

`Thing.attrs` by kind (ids are `<kind>:<slug>`):

| Kind | Parent | attrs |
|---|---|---|
| `machine` | – | `host`, `local` (bool), `os` |
| `drive` | machine | `mount`, `label`, `fsType`, `usedGb`, `totalGb` |
| `place` | drive | `path`, `kind` (projects/files), `zone`, `sizeGb`, `files` |
| `project` | place | `path`, `slug`, `git` (bool), `branch`, `dirty` (count), `lastCommit` (ms), `lastActivity` (ms), `languages` (string[]), `hasAtlas` (bool), `zone` |
| `area` | project | `path`, `files`, `lastActivity`; `origin` set |
| `app` | project or machine | `url`, `startable`, `gpu`, `health` (up/down/unknown), `pid`, `startedAt`; `state` running/stopped/starting/stopping |
| `agent` | project | `session`, `provider`, `controllable`, `state`, `model`, `startedAt` |
| `model` | machine | `name`, `loaded`, `vramGb`, `contextTokens`, `tokensPerSec`, `baseUrl` |
| `memory` | project or machine | `layer` (atlas/native), `text`, `status` (active/suggested/check) |
| `knowledge` | machine | `path`, `sizeGb`, `title`, `articles` |

## Action catalogue

Names are fixed so server and web fit together. `→` is the result. Owner-only actions are marked (o). The owner can hand a single owner-only action to Core in the settings (`core.allow: { "<action>": "ask" | "yes" }`): `ask` puts each call under Needs you first, `yes` lets Core do it. The handler then runs with `caller.kind === 'owner'` and `caller.via === 'core'`; use `caller.via ?? caller.kind` where Core must stay Core ("on request" places). `config.set`, `harness.set` and `access.*` never go beyond `ask`.

**Kernel:** `config.get` (o) → `{ value, file, problems, detected, path }` (`detected`: what this machine yields with an empty file; `path`: the config file) · `config.set { section, value }` (o) · `modules.list` · `map.focus { target }` (moves the map on every open screen) · `server.restart` (o; exits with code 75, which `start.cmd` and `start.sh` answer with a new start)

**Agents (built):** `agent.dispatch { project, provider, task, model?, mandate? }` → `{ session }` · `agent.send { session, text }` · `agent.interrupt { session }` · `agent.stop { session }` · `agent.list { all? }` · `agent.providers` → `[{ id, name, ok, reason? }]` · `attention.list` · `attention.resolve { id, option }` (o)

**Access** (routes, public): `GET /api/access/status` → `{ configured, signedIn }` · `POST /api/access/setup { code, password }` · `POST /api/access/login { password }` · `POST /api/access/logout`. Actions: `access.devices` (o) → `[{ id, label, ip, lastSeen, current }]` · `access.revoke { id }` (o) · `access.changePassword { old, new }` (o)

**Projects:** `project.list` → `[{ id, name, path, machine, lastActivity, agents }]` · `project.rescan` · `briefing.get { project, section? }` → `{ sections: { [section]: { text, author, updatedAt } } }` · `briefing.set { project, section, text, author? }` · `sheet.list { thing? }` → `Sheet[]` · `sheet.get { id }` → `Sheet` · `sheet.put { project, sheet }` · `sheet.decide { id, option }` (o) · `relation.confirm { id }` (o) · `relation.dismiss { id }` (o) · `relation.declare { from, to, kind, note? }` (o)

**Files:** `fs.browse { path? }` (o) → `{ path, parent, entries: [{ name, path, dir }], roots }` (folder picker for Settings, whole machine) · `file.list { path }` → `{ path, entries: [{ name, path, dir, size, modified }] }` · `file.search { query, place?, limit? }` → `[{ name, path, place, size, modified }]` · `file.grep { query, path }` → `[{ path, line, text }]` · `file.open { path }` (editor) · `file.reveal { path }` · `file.rename { path, name }` (o) · `file.move { path, to }` (o) · `file.delete { path }` (o). Route: `GET /api/files/content?path=` streams a file inside a registered place.

**Apps and machines:** `app.list` → `[{ id, name, state, url, health, gpu, machine }]` · `app.start { app }` · `app.stop { app }` · `app.open { app }` · `app.detect` (o) → suggestions for the `apps` section · `machine.status { machine? }` → `MachineStats` · `limits.get` → `LimitGauge[]`

**Claude:** `claude.test` → `{ ok, version?, reason? }` · `hooks.status` → `{ installed }` · `hooks.install` (o) · `hooks.remove` (o)

**Codex:** `codex.test` → `{ ok, version?, reason? }`

**Local model:** `model.status` → `{ ok, model, contextTokens, vramGb, tokensPerSec, reason? }` · `model.test` → `{ ok, seconds, tokensPerSec }` · `model.detect` (o) → `{ baseUrl, model }` candidates

**Core:** `core.say { text }` (o) → `{ id }`, the answer streams as `CoreMessage` over the socket · `core.history` → `CoreMessage[]` · `core.stop` · `core.reset` (o)

**Todos and reminders:** `todo.add { text, project? }` · `todo.list { project? }` → `[{ id, text, project, done, createdAt }]` · `todo.done { id }` · `todo.remove { id }` · `reminder.set { text, when }` (ISO local time) · `reminder.list` · `reminder.cancel { id }`

**Harness and memory:** `harness.get` → `{ charter, policy }` · `harness.set { charter?, policy? }` (o) · `mandate.grant { session?, scope, minutes, budget }` (o) → `Mandate` · `mandate.revoke { id }` (o) · `mandate.list` → `Mandate[]` · `memory.list` → `[{ id, layer, text, status, project?, origin }]` · `memory.confirm { id }` (o) · `memory.dismiss { id }` (o) · `memory.edit { id, text }` (o) · `task.list { project? }` → reports · `task.search { query }` → reports

**Knowledge:** `knowledge.status` → `{ ok, sources: [{ id, name, path, sizeGb, running }], reason? }` · `knowledge.search { query, limit? }` → `[{ title, snippet, ref, source }]` · `knowledge.read { ref, maxChars? }` → `{ title, text, url }` · `knowledge.detect` (o) → `.zim` files found

**Notifications:** `push.key` → `{ publicKey }` · `push.subscribe { subscription }` (o) · `push.unsubscribe { endpoint }` (o) · `push.test` (o)

**Self-improvement:** `proposal.list` · `proposal.get { id }` · `proposal.add { title, text?, why?, kind?, size? }` · `proposal.suggest` · `proposal.build { id, provider?, minutes? }` (o) · `proposal.check { id }` (o) · `proposal.accept { id, force? }` (o; rebuilds the web app when it changed) · `proposal.dismiss { id }` (o). Proposals are files in `proposals/`; a server only judges builds whose session it knows, so a test instance on the same checkout leaves them alone.

**Documents (text inside files):** `documents.status` · `documents.search { query, place?, limit? }` · `documents.reindex` (per place, switched on with `contentSearch` in the place's settings)

**Insight:** `insight.status` · `insight.run { project? }` (o) · `insight.suggestions` · `insight.decide` (o) · `insight.recompute`; in the projects module: `project.annotate { project, summary?, areas? }` (o)

**Decisions:** a published sheet of template `decision` becomes an attention item; the owner's answer is written back with `sheet.decide`.

**What Core may not do (callers other than the owner).** Core, working agents and the server (`Caller.kind` other than `owner`) are held to these limits; keep them when you add actions:
- `agent.dispatch` starts an agent only in a *registered* project (no folder-path fallback) and not in a project that lies in an "on request" place. `agent.send` from Core is refused for a session under an active mandate and for a session whose project is "on request"; otherwise Core's text reaches the agent (and the conversation) prefixed with `[From Core, the AtlasOS assistant, not from the owner. …]`. `AgentRuntime.dispatch(req, by)`: pass the real author; `'owner'` only for an owner's request.
- Only the owner's own task text opens an "on request" place for an agent: the harness reads the task's author from the session's *first* `agent.started` event (`data.by`); a task Core or the server wrote names nothing, and follow-ups never do. Sessions from before this rule (or whose start event is gone) count as not the owner's.
- `file.list`, `file.grep`, `file.open`, `file.reveal` refuse paths in "on request" places (deepest place or policy zone decides); `file.search` and `file.grep` leave such files out; `task.list` and `task.search` leave out reports of "on request" projects. `PlaceGuard.resolve(path, { caller })` does the refusing: pass `caller.kind` from every action; leave it out only for the server's own work (indexing).
- `app.test` with `url` or `health` is owner-only; Core tests a configured app by its id.

## Events on the map

Emit events with `thing` (and `to` for a flow between two things) so the map can draw them: `app.started`, `app.stopped`, `agent.started`, `agent.tool`, `agent.finished`, `file.changed`, `briefing.updated`, `sheet.published`, `core.action`, `memory.suggested`, `relation.found`, `attention.added`. Other modules may listen to: `access.device.revoked { device }` (a device was signed out or revoked), `mandate.granted`, `mandate.ended`, `proposal.<status>`, `server.restarting`, `app.restarting`.
