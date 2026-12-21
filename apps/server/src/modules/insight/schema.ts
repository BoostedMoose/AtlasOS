// Insight's tables. Raw observations, the pair counts computed from them, what the local model analysed and
// what it suggested. All of it is an index: deleting it loses history, never content.
export const MIGRATIONS = [
  `CREATE TABLE insight_touch (session TEXT NOT NULL, project TEXT NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (session, project));
   CREATE TABLE insight_edit (project TEXT NOT NULL, minute INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (project, minute));
   CREATE TABLE insight_link (kind TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, key TEXT NOT NULL, ts INTEGER NOT NULL, strong INTEGER NOT NULL, note TEXT, PRIMARY KEY (kind, a, b, key));
   CREATE TABLE insight_pair (kind TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, count INTEGER NOT NULL, strong INTEGER NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL, active INTEGER NOT NULL, evidence TEXT, PRIMARY KEY (kind, a, b));
   CREATE TABLE insight_session (session TEXT PRIMARY KEY, seen INTEGER NOT NULL, loaded INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE insight_analysis (project TEXT PRIMARY KEY, fingerprint TEXT, at INTEGER, checked INTEGER, attempt INTEGER, seconds REAL, summary TEXT, error TEXT, result TEXT);
   CREATE TABLE insight_suggestion (id TEXT PRIMARY KEY, batch TEXT NOT NULL, project TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL,
     rel_from TEXT, rel_to TEXT, rel_kind TEXT, created INTEGER NOT NULL, decided INTEGER);
   CREATE INDEX insight_suggestion_batch ON insight_suggestion (batch);
   CREATE TABLE insight_batch (id TEXT PRIMARY KEY, project TEXT NOT NULL, attention TEXT, created INTEGER NOT NULL, state TEXT NOT NULL);`,
  // when a pair was last announced as relation.found, so a relation that blinks out and back is not announced twice
  'ALTER TABLE insight_pair ADD COLUMN announced INTEGER',
];
