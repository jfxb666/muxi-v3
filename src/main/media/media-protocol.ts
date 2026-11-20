import { protocol } from "electron";
import fs from "node:fs";
import path from "node:path";
import { getDatabase } from "../database/connection";

const PROTOCOL_SCHEME = "muxi-media";
const MEDIA_EXTENSIONS = new Set([".mp4", ".mkv", ".avi", ".mov", ".webm", ".m4v", ".ts"]);
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

function resolveAssetPath(token: string): string | null {
  try {
    const db = getDatabase();
    const row = db.prepare("SELECT source_path FROM assets WHERE id = ?").get(token) as
      | { source_path: string }
      | undefined;
    return row?.source_path ?? null;
  } catch {
    return null;
  }
}

function resolveEvidenceFrame(evidenceId: string): string | null {
  try {
    const db = getDatabase();
    const row = db.prepare("SELECT frame_path FROM evidence WHERE id = ?").get(evidenceId) as
      | { frame_path: string | null }
      | undefined;
    return row?.frame_path ?? null;
  } catch {
    return null;
  }
}

function resolveAssetThumbnail(assetId: string): string | null {
  try {
    const db = getDatabase();
    const row = db.prepare("SELECT thumbnail_path FROM assets WHERE id = ?").get(assetId) as
      | { thumbnail_path: string | null }
      | undefined;
    return row?.thumbnail_path ?? null;
  } catch {
    return null;
  }
}

function resolveRenderOutput(jobId: string): string | null {
  try {
    const db = getDatabase();
    const row = db.prepare("SELECT output_path FROM render_jobs WHERE id = ?").get(jobId) as
      | { output_path: string }
      | undefined;
    return row?.output_path ?? null;
  } catch {
    return null;
  }
}

function contentTypeFor(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".webm":
      return "video/webm";
    case ".mkv":
      return "video/x-matroska";
    case ".mov":
      return "video/quicktime";
    case ".ts":
      return "video/mp2t";
    default:
      return "video/mp4";
  }
}

export function registerMediaProtocol(): void {
  protocol.handle(PROTOCOL_SCHEME, (request) => {
    const url = new URL(request.url);
    const isEvidence = url.hostname === "evidence";
    const isThumbnail = url.hostname === "thumbnail";
    const isRender = url.hostname === "render";
    const token = isEvidence || isThumbnail || isRender
      ? url.pathname.replace(/^\/+/, "")
      : url.hostname || url.pathname.replace(/^\/+/, "");
    if (!token) {
      return new Response("missing media id", { status: 400 });
    }

    const filePath = isEvidence
      ? resolveEvidenceFrame(token)
      : isThumbnail
      ? resolveAssetThumbnail(token)
      : isRender
      ? resolveRenderOutput(token)
      : resolveAssetPath(token);
    const extension = filePath ? path.extname(filePath).toLowerCase() : "";
    if (!filePath || (!MEDIA_EXTENSIONS.has(extension) && !IMAGE_EXTENSIONS.has(extension))) {
      return new Response(
        isEvidence ? "evidence frame not found"
          : isThumbnail ? "thumbnail not found"
          : isRender ? "render output not found"
          : "asset not found",
        { status: 404 },
      );
    }
    if (!fs.existsSync(filePath)) {
      return new Response("file missing", { status: 404 });
    }

    const stat = fs.statSync(filePath);
    const rangeHeader = request.headers.get("range");
    if (rangeHeader) {
      const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
        if (start >= stat.size || start > end) {
          return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${stat.size}` } });
        }
        const stream = fs.createReadStream(filePath, { start, end });
        return new Response(streamToWeb(stream), {
          status: 206,
          headers: {
            "Content-Type": contentTypeFor(filePath),
            "Content-Length": String(end - start + 1),
            "Content-Range": `bytes ${start}-${end}/${stat.size}`,
            "Accept-Ranges": "bytes",
          },
        });
      }
    }

    const stream = fs.createReadStream(filePath);
    return new Response(streamToWeb(stream), {
      status: 200,
      headers: {
        "Content-Type": contentTypeFor(filePath),
        "Content-Length": String(stat.size),
        "Accept-Ranges": "bytes",
      },
    });
  });
}

function streamToWeb(nodeStream: fs.ReadStream): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      nodeStream.on("data", (chunk) => {
        controller.enqueue(new Uint8Array(chunk as Buffer));
      });
      nodeStream.on("end", () => controller.close());
      nodeStream.on("error", (err) => controller.error(err));
    },
    cancel() {
      nodeStream.destroy();
    },
  });
}
