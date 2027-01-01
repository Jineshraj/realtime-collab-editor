import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function transaction(db, work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

const migrations = [
  `CREATE TABLE rooms (
    id TEXT PRIMARY KEY, tokenHash TEXT, resumeHash TEXT,
    problemId TEXT NOT NULL, version INTEGER NOT NULL, language TEXT NOT NULL,
    roundType TEXT NOT NULL, endsAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active', state BLOB NOT NULL, revision INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX deadlines ON rooms(status, endsAt);
  CREATE TABLE submissions (
    id TEXT PRIMARY KEY, roomId TEXT NOT NULL UNIQUE REFERENCES rooms ON DELETE CASCADE,
    frozenCode TEXT NOT NULL, language TEXT NOT NULL, problemId TEXT NOT NULL, version INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    attemptId TEXT, nextRetry INTEGER NOT NULL DEFAULT 0, result TEXT
  ) STRICT;
  CREATE INDEX queue ON submissions(status, nextRetry);
  CREATE TABLE usage (scope TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
  CREATE INDEX counters ON usage(scope, at);
  CREATE TABLE debriefs (
    submissionId TEXT PRIMARY KEY REFERENCES submissions ON DELETE CASCADE,
    source TEXT NOT NULL, status TEXT NOT NULL, sections TEXT NOT NULL
  ) STRICT;`,
  `ALTER TABLE rooms ADD COLUMN sampleRevision INTEGER;
  ALTER TABLE rooms ADD COLUMN failedSamples TEXT;
  ALTER TABLE debriefs ADD COLUMN generated TEXT;
  ALTER TABLE debriefs ADD COLUMN agentNotes TEXT;
  ALTER TABLE debriefs ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE debriefs ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE ai_requests (
    id TEXT PRIMARY KEY, roomId TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
    submissionId TEXT REFERENCES submissions ON DELETE CASCADE, action TEXT NOT NULL,
    status TEXT NOT NULL, byok INTEGER NOT NULL, createdAt INTEGER NOT NULL,
    inputTokens INTEGER, outputTokens INTEGER, truncated INTEGER NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX one_generation ON ai_requests(submissionId) WHERE status='running';
  CREATE INDEX room_requests ON ai_requests(roomId, submissionId);
  CREATE TABLE ai_keys (
    roomId TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE, keyHash TEXT NOT NULL,
    requestId TEXT NOT NULL REFERENCES ai_requests ON DELETE CASCADE,
    PRIMARY KEY(roomId, keyHash)
  ) STRICT;`,
  `ALTER TABLE rooms ADD COLUMN syncTokenHash TEXT;
  ALTER TABLE rooms ADD COLUMN agentDraft TEXT NOT NULL DEFAULT '';
  ALTER TABLE rooms ADD COLUMN sampleReport TEXT;
  UPDATE rooms SET agentDraft=coalesce((
    SELECT d.agentNotes FROM submissions s JOIN debriefs d ON d.submissionId=s.id WHERE s.roomId=rooms.id
  ),'');
  CREATE TABLE workspace_revisions (
    roomId TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE, revision INTEGER NOT NULL,
    hash TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY(roomId,revision)
  ) STRICT;
  CREATE TABLE sync_leases (
    roomId TEXT PRIMARY KEY REFERENCES rooms ON DELETE CASCADE, leaseHash TEXT NOT NULL,
    clientKind TEXT NOT NULL, expiresAt INTEGER NOT NULL
  ) STRICT;`,
  `ALTER TABLE submissions ADD COLUMN queuedAt INTEGER;
   UPDATE submissions SET queuedAt=unixepoch()*1000 WHERE status IN ('pending','running');`,
];

export function openDatabase(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
  const version = db.prepare("PRAGMA user_version").get().user_version;
  if (version > migrations.length) throw Error("Unknown database version");
  for (let i = version; i < migrations.length; i++) {
    transaction(db, () => db.exec(migrations[i] + " PRAGMA user_version=" + (i + 1)));
  }
  return db;
}

export function reserve(db, counters, now) {
  return transaction(db, () => reserveInTransaction(db, counters, now));
}

// AI dispatch must commit its request record and all counters together.
export function reserveInTransaction(db, counters, now) {
  const count = db.prepare("SELECT count(*) AS n FROM usage WHERE scope=? AND at>?");
  if (counters.some(([key, max, window]) => count.get(key, now - window).n >= max)) return false;
  for (const [key] of counters) db.prepare("INSERT INTO usage VALUES (?,?)").run(key, now);
  return true;
}
