import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";

export interface TaskEventInput {
  taskId: string;
  eventType: string;
  stage?: string;
  progress?: number;
  message?: string;
  payloadSafe?: Record<string, unknown>;
}

export function appendTaskEvent(input: TaskEventInput): void {
  const db = getDatabase();
  const row = db.prepare("SELECT COALESCE(MAX(sequence), 0) as max_seq FROM task_events WHERE task_id = ?").get(input.taskId) as { max_seq: number };
  db.prepare(
    "INSERT INTO task_events (task_id, sequence, event_type, stage, progress, message, payload_safe) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(
    input.taskId,
    row.max_seq + 1,
    input.eventType,
    input.stage ?? null,
    input.progress ?? null,
    input.message ?? null,
    input.payloadSafe ? JSON.stringify(input.payloadSafe) : null
  );
}

export function getTaskEvents(taskId: string) {
  const db = getDatabase();
  return db
    .prepare("SELECT * FROM task_events WHERE task_id = ? ORDER BY sequence ASC")
    .all(taskId) as Array<{
    id: number;
    task_id: string;
    sequence: number;
    event_type: string;
    stage: string | null;
    progress: number | null;
    message: string | null;
    payload_safe: string | null;
    created_at: string;
  }>;
}

export function newTaskId(): string {
  return randomUUID();
}

