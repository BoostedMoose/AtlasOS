// An estate as a server reports it, with invented names (things and relations of /api/state), for the dev page's ?real.
// Times are as recorded; the dev page shifts them so that `at` is now.
import type { Relation, Thing } from '@atlas/protocol';

export const realFixture: { at: number; things: Thing[]; relations: Relation[] } = {
 "at": 1797285104365,
 "things": [
  {
   "id": "model:local",
   "kind": "model",
   "name": "Demo model",
   "parent": "machine:workstation",
   "source": "local",
   "state": "ok",
   "summary": "llama.cpp · 32768 tokens context · 12 tok/s",
   "attrs": {
    "name": "D:\\Models\\demo.gguf",
    "loaded": true,
    "vramGb": 12.3,
    "contextTokens": 32768,
    "tokensPerSec": 5.74,
    "baseUrl": "http://127.0.0.1:9931",
    "server": "llama.cpp"
   },
   "updatedAt": 1797285104365
  },
  {
   "id": "agent:cc-15917c4a-2f5d-6ed4-c41c-1eaf59fdeffa",
   "kind": "agent",
   "name": "Read a sketch",
   "parent": "project:sample-main",
   "source": "agents",
   "state": "running",
   "summary": "PowerShell: git add -A 2>&1 | Out-Null; git -c user.name=\"Owne",
   "attrs": {
    "session": "cc-15917c4a-2f5d-6ed4-c41c-1eaf59fdeffa",
    "provider": "claude",
    "controllable": false,
    "state": "running",
    "model": "claude-fable-5-2",
    "startedAt": 1797278472344
   },
   "updatedAt": 1797285070643
  },
  {
   "id": "agent:cc-263cfbac-2832-4c18-1b7c-916e3ff92692",
   "kind": "agent",
   "name": "Merge the two views of the demo project",
   "parent": "project:homeserver.sample-03",
   "source": "agents",
   "state": "running",
   "summary": "Bash: cd /c/Users/owner/AppData/Local/Temp/claude/s/1234",
   "attrs": {
    "session": "cc-263cfbac-2832-4c18-1b7c-916e3ff92692",
    "provider": "claude",
    "controllable": false,
    "state": "running",
    "model": "claude-opus-5-6",
    "startedAt": 1797284882552
   },
   "updatedAt": 1797285066641
  },
  {
   "id": "agent:cc-84f60474-b815-2f3f-bb02-e5d98613bd87",
   "kind": "agent",
   "name": "Second demo view",
   "parent": "project:homeserver.sample-03",
   "source": "agents",
   "state": "idle",
   "summary": "idle",
   "attrs": {
    "session": "cc-84f60474-b815-2f3f-bb02-e5d98613bd87",
    "provider": "claude",
    "controllable": false,
    "state": "idle",
    "model": "claude-fable-5-2",
    "startedAt": 1797118890104
   },
   "updatedAt": 1797284974289
  },
  {
   "id": "agent:cc-53d2533e-14ef-b1f6-0fb0-5810304c7d64",
   "kind": "agent",
   "name": "An example with a longer title here",
   "parent": "project:homeserver.sample-03",
   "source": "agents",
   "state": "idle",
   "summary": "idle",
   "attrs": {
    "session": "cc-53d2533e-14ef-b1f6-0fb0-5810304c7d64",
    "provider": "claude",
    "controllable": false,
    "state": "idle",
    "model": "claude-fable-5-2",
    "startedAt": 1797271728699
   },
   "updatedAt": 1797284974289
  },
  {
   "id": "agent:cc-2b540ca3-105d-6353-c19f-613bd7ec9b2d",
   "kind": "agent",
   "name": "Improve the demo view, step 2",
   "parent": "project:homeserver.sample-03",
   "source": "agents",
   "state": "idle",
   "summary": "idle",
   "attrs": {
    "session": "cc-2b540ca3-105d-6353-c19f-613bd7ec9b2d",
    "provider": "claude",
    "controllable": false,
    "state": "idle",
    "model": "claude-fable-5-2",
    "startedAt": 1797205073946
   },
   "updatedAt": 1797284974289
  },
  {
   "id": "agent:cc-869cb054-90ec-9c9b-4b78-c813d56faaaa",
   "kind": "agent",
   "name": "Invoice list for the web app",
   "parent": "project:sample-07",
   "source": "agents",
   "state": "idle",
   "summary": "idle",
   "attrs": {
    "session": "cc-869cb054-90ec-9c9b-4b78-c813d56faaaa",
    "provider": "claude",
    "controllable": false,
    "state": "idle",
    "model": "claude-fable-5-2",
    "startedAt": 1797034993555
   },
   "updatedAt": 1797284974289
  },
  {
   "id": "agent:cc-5a40edcd-057c-14ef-b942-7d9e7fbfb42e",
   "kind": "agent",
   "name": "State of project sample-13",
   "parent": "project:sample-13",
   "source": "agents",
   "state": "idle",
   "summary": "idle",
   "attrs": {
    "session": "cc-5a40edcd-057c-14ef-b942-7d9e7fbfb42e",
    "provider": "claude",
    "controllable": false,
    "state": "idle",
    "model": "claude-fable-5-2",
    "startedAt": 1796943636219
   },
   "updatedAt": 1797284974289
  },
  {
   "id": "agent:cc-3b7f31de-cbb4-4a28-8efa-9b96188c365d",
   "kind": "agent",
   "name": "Second look at the sketch",
   "parent": "project:sample-main",
   "source": "agents",
   "state": "idle",
   "summary": "idle",
   "attrs": {
    "session": "cc-3b7f31de-cbb4-4a28-8efa-9b96188c365d",
    "provider": "claude",
    "controllable": false,
    "state": "idle",
    "model": "claude-fable-5-2",
    "startedAt": 1797260585637
   },
   "updatedAt": 1797284974289
  },
  {
   "id": "agent:cc-8dfc8b33-11a5-448e-0bb9-f8214682d6ec",
   "kind": "agent",
   "name": "Plan for the demo interface now",
   "parent": "project:sample-main",
   "source": "agents",
   "state": "idle",
   "summary": "idle",
   "attrs": {
    "session": "cc-8dfc8b33-11a5-448e-0bb9-f8214682d6ec",
    "provider": "claude",
    "controllable": false,
    "state": "idle",
    "model": "claude-fable-5-2",
    "startedAt": 1797162814119
   },
   "updatedAt": 1797284974289
  },
  {
   "id": "agent:cc-34ec154d-6ac7-7f06-07e2-c9b7614b7649",
   "kind": "agent",
   "name": "Pin header on the demo board",
   "parent": "project:sample-14",
   "source": "agents",
   "state": "idle",
   "summary": "idle",
   "attrs": {
    "session": "cc-34ec154d-6ac7-7f06-07e2-c9b7614b7649",
    "provider": "claude",
    "controllable": false,
    "state": "idle",
    "model": "claude-opus-5-5",
    "startedAt": 1797005733889
   },
   "updatedAt": 1797284974289
  },
  {
   "id": "agent:cc-9d4c708c-8f63-b098-3da2-70289095b16c",
   "kind": "agent",
   "name": "Create hello.txt file",
   "source": "agents",
   "state": "idle",
   "summary": "idle",
   "attrs": {
    "session": "cc-9d4c708c-8f63-b098-3da2-70289095b16c",
    "provider": "claude",
    "controllable": false,
    "state": "idle",
    "model": "claude-fable-5-1",
    "startedAt": 1797281339020
   },
   "updatedAt": 1797284974289
  },
  {
   "id": "agent:cc-95ed799b-e9c0-bb76-6a9d-fafbcfa258e2",
   "kind": "agent",
   "name": "D:/Git/demo",
   "source": "agents",
   "state": "idle",
   "summary": "idle",
   "attrs": {
    "session": "cc-95ed799b-e9c0-bb76-6a9d-fafbcfa258e2",
    "provider": "claude",
    "controllable": false,
    "state": "idle",
    "model": null,
    "startedAt": 1797281384169
   },
   "updatedAt": 1797284974289
  },
  {
   "id": "app:image-app",
   "name": "Image app",
   "parent": "machine:workstation",
   "state": "stopped",
   "summary": "stopped",
   "attrs": {
    "url": "http://127.0.0.1:9100",
    "startable": true,
    "gpu": true,
    "health": "down",
    "pid": null,
    "startedAt": null,
    "keepRunning": true,
    "machine": "workstation",
    "managed": false,
    "local": true,
    "holdsGpu": false
   },
   "kind": "app",
   "source": "apps",
   "updatedAt": 1797284974538
  },
  {
   "id": "app:sample-03",
   "name": "Sample app",
   "parent": "machine:homeserver",
   "state": "running",
   "summary": "running",
   "attrs": {
    "url": "http://192.0.2.10",
    "startable": false,
    "gpu": false,
    "health": "up",
    "pid": null,
    "startedAt": null,
    "keepRunning": true,
    "machine": "homeserver",
    "managed": false,
    "local": false,
    "holdsGpu": false
   },
   "kind": "app",
   "source": "apps",
   "updatedAt": 1797284974563
  },
  {
   "id": "app:local-model",
   "name": "Local model",
   "parent": "machine:workstation",
   "state": "running",
   "summary": "running · holds the GPU · started outside AtlasOS",
   "attrs": {
    "url": "http://127.0.0.1:9931",
    "startable": true,
    "gpu": true,
    "health": "up",
    "pid": null,
    "startedAt": null,
    "keepRunning": true,
    "machine": "workstation",
    "managed": false,
    "local": true,
    "holdsGpu": true,
    "builtin": "local-model"
   },
   "kind": "app",
   "source": "apps",
   "updatedAt": 1797284974562
  },
  {
   "id": "machine:workstation",
   "name": "WORKSTATION",
   "state": "ok",
   "summary": "Windows",
   "origin": "found",
   "attrs": {
    "host": "WORKSTATION",
    "local": true,
    "os": "Windows"
   },
   "kind": "machine",
   "source": "projects",
   "updatedAt": 1797284974371
  },
  {
   "id": "machine:homeserver",
   "name": "Homeserver",
   "origin": "found",
   "state": "ok",
   "attrs": {
    "host": "192.0.2.10",
    "local": false,
    "os": null,
    "reachable": true
   },
   "kind": "machine",
   "source": "projects",
   "updatedAt": 1797284976581
  },
  {
   "id": "knowledge:wikipedia",
   "name": "Wikipedia (English, with pictures)",
   "parent": "machine:workstation",
   "state": "running",
   "summary": "12 M articles · 12 GB",
   "attrs": {
    "path": "E:\\Library\\Books\\wikipedia_en_all_maxi_2026-08.zim",
    "sizeGb": 140.76,
    "title": "Wikipedia",
    "articles": 14416728,
    "enabled": true
   },
   "kind": "knowledge",
   "source": "knowledge",
   "updatedAt": 1797284975927
  },
  {
   "id": "knowledge:wikipedia-nopic",
   "name": "Wikipedia (English, no pictures)",
   "parent": "machine:workstation",
   "state": "stopped",
   "summary": "Switched off",
   "attrs": {
    "path": "E:\\Library\\Books\\wikipedia_en_all_nopic_2026-06.zim",
    "sizeGb": 0,
    "title": "",
    "articles": 0,
    "enabled": false
   },
   "kind": "knowledge",
   "source": "knowledge",
   "updatedAt": 1797284974541
  },
  {
   "id": "project:sample-08",
   "kind": "project",
   "name": "sample-08",
   "parent": "place:development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "HTML",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-08",
    "slug": "sample-08",
    "git": false,
    "branch": null,
    "dirty": null,
    "lastCommit": null,
    "lastActivity": 1796031805269,
    "languages": [
     "HTML"
    ],
    "hasAtlas": false,
    "zone": "work",
    "machine": "workstation",
    "place": "part-x",
    "remote": null,
    "files": 2,
    "truncated": false
   },
   "updatedAt": 1797284974672
  },
  {
   "id": "project:sample-07",
   "kind": "project",
   "name": "sample-07",
   "parent": "place:development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "main · JavaScript",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-07",
    "slug": "sample-07",
    "git": true,
    "branch": "main",
    "dirty": 0,
    "lastCommit": 1797208265000,
    "lastActivity": 1797208265000,
    "languages": [
     "JavaScript"
    ],
    "hasAtlas": false,
    "zone": "work",
    "machine": "workstation",
    "place": "part-x",
    "remote": "github.com/example/sample-07",
    "files": 124,
    "truncated": false
   },
   "updatedAt": 1797284975097
  },
  {
   "id": "area:sample-07/app",
   "name": "app",
   "parent": "project:sample-07",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-07\\app",
    "files": 120,
    "lastActivity": 1797207337403
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975097
  },
  {
   "id": "area:sample-07/docs",
   "name": "docs",
   "parent": "project:sample-07",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-07\\docs",
    "files": 12,
    "lastActivity": 1797207764631
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975097
  },
  {
   "id": "area:sample-07/tests",
   "name": "tests",
   "parent": "project:sample-07",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-07\\tests",
    "files": 25,
    "lastActivity": 1797207337437
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975097
  },
  {
   "id": "area:sample-07/tools",
   "name": "tools",
   "parent": "project:sample-07",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-07\\tools",
    "files": 14,
    "lastActivity": 1797207742284
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975097
  },
  {
   "id": "project:sample-06",
   "kind": "project",
   "name": "sample-06",
   "parent": "place:development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "CAD, SVG",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-06",
    "slug": "sample-06",
    "git": false,
    "branch": null,
    "dirty": null,
    "lastCommit": null,
    "lastActivity": 1795992271648,
    "languages": [
     "CAD",
     "SVG"
    ],
    "hasAtlas": false,
    "zone": "work",
    "machine": "workstation",
    "place": "part-x",
    "remote": null,
    "files": 47,
    "truncated": false
   },
   "updatedAt": 1797284975108
  },
  {
   "id": "area:sample-06/part-q",
   "name": "part-q",
   "parent": "project:sample-06",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-06\\part-q",
    "files": 7,
    "lastActivity": 1795988532614
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975108
  },
  {
   "id": "area:sample-06/part-p",
   "name": "part-p",
   "parent": "project:sample-06",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-06\\part-p",
    "files": 14,
    "lastActivity": 1795992061005
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975108
  },
  {
   "id": "project:sample-01",
   "kind": "project",
   "name": "sample-01",
   "parent": "place:development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "docs/second-look-at-the-notes · Python, C#",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01",
    "slug": "sample-01",
    "git": true,
    "branch": "docs/second-look-at-the-notes",
    "dirty": 0,
    "lastCommit": 1796046859000,
    "lastActivity": 1796046859000,
    "languages": [
     "Python",
     "C#"
    ],
    "hasAtlas": false,
    "zone": "work",
    "machine": "workstation",
    "place": "part-x",
    "remote": "github.com/example/sample-01",
    "files": 722,
    "truncated": false
   },
   "updatedAt": 1797284975165
  },
  {
   "id": "area:sample-01/part-a",
   "name": "part-a",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\part-a",
    "files": 13,
    "lastActivity": 1795717497607
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "area:sample-01/part-b",
   "name": "part-b",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\part-b",
    "files": 69,
    "lastActivity": 1795903226021
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "area:sample-01/part-z",
   "name": "part-z",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\part-z",
    "files": 112,
    "lastActivity": 1795692359650
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "area:sample-01/part-c",
   "name": "part-c",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\part-c",
    "files": 14,
    "lastActivity": 1795639335921
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "area:sample-01/docs",
   "name": "docs",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\docs",
    "files": 23,
    "lastActivity": 1796046699897
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "area:sample-01/part-d",
   "name": "part-d",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\part-d",
    "files": 173,
    "lastActivity": 1795639336447
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "area:sample-01/part-e",
   "name": "part-e",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\part-e",
    "files": 2,
    "lastActivity": 1795639336629
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "area:sample-01/part-f",
   "name": "part-f",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\part-f",
    "files": 7,
    "lastActivity": 1795639453172
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "area:sample-01/tests",
   "name": "tests",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\tests",
    "files": 18,
    "lastActivity": 1795903286581
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "area:sample-01/tools",
   "name": "tools",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\tools",
    "files": 68,
    "lastActivity": 1796046690787
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "area:sample-01/part-j",
   "name": "part-j",
   "parent": "project:sample-01",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-01\\part-j",
    "files": 2,
    "lastActivity": 1795713113104
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975166
  },
  {
   "id": "project:sample-main",
   "kind": "project",
   "name": "Sample-main",
   "parent": "place:development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "main · TypeScript",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\Sample-main",
    "slug": "sample-main",
    "git": true,
    "branch": "main",
    "dirty": 0,
    "lastCommit": 1797285070000,
    "lastActivity": 1797285070000,
    "languages": [
     "TypeScript"
    ],
    "hasAtlas": false,
    "zone": "work",
    "machine": "workstation",
    "place": "part-x",
    "remote": null,
    "files": 311,
    "truncated": false
   },
   "updatedAt": 1797285072296
  },
  {
   "id": "area:sample-main/apps",
   "name": "apps",
   "parent": "project:sample-main",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\Sample-main\\apps",
    "files": 222,
    "lastActivity": 1797284966135
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975188
  },
  {
   "id": "area:sample-main/docs",
   "name": "docs",
   "parent": "project:sample-main",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\Sample-main\\docs",
    "files": 1,
    "lastActivity": 1797280884498
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975188
  },
  {
   "id": "area:sample-main/part-u",
   "name": "part-u",
   "parent": "project:sample-main",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\Sample-main\\part-u",
    "files": 9,
    "lastActivity": 1797282493132
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975188
  },
  {
   "id": "area:sample-main/part-v",
   "name": "part-v",
   "parent": "project:sample-main",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\Sample-main\\part-v",
    "files": 1,
    "lastActivity": 1797282434835
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975188
  },
  {
   "id": "area:sample-main/part-w",
   "name": "part-w",
   "parent": "project:sample-main",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\Sample-main\\part-w",
    "files": 3,
    "lastActivity": 1797261142389
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975188
  },
  {
   "id": "area:sample-main/packages",
   "name": "packages",
   "parent": "project:sample-main",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\Sample-main\\packages",
    "files": 2,
    "lastActivity": 1797281711057
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975188
  },
  {
   "id": "project:sample-14",
   "kind": "project",
   "name": "sample-14",
   "parent": "place:development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "main · 12 changed · HTML, Python",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-14",
    "slug": "sample-14",
    "git": true,
    "branch": "main",
    "dirty": 23,
    "lastCommit": 1746788456000,
    "lastActivity": 1797013701376,
    "languages": [
     "HTML",
     "Python"
    ],
    "hasAtlas": false,
    "zone": "work",
    "machine": "workstation",
    "place": "part-x",
    "remote": "github.com/example/sample-20",
    "files": 15,
    "truncated": false
   },
   "updatedAt": 1797284975369
  },
  {
   "id": "area:sample-14/part-h",
   "name": "part-h",
   "parent": "project:sample-14",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-14\\part-h",
    "files": 2,
    "lastActivity": 1797013701376
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975369
  },
  {
   "id": "area:sample-14/part-0",
   "name": "part-0",
   "parent": "project:sample-14",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-14\\part-0",
    "files": 1,
    "lastActivity": 1796031414134
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975369
  },
  {
   "id": "project:sample-13",
   "kind": "project",
   "name": "sample-13",
   "parent": "place:development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "main · 12 changed · Python, HTML",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-13",
    "slug": "sample-13",
    "git": true,
    "branch": "main",
    "dirty": 1,
    "lastCommit": 1797002454000,
    "lastActivity": 1797068806479,
    "languages": [
     "Python",
     "HTML",
     "HTML"
    ],
    "hasAtlas": false,
    "zone": "work",
    "machine": "workstation",
    "place": "part-x",
    "remote": "github.com/example/sample-13",
    "files": 242,
    "truncated": false
   },
   "updatedAt": 1797284975438
  },
  {
   "id": "area:sample-13/docs",
   "name": "docs",
   "parent": "project:sample-13",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-13\\docs",
    "files": 52,
    "lastActivity": 1797068806479
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975438
  },
  {
   "id": "area:sample-13/part-n",
   "name": "part-n",
   "parent": "project:sample-13",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-13\\part-n",
    "files": 52,
    "lastActivity": 1796943132501
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975438
  },
  {
   "id": "area:sample-13/part-o",
   "name": "part-o",
   "parent": "project:sample-13",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-13\\part-o",
    "files": 3,
    "lastActivity": 1797001075820
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975438
  },
  {
   "id": "area:sample-13/part-g",
   "name": "part-g",
   "parent": "project:sample-13",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-13\\part-g",
    "files": 1,
    "lastActivity": 1796046980106
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975438
  },
  {
   "id": "area:sample-13/part-i",
   "name": "part-i",
   "parent": "project:sample-13",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-13\\part-i",
    "files": 11,
    "lastActivity": 1796947243600
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975438
  },
  {
   "id": "area:sample-13/scripts",
   "name": "scripts",
   "parent": "project:sample-13",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-13\\scripts",
    "files": 50,
    "lastActivity": 1797001028306
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975438
  },
  {
   "id": "area:sample-13/part-j",
   "name": "part-j",
   "parent": "project:sample-13",
   "origin": "found",
   "attrs": {
    "path": "C:\\Users\\owner\\Development\\sample-13\\part-j",
    "files": 17,
    "lastActivity": 1797001090129
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975438
  },
  {
   "id": "project:homeserver.sample-05",
   "kind": "project",
   "name": "sample-05",
   "parent": "place:homeserver-development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "master · 12 changed · Python",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-05",
    "slug": "sample-05",
    "git": true,
    "branch": "master",
    "dirty": 19,
    "lastCommit": 1796028794000,
    "lastActivity": 1797264156640,
    "languages": [
     "Python"
    ],
    "hasAtlas": false,
    "zone": "read",
    "machine": "homeserver",
    "place": "homeserver-development",
    "remote": "github.com/example/sample-05",
    "files": 16,
    "truncated": false
   },
   "updatedAt": 1797284975989
  },
  {
   "id": "area:homeserver.sample-05/part-k",
   "name": "part-k",
   "parent": "project:homeserver.sample-05",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-05\\part-k",
    "files": 6,
    "lastActivity": 1796049579998
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975989
  },
  {
   "id": "area:homeserver.sample-05/part-i",
   "name": "part-i",
   "parent": "project:homeserver.sample-05",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-05\\part-i",
    "files": 8,
    "lastActivity": 1796075310969
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975989
  },
  {
   "id": "area:homeserver.sample-05/part-l",
   "name": "part-l",
   "parent": "project:homeserver.sample-05",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-05\\part-l",
    "files": 4,
    "lastActivity": 1797264156640
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797284975989
  },
  {
   "id": "place:development",
   "kind": "place",
   "name": "Development",
   "parent": "drive:workstation-c",
   "source": "files",
   "state": "ok",
   "summary": "12 files, 12 GB",
   "attrs": {
    "path": "C:\\Users\\owner\\Development",
    "kind": "projects",
    "zone": "work",
    "sizeGb": 0.36,
    "files": 774,
    "lastActivity": 1797284966135,
    "watched": true
   },
   "updatedAt": 1797284976165
  },
  {
   "id": "place:documents",
   "kind": "place",
   "name": "Documents",
   "parent": "drive:workstation-c",
   "source": "files",
   "state": "ok",
   "summary": "12 files, 12 GB",
   "attrs": {
    "path": "C:\\Users\\owner\\Documents",
    "kind": "files",
    "zone": "read",
    "sizeGb": 3.36,
    "files": 2419,
    "lastActivity": 1796119178714,
    "watched": true
   },
   "updatedAt": 1797284976312
  },
  {
   "id": "place:homeserver-development",
   "kind": "place",
   "name": "Homeserver Development",
   "parent": "machine:homeserver",
   "source": "files",
   "state": "ok",
   "summary": "12 files, 12 GB, checked periodically",
   "attrs": {
    "path": "S:\\home\\owner\\Development",
    "kind": "projects",
    "zone": "read",
    "sizeGb": 1.69,
    "files": 4967,
    "lastActivity": 1797277048779,
    "watched": false,
    "machine": "homeserver"
   },
   "updatedAt": 1797284981057
  },
  {
   "id": "drive:workstation-c",
   "name": "Windows (C:)",
   "parent": "machine:workstation",
   "state": "ok",
   "summary": "12 of 12 GB used",
   "attrs": {
    "mount": "C:",
    "label": "Windows",
    "fsType": "NTFS",
    "usedGb": 723.37,
    "totalGb": 1140.33,
    "network": false
   },
   "kind": "drive",
   "source": "files",
   "updatedAt": 1797285096684
  },
  {
   "id": "project:homeserver.sample-02",
   "kind": "project",
   "name": "sample-02",
   "parent": "place:homeserver-development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "docs/second-look-at-the-notes · Python, C#",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02",
    "slug": "sample-02",
    "git": true,
    "branch": "docs/second-look-at-the-notes",
    "dirty": null,
    "lastCommit": 1795549206000,
    "lastActivity": 1795558079308,
    "languages": [
     "Python",
     "C#"
    ],
    "hasAtlas": false,
    "zone": "read",
    "machine": "homeserver",
    "place": "homeserver-development",
    "remote": "github.com/example/sample-01",
    "files": 515,
    "truncated": false
   },
   "updatedAt": 1797285019754
  },
  {
   "id": "area:homeserver.sample-02/part-a",
   "name": "part-a",
   "parent": "project:homeserver.sample-02",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02\\part-a",
    "files": 7,
    "lastActivity": 1795464646645
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285019754
  },
  {
   "id": "area:homeserver.sample-02/part-b",
   "name": "part-b",
   "parent": "project:homeserver.sample-02",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02\\part-b",
    "files": 66,
    "lastActivity": 1795549032060
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285019754
  },
  {
   "id": "area:homeserver.sample-02/part-z",
   "name": "part-z",
   "parent": "project:homeserver.sample-02",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02\\part-z",
    "files": 103,
    "lastActivity": 1795472807793
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285019754
  },
  {
   "id": "area:homeserver.sample-02/part-c",
   "name": "part-c",
   "parent": "project:homeserver.sample-02",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02\\part-c",
    "files": 32,
    "lastActivity": 1795464647097
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285019754
  },
  {
   "id": "area:homeserver.sample-02/docs",
   "name": "docs",
   "parent": "project:homeserver.sample-02",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02\\docs",
    "files": 14,
    "lastActivity": 1795549031984
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285019754
  },
  {
   "id": "area:homeserver.sample-02/part-d",
   "name": "part-d",
   "parent": "project:homeserver.sample-02",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02\\part-d",
    "files": 241,
    "lastActivity": 1795464647649
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285019754
  },
  {
   "id": "area:homeserver.sample-02/part-e",
   "name": "part-e",
   "parent": "project:homeserver.sample-02",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02\\part-e",
    "files": 2,
    "lastActivity": 1795464647725
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285019754
  },
  {
   "id": "area:homeserver.sample-02/tests",
   "name": "tests",
   "parent": "project:homeserver.sample-02",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02\\tests",
    "files": 20,
    "lastActivity": 1795507858706
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285019754
  },
  {
   "id": "area:homeserver.sample-02/tools",
   "name": "tools",
   "parent": "project:homeserver.sample-02",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02\\tools",
    "files": 50,
    "lastActivity": 1795549289884
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285019754
  },
  {
   "id": "area:homeserver.sample-02/part-j",
   "name": "part-j",
   "parent": "project:homeserver.sample-02",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-02\\part-j",
    "files": 3,
    "lastActivity": 1795549044588
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285019754
  },
  {
   "id": "project:homeserver.sample-01",
   "kind": "project",
   "name": "sample-01",
   "parent": "place:homeserver-development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "docs/second-look-at-the-notes · Python, C#",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01",
    "slug": "sample-01",
    "git": true,
    "branch": "docs/second-look-at-the-notes",
    "dirty": null,
    "lastCommit": 1795636979000,
    "lastActivity": 1795711632761,
    "languages": [
     "Python",
     "C#"
    ],
    "hasAtlas": false,
    "zone": "read",
    "machine": "homeserver",
    "place": "homeserver-development",
    "remote": "github.com/example/sample-01",
    "files": 643,
    "truncated": false
   },
   "updatedAt": 1797285021070
  },
  {
   "id": "area:homeserver.sample-01/part-a",
   "name": "part-a",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\part-a",
    "files": 7,
    "lastActivity": 1795711632761
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "area:homeserver.sample-01/part-b",
   "name": "part-b",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\part-b",
    "files": 65,
    "lastActivity": 1795630988456
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "area:homeserver.sample-01/part-z",
   "name": "part-z",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\part-z",
    "files": 91,
    "lastActivity": 1795472807793
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "area:homeserver.sample-01/part-c",
   "name": "part-c",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\part-c",
    "files": 14,
    "lastActivity": 1795464647097
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "area:homeserver.sample-01/docs",
   "name": "docs",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\docs",
    "files": 17,
    "lastActivity": 1795636949612
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "area:homeserver.sample-01/part-d",
   "name": "part-d",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\part-d",
    "files": 151,
    "lastActivity": 1795464647649
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "area:homeserver.sample-01/part-e",
   "name": "part-e",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\part-e",
    "files": 2,
    "lastActivity": 1795464647725
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "area:homeserver.sample-01/part-f",
   "name": "part-f",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\part-f",
    "files": 7,
    "lastActivity": 1795629347216
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "area:homeserver.sample-01/tests",
   "name": "tests",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\tests",
    "files": 22,
    "lastActivity": 1795629516189
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "area:homeserver.sample-01/tools",
   "name": "tools",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\tools",
    "files": 34,
    "lastActivity": 1795636956372
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "area:homeserver.sample-01/part-j",
   "name": "part-j",
   "parent": "project:homeserver.sample-01",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-01\\part-j",
    "files": 2,
    "lastActivity": 1795549044588
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285021071
  },
  {
   "id": "project:homeserver.sample-04",
   "kind": "project",
   "name": "sample-04",
   "parent": "place:homeserver-development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "0a1b2c3 · Python, JavaScript",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-04",
    "slug": "sample-04",
    "git": true,
    "branch": "0a1b2c3",
    "dirty": 0,
    "lastCommit": 1794777959000,
    "lastActivity": 1795128417918,
    "languages": [
     "Python",
     "JavaScript"
    ],
    "hasAtlas": false,
    "zone": "read",
    "machine": "homeserver",
    "place": "homeserver-development",
    "remote": "github.com/example/sample-03",
    "files": 436,
    "truncated": false
   },
   "updatedAt": 1797285051447
  },
  {
   "id": "area:homeserver.sample-04/part-r",
   "name": "part-r",
   "parent": "project:homeserver.sample-04",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-04\\part-r",
    "files": 75,
    "lastActivity": 1795128417734
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285051448
  },
  {
   "id": "area:homeserver.sample-04/docs",
   "name": "docs",
   "parent": "project:homeserver.sample-04",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-04\\docs",
    "files": 26,
    "lastActivity": 1795128417818
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285051448
  },
  {
   "id": "area:homeserver.sample-04/part-t",
   "name": "part-t",
   "parent": "project:homeserver.sample-04",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-04\\part-t",
    "files": 94,
    "lastActivity": 1795128417882
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285051448
  },
  {
   "id": "area:homeserver.sample-04/tests",
   "name": "tests",
   "parent": "project:homeserver.sample-04",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-04\\tests",
    "files": 106,
    "lastActivity": 1795128417918
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285051448
  },
  {
   "id": "area:homeserver.sample-04/tools",
   "name": "tools",
   "parent": "project:homeserver.sample-04",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-04\\tools",
    "files": 8,
    "lastActivity": 1795128417918
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285051448
  },
  {
   "id": "project:homeserver.sample-03",
   "kind": "project",
   "name": "sample-03",
   "parent": "place:homeserver-development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "main · Python, JavaScript",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-03",
    "slug": "sample-03",
    "git": true,
    "branch": "main",
    "dirty": 0,
    "lastCommit": 1797277535000,
    "lastActivity": 1797277535000,
    "languages": [
     "Python",
     "JavaScript"
    ],
    "hasAtlas": false,
    "zone": "read",
    "machine": "homeserver",
    "place": "homeserver-development",
    "remote": "github.com/example/sample-03",
    "files": 304,
    "truncated": false
   },
   "updatedAt": 1797285052304
  },
  {
   "id": "area:homeserver.sample-03/part-r",
   "name": "part-r",
   "parent": "project:homeserver.sample-03",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-03\\part-r",
    "files": 123,
    "lastActivity": 1797275993817
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285052304
  },
  {
   "id": "area:homeserver.sample-03/docs",
   "name": "docs",
   "parent": "project:homeserver.sample-03",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-03\\docs",
    "files": 30,
    "lastActivity": 1797274936265
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285052304
  },
  {
   "id": "area:homeserver.sample-03/part-t",
   "name": "part-t",
   "parent": "project:homeserver.sample-03",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-03\\part-t",
    "files": 131,
    "lastActivity": 1797203630738
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285052304
  },
  {
   "id": "area:homeserver.sample-03/tests",
   "name": "tests",
   "parent": "project:homeserver.sample-03",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-03\\tests",
    "files": 129,
    "lastActivity": 1797277048779
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285052304
  },
  {
   "id": "area:homeserver.sample-03/tools",
   "name": "tools",
   "parent": "project:homeserver.sample-03",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-03\\tools",
    "files": 4,
    "lastActivity": 1797201468527
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285052304
  },
  {
   "id": "project:homeserver.sample-09",
   "kind": "project",
   "name": "sample-09",
   "parent": "place:homeserver-development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "main · Python",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-09",
    "slug": "sample-09",
    "git": true,
    "branch": "main",
    "dirty": 0,
    "lastCommit": 1795101878000,
    "lastActivity": 1795101878000,
    "languages": [
     "Python"
    ],
    "hasAtlas": false,
    "zone": "read",
    "machine": "homeserver",
    "place": "homeserver-development",
    "remote": "github.com/example/sample-09",
    "files": 11,
    "truncated": false
   },
   "updatedAt": 1797285052325
  },
  {
   "id": "area:homeserver.sample-09/src",
   "name": "src",
   "parent": "project:homeserver.sample-09",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-09\\src",
    "files": 1,
    "lastActivity": 1795099548348
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285052325
  },
  {
   "id": "area:homeserver.sample-09/tools",
   "name": "tools",
   "parent": "project:homeserver.sample-09",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-09\\tools",
    "files": 10,
    "lastActivity": 1795101553098
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285052325
  },
  {
   "id": "project:homeserver.sample-10",
   "kind": "project",
   "name": "sample-10",
   "parent": "place:homeserver-development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "dev · TypeScript, Python",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-10",
    "slug": "sample-10",
    "git": true,
    "branch": "dev",
    "dirty": 0,
    "lastCommit": 1794772449000,
    "lastActivity": 1796151538124,
    "languages": [
     "TypeScript",
     "Python"
    ],
    "hasAtlas": false,
    "zone": "read",
    "machine": "homeserver",
    "place": "homeserver-development",
    "remote": "github.com/example/sample-10",
    "files": 253,
    "truncated": false
   },
   "updatedAt": 1797285053650
  },
  {
   "id": "area:homeserver.sample-10/part-r",
   "name": "part-r",
   "parent": "project:homeserver.sample-10",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-10\\part-r",
    "files": 18,
    "lastActivity": 1796151538116
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285053650
  },
  {
   "id": "area:homeserver.sample-10/part-x",
   "name": "part-x",
   "parent": "project:homeserver.sample-10",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-10\\part-x",
    "files": 10,
    "lastActivity": 1796151538116
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285053650
  },
  {
   "id": "area:homeserver.sample-10/part-s",
   "name": "part-s",
   "parent": "project:homeserver.sample-10",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-10\\part-s",
    "files": 177,
    "lastActivity": 1796151538120
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285053650
  },
  {
   "id": "area:homeserver.sample-10/part-i",
   "name": "part-i",
   "parent": "project:homeserver.sample-10",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-10\\part-i",
    "files": 33,
    "lastActivity": 1761675298842
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285053650
  },
  {
   "id": "area:homeserver.sample-10/tests",
   "name": "tests",
   "parent": "project:homeserver.sample-10",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-10\\tests",
    "files": 29,
    "lastActivity": 1796151538124
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285053650
  },
  {
   "id": "area:homeserver.sample-10/part-m",
   "name": "part-m",
   "parent": "project:homeserver.sample-10",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-10\\part-m",
    "files": 12,
    "lastActivity": 1794697917616
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285053650
  },
  {
   "id": "project:homeserver.sample-12",
   "kind": "project",
   "name": "sample-12",
   "parent": "place:homeserver-development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "dev · Markdown",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-12",
    "slug": "sample-12",
    "git": true,
    "branch": "dev",
    "dirty": 0,
    "lastCommit": 1795126633000,
    "lastActivity": 1795126633000,
    "languages": [
     "Markdown"
    ],
    "hasAtlas": false,
    "zone": "read",
    "machine": "homeserver",
    "place": "homeserver-development",
    "remote": "github.com/example/sample-12",
    "files": 9,
    "truncated": false
   },
   "updatedAt": 1797285054243
  },
  {
   "id": "area:homeserver.sample-12/docs",
   "name": "docs",
   "parent": "project:homeserver.sample-12",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-12\\docs",
    "files": 2,
    "lastActivity": 1795126550903
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285054243
  },
  {
   "id": "project:homeserver.sample-11",
   "kind": "project",
   "name": "sample-11",
   "parent": "place:homeserver-development",
   "source": "projects",
   "origin": "found",
   "state": "ok",
   "summary": "TypeScript, Python",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-11",
    "slug": "sample-11",
    "git": false,
    "branch": null,
    "dirty": null,
    "lastCommit": null,
    "lastActivity": 1794942075976,
    "languages": [
     "TypeScript",
     "Python"
    ],
    "hasAtlas": false,
    "zone": "read",
    "machine": "homeserver",
    "place": "homeserver-development",
    "remote": null,
    "files": 1040,
    "truncated": false
   },
   "updatedAt": 1797285058401
  },
  {
   "id": "area:homeserver.sample-11/part-y",
   "name": "part-y",
   "parent": "project:homeserver.sample-11",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-11\\part-y",
    "files": 2248,
    "lastActivity": 1794941703000
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285058402
  },
  {
   "id": "area:homeserver.sample-11/part-u",
   "name": "part-u",
   "parent": "project:homeserver.sample-11",
   "origin": "found",
   "attrs": {
    "path": "S:\\home\\owner\\Development\\sample-11\\part-u",
    "files": 9,
    "lastActivity": 1794942052232
   },
   "kind": "area",
   "source": "projects",
   "updatedAt": 1797285058402
  }
 ],
 "relations": [
  {
   "status": "active",
   "from": "agent:cc-15917c4a-2f5d-6ed4-c41c-1eaf59fdeffa",
   "to": "project:sample-main",
   "kind": "works_on",
   "origin": "observed",
   "source": "agents",
   "id": "works_on:agent:cc-15917c4a-2f5d-6ed4-c41c-1eaf59fdeffa>project:sample-main:observed"
  },
  {
   "status": "active",
   "from": "agent:cc-263cfbac-2832-4c18-1b7c-916e3ff92692",
   "to": "project:homeserver.sample-03",
   "kind": "works_on",
   "origin": "observed",
   "source": "agents",
   "id": "works_on:agent:cc-263cfbac-2832-4c18-1b7c-916e3ff92692>project:homeserver.sample-03:observed"
  },
  {
   "status": "active",
   "from": "agent:cc-84f60474-b815-2f3f-bb02-e5d98613bd87",
   "to": "project:homeserver.sample-03",
   "kind": "works_on",
   "origin": "observed",
   "source": "agents",
   "id": "works_on:agent:cc-84f60474-b815-2f3f-bb02-e5d98613bd87>project:homeserver.sample-03:observed"
  },
  {
   "status": "active",
   "from": "agent:cc-53d2533e-14ef-b1f6-0fb0-5810304c7d64",
   "to": "project:homeserver.sample-03",
   "kind": "works_on",
   "origin": "observed",
   "source": "agents",
   "id": "works_on:agent:cc-53d2533e-14ef-b1f6-0fb0-5810304c7d64>project:homeserver.sample-03:observed"
  },
  {
   "status": "active",
   "from": "agent:cc-2b540ca3-105d-6353-c19f-613bd7ec9b2d",
   "to": "project:homeserver.sample-03",
   "kind": "works_on",
   "origin": "observed",
   "source": "agents",
   "id": "works_on:agent:cc-2b540ca3-105d-6353-c19f-613bd7ec9b2d>project:homeserver.sample-03:observed"
  },
  {
   "status": "active",
   "from": "agent:cc-869cb054-90ec-9c9b-4b78-c813d56faaaa",
   "to": "project:sample-07",
   "kind": "works_on",
   "origin": "observed",
   "source": "agents",
   "id": "works_on:agent:cc-869cb054-90ec-9c9b-4b78-c813d56faaaa>project:sample-07:observed"
  },
  {
   "status": "active",
   "from": "agent:cc-5a40edcd-057c-14ef-b942-7d9e7fbfb42e",
   "to": "project:sample-13",
   "kind": "works_on",
   "origin": "observed",
   "source": "agents",
   "id": "works_on:agent:cc-5a40edcd-057c-14ef-b942-7d9e7fbfb42e>project:sample-13:observed"
  },
  {
   "status": "active",
   "from": "agent:cc-3b7f31de-cbb4-4a28-8efa-9b96188c365d",
   "to": "project:sample-main",
   "kind": "works_on",
   "origin": "observed",
   "source": "agents",
   "id": "works_on:agent:cc-3b7f31de-cbb4-4a28-8efa-9b96188c365d>project:sample-main:observed"
  },
  {
   "status": "active",
   "from": "agent:cc-8dfc8b33-11a5-448e-0bb9-f8214682d6ec",
   "to": "project:sample-main",
   "kind": "works_on",
   "origin": "observed",
   "source": "agents",
   "id": "works_on:agent:cc-8dfc8b33-11a5-448e-0bb9-f8214682d6ec>project:sample-main:observed"
  },
  {
   "status": "active",
   "from": "agent:cc-34ec154d-6ac7-7f06-07e2-c9b7614b7649",
   "to": "project:sample-14",
   "kind": "works_on",
   "origin": "observed",
   "source": "agents",
   "id": "works_on:agent:cc-34ec154d-6ac7-7f06-07e2-c9b7614b7649>project:sample-14:observed"
  },
  {
   "status": "active",
   "from": "project:sample-main",
   "to": "app:image-app",
   "kind": "uses",
   "evidence": "`http://127.0.0.1:9100` in apps/web/src/panels/settings/pages/apps.tsx:160 (and 1 more)",
   "attrs": {
    "hits": 2,
    "files": [
     "apps/web/src/panels/settings/pages/apps.tsx",
     "apps/web/src/shell/fixture-data.ts"
    ],
    "kinds": {
     "uses": 2
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "uses:project:sample-main>app:image-app:found"
  },
  {
   "status": "active",
   "from": "project:sample-13",
   "to": "project:sample-01",
   "kind": "references",
   "evidence": "`../sample-01` in CLAUDE.md:20 (and 3 more)",
   "attrs": {
    "hits": 4,
    "files": [
     "CLAUDE.md",
     "docs/project-brief.md"
    ],
    "kinds": {
     "references": 4
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "references:project:sample-13>project:sample-01:found"
  },
  {
   "status": "active",
   "from": "project:sample-13",
   "to": "project:sample-14",
   "kind": "references",
   "evidence": "`../sample-14` in CLAUDE.md:23 (and 4 more)",
   "attrs": {
    "hits": 5,
    "files": [
     "CLAUDE.md",
     "docs/project-brief.md",
     "README.md"
    ],
    "kinds": {
     "references": 5
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "references:project:sample-13>project:sample-14:found"
  },
  {
   "status": "active",
   "from": "project:sample-13",
   "to": "project:homeserver.sample-09",
   "kind": "references",
   "evidence": "`github.com/example/sample-09` in CLAUDE.md:21 (and 1 more)",
   "attrs": {
    "hits": 2,
    "files": [
     "CLAUDE.md",
     "docs/project-brief.md"
    ],
    "kinds": {
     "references": 2
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "references:project:sample-13>project:homeserver.sample-09:found"
  },
  {
   "status": "active",
   "from": "project:sample-13",
   "to": "project:homeserver.sample-10",
   "kind": "references",
   "evidence": "`github.com/example/sample-10` in CLAUDE.md:22 (and 2 more)",
   "attrs": {
    "hits": 3,
    "files": [
     "CLAUDE.md",
     "docs/project-brief.md",
     "README.md"
    ],
    "kinds": {
     "references": 3
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "references:project:sample-13>project:homeserver.sample-10:found"
  },
  {
   "status": "active",
   "from": "project:sample-13",
   "to": "project:homeserver.sample-12",
   "kind": "references",
   "evidence": "`github.com/example/sample-12` in CLAUDE.md:19 (and 1 more)",
   "attrs": {
    "hits": 2,
    "files": [
     "CLAUDE.md",
     "docs/project-brief.md"
    ],
    "kinds": {
     "references": 2
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "references:project:sample-13>project:homeserver.sample-12:found"
  },
  {
   "status": "active",
   "from": "project:homeserver.sample-11",
   "to": "project:homeserver.sample-10",
   "kind": "depends",
   "evidence": "`git+https://github.com/example/sample-10.git` in code/v3.1.0/package.json:11 (and 2 more)",
   "attrs": {
    "hits": 13,
    "files": [
     "part-y/v3.0.2/Install.sh",
     "part-y/v3.1.0/Install.sh",
     "part-y/v3.1.0/package.json",
     "part-y/v3.2.1-beta.7/Install.sh",
     "part-u/scenarios.py"
    ],
    "kinds": {
     "references": 10,
     "depends": 3
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "depends:project:homeserver.sample-11>project:homeserver.sample-10:found"
  },
  {
   "status": "active",
   "from": "project:homeserver.sample-12",
   "to": "project:homeserver.sample-01",
   "kind": "references",
   "evidence": "`../sample-01` in AGENTS.md:23 (and 2 more)",
   "attrs": {
    "hits": 3,
    "files": [
     "AGENTS.md",
     "README.md"
    ],
    "kinds": {
     "references": 3
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "references:project:homeserver.sample-12>project:homeserver.sample-01:found"
  },
  {
   "status": "active",
   "from": "project:homeserver.sample-12",
   "to": "project:homeserver.sample-09",
   "kind": "references",
   "evidence": "`../sample-09` in AGENTS.md:27 (and 2 more)",
   "attrs": {
    "hits": 3,
    "files": [
     "AGENTS.md",
     "README.md"
    ],
    "kinds": {
     "references": 3
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "references:project:homeserver.sample-12>project:homeserver.sample-09:found"
  },
  {
   "status": "active",
   "from": "project:homeserver.sample-12",
   "to": "project:homeserver.sample-10",
   "kind": "references",
   "evidence": "`../sample-10` in AGENTS.md:15 (and 6 more)",
   "attrs": {
    "hits": 7,
    "files": [
     "AGENTS.md",
     "README.md"
    ],
    "kinds": {
     "references": 7
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "references:project:homeserver.sample-12>project:homeserver.sample-10:found"
  },
  {
   "status": "active",
   "from": "project:sample-01",
   "to": "project:homeserver.sample-02",
   "kind": "clone",
   "evidence": "same repository github.com/example/sample-01",
   "attrs": {
    "hits": 1,
    "files": [],
    "kinds": {
     "clone": 1
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "clone:project:sample-01>project:homeserver.sample-02:found"
  },
  {
   "status": "active",
   "from": "project:sample-01",
   "to": "project:homeserver.sample-01",
   "kind": "clone",
   "evidence": "same repository github.com/example/sample-01",
   "attrs": {
    "hits": 1,
    "files": [],
    "kinds": {
     "clone": 1
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "clone:project:sample-01>project:homeserver.sample-01:found"
  },
  {
   "status": "active",
   "from": "project:homeserver.sample-02",
   "to": "project:homeserver.sample-01",
   "kind": "clone",
   "evidence": "same repository github.com/example/sample-01",
   "attrs": {
    "hits": 1,
    "files": [],
    "kinds": {
     "clone": 1
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "clone:project:homeserver.sample-02>project:homeserver.sample-01:found"
  },
  {
   "status": "active",
   "from": "project:homeserver.sample-03",
   "to": "project:homeserver.sample-04",
   "kind": "clone",
   "evidence": "same repository github.com/example/sample-03",
   "attrs": {
    "hits": 1,
    "files": [],
    "kinds": {
     "clone": 1
    }
   },
   "source": "projects",
   "origin": "found",
   "id": "clone:project:homeserver.sample-03>project:homeserver.sample-04:found"
  }
 ]
};
