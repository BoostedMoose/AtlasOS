# AtlasOS

A self-hosted control center for one owner: a map of your machines, places, projects, apps and agents, with a local model ("Core") that operates it for you. The design is in [PLAN.md](PLAN.md); the rules for code are in [docs/BUILD.md](docs/BUILD.md); how to add a module or panel is in [docs/MODULES.md](docs/MODULES.md).

## Start

- Windows: run `start.cmd`. Linux: run `./start.sh`.
- It needs Node 24 or newer (a copy in `.tools/node` is used when present) and `npm install` once.
- The web app is built on the first start. After changing web code, run `npm run build`; the running server serves the new build without a restart.
- Open `http://localhost:4780`.

## First sign-in

On the first start the server prints a setup code in its console and writes it to `data/access/setup-code.txt`. Open AtlasOS, enter the code and choose your password. Forgotten password: stop AtlasOS, delete `data/access/access.json`, start again.

## Settings

Everything that can be set lives in one file, `atlas.config.json`, next to this readme. The Settings panel edits the same file, and changes apply while the server runs. With no file, AtlasOS detects places, the Claude and Codex programs, the local model server and apps on its own.

Sections: `server` (port, HTTPS, allowed host names), `machines`, `places`, `apps`, `providers` (Claude, Codex, the local model and its start command), `core`, `knowledge` (Kiwix archives), `editor`, `limits`.

## Reaching it from other devices

- Same network: `http://<this machine>:4780`.
- From outside: only through a VPN into your network. Do not forward the port on your router.
- Add the name or address you use to `server.allowedHosts` if AtlasOS refuses it.
- HTTPS with a self-signed certificate can be switched on in Settings (`server.https`, port 4781). A phone needs HTTPS for push notifications and for installing AtlasOS as an app.

## What is where

| Folder | Content |
|---|---|
| `apps/server` | the server: `src/kernel` (settings, store, actions, HTTP) and `src/modules/*` (one folder per module) |
| `apps/web` | the web app: map renderer (`src/atlas`), shell, panels (`src/panels/*`) |
| `packages/protocol` | types shared by server and web |
| `modules/` | modules added later, by you or by an accepted proposal |
| `harness/` | charter and policy every agent works under |
| `memory/` | Atlas memory (orientation notes for agents) |
| `proposals/` | proposals for changes to AtlasOS itself, one file each |
| `data/` | database, sign-in data, logs, agent worktrees (not in git) |

## AtlasOS improving itself

The Proposals panel lists ideas for new modules, panels and fixes. Build starts an agent (the local model by default) in its own git worktree and branch; it cannot push. When it is done, the server type-checks and tests the branch itself and shows the changed files. Nothing reaches the running system until you press Accept, which merges the branch. A changed web app is rebuilt right away; new server code goes live with a restart, which the panel offers.

The checks run code from the branch with the rights of the server. Read the diff of anything that did not come from a small, clear task.

## Checks

- `npm test` runs every unit test.
- `npx tsc --noEmit` in `apps/server` and in `apps/web` type-checks.

## Known limits

- On Windows the agent sandbox is best effort: the policy and the command check hold back an agent that follows the rules, not a program that sets out to break them. This gets tighter on Linux.
- The local model handles small, clearly described changes. Larger work belongs to Claude or Codex, with the diff read by you.
- Pages from Kiwix archives do not run their own scripts unless `knowledge.contentScripts` is set; switch it on only for archives you trust.
