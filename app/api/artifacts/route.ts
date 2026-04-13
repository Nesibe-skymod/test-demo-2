import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { NextRequest, NextResponse } from "next/server";
import { ensurePathInsideArtifacts, resolveArtifactPath } from "@/src/utils/fs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveContentType(absolutePath: string): string {
  const extension = path.extname(absolutePath).toLowerCase();
  if (extension === ".png") return "image/png";
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".webp") return "image/webp";
  if (extension === ".webm") return "video/webm";
  if (extension === ".mp4") return "video/mp4";
  if (extension === ".log" || extension === ".txt") return "text/plain; charset=utf-8";
  if (extension === ".json") return "application/json; charset=utf-8";
  if (extension === ".zip") return "application/zip";
  return "application/octet-stream";
}

export async function GET(request: NextRequest) {
  const relativePath = request.nextUrl.searchParams.get("path");
  if (!relativePath) {
    return NextResponse.json({ error: "path parametresi zorunlu." }, { status: 400 });
  }

  const absolutePath = resolveArtifactPath(relativePath);
  if (!ensurePathInsideArtifacts(absolutePath)) {
    return NextResponse.json({ error: "Geçersiz artifact yolu." }, { status: 400 });
  }

  try {
    const contentType = resolveContentType(absolutePath);

    if (contentType.startsWith("video/")) {
      const stats = await fs.stat(absolutePath);
      const fileSize = stats.size;
      const rangeHeader = request.headers.get("range");

      if (rangeHeader) {
        const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
        if (!match) {
          return new NextResponse("Geçersiz range header.", { status: 416 });
        }

        const startRaw = match[1];
        const endRaw = match[2];
        let start = startRaw ? Number.parseInt(startRaw, 10) : 0;
        let end = endRaw ? Number.parseInt(endRaw, 10) : fileSize - 1;

        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= fileSize) {
          return new NextResponse("Geçersiz range aralığı.", { status: 416 });
        }
        end = Math.min(end, fileSize - 1);
        const chunkSize = end - start + 1;

        const nodeStream = createReadStream(absolutePath, { start, end });
        const webStream = Readable.toWeb(nodeStream) as ReadableStream;

        return new NextResponse(webStream, {
          status: 206,
          headers: {
            "Content-Type": contentType,
            "Content-Length": String(chunkSize),
            "Content-Range": `bytes ${start}-${end}/${fileSize}`,
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-store"
          }
        });
      }

      const nodeStream = createReadStream(absolutePath);
      const webStream = Readable.toWeb(nodeStream) as ReadableStream;
      return new NextResponse(webStream, {
        headers: {
          "Content-Type": contentType,
          "Content-Length": String(fileSize),
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store"
        }
      });
    }

    const fileBuffer = await fs.readFile(absolutePath);
    return new NextResponse(fileBuffer, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store"
      }
    });
  } catch {
    return NextResponse.json({ error: "Artifact bulunamadı." }, { status: 404 });
  }
}
