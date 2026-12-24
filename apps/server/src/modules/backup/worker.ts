// Copies the database while the server goes on working with it: a thread of its own, reading only. VACUUM INTO writes one
// whole, tidy file from one moment in time and fails on a damaged database, so a bad copy never replaces a good one.
import { DatabaseSync } from 'node:sqlite';
import { workerData } from 'node:worker_threads';

const { from, to } = workerData as { from: string; to: string };
const db = new DatabaseSync(from, { readOnly: true });
db.exec('PRAGMA busy_timeout = 10000');
db.prepare('VACUUM INTO ?').run(to);
db.close();
