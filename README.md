# AtlasOS

![AtlasOS with demo data: two machines, their projects and the agents at work on one map](docs/hero.png)

**AtlasOS is a control center for working with AI agents on your own computers.** It runs on your machine and opens in the browser, on the desktop and on the phone. One live map shows your machines, drives and projects, and the coding agents at work in them. You start agents from there, watch what they do, answer their questions and decide what they may do without asking.

It is not an operating system, and it brings no cloud service of its own. It is a server with a web app that sits on top of Windows or Linux and is made for one person: the owner of the machine.

## The problem it solves

Coding agents such as Claude Code and Codex have become good enough to work on their own for a long time. One of them in one terminal is easy to follow. Several of them, in several projects, are not:

- **You lose the overview.** Every agent lives in its own terminal or editor window. Which one is working, which one is done, which one has been waiting for an answer for an hour? Which files is it changing, and is another agent at the same ones?
- **You are tied to the desk.** An agent that needs a yes stands still until you are back at the computer.
- **You choose between nagging and blind trust.** Either you confirm every small step, or you let the agent do anything. What you want lies between: free work inside the project, a question before something is deleted, pushed or published.
- **Knowledge gets lost.** The next agent does not know what the last one did, what was decided and why. You explain it again each time.
- **Everything is somewhere else.** Agents, projects, local models, self-hosted apps and usage limits each have their own window, command or address.

AtlasOS puts this in one place, under rules that you set.

## What it does

- **It shows what is going on.** On the map, agents stand at the folder or file they work on, with what they are doing right now, their subagents and who started them. Claude Code and Codex sessions started outside AtlasOS appear too, to look at only.
- **It brings questions to you.** Whatever needs your decision comes up in one place, on the desktop and on the phone, with what is asked for and by whom.
- **It keeps agents to your rules.** The server judges the steps of every agent it started. You choose per run whether an agent asks before each change or works on its own in the project (an *Autonomous Loop*), and which steps always come to you.
- **It remembers for the next agent.** Projects can carry a briefing with their state, open tasks and decisions, and finished runs leave a report. A new agent starts with the briefing and the reports related to its task.
- **It has an assistant, Atlas.** You talk to it in plain language: "what needs me?", "start the image app", "have an agent fix the failing tests in this project". Atlas looks things up, starts agents and apps once you agree, and tells you how it went.
- **It runs a local model.** AtlasOS downloads, starts and supervises a model on your own graphics card. Atlas, chats and smaller agent tasks can use it without a subscription.
- **It gathers the rest.** Files, self-hosted apps, chats, offline Wikipedia, machine load and usage limits are in the same interface.
- **It lets you review and ship from the phone.** Read what a run or a project changed as a diff, take a run back, commit, merge and push after seeing exactly what goes out, and open and merge GitHub pull requests with their checks.
- **It has a terminal for you.** Run a project's tests or any command from the phone, with failures and compiler errors as a readable list; only you can use it, never Atlas or an agent, and Settings → Access switches it off.

## Who is who

| | Role |
|---|---|
| **You** | the owner. You decide; nobody else can approve anything or change the rules. |
| **Atlas** | the resident assistant. It operates AtlasOS for you and sends agents, but cannot approve what they ask for. It runs on the local model, or on Claude. |
| **Agents** | do the work in a project: Claude Code, Codex or the local model. Each has one task. |
| **AtlasOS** | the server between them. It starts agents, checks their steps against your rules and keeps the record. |

**What stays on your computer:** AtlasOS itself, its database, your settings and everything the local model reads and writes. Claude and Codex are cloud services: what you, an agent or Atlas gives them goes to Anthropic or OpenAI, through your own accounts. Web search and downloads need the internet as well.

**What it is not:** a team tool with several users, a hosted service, or a sandbox that locks a hostile program in. See [Known limits](#known-limits).

The rules for code are in [docs/BUILD.md](docs/BUILD.md); how to add a module or panel is in [docs/MODULES.md](docs/MODULES.md); how a project of yours becomes an app is in [docs/APPS.md](docs/APPS.md).

## Start

- Windows: run `start.cmd`. Linux: run `./start.sh`. Both keep AtlasOS running: after a crash it is started again, and when a changed version does not start, the last one that ran well takes its place and AtlasOS tells you why.
- It needs Node 24 or newer (a copy in `.tools/node` is used when present) and `npm install` once.
- The web app is built on the first start. After changing web code, run `npm run build`; the running server serves the new build without a restart.
- Open `http://localhost:4780`.
- To start it with the computer: Settings → Advanced → Start with the computer (Windows: when you sign in, without a window; Linux: a systemd user service).
- To start it on Windows before anyone signs in, e.g. after an update at night: run `powershell -ExecutionPolicy Bypass -File .\boot-start.ps1` once. It needs administrator rights and your Windows password. When you sign in, AtlasOS moves to your desktop as soon as no agent is at work, and back when you sign out. `-Remove` takes it away again.
- On Windows an icon next to the clock (hidden icons) opens AtlasOS in the browser and can restart or stop it.

To stop it: Settings → Advanced, the icon next to the clock, or Ctrl+C in its window. Agents it runs are ended and everything is saved first. It then stays off until someone starts it at the computer; from another device use Restart instead.

Once a day AtlasOS backs up its database, settings and rules into `data/backup-…`. How to put one back: [docs/BUILD.md](docs/BUILD.md#starting-keeper-fallback-backups).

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
- **Apps and development servers** need no open port and no password of their own. Add them under Settings → Apps with their address on this machine (`http://127.0.0.1:5173`) and open them from Atlas: AtlasOS passes them on behind its own sign-in, on its own ports. On a phone, and in Atlas on the home screen, an app opens over the map in the same window: the arrow in its bar puts it away and leads back to the map, where its symbol brings it back as it was (on the phone it takes the place of the launchpad button in the top row; hold it for the launchpad); the cross closes it, and the app itself keeps running. This needs the second port, 4781, which is open while HTTPS is switched on in Settings → Access; Atlas itself can still be opened over plain HTTP. Elsewhere an app opens in a tab of its own. Without HTTPS (the default) that tab leads to `https://<this machine>:4780` with AtlasOS's self-signed certificate, so the browser warns once; a phone that refuses such certificates cannot open apps this way until HTTPS is switched on. With HTTPS on, Atlas opened over HTTP leads to plain `http://<this machine>:4781`, opened over HTTPS to `https://<this machine>:4780`. The microphone and camera work only over HTTPS. One app at a time per browser, because all apps share that address. They also share its browser storage (localStorage, IndexedDB), so one app can read what another stored there. Service workers of apps are refused.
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
| `apps/web` | the web app: map (`src/map`), shell, panels (`src/panels/*`) |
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
