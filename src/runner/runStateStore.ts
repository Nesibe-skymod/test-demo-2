import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  appendLine,
  buildArtifactRelativePath,
  ensureArtifactDirectories,
  resolveArtifactPath
} from "@/src/utils/fs";
import { RunLogEntry, RunLogLevel, RunRecord, RunStateResponse, RunStatus, PlannerDiagnostics } from "@/src/types/run";
import { StructuredTestPlan, TestItemExecutionStatus, TestStepLog } from "@/src/types/testPlan";
import { RunUsage, TokenUsage } from "@/src/types/usage";
import { addRunUsage, createEmptyRunUsage } from "@/src/usage/usageCollector";

type InternalRunRecord = RunRecord & {
  _logFileAbsolutePath: string | null;
};

export class RunStateStore {
  private readonly runs = new Map<string, InternalRunRecord>();

  async createPlanningRun(sourcePrompt: string): Promise<RunRecord> {
    await ensureArtifactDirectories();

    const id = randomUUID();
    const now = new Date().toISOString();
    const logFilePath = buildArtifactRelativePath("logs", `${id}.log`);
    const absoluteLogPath = resolveArtifactPath(logFilePath);
    await fs.writeFile(absoluteLogPath, "", "utf8");

    const record: InternalRunRecord = {
      id,
      sourcePrompt,
      status: "planning",
      plan: null,
      logs: [],
      errorMessage: null,
      currentItemId: null,
      plannerDiagnostics: null,
      usage: createEmptyRunUsage(),
      artifacts: {
        logFilePath,
        traceFilePath: null,
        videoFilePath: null,
        latestScreenshotPath: null,
        responseFiles: [],
        itemArtifacts: {},
        videoReady: false,
        videoFileSizeBytes: null,
        videoSourcePath: null
      },
      navigationDiagnostics: {
        bySurface: []
      },
      startedAt: now,
      plannedAt: null,
      runStartedAt: null,
      finishedAt: null,
      _logFileAbsolutePath: absoluteLogPath
    };

    this.runs.set(id, record);
    return this.toPublic(record);
  }

  get(runId: string): RunStateResponse | null {
    const record = this.runs.get(runId);
    if (!record) {
      return null;
    }

    const publicRecord = this.toPublic(record);
    const stepLogs: TestStepLog[] =
      publicRecord.plan?.testItems.flatMap((item) => item.stepLogs.map((entry) => ({ ...entry }))) ?? [];

    return {
      ...publicRecord,
      planStepLogs: stepLogs
    };
  }

  async addRunLog(runId: string, level: RunLogLevel, message: string): Promise<void> {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }

    const entry: RunLogEntry = {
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

  async addItemStepLog(
    runId: string,
    itemId: string,
    level: RunLogLevel,
    message: string
  ): Promise<void> {
    const record = this.runs.get(runId);
    if (!record?.plan) {
      return;
    }

    const item = record.plan.testItems.find((candidate) => candidate.id === itemId);
    if (!item) {
      return;
    }

    const entry: TestStepLog = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      message
    };

    item.stepLogs.push(entry);

    // Adım logunu run loguna da düş.
    await this.addRunLog(runId, level, `[item:${itemId}] ${message}`);
  }

