---
name: atlas
description: Write into a project's .atlas/ folder for AtlasOS - briefing sections (state, todos, ideas, requirements, decisions, changes), sheets (diagrams, tables, decisions shown to the owner) and task reports. Use when the owner says "put this into Atlas", "update the briefing", "show it as a sheet/flowchart/table", "write a task report", or when a project has a .atlas/ folder and your work changes what it says.
---

# Writing into Atlas

AtlasOS shows the owner a map of their projects. A project may carry a `.atlas/` folder; AtlasOS watches it and
draws what you write there. You write plain files. Nothing else is needed: no server call, no tool.

Before you write anything, read the rules in the AtlasOS charter (`harness/charter.md` in the AtlasOS folder).
In short: stay inside the project, ask before deleting, moving, pushing or publishing.

```
<project>/.atlas/
  briefing/   state.md todos.md ideas.md requirements.md decisions.md changes.md
  sheets/     <id>.json  (or <id>.md for a notes sheet)
  tasks/      one report per finished task
  atlas.json  the owner's settings: name, aliases, summary, areas, links, agent defaults; change it only when asked
```

## Briefing sections

A briefing section says what is going on in the project, for the owner and the next agent. Read the existing
sections first; replace a section's whole text when you update it, keep it short (a few thousand characters at
most; AtlasOS cuts longer ones in the start context).

| File | Holds |
|---|---|
| `state.md` | where the project stands now: what works, what does not, what is being worked on |
| `todos.md` | open work as a task list (`- [ ]`, `- [x]`) |
| `ideas.md` | ideas not yet decided |
| `requirements.md` | what the result must do, with status if known |
| `decisions.md` | decisions taken, each with its reason and date |
| `changes.md` | notable changes, newest first, one line each |

Each file starts with a small header, then Markdown:

```markdown
---
author: claude (task: bus parser)
updated: 2026-12-21T10:00:00Z
---

# State

The parser accepts DLC 0 frames. The bootloader path is untested.
```

`author` is who you are (provider and task in a few words); `updated` is the current time in ISO format.
State only what cannot be read off the code in a minute. Do not copy file lists or git logs into a briefing.

## Sheets

A sheet is a small JSON file Atlas draws for the owner: notes, a table, a timeline, a flowchart, a block
diagram, a structure tree, a chart or a decision with options. You write only the content; Atlas does the layout.

The file format, the templates and an example for each are in **`harness/sheets/README.md`** in the AtlasOS
folder (schemas next to it as `*.schema.json`). Read it before writing your first sheet; do not guess fields.

## Task reports

AtlasOS writes a report itself when a session it started ends. Write one yourself only when you work outside
AtlasOS (VS Code, a terminal) and the owner asks for it, or when you hand work over.

File: `.atlas/tasks/<YYYY-MM-DD>-<short-title>-<session or your name>.md`

```markdown
---
session: vscode-2026-12-21
provider: claude
project: robot-arm
state: finished
started: 2026-12-21T09:10:00Z
ended: 2026-12-21T10:05:00Z
---

# Fix bus parser for DLC 0

## Goal

What the owner asked for, in their words.

## What was done

- Changed src/bus/parser.c to accept DLC 0
- Ran `make test` (ok)

## Result

One paragraph: where things stand now.

## Decisions

- Accept DLC 0 because remote frames carry no data (ISO 11898-1).

## Open points

- The bootloader path is untested.

## Files touched

- src/bus/parser.c
```

Reports are an archive. Write facts, not intentions; keep decisions with their reasons; name what is open.

## What not to write

- No memory: Atlas memory is kept by the owner, and agents get no memory tools. Do not write to `memory/` in
  the AtlasOS folder or to native memory files on AtlasOS's behalf.
- Nothing outside `.atlas/` of the project you work in, and nothing in the AtlasOS `harness/` folder.
