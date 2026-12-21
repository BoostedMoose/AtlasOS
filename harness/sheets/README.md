# Publishing a sheet into Atlas

A sheet is a small JSON file that Atlas draws for the owner: a flowchart, a decision, a table, a chart.
You write **only the content**. Atlas does the layout, the colours and the links to the map.
Never write HTML, SVG, CSS, coordinates or sizes.

## The file

Write `<project>/.atlas/sheets/<id>.json`. The file name is the id: lowercase words with dashes,
for example `motion-send-path.json`. Writing the same file again updates the sheet.

```json
{
  "template": "timeline",
  "title": "Road to v0.4",
  "author": "arm-app-2",
  "thing": "src/bus",
  "content": { "items": [{ "title": "Flow control", "when": "this week", "status": "now" }] }
}
```

| Field | Required | Meaning |
|---|---|---|
| `template` | yes | one of `notes`, `table`, `timeline`, `flowchart`, `block`, `structure`, `chart`, `decision` |
| `title` | yes | one line, what the sheet shows |
| `content` | yes | the template's content, see below |
| `author` | no | your agent or session name |
| `thing` | no | where the sheet hangs on the map: a folder or file of the project (`src/bus`), or a thing id; default the project |

Rules that hold everywhere:

- **ids** are short strings you choose (`"a"`, `"motion"`, `"r1"`); edges and links point at them.
- **refs**: any element may carry `"ref"`, which makes it clickable and lights it on the map. A ref is a path
  inside the project (`"src/bus"`, `"src/bus/motion.c"`) or a thing id (`"project:sensor-board"`, `"agent:arm-app-2"`, `"app:comfyui"`).
- **status** is `"done"`, `"now"` or `"next"`.
- Leave out what you do not know. Optional fields have sensible defaults.
- Keep it small: a sheet is read in a minute. About 40 nodes, rows or items at most.

## Which template

| You want to show | Template |
|---|---|
| text, a checklist, a warning, notes from the bench | `notes` |
| rows with columns, e.g. requirements and their status | `table` |
| milestones: what is done, what happens now, what is next | `timeline` |
| steps and branches, where the work is right now | `flowchart` |
| components and how they connect | `block` |
| how a codebase or system is organised, as a tree | `structure` |
| numbers over time or a comparison | `chart` |
| a question the owner must answer, with options | `decision` |

---

## notes

When: free text. `content` is a Markdown string.
Task lists (`- [ ]`, `- [x]`), headings, tables and code work. `> [!WARNING]` or `> [!NOTE]` starts a callout.
Link to the map with `[text](ref:src/bus)`; inline code that is a path (`` `src/bus/motion.c` ``) is clickable too.

```json
{
  "template": "notes",
  "title": "Bench notes · ARM #2",
  "author": "sensors-dt",
  "thing": "boards",
  "content": "## Setup\n\nArm #2 sits on the bench with the [sensor board](ref:project:sensor-board) as tester.\n\n- [x] Flash with `make upload`\n- [ ] Run the WAIT soak (`tests/motion/test_ack.c`)\n\n> [!WARNING]\n> Power the board from the bench supply, not USB."
}
```

## table

When: rows that share columns. Sortable; wide tables scroll.

- `columns`: the header, a list of strings.
- `rows`: a list of rows; each row is a list of cells (string, number or null) in column order.
- `status` (optional): the name of the column shown as coloured pills (`met`, `partial`, `open`, `failed`, `done` …). A column called "Status" is used without it.
- `ref` (optional): the name of the column whose cells are refs.

```json
{
  "template": "table",
  "title": "Requirements and how they are verified",
  "author": "lock-tests",
  "content": {
    "columns": ["ID", "Requirement", "Area", "Status"],
    "ref": "Area",
    "rows": [
      ["R1", "ISO 15765-2 transport, payloads up to 4095 B", "src/bus", "partial"],
      ["R3", "positions survive power loss", "src/store", "met"]
    ]
  }
}
```

## timeline

When: milestones in order.

- `items`: list of `{ "title", "when", "status", "note", "ref" }`; only `title` is required. `status` defaults to `next`.

```json
{
  "template": "timeline",
  "title": "Road to v0.4",
  "author": "arm-app-2",
  "content": {
    "items": [
      { "title": "lock open / close", "when": "early Dec", "status": "done", "ref": "src/lock" },
      { "title": "Flow control + T_ACK", "when": "this week", "status": "now", "ref": "src/bus/motion.c" },
      { "title": "48 h bench soak", "when": "Feb", "status": "next" }
    ]
  }
}
```

## flowchart

When: a process with steps and branches. Drawn top to bottom; loops are fine.

- `nodes`: list of `{ "id", "label", "kind", "status", "note", "ref" }`; `id` and `label` are required.
  `kind` is `start`, `step` (default), `decision` or `end`. `note` is a short tag such as `"arm-app-2 · now"`.
- `edges`: list of `{ "from", "to", "label" }`; `label` is optional (`"yes"`, `"no"`).

```json
{
  "template": "flowchart",
  "title": "Motion bus send path: where WAIT fits",
  "author": "arm-app-2",
  "thing": "src/bus",
  "content": {
    "nodes": [
      { "id": "ready", "label": "Answer ready", "kind": "start", "status": "done" },
      { "id": "fits", "label": "Fits one frame?", "kind": "decision", "status": "done" },
      { "id": "sf", "label": "Send single frame", "status": "done", "ref": "src/bus/motion.c" },
      { "id": "wait", "label": "WAIT: restart T_ACK", "status": "now", "note": "arm-app-2 · now" },
      { "id": "end", "label": "Transfer complete", "kind": "end", "status": "next" }
    ],
    "edges": [
      { "from": "ready", "to": "fits" },
      { "from": "fits", "to": "sf", "label": "yes" },
      { "from": "fits", "to": "wait", "label": "no" },
      { "from": "wait", "to": "fits", "label": "retry" },
      { "from": "sf", "to": "end" }
    ]
  }
}
```

