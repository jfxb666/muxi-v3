import { randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";
import { getAssetById } from "./asset-service";
import { listEvidenceForAsset, type EvidenceRow } from "./evidence-service";
import { transcribeLocalAudio, type WhisperSegment } from "../media/whisper";

export interface TranscriptionResult {
  created: number;
  cached: boolean;
  language: string;
  model: string;
  elapsedMs: number;
  segments: Array<{ id: string; startMs: number; endMs: number; text: string }>;
  warning?: string;
}

const runningAssets = new Set<string>();

function toResult(
  rows: EvidenceRow[],
  options: { cached: boolean; language: string; model: string; elapsedMs: number; warning?: string }
): TranscriptionResult {
  return {
    created: rows.length,
    cached: options.cached,
    language: options.language,
    model: options.model,
    elapsedMs: options.elapsedMs,
    segments: rows.map((row) => ({
      id: row.id,
      startMs: row.start_ms,
      endMs: row.end_ms,
      text: row.text,
    })),
    warning: options.warning,
  };
}

export async function ensureTranscriptEvidence(
  assetId: string,
  options: { force?: boolean; signal?: AbortSignal } = {}
): Promise<TranscriptionResult> {
  const asset = getAssetById(assetId);
  if (!asset) throw new Error(`素材不存在: ${assetId}`);
  if (asset.availability_status !== "available") {
    throw new Error(`素材不可用: ${asset.availability_status}`);
  }
  if (!asset.has_audio) {
    return toResult([], {
      cached: false,
      language: "unknown",
      model: "none",
      elapsedMs: 0,
      warning: "素材没有音轨，无法进行语音识别",
    });
  }

  const existing = listEvidenceForAsset(assetId, "transcript");
  if (existing.length > 0 && !options.force) {
    return toResult(existing, {
      cached: true,
      language: "zh",
      model: "cached",
      elapsedMs: 0,
    });
  }

  if (runningAssets.has(assetId)) {
    throw new Error("该素材正在本地转写，请等待当前任务完成");
  }
  runningAssets.add(assetId);

  try {
    const transcription = await transcribeLocalAudio(asset.source_path, {
      durationMs: asset.duration_ms,
      signal: options.signal,
    });
    const segments: WhisperSegment[] = transcription.segments;
    if (segments.length === 0) {
      return toResult(existing, {
        cached: false,
        language: transcription.language,
        model: transcription.model,
        elapsedMs: transcription.elapsedMs,
        warning: "没有识别到可用的对白片段",
      });
    }

    const db = getDatabase();
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM evidence WHERE asset_id = ? AND kind = 'transcript'").run(assetId);
      const insert = db.prepare(
        `INSERT INTO evidence (
           id, project_id, asset_id, kind, start_ms, end_ms, text, frame_path,
           confidence, source, payload_safe
         ) VALUES (?, ?, ?, 'transcript', ?, ?, ?, NULL, 'medium', 'whisper.cpp', ?)`
      );
      for (const [index, segment] of segments.entries()) {
        insert.run(
          randomUUID(),
          asset.project_id,
          assetId,
          segment.startMs,
          segment.endMs,
          segment.text,
          JSON.stringify({
            model: transcription.model,
            language: transcription.language,
            segmentIndex: index,
            elapsedMs: transcription.elapsedMs,
          })
        );
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    const inserted = listEvidenceForAsset(assetId, "transcript");
    return toResult(inserted, {
      cached: false,
      language: transcription.language,
      model: transcription.model,
      elapsedMs: transcription.elapsedMs,
    });
  } finally {
    runningAssets.delete(assetId);
  }
}