  setPlan(runId: string, plan: StructuredTestPlan, diagnostics: PlannerDiagnostics): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }

    record.plan = structuredClone(plan);
    record.plannerDiagnostics = { ...diagnostics };
    record.plannedAt = new Date().toISOString();
    record.status = "idle";
  }

  setPlannerError(runId: string, message: string, diagnostics?: PlannerDiagnostics): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }

    record.errorMessage = message;
    if (diagnostics) {
      record.plannerDiagnostics = { ...diagnostics };
    }
    record.status = "error";
    record.finishedAt = new Date().toISOString();
  }

  startRun(runId: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.status = "running";
    record.errorMessage = null;
    record.currentItemId = null;
    record.runStartedAt = new Date().toISOString();
    record.finishedAt = null;
    record.navigationDiagnostics = { bySurface: [] };
    record.artifacts.traceFilePath = null;
    record.artifacts.videoFilePath = null;
    record.artifacts.latestScreenshotPath = null;
    record.artifacts.videoReady = false;
    record.artifacts.videoFileSizeBytes = null;
    record.artifacts.videoSourcePath = null;
    record.artifacts.responseFiles = [];
    record.artifacts.itemArtifacts = {};
    const plannerUsage = { ...record.usage.planner };
    record.usage = createEmptyRunUsage();
    record.usage.planner = plannerUsage;
    record.usage.total = { ...plannerUsage };

    if (record.plan) {
      for (const item of record.plan.testItems) {
        item.executionStatus = "pending";
        item.stepLogs = [];
      }
    }
  }

  finishRun(runId: string, status: Extract<RunStatus, "done" | "error">, errorMessage?: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }

    record.status = status;
    record.currentItemId = null;
    record.finishedAt = new Date().toISOString();
    record.errorMessage = errorMessage ?? null;
  }

  setCurrentItem(runId: string, itemId: string | null): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.currentItemId = itemId;
  }

  setItemExecutionStatus(runId: string, itemId: string, status: TestItemExecutionStatus): void {
    const record = this.runs.get(runId);
    if (!record?.plan) {
      return;
    }
    const item = record.plan.testItems.find((candidate) => candidate.id === itemId);
    if (!item) {
      return;
    }
    item.executionStatus = status;
  }

  addUsage(runId: string, scope: "planner" | "executor", delta: TokenUsage, itemId?: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }

    record.usage = addRunUsage(record.usage as RunUsage, scope, delta, itemId);
  }

  setTraceFile(runId: string, tracePath: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.artifacts.traceFilePath = tracePath;
  }

  setVideoArtifact(runId: string, videoPath: string | null, sizeBytes: number | null): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }

    if (!videoPath) {
      record.artifacts.videoReady = false;
      record.artifacts.videoFilePath = null;
      record.artifacts.videoSourcePath = null;
      record.artifacts.videoFileSizeBytes = sizeBytes;
      return;
    }

    record.artifacts.videoReady = true;
    record.artifacts.videoFilePath = videoPath;
    record.artifacts.videoSourcePath = videoPath;
    record.artifacts.videoFileSizeBytes = sizeBytes;
  }

  setLatestScreenshot(runId: string, screenshotPath: string | null, itemId?: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }

    record.artifacts.latestScreenshotPath = screenshotPath;

    if (itemId) {
      const current = this.ensureItemEvidence(record, itemId);
      current.lastScreenshotPath = screenshotPath;
      if (screenshotPath) {
        current.screenshots.push(screenshotPath);
      }
    }
  }

  addResponseArtifact(runId: string, itemId: string, responsePath: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }

    const current = this.ensureItemEvidence(record, itemId);
    current.responseFiles.push(responsePath);
    record.artifacts.responseFiles.push(responsePath);
  }

  addRunResponseArtifact(runId: string, responsePath: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.artifacts.responseFiles.push(responsePath);
  }

  addItemEvidenceNote(runId: string, itemId: string, note: string): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    const current = this.ensureItemEvidence(record, itemId);
    current.notes.push(note);
  }

  addNavigationDiagnostic(
    runId: string,
    entry: {
      surface: string;
      attempt: "ui" | "url_fallback";
      finalResult: "success" | "error";
      errorIfAny: string | null;
    }
  ): void {
    const record = this.runs.get(runId);
    if (!record) {
      return;
    }
    record.navigationDiagnostics.bySurface.push({ ...entry });
  }

  private ensureItemEvidence(record: InternalRunRecord, itemId: string) {
    if (!record.artifacts.itemArtifacts[itemId]) {
      record.artifacts.itemArtifacts[itemId] = {
        screenshots: [],
        responseFiles: [],
        notes: [],
        lastScreenshotPath: null
      };
    }
    return record.artifacts.itemArtifacts[itemId];
  }

  private toPublic(record: InternalRunRecord): RunRecord {
    const clone = structuredClone(record) as InternalRunRecord;
    clone.logs = clone.logs.slice(-800);
    const { _logFileAbsolutePath: _ignored, ...publicRecord } = clone;
    return publicRecord;
  }
}

type GlobalWithRunStateStore = typeof globalThis & {
  __computerUseDemoRunStateStore?: RunStateStore;
};

const globalForRunStateStore = globalThis as GlobalWithRunStateStore;

export const runStateStore = globalForRunStateStore.__computerUseDemoRunStateStore ?? new RunStateStore();

if (!globalForRunStateStore.__computerUseDemoRunStateStore) {
  globalForRunStateStore.__computerUseDemoRunStateStore = runStateStore;
}