## block

When: the parts of a system and what flows between them.

- `blocks`: list of `{ "id", "label", "detail", "group", "now", "external", "ref" }`; `id` and `label` are required.
  `detail` is a short second line (a file, a chip, a port). `now: true` marks what is being changed;
  `external: true` marks what lies outside the project.
- `links`: list of `{ "from", "to", "label" }`.
- `groups` (optional): list of `{ "id", "label" }`; a block joins one with `"group": "<id>"`.

```json
{
  "template": "block",
  "title": "robot-arm: components and connections",
  "author": "lock-tests",
  "content": {
    "groups": [{ "id": "app", "label": "Arm program · kernel" }],
    "blocks": [
      { "id": "sensors", "label": "sensor-board", "detail": "board · fast bus", "external": true, "ref": "project:sensor-board" },
      { "id": "drv", "label": "bus driver", "detail": "mcp2518fd.c", "group": "app", "ref": "drivers" },
      { "id": "motion", "label": "Motion bus", "detail": "motion.c", "group": "app", "now": true, "ref": "src/bus/motion.c" },
      { "id": "lock", "label": "Lock", "group": "app", "ref": "src/lock" }
    ],
    "links": [
      { "from": "sensors", "to": "drv", "label": "fast bus" },
      { "from": "drv", "to": "motion", "label": "frames" },
      { "from": "motion", "to": "lock", "label": "payload" }
    ]
  }
}
```

## structure

When: how a codebase or system is organised. List paths; Atlas builds the tree (missing parents are added).
A path that exists in the project is clickable on its own.

- `items`: list of `{ "path", "note", "size", "ref" }`; only `path` is required. Use `/` to nest,
  end folders with `/`. `size` is a number (lines, files, KB) or a short string.
- `root` (optional): the name shown above the tree.

```json
{
  "template": "structure",
  "title": "How robot-arm is organised",
  "author": "atlas",
  "content": {
    "root": "robot-arm",
    "items": [
      { "path": "src/bus/", "note": "bus access and the Motion bus transport", "size": 1840 },
      { "path": "src/bus/motion.c", "note": "segmentation, flow control, timers", "size": 1120 },
      { "path": "src/lock/", "note": "open, close, reset", "size": 1310 },
      { "path": "package.yml", "note": "package manifest" }
    ]
  }
}
```

## chart

When: numbers. `line` for a value over time, `bar` to compare, `stacked` for parts of a total.

- `type`: `line` (default), `bar` or `stacked`.
- `x`: the labels along the bottom, a list of strings.
- `series`: list of `{ "name", "values" }`; `values` are numbers in the order of `x` (`null` for a gap).
- `unit` (optional): appended to values, e.g. `"%"`. `title` (optional): a heading over the chart.
- Several charts in one sheet: `{ "charts": [ <chart>, <chart> ] }`.

```json
{
  "template": "chart",
  "title": "Last 7 days: tests and coverage",
  "author": "atlas digest",
  "content": {
    "type": "line",
    "unit": "%",
    "x": ["15 Dec", "16 Dec", "17 Dec", "18 Dec", "19 Dec", "20 Dec", "21 Dec"],
    "series": [
      { "name": "coverage", "values": [67, 68, 69, 69, 70, 70, 71] },
      { "name": "flash used", "values": [37, 37, 38, 38, 39, 39, 40] }
    ]
  }
}
```

## decision

When: the owner must choose before you can go on. Give 2–4 options; mark the one you recommend and say why.
The owner's choice comes back to you (and is recorded in the sheet); continue with what does not depend on it meanwhile.

- `question`: the question, one sentence.
- `context` (optional): what the owner needs to know to choose, 1–3 sentences.
- `options`: list of `{ "id", "title", "pros", "cons", "effort", "refs" }`; `title` is required.
  `id` is a letter (`"A"`, `"B"` …; given in order when left out). `pros` and `cons` are lists of short strings;
  `effort` is short (`"S · ~20 min"`); `refs` lists what the option touches.
- `recommend`: the id of the option you recommend. `why`: one or two sentences.

```json
{
  "template": "decision",
  "title": "Where should the T_ACK timeout be configured?",
  "author": "arm-app-2",
  "thing": "src/bus",
  "content": {
    "question": "Where should the T_ACK timeout be configured?",
    "context": "R1 asks for a configurable T_ACK (today a fixed 1000 ms). This only decides where the value lives.",
    "options": [
      { "id": "A", "title": "Kconfig option", "pros": ["No runtime cost"], "cons": ["Changing it needs a upload"], "effort": "S · ~20 min", "refs": ["boards"] },
      { "id": "B", "title": "store parameter via a command", "pros": ["Tunable on the bench"], "cons": ["New DID and store layout bump"], "effort": "M · ~2 h", "refs": ["src/lock", "src/store"] }
    ],
    "recommend": "A",
    "why": "A finishes this run; B can follow as a todo and nothing in A blocks it."
  }
}
```

---

Schemas for each template: `harness/sheets/<template>.schema.json`. Atlas reads small deviations
(a number written as a string, one object where a list belongs) and draws the sheet anyway; content it
cannot read is shown to the owner as an error next to what you wrote, so check the file before you finish.
