import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { AgentLogEntry, AgentLogLevel, AgentRunRecord, AgentRunStatus } from "@/src/types/agent";
import {
  appendLine,
  buildArtifactRelativePath,
  ensureArtifactDirectories,
  resolveArtifactPath
} from "@/src/utils/fs";

type InternalRunRecord = AgentRunRecord & {
  _logFileAbsolutePath: string | null;
};

class RunStore {
  private readonly runs = new Map<string, InternalRunRecord>();

  async create(command: string): Promise<AgentRunRecord> {
    await ensureArtifactDirectories();
    const id = randomUUID();
    const now = new Date().toISOString();
    const logFilePath = buildArtifactRelativePath("logs", `${id}.log`);
    const absoluteLogPath = resolveArtifactPath(logFilePath);
    await fs.writeFile(absoluteLogPath, "", "utf8");

    const record: InternalRunRecord = {
      id,
      command,
      status: "running",
      logs: [],
      latestScreenshotPath: null,
      errorMessage: null,
      warningMessage: null,
      fallbackUsed: false,
      successVerified: false,
      modelParseErrorCount: 0,
      lastFallbackReason: null,
      videoRecordingEnabled: false,
      videoReady: false,
      gotoTimeoutOccurred: false,
      loginPageLoaded: false,
      videoProduced: false,
      videoFileSizeBytes: null,
      videoSourcePath: null,
      artifacts: {
        logFilePath,
        traceFilePath: null,
        videoFilePath: null
      },
      startedAt: now,
      finishedAt: null,
      _logFileAbsolutePath: absoluteLogPath
    };

    this.runs.set(id, record);
    return this.toPublic(record);
  }

  get(id: string): AgentRunRecord | null {
    const record = this.runs.get(id);
    if (!record) {
      return null;
    }
    return this.toPublic(record);
  }

  async addLog(runId: string, level: AgentLogLevel, message: string): Promise<void> {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }

    const entry: AgentLogEntry = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      message
    };
    record.logs.push(entry);

    if (record._logFileAbsolutePath) {
      const serialized = `${entry.timestamp} [${entry.level.toUpperCase()}] ${entry.message}`;
      await appendLine(record._logFileAbsolutePath, serialized);
    }
  }

  setScreenshot(runId: string, relativePath: string | null): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.latestScreenshotPath = relativePath;
  }

  setTraceFile(runId: string, relativePath: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.artifacts.traceFilePath = relativePath;
  }

  setVideoFile(runId: string, relativePath: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.artifacts.videoFilePath = relativePath;
    record.videoReady = true;
    record.videoProduced = true;
    record.videoSourcePath = relativePath;
  }

  setVideoRecordingEnabled(runId: string, enabled: boolean): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.videoRecordingEnabled = enabled;
    if (!enabled) {
      record.videoReady = false;
      record.artifacts.videoFilePath = null;
      record.videoProduced = false;
      record.videoFileSizeBytes = null;
      record.videoSourcePath = null;
    }
  }

  setGotoTimeoutOccurred(runId: string, value: boolean): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.gotoTimeoutOccurred = value;
  }

  setLoginPageLoaded(runId: string, value: boolean): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.loginPageLoaded = value;
  }

  setVideoFileSize(runId: string, sizeBytes: number | null): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.videoFileSizeBytes = sizeBytes;
  }

  setError(runId: string, message: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.errorMessage = message;
  }

  setWarning(runId: string, message: string | null): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.warningMessage = message;
  }

  setFallbackUsed(runId: string, reason?: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.fallbackUsed = true;
    if (reason) {
      record.lastFallbackReason = reason;
    }
  }

  setSuccessVerified(runId: string, value: boolean): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.successVerified = value;
  }

  incrementModelParseErrorCount(runId: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.modelParseErrorCount += 1;
  }

  setStatus(runId: string, status: AgentRunStatus): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.status = status;
    if (status === "success" || status === "warning" || status === "error") {
      record.finishedAt = new Date().toISOString();
    }
  }

  private toPublic(record: InternalRunRecord): AgentRunRecord {
    return {
      id: record.id,
      command: record.command,
      status: record.status,
      logs: [...record.logs],
      latestScreenshotPath: record.latestScreenshotPath,
      errorMessage: record.errorMessage,
      warningMessage: record.warningMessage,
      fallbackUsed: record.fallbackUsed,
      successVerified: record.successVerified,
      modelParseErrorCount: record.modelParseErrorCount,
      lastFallbackReason: record.lastFallbackReason,
      videoRecordingEnabled: record.videoRecordingEnabled,
      videoReady: record.videoReady,
      gotoTimeoutOccurred: record.gotoTimeoutOccurred,
      loginPageLoaded: record.loginPageLoaded,
      videoProduced: record.videoProduced,
      videoFileSizeBytes: record.videoFileSizeBytes,
      videoSourcePath: record.videoSourcePath,
      artifacts: { ...record.artifacts },
      startedAt: record.startedAt,
      finishedAt: record.finishedAt
    };
  }
}

type GlobalWithRunStore = typeof globalThis & {
  __computerUseDemoRunStore?: RunStore;
};

const globalForRunStore = globalThis as GlobalWithRunStore;
export const runStore = globalForRunStore.__computerUseDemoRunStore ?? new RunStore();

if (!globalForRunStore.__computerUseDemoRunStore) {
  globalForRunStore.__computerUseDemoRunStore = runStore;
}
