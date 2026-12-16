import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  openDb,
  runMigrations,
  SqliteClaimStore,
  SqliteDecisionStore,
  SqlitePatchStore,
  SqliteSessionStore,
  SqliteSourceStore,
  SqliteWorkflowRunStore,
} from "@alexandria/adapter-sqlite";

const STATE_DIR = ".alexandria";

export interface Stores {
  db: ReturnType<typeof openDb>;
  dbPath: string;
  sources: SqliteSourceStore;
  patches: SqlitePatchStore;
  sessions: SqliteSessionStore;
  decisions: SqliteDecisionStore;
  workflowRuns: SqliteWorkflowRunStore;
  claims: SqliteClaimStore;
}

export function openStores(vaultPath: string): Stores {
  const dbPath = join(vaultPath, STATE_DIR, "db.sqlite");
  mkdirSync(join(vaultPath, STATE_DIR), { recursive: true });
  const db = openDb(dbPath);
  runMigrations(db);
  return {
    db,
    dbPath,
    sources: new SqliteSourceStore(db),
    patches: new SqlitePatchStore(db),
    sessions: new SqliteSessionStore(db),
    decisions: new SqliteDecisionStore(db),
    workflowRuns: new SqliteWorkflowRunStore(db),
    claims: new SqliteClaimStore(db),
  };
}
