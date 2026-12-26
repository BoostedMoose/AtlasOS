# Apps: how a project becomes one

For the owner's own projects, and for agents that make one. **The project says how it starts, in a form any tool can read. AtlasOS says whether it is in the launchpad.** A project never needs AtlasOS to run.

State (2026-12-26): this page is the convention. AtlasOS does not read a `Procfile` yet; until it does, an app is entered in Settings → Apps.

## What the project does

1. **`Procfile` in the top folder**, with one line `web: <command>`, e.g. `web: node tools/serve.mjs`. It is the format of Heroku, foreman and others. The command runs in the top folder of the project, stays in the foreground, writes its log to the console and ends when it is told to. A project without a `Procfile` is no app, and that is fine.
2. **`PORT` and `HOST` from the environment**, with a default of its own for each when they are not set. When the port is taken it ends with an error; it does not pick another one.
3. **It answers at `/`** as soon as it can be used.
4. **Name and symbol come from the page**: `<title>`, icon and, if it has one, the web manifest.
5. **What it stores in the browser carries its name** (`kt-…`): opened through AtlasOS from another device, all apps share one address. Service workers are refused there, so an app must also work without one; offline use needs the app's own address.
6. **It stands alone:** the README says how to start it by hand. No path into AtlasOS, no address of it, no need for `.atlas/`. The test: a fresh clone starts with what the README says.

When the start needs more than one command (a Python environment lies in `.venv/Scripts` on Windows and in `.venv/bin` elsewhere), a small start script does it and the `Procfile` calls that.

## What AtlasOS keeps

In its own settings, never in the project: whether the app is in the launchpad, its port, whether it uses the GPU, and whether it keeps running.

- **The port is given once and stays.** A browser keeps what an app stores by address and port; with another port the data seems gone.
- **The owner confirms the command** when the app is added, and again when it has changed: an agent can write a `Procfile` too.

## What is not covered

- **Programs of others** (ComfyUI, Ollama, a model server) follow no convention of ours. They are entered in Settings → Apps with folder, command and address and stand in the same launchpad.
- **Apps on another device** (ComfyOS on its own computer) are an address in Settings → Apps, and the project they belong to.

The ring in the launchpad marks the apps that belong to a project of the owner. The others are programs of somebody else.
