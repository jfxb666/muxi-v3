import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import fs from "node:fs";
import { app } from "electron";
import { runMigrations } from "./migrations";

let db: DatabaseSync | null = null;

export function getDatabase(): DatabaseSync {
  if (db) return db;
  const userDataPath = app.getPath("userData");
  const dbDir = path.join(userDataPath, "data");
  fs.mkdirSync(dbDir, { recursive: true });
  const dbPath = path.join(dbDir, "muxi.db");
  db = new DatabaseSync(dbPath);
  runMigrations(db);
  return db;
}

export function closeDatabase(): void {
  if (db) {
    db.close();
    db = null;
  }
}

export function getDatabasePath(): string {
  const userDataPath = app.getPath("userData");
  return path.join(userDataPath, "data", "muxi.db");
}

