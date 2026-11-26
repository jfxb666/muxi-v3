import { createHash, randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";

export type AgentConversationScope = "production_portfolio" | "production_project" | "developer";
export type AgentConversationMessage = { role: "user" | "assistant"; content: string; createdAt: string };

const MAX_MESSAGES = 200;
const MAX_CONTENT_CHARS = 12_000;

function contextHash(contextId: string): string {
  if (typeof contextId !== "string" || !contextId.trim() || contextId.length > 4096) {
    throw new Error("Agent 对话上下文无效");
  }
  return createHash("sha256").update(contextId).digest("hex");
}

function getConversationId(scope: AgentConversationScope, contextId: string): string | null {
  const row = getDatabase().prepare(
    "SELECT id FROM agent_conversations WHERE scope=? AND context_hash=?"
  ).get(scope, contextHash(contextId)) as { id: string } | undefined;
  return row?.id ?? null;
}

export function getAgentConversation(scope: AgentConversationScope, contextId: string): AgentConversationMessage[] {
  const conversationId = getConversationId(scope, contextId);
  if (!conversationId) return [];
  const rows = getDatabase().prepare(
    "SELECT role, content, created_at AS createdAt FROM agent_conversation_messages WHERE conversation_id=? ORDER BY sequence DESC LIMIT ?"
  ).all(conversationId, MAX_MESSAGES) as AgentConversationMessage[];
  return rows.reverse();
}

export function appendAgentConversationTurn(
  scope: AgentConversationScope,
  contextId: string,
  userMessage: string,
  assistantMessage: string,
): void {
  const user = userMessage.trim();
  const assistant = assistantMessage.trim();
  if (!user || !assistant) return;
  const db = getDatabase();
  const now = new Date().toISOString();
  const hash = contextHash(contextId);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "INSERT INTO agent_conversations (id, scope, context_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(scope, context_hash) DO UPDATE SET updated_at=excluded.updated_at"
    ).run(randomUUID(), scope, hash, now, now);
    const row = db.prepare(
      "SELECT id FROM agent_conversations WHERE scope=? AND context_hash=?"
    ).get(scope, hash) as { id: string };
    const sequenceRow = db.prepare(
      "SELECT COALESCE(MAX(sequence), 0) AS sequence FROM agent_conversation_messages WHERE conversation_id=?"
    ).get(row.id) as { sequence: number };
    db.prepare(
      "INSERT INTO agent_conversation_messages (id, conversation_id, sequence, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(randomUUID(), row.id, sequenceRow.sequence + 1, "user", user.slice(0, MAX_CONTENT_CHARS), now);
    db.prepare(
      "INSERT INTO agent_conversation_messages (id, conversation_id, sequence, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(randomUUID(), row.id, sequenceRow.sequence + 2, "assistant", assistant.slice(0, MAX_CONTENT_CHARS), now);
    db.prepare(
      "DELETE FROM agent_conversation_messages WHERE conversation_id=? AND sequence <= (SELECT MAX(sequence) - ? FROM agent_conversation_messages WHERE conversation_id=?)"
    ).run(row.id, MAX_MESSAGES, row.id);
    db.prepare("UPDATE agent_conversations SET updated_at=? WHERE id=?").run(now, row.id);
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* preserve original error */ }
    throw error;
  }
}

export function clearAgentConversation(scope: AgentConversationScope, contextId: string): boolean {
  const id = getConversationId(scope, contextId);
  if (!id) return false;
  return getDatabase().prepare("DELETE FROM agent_conversations WHERE id=?").run(id).changes > 0;
}
