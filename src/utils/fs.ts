import fs from "node:fs/promises";
import path from "node:path";

const ARTIFACTS_ROOT = path.join(process.cwd(), "artifacts");
const SCREENSHOTS_DIR = path.join(ARTIFACTS_ROOT, "screenshots");
const LOGS_DIR = path.join(ARTIFACTS_ROOT, "logs");
const TRACES_DIR = path.join(ARTIFACTS_ROOT, "traces");
const VIDEOS_DIR = path.join(ARTIFACTS_ROOT, "videos");
const RESPONSES_DIR = path.join(ARTIFACTS_ROOT, "responses");

export type ArtifactKind = "screenshots" | "logs" | "traces" | "videos" | "responses";

export function getArtifactsRoot(): string {
  return ARTIFACTS_ROOT;
}

export function getArtifactDir(kind: ArtifactKind): string {
  if (kind === "screenshots") return SCREENSHOTS_DIR;
  if (kind === "logs") return LOGS_DIR;
  if (kind === "videos") return VIDEOS_DIR;
  if (kind === "responses") return RESPONSES_DIR;
  return TRACES_DIR;
}

export async function ensureArtifactDirectories(): Promise<void> {
  await Promise.all([
    fs.mkdir(SCREENSHOTS_DIR, { recursive: true }),
    fs.mkdir(LOGS_DIR, { recursive: true }),
    fs.mkdir(TRACES_DIR, { recursive: true }),
    fs.mkdir(VIDEOS_DIR, { recursive: true }),
    fs.mkdir(RESPONSES_DIR, { recursive: true })
  ]);
}

export function buildArtifactRelativePath(kind: ArtifactKind, fileName: string): string {
  return `${kind}/${fileName}`.replace(/\\/g, "/");
}

export function resolveArtifactPath(relativePath: string): string {
  return path.join(ARTIFACTS_ROOT, relativePath);
}

export function resolveVideoDirectory(configuredPath: string): string {
  const normalized = configuredPath.trim();
  const absolutePath = path.isAbsolute(normalized)
    ? path.resolve(normalized)
    : path.resolve(process.cwd(), normalized);

  if (!ensurePathInsideArtifacts(absolutePath)) {
    throw new Error(
      "PLAYWRIGHT_VIDEO_DIR artifacts klasörü altında olmalı (örnek: artifacts/videos)."
    );
  }

  return absolutePath;
}

export function sanitizeFileName(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "artifact"
  );
}

export async function appendLine(filePath: string, line: string): Promise<void> {
  await fs.appendFile(filePath, `${line}\n`, "utf8");
}

export function ensurePathInsideArtifacts(targetPath: string): boolean {
  const normalizedRoot = path.resolve(ARTIFACTS_ROOT);
  const normalizedTarget = path.resolve(targetPath);
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}${path.sep}`);
}