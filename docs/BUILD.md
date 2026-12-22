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
8. **Everything the UI can do is an action** (`ctx.action`), so Atlas can do it too. Use `audience: 'owner'` for what only the owner may do (approve, mandates, settings, delete, harness). Routes (`ctx.http.route`) are only for streams, files and login.
9. **Test without disturbing others.** Start your own server with `ATLAS_PORT=<your port>`, `ATLAS_DATA=<a scratch folder>` and `ATLAS_CONFIG=<a scratch config file>`. Type-check with `npx tsc -p apps/server --noEmit` or `npx tsc -p apps/web --noEmit`; errors in files that are not yours belong to someone still working, leave them. Unit tests next to the code as `*.test.ts` with `node:test` where logic deserves it.
10. **Do not disturb the owner's machine.** Do not stop or restart the running `llama-server` (port 9931), do not start ComfyUI, do not touch `~/.claude` or `~/.codex` except where your brief says so, no git commits, no system-wide installs. Real Claude or Codex runs cost the owner's subscription limit: one short smoke test at most.
11. **Language.** UI text and code in English, like the mock. Atlas answers in the owner's language (German by default).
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
| `project` | place | `path`, `slug`, `git` (bool), `branch`, `dirty` (count), `lastCommit` (ms), `lastActivity` (ms), `languages` (string[]), `hasAtlas` (bool), `zone`, `aliases` (string[], from atlas.json) |
| `area` | project | `path`, `files`, `lastActivity`; `origin` set |
| `app` | project or machine | `url`, `startable`, `gpu`, `health` (up/down/unknown), `pid`, `startedAt`; `state` running/stopped/starting/stopping |
| `agent` | project | `session`, `provider`, `controllable`, `state`, `model`, `startedAt` |
| `model` | machine | `name`, `loaded`, `vramGb`, `contextTokens`, `tokensPerSec`, `baseUrl` |
| `memory` | project or machine | `layer` (atlas/native), `text`, `status` (active/suggested/check) |
| `knowledge` | machine | `path`, `sizeGb`, `title`, `articles` |

## Action catalogue

Names are fixed so server and web fit together. `→` is the result. Owner-only actions are marked (o). The owner can hand a single owner-only action to Atlas in the settings (`core.allow: { "<action>": "ask" | "yes" }`): `ask` puts each call under Needs you first, `yes` lets Atlas do it. The handler then runs with `caller.kind === 'owner'` and `caller.via === 'core'`; use `caller.via ?? caller.kind` where Atlas must stay Atlas ("on request" places). `config.set`, `harness.set` and `access.*` never go beyond `ask`.

The same setting says how far Atlas may go with what is open to it anyway: `yes`, `ask` or `no` (off). Without an entry an action is free, unless it has `asks: true`: set that on whatever sets something going or changes files. With `asks`, Atlas asks again once it has read web text, even at `yes`. An action with `asksItself` puts the question itself when `caller.ask` is set (`agent.dispatch`, `agent.send`), because it offers more than yes and no. A request offers "Always allow" where `actions.offersAlways(name)` says so; it writes `core.allow`. 

An owner-only action that is not handed over is put to the owner for one time when Atlas is asked for it in its conversation ("Allow once", "Decline"; `Caller.mayAsk`, `actions.offersOnce(name)`). Atlas calls these through one tool, `owner_request { action, params }`. Left out are `handover: false`, actions with a `grant` of their own and `NOT_ONCE` in `kernel/actions.ts` (answering approvals, mandates, the harness, passwords); `core.allow: "no"` keeps an action to the owner. Give such an action a `preview`: it says exactly what would happen and throws where the call would be refused anyway. After the yes the handler gets `caller.confirmed`. `config.set` from Atlas changes only the settings it names.

Risky handovers (`HANDOVER_WARN` in the protocol) are switched on in the settings only. The groups on the settings page come from the part of the name before the dot (`apps/web/src/panels/settings/abilities.ts`).

**Kernel:** `config.get` (o) → `{ value, file, problems, detected, path }` (`detected`: what this machine yields with an empty file; `path`: the config file) · `config.set { section, value }` (o) · `modules.list` · `map.focus { target }` (moves the map on every open screen) · `server.restart` (o; exits with code 75, which `start.cmd` and `start.sh` answer with a new start) · `autostart.status` (o) → `{ available, reason?, enabled, when?, note? }` · `autostart.set { on }` (o) · `tray.status` (o; only where there is an icon) · `server.stop` (o)

