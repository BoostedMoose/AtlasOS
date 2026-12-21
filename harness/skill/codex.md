# AtlasOS: writing into a project's `.atlas/` folder (Codex)

This machine runs AtlasOS, which shows the owner a map of their projects. Follow its rules in
`harness/charter.md` in the AtlasOS folder: stay inside the project; ask before deleting, moving, pushing,
publishing, installing system-wide or writing outside the project.

A project may carry `.atlas/`. Read `.atlas/briefing/` before you start. When the owner asks to "put this into
Atlas", or your work changes what a briefing section says, write plain files there. No server call is needed.

```
<project>/.atlas/
  briefing/   state.md todos.md ideas.md requirements.md decisions.md changes.md
  sheets/     <id>.json  (or <id>.md for a notes sheet)
  tasks/      one report per finished task
```

## Briefing sections

`state` (where the project stands), `todos` (task list with `- [ ]` / `- [x]`), `ideas`, `requirements`,
`decisions` (each with reason and date), `changes` (newest first, one line each). Replace a section's whole text
when you update it and keep it short. Each file starts with a header:

```markdown
---
author: codex (task: bus parser)
updated: 2026-12-21T10:00:00Z
---

# State

The parser accepts DLC 0 frames. The bootloader path is untested.
```

Only write what cannot be read off the code in a minute: no file lists, no git logs.

## Sheets

Sheets are small JSON files Atlas draws (notes, table, timeline, flowchart, block, structure, chart, decision).
The format and an example per template are in `harness/sheets/README.md` in the AtlasOS folder, schemas next
to it. Read it before writing a sheet; do not guess fields.

## Task reports

AtlasOS writes a report when a session it started ends. When you work outside AtlasOS and the owner asks for
one, write `.atlas/tasks/<YYYY-MM-DD>-<short-title>-<your session>.md` with a header (`session`, `provider`,
`project`, `state`, `started`, `ended`) and the sections `## Goal`, `## What was done`, `## Result`,
`## Decisions` (with reasons), `## Open points`, `## Files touched`. Facts, not intentions.

## Do not

Write memory (Atlas memory is the owner's; agents get no memory tools), write outside `.atlas/` of your
project for this purpose, or touch the AtlasOS `harness/` folder.
