import fs from "node:fs/promises";
import { buildArtifactRelativePath, ensureArtifactDirectories, resolveArtifactPath, sanitizeFileName } from "@/src/utils/fs";

export async function writeResponseArtifact(
  runId: string,
  name: string,
  content: string,
  extension: "txt" | "json" = "txt"
): Promise<string> {
  await ensureArtifactDirectories();
  const fileName = `${runId}-${sanitizeFileName(name)}.${extension}`;
  const relativePath = buildArtifactRelativePath("responses", fileName);
  const absolutePath = resolveArtifactPath(relativePath);
  await fs.writeFile(absolutePath, content, "utf8");
  return relativePath;
}

export async function writePlannerResponseArtifact(
  runId: string,
  content: string
): Promise<string> {
  return writeResponseArtifact(runId, "planner-response", content, "json");
}

export async function writeExecutorResponseArtifact(
  runId: string,
  itemId: string,
  content: string
): Promise<string> {
  return writeResponseArtifact(runId, `executor-${itemId}`, content, "json");
}