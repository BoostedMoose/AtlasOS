# AtlasOS

![AtlasOS with demo data: two machines, their projects and the agents at work on one map](docs/hero.png)

A self-hosted control center for one owner: a map of your machines, places, projects, apps and agents, with a local model ("Atlas") that operates it for you. The rules for code are in [docs/BUILD.md](docs/BUILD.md); how to add a module or panel is in [docs/MODULES.md](docs/MODULES.md).

## Start

- Windows: run `start.cmd`. Linux: run `./start.sh`.
- It needs Node 24 or newer (a copy in `.tools/node` is used when present) and `npm install` once.
- The web app is built on the first start. After changing web code, run `npm run build`; the running server serves the new build without a restart.
- Open `http://localhost:4780`.
- To start it with the computer: Settings → Advanced → Start with the computer (Windows: when you sign in, without a window; Linux: a systemd user service).
- To start it on Windows before anyone signs in, e.g. after an update at night: run `powershell -ExecutionPolicy Bypass -File .\boot-start.ps1` once. It needs administrator rights and your Windows password. When you sign in, AtlasOS moves to your desktop as soon as no agent is at work. `-Remove` takes it away again.
- On Windows an icon next to the clock (hidden icons) opens AtlasOS in the browser and can restart or stop it.

To stop it: Settings → Advanced, the icon next to the clock, or Ctrl+C in its window. Agents it runs are ended and everything is saved first.

## First sign-in

On the first start the server prints a setup code in its console and writes it to `data/access/setup-code.txt`. Open AtlasOS, enter the code and choose your password. Forgotten password: stop AtlasOS, delete `data/access/access.json`, start again.

## The local model

No model yet? Settings → Start here offers the recommended one, Qwen4 35B A3B (36 GB). Settings → Resources has it too, finds others at Hugging Face, and shows what is there.

Settings → Models → Local model: choose a model file (`.gguf`), and AtlasOS does the rest. It runs the model with its own copy of llama.cpp, starts it with the server, brings it back after a crash and ends it when AtlasOS is stopped (a restart leaves it running). Atlas reads its instructions and the conversation ahead, so it answers at once.

The model gives the GPU back when something else needs it: it goes to sleep when you start an app that needs the GPU, such as ComfyUI, or when another program, such as a game, keeps the GPU busy for about 15 seconds. Browsers and video don't count. It wakes about 30 seconds after that program has ended. The moon button in Atlas's header puts it to sleep by hand for one hour, three hours or until you wake it. While it sleeps, Atlas answers with Claude, which counts towards your plan's limits. The automatic part can be turned off in the same settings page.

llama.cpp and kiwix-serve (for the offline archives) are never taken from the system. When one is missing, AtlasOS downloads the official build for this machine into `.tools/` and checks it against the published checksum; without internet it tries again every ten minutes. On an NVIDIA card it takes the newest CUDA build the driver supports (about 760 MB), otherwise Vulkan. Update in Settings fetches the current llama.cpp and keeps the version before.

Ollama, LM Studio or another server can be used instead: choose "Another model server" there.

## Resources: models and offline Wikipedia

Large files lie in `resources/`: local models in `models/`, Kiwix archives such as Wikipedia in `knowledge/`. You can keep several of each. Settings → Resources downloads more, from Hugging Face and the Kiwix library; Atlas can do it too and asks you first. A download goes on after a break or a restart, can be paused, and counts only when its SHA-256 matches the published one. The first model and every new archive are put to use at once; between several models you choose under Models.

Files you copy there yourself show up as well. When the drive is too small, choose a folder on another one: AtlasOS asks for it when a download does not fit, and Settings → Resources → Folder changes it at any time. It holds models and archives alike. What lies in the earlier folder stays there; move it yourself if you want it in the new one.

## What Atlas and agents may do