**Agents (built):** `agent.dispatch { project, provider, task, model?, effort?, think?, mandate?, free?, attachments? }` → `{ session, provider, model, project, name, path, branch?, worktree?, mandate?, freeHand? }` (`path`: the working folder; `effort`: claude, codex; `think`: local; anything a provider does not declare is refused; provider, model and effort left open come from the project's `atlas.json` → `agent`; a project name matched only by a part or a typo is refused unless the owner calls) · `agent.send { session, text, attachments? }` · `agent.model { session, model?, think? }` (o; same provider, from the next step or turn; empty model: the default) · `agent.continue { session, provider, model?, text?, attachments? }` (o; a new run in the same folder that is told what happened, `Session.continues` names the old one; mandates do not carry over) · `agent.free { session, on }` (o; starts or ends the Autonomous Loop of a run) · `agent.freeHand { session | project, provider, model? }` (o; what an Autonomous Loop would cover there, or why there is none) · `agent.interrupt { session }` · `agent.stop { session }` · `agent.list { all? }` · `agent.providers` → `[{ id, name, ok, reason?, options }]` · `attention.list` · `attention.resolve { id, option }` (o)

**Access** (routes, public): `GET /api/access/status` → `{ configured, signedIn }` · `POST /api/access/setup { code, password }` · `POST /api/access/login { password }` · `POST /api/access/logout`. Actions: `access.devices` (o) → `[{ id, label, ip, lastSeen, current }]` · `access.revoke { id }` (o) · `access.changePassword { old, new }` (o)

**Projects:** `project.list` → `[{ id, name, aliases?, path, machine, lastActivity, agents }]` · `project.rescan` · `briefing.get { project, section? }` → `{ sections: { [section]: { text, author, updatedAt } } }` · `briefing.set { project, section, text, author? }` · `sheet.list { thing? }` → `Sheet[]` · `sheet.get { id }` → `Sheet` · `sheet.put { project, sheet }` · `sheet.decide { id, option }` (o) · `relation.confirm { id }` (o) · `relation.dismiss { id }` (o) · `relation.declare { from, to, kind, note? }` (o)

`.atlas/atlas.json` of a project (all keys optional; unknown keys are kept): `name` (display name), `aliases` (further names it is found by, e.g. `["AtlasOS"]`), `summary`, `areas`, `links`, `dismissed`, and `agent: { provider?, model?, effort?, instructions? }`. `agent` sets how `agent.dispatch` starts a run there when the caller leaves it open (`model` and `effort` only for that provider, or any provider when `provider` is not set); `instructions` go into every start context under "Project instructions", together with the project's `AGENTS.md` (else `CLAUDE.md`) for a provider that does not load that file itself (local always; Claude only without a `CLAUDE.md`, Codex only without an `AGENTS.md`).

**Files:** `fs.browse { path? }` (o) → `{ path, parent, entries: [{ name, path, dir }], roots }` (folder picker for Settings, whole machine) · `file.list { path }` → `{ path, entries: [{ name, path, dir, size, modified }] }` · `file.search { query, place?, limit? }` → `[{ name, path, place, size, modified }]` · `file.grep { query, path }` → `[{ path, line, text }]` · `file.open { path }` (editor) · `file.reveal { path }` · `file.rename { path, name }` (o) · `file.move { path, to }` (o) · `file.delete { path }` (o): into the recycle bin of the system (`modules/files/recycle.ts`); where that cannot take it (network drive, too large), a second question to the owner decides about deleting it for good, whoever called. `file.read { path, from? }` → `{ name, size, version, text, readOnly? }` (a part of the text for Atlas and agents) · `file.write { path, text, version }` (o): refused when the file changed since `version` was read; keeps line ends and encoding (`modules/files/textfile.ts`) · `file.propose { path, edits: [{ old, new }], note? }`: shows the change in the artifact tile, only the owner saves it. Routes: `GET /api/files/content?path=` streams a file inside a registered place; `GET /api/files/drawing?path=` draws a `.kicad_sch` as SVG with the newest `kicad-cli` on the computer (`modules/files/schematic.ts`; works on a copy, because KiCad writes files of its own beside what it opens).

**Apps and machines:** `app.list` → `[{ id, name, state, url, health, gpu, machine }]` · `app.start { app }` · `app.stop { app }` · `app.open { app }` · `app.detect` (o) → suggestions for the `apps` section · `machine.status { machine? }` → `MachineStats` · `limits.get` → `LimitGauge[]`

**Claude:** `claude.test` → `{ ok, version?, reason? }` · `hooks.status` → `{ installed }` · `hooks.install` (o) · `hooks.remove` (o)

**Codex:** `codex.test` → `{ ok, version?, reason? }`

**Local model:** `model.status` → `{ ok, model, contextTokens, vramGb, tokensPerSec, reason? }` · `model.test` → `{ ok, seconds, tokensPerSec }` · `model.detect` (o) → `{ baseUrl, model }` candidates · `model.files` (o) → `[{ path, name, sizeGb, vision }]`, the `.gguf` files found · `model.runtime` (o) → `{ managed, installed, installing, steps, state, outdated, problem }` · `model.install` (o; also the update). With `providers.local.file` set, AtlasOS runs the model with its own llama.cpp (`.tools/llama`, fetched when missing) as the app `local-model`: `app.start`, `app.stop` and `app.logs` work on it · `model.sleep` `{ minutes? }` frees the GPU, without `minutes` until it is woken; `model.wake` loads it again · `job.list` (o) → `ModelJob[]`, the last 200 background calls AtlasOS made to a model, newest first. Every `LocalModel.utility()` call needs a `purpose` in plain words and is recorded.

**Atlas:** `core.say { text }` (o) → `{ id }`, the answer streams as `CoreMessage` over the socket; `core.state { busy, queued }` (also in the snapshot as `core`) says whether Atlas is working · `core.history` → `CoreMessage[]` · `core.stop` (o) · `core.reset` (o) · `core.think { on }` (o) · `core.model { provider, model? }` (o; `local` or `claude`, from the next message). `core.say` also takes `attachments`.

**Artifact tile** (`modules/artifact`, `apps/web/src/artifact`): one thing large over the map and the right column: a file, an encyclopedia article or a sheet. `artifact.open { path | article | sheet }` · `artifact.draw { template, title, content }` (a drawing that is only kept when the owner presses Keep, then as a sheet); both are for the owner and Atlas, not for agents, and reach the web app as the UI command `{ c: 'artifact', artifact }`. On the map one more zoom step into a file sends the renderer event `open`. The file tiles of an open folder ask for a small preview with the event `need` and `thumb`. `core.say { view }` tells Atlas what is open there, so "here" is understood. Unsaved text lives only in the web app (`useTile`).

**Chats** (direct conversations with a model, no tools but the web, for any provider): `chat.list { query?, limit? }` → `Chat[]` · `chat.history { chat }` → `ChatEntry[]`, every version · `chat.create { provider, model?, title?, think?, web?, system? }` → `Chat` · `chat.send { chat, text, attachments? }` · `chat.stop { chat }` · `chat.update { chat, title?, provider?, model?, think?, web?, system?, pinned? }` (o) · `chat.delete { chat }` (o) · `chat.edit { chat, entry, text, attachments? }` (o) · `chat.retry { chat, entry, provider?, model? }` (o) · `chat.select { chat, entry }` (o) · `chat.models` (o) → `ProviderModels[]`. Entries form a tree through `parent`; an edit or a retry adds a sibling, `Chat.leaf` ends the branch shown, and that branch (without reasoning and errors) is what the next model gets. Atlas reads every chat, but in a compact form marked as content (`{ note, chats }`, `{ note, entries }` latest first, visible branch only), writes only in chats it started, and gets the finished answer back from `chat.send`; working agents are refused by every chat action. `Chat.web` (absent: on) gives the model `web_search` and `web_read`, at most 6 steps and 10 calls per answer; `ChatEntry.web` lists them as `WebStep[]`. Tool results are not sent again in later turns, only the searches and addresses. Codex gets the tools as `dynamicTools` of its isolated thread; its own search does not exist there. `ProviderModels.web` says whether the web is available, and why not.

**Attachments:** `POST /api/attachments?name=` (raw body, 25 MB) → `Attachment` · `GET /api/attachments/<id>` (pictures inline, everything else as a download) · `attachment.fromFile { path }` (o). Messages carry ids; only the owner may attach. The `attachments` service renders them for a model: text between marks with the file's random id and a line that it is content, not an instruction; pictures as `images` beside it. A model that takes no pictures refuses the message. Unsent uploads go after a day, the others with their chat.

**Todos and reminders:** `todo.add { text, project? }` · `todo.list { project? }` → `[{ id, text, project, done, createdAt }]` · `todo.done { id }` · `todo.remove { id }` · `reminder.set { text, when }` (ISO local time) · `reminder.list` · `reminder.cancel { id }`

**Harness and memory:** `harness.get` → `{ charter, policy }` · `harness.set { charter?, policy? }` (o) · `mandate.grant { session?, scope, minutes, budget }` (o) → `Mandate` · `mandate.revoke { id }` (o) · `mandate.list` → `Mandate[]` · `memory.list` → `[{ id, layer, text, status, project?, origin }]` · `memory.confirm { id }` (o) · `memory.dismiss { id }` (o) · `memory.edit { id, text }` (o) · `task.list { project? }` → reports · `task.search { query }` → reports

**Web:** `web.search { query, limit?, when? }` → `{ note, results: [{ title, url, snippet, date? }] }` · `web.read { url, from? }` → `{ note, url, title, text, next?, total? }` · `web.test` (o). Chats use the service `web` (`search`, `read`, `found`, `forget`), never the actions: the caller `owner` skips the check of the address, the service never does.

**Knowledge:** `knowledge.status` → `{ ok, sources: [{ id, name, path, sizeGb, running }], reason? }` · `knowledge.search { query, limit? }` → `[{ title, snippet, ref, source }]` · `knowledge.read { ref, maxChars? }` → `{ title, text, url }` · `knowledge.detect` (o) → `.zim` files found · `knowledge.install` (o; happens on its own when an archive is on and `.tools/kiwix` is empty). Programs AtlasOS needs are its own copies, never ones from the PATH

**Notifications:** `push.key` → `{ publicKey }` · `push.subscribe { subscription }` (o) · `push.unsubscribe { endpoint }` (o) · `push.test` (o)

**Self-improvement:** `proposal.list` · `proposal.get { id }` · `proposal.add { title, text?, why?, kind?, size? }` · `proposal.suggest` · `proposal.build { id, provider?, minutes? }` (o) · `proposal.check { id }` (o) · `proposal.accept { id, force? }` (o; rebuilds the web app when it changed) · `proposal.dismiss { id }` (o). Proposals are files in `proposals/`; a server only judges builds whose session it knows, so a test instance on the same checkout leaves them alone.

**Documents (text inside files):** `documents.status` · `documents.search { query, place?, limit? }` · `documents.reindex` (per place, switched on with `contentSearch` in the place's settings)

**Insight:** `insight.status` · `insight.run { project? }` (o) · `insight.suggestions` · `insight.decide` (o) · `insight.recompute`; in the projects module: `project.annotate { project, summary?, areas? }` (o)

**Gateway (other services use Atlas):** routes `GET /v1/models`, `POST /v1/chat/completions`, `POST /mcp` with a service key (no cookie, no sign-in). Actions, all (o) and never handed to Atlas: `gateway.status` · `gateway.enable { on }` · `gateway.keys` · `gateway.create { name, level?, actions?, projects?, local?, claude?, codex?, perMinute?, days? }` → `{ key, service }` · `gateway.update { id, … }` · `gateway.revoke { id }` · `gateway.test { id, key? }` · `gateway.talks { service?, limit? }` → `ServiceTalk[]` · `gateway.talk { id }` → `ServiceEntry[]` · `gateway.stop { id }` · `gateway.forget { id }`. Live over the socket as `service.talk`, `service.entry`, `service.removed`.

**Models of a key:** `atlas` always (inside the server and in the database it is `core`, and that name is still accepted); `local`, `claude` and `codex` only with the permission of the same name (off by default, also for keys made before it existed). Otherwise they are missing in `/v1/models` and answered with `model_not_found`.

**Tools a service sends along (`tools`):** taken by `atlas` and `local`; `claude` and `codex` refuse them with 400. At Atlas (`modules/core/guests.ts`) they stand next to the actions the key allows:
- An action of AtlasOS runs at once through the registry, as the service. A tool of the service never runs here: the answer ends with `tool_calls`, and the service sends the result with its next request, with the whole conversation.
- Both in one step: the actions run, the calls of the service's tools get "not run yet" as their result, and the model goes on.
- What Atlas did before such a call is not in the next request. `modules/core/handed.ts` keeps it in memory, by key and call id (30 minutes since the last use, 40 answers per key), and puts it back in its place, so no action runs twice. After a restart it is gone.
- A tool of the service keeps its name; an action with the same name is called `atlas_…` for the model.
- Limits: 64 tools, 60,000 characters of descriptions, and at Atlas at most half of the context. `tool_choice` can be `auto` or `none` (`none` hides the tools of the service, not Atlas's own abilities); anything else is refused. `parallel_tool_calls: false` is kept.
- In the log these calls are entries of the role `tool`, apart from `action`; the result is added when it comes.

**Connections (Atlas uses other services):** `connections.list` · `connections.save { connection, secret? }` · `connections.confirm { id }` · `connections.tool { id, tool, level }` (`off`, `ask`, `yes`) · `connections.test { id }` · `connections.remove { id }`, all (o) and never handed to Atlas. Each tool that is switched on is an owner-only action `<connection>:<tool>` that says itself how far Atlas may go (`ActionDef.grant`).

**What connected services may do (`Caller.kind === 'service'`).** Every action a service can ever call is listed by hand in `kernel/servicerights.ts`; an action that is not listed is refused. When you add an action, add it there only if another program may use it, and say whether it reads or changes something. Owner-only actions are never open to services, a refusal never becomes a question to the owner, and `caller.kind !== 'owner'` limits apply to services too. Atlas answering a service calls actions as that service.

**Decisions:** a published sheet of template `decision` becomes an attention item; the owner's answer is written back with `sheet.decide`.

**What Atlas may not do (callers other than the owner).** Atlas, working agents and the server (`Caller.kind` other than `owner`) are held to these limits; keep them when you add actions:
- `agent.dispatch` starts an agent only in a *registered* project (no folder-path fallback) and not in a project that lies in an "on request" place. `agent.send` from Atlas is refused for a session under an active mandate and for a session whose project is "on request"; otherwise Atlas's text reaches the agent prefixed with `[From Atlas, the AtlasOS assistant, not from the owner. …]`; the stored item holds the plain words with `from: 'core'`. `AgentRuntime.dispatch(req, by)`: pass the real author; `'owner'` only for an owner's request.
- Only the owner starts an Autonomous Loop (in the code: free hand, `free`): `agent.dispatch { free }` counts from the owner only, and Atlas cannot answer an approval with a `free` option. The rules are in `harness/policy.json` → `freeHand` and per project (`packages/protocol/src/free.ts` has the kinds); the harness decides each step.
- Only the owner's own task text opens an "on request" place for an agent: the harness reads the task's author from the session's *first* `agent.started` event (`data.by`); a task Atlas or the server wrote names nothing, and follow-ups never do. Sessions from before this rule (or whose start event is gone) count as not the owner's.
- `file.list`, `file.grep`, `file.open`, `file.reveal` refuse paths in "on request" places (deepest place or policy zone decides); `file.search` and `file.grep` leave such files out; `task.list` and `task.search` leave out reports of "on request" projects. `PlaceGuard.resolve(path, { caller })` does the refusing: pass `caller.kind` from every action; leave it out only for the server's own work (indexing).
- `app.test` with `url` or `health` is owner-only; Atlas tests a configured app by its id.

## Events on the map

Emit events with `thing` (and `to` for a flow between two things) so the map can draw them: `app.started`, `app.stopped`, `agent.started`, `agent.tool`, `agent.turn` (the agent stopped working: `outcome` is `done`, `failed`, `stuck` or `question`; `agent.finished` follows when its process ends, which can be much later), `file.changed`, `briefing.updated`, `sheet.published`, `core.action`, `memory.suggested`, `relation.found`, `attention.added`, `app.crashed` (ended by itself with an error). Other modules may listen to: `access.device.revoked { device }` (a device was signed out or revoked), `mandate.granted`, `mandate.ended`, `proposal.<status>`, `server.restarting`, `app.restarting`, `limit.high`, `attention.opened` and `attention.snoozed`. `/api/events` leaves out `agent.tool` and `file.changed` (`DETAIL_EVENTS`), which are kept for 14 days; `&all=1` brings them back.

**Approvals** (`kind: 'permission'`) are shown by `apps/web/src/ui/approval.tsx`: one card of fixed height, above the text field and under Needs you, never as part of a conversation. Keep button labels short, use the id `deny` for no and `style: 'primary'` for yes, and put what is asked for into `data` (`command`, `tool`, `input`, `cwd`; from Atlas `coreRequest`, `action`, `params`).

**What the owner is told:** everything that needs them is an attention item, ranked by `level` in one place (`packages/protocol/src/attention.ts`): 1 blocks work or fails now, 2 decide soon, 3 good to know. Push and toasts follow from the level; do not call the notifier along with an item. `data.quiet` keeps an item on the list without a push. Give a problem that can settle itself a `key` (`store.notice(title, detail, thing, { level, key })`): it is updated instead of repeated, and `store.clear(key)` removes it. Titles name the problem. Buttons that do not settle the matter say so: `keep` (it stays) or `snoozeMs` (it comes back).
