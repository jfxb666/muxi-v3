import { protocol } from "electron";
import fs from "node:fs";
import path from "node:path";
import { getDatabase } from "../database/connection";

const PROTOCOL_SCHEME = "muxi-media";
const MEDIA_EXTENSIONS = new Set([".mp4", ".mkv", ".avi", ".mov", ".webm", ".m4v", ".ts"]);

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

export function registerMediaProtocol(): void {
  protocol.handle(PROTOCOL_SCHEME, (request) => {
    const url = new URL(request.url);
    const assetId = url.hostname || url.pathname.replace(/^\/+/, "");
    if (!assetId) {
      return new Response("missing asset id", { status: 400 });
    }

    const filePath = resolveAssetPath(assetId);
    if (!filePath || !MEDIA_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
      return new Response("asset not found", { status: 404 });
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
            "Content-Type": "video/mp4",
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
        "Content-Type": "video/mp4",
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