- **Approvals.** Whatever needs your yes pops up above the text field, always at the same height: who asks, what for, and the answers. The arrow opens the details. The same card stands under Needs you.
- **Atlas** looks things up on its own and asks before it sets something going, such as starting an agent or an app. "Always allow" on a request ends that for this action. Settings → Atlas → When Atlas asks first has everything Atlas can do in five groups, each with one switch: always allow, ask first, off. What belongs to you alone, such as deleting files or changing settings, it shows you with "Allow once" and "Decline"; nothing is kept from that yes.
- **Agents** ask before each step that changes something. In an Autonomous Loop they work on their own in the project folder. You start it with an agent or during its run, and can end it at any time. Settings → Rules → Autonomous Loop says which models and projects may use it and what still asks, by kind or by single command. At first that includes pushing, Git tags, deleting and moving files, and publishing.
- **Always your decision,** whatever the settings say: changes outside the project, to AtlasOS's own rules or to Git's configuration and remotes, and new instructions from Atlas for an agent in an Autonomous Loop. An Autonomous Loop in AtlasOS itself works in a copy, which you accept or dismiss under Proposals.
- The server decides each step an agent asks to take. What a script does that an agent wrote and may run is not confined by the operating system on Windows, so commit before you start an Autonomous Loop.

## Settings

Everything that can be set lives in one file, `atlas.config.json`, next to this readme. The Settings panel edits the same file, and changes apply while the server runs. With no file, AtlasOS detects places, the Claude and Codex programs, the local model server and apps on its own.

Sections: `server` (port, HTTPS, allowed host names), `machines`, `places`, `apps`, `providers` (Claude, Codex, the local model), `core`, `knowledge` (Kiwix archives), `resources` (the folder for models and archives), `web` (web search for Atlas and chats), `gateway` and `connections` (other services), `editor`, `limits`.

## Reaching it from other devices

- Same network: `http://<this machine>:4780`.
- From outside: only through a VPN into your network. Do not forward the port on your router.
- Add the name or address you use to `server.allowedHosts` if AtlasOS refuses it.
- HTTPS with a self-signed certificate can be switched on in Settings (`server.https`, port 4781). A phone needs HTTPS for push notifications and for installing AtlasOS as an app.

## The web in chats

Chats with the local model, Claude and Codex can search the web and read public pages. Each chat has a switch for it in the model menu, and the answer shows what was searched and read. A model opens only pages a search found or on a site you named in that chat, never an address in your home network.

## Connecting other services

Under Settings → Connections, in two directions:

- **Other services use Atlas.** Off at first. Make a key per service; it says whether the service may only talk, look things up, or also do things. Programs that speak the OpenAI API use `http://<this machine>:4780/v1` with the model `atlas` (its earlier name `core` still works); MCP clients use `/mcp`. A program can send tools of its own along, for example to switch its lights: Atlas calls them next to its own abilities, the program runs them and sends the result back. This works with every level, because it gives no rights in AtlasOS. The plain models (`local`, `claude`, `codex`) are offered only to keys you allow them for. Only private and VPN addresses get in. Over plain HTTP the key can be read by anyone who can listen in your network; prefer the HTTPS address. What services asked is listed in History under Services.
- **Atlas uses other services.** Add an MCP server (address or local program) or write down single HTTP requests. For every tool you choose off, ask first, or allowed; new and changed tools are off. Secrets are kept in `data/connections`, not in the settings file.

## What is where

| Folder | Content |
|---|---|
| `apps/server` | the server: `src/kernel` (settings, store, actions, HTTP) and `src/modules/*` (one folder per module) |
| `apps/web` | the web app: map renderer (`src/atlas`), shell, panels (`src/panels/*`) |
| `packages/protocol` | types shared by server and web |
| `modules/` | modules added later, by you or by an accepted proposal |
| `harness/` | charter and policy every agent works under |
| `memory/` | Atlas memory (orientation notes for agents; not in git) |
| `proposals/` | proposals for changes to AtlasOS itself, one file each (not in git) |
| `.tools/` | programs AtlasOS brings along: Node, llama.cpp, kiwix-serve (not in git) |
| `resources/` | models and offline archives (not in git) |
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
- Atlas's web tools reach public addresses only, never the home network, and open only pages a search found or on a site you named. While its conversation holds text from the web, owner actions handed to Atlas ask first again.
- Pages from Kiwix archives do not run their own scripts unless `knowledge.contentScripts` is set; switch it on only for archives you trust.
