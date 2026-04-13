import { StructuredTestPlan, TestStepLog } from "@/src/types/testPlan";
import { RunUsage } from "@/src/types/usage";

export type RunStatus = "idle" | "planning" | "running" | "done" | "error";

export type RunLogLevel = "info" | "warn" | "error";

export type RunLogEntry = {
  id: string;
  timestamp: string;
  level: RunLogLevel;
  message: string;
};

export type ItemEvidence = {
  screenshots: string[];
  responseFiles: string[];
  notes: string[];
  lastScreenshotPath: string | null;
};

export type RunArtifacts = {
  logFilePath: string | null;
  traceFilePath: string | null;
  videoFilePath: string | null;
  latestScreenshotPath: string | null;
  responseFiles: string[];
  itemArtifacts: Record<string, ItemEvidence>;
  videoReady: boolean;
  videoFileSizeBytes: number | null;
  videoSourcePath: string | null;
};

export type PlannerDiagnostics = {
  parserStrategy: "openai" | "fallback";
  parserMessage: string;
  parseErrorMessage: string | null;
};

export type RunRecord = {
  id: string;
  sourcePrompt: string;
  status: RunStatus;
  plan: StructuredTestPlan | null;
  logs: RunLogEntry[];
  errorMessage: string | null;
  currentItemId: string | null;
  plannerDiagnostics: PlannerDiagnostics | null;
  usage: RunUsage;
  artifacts: RunArtifacts;
  navigationDiagnostics: {
    bySurface: Array<{
      surface: string;
      attempt: "ui" | "url_fallback";
      finalResult: "success" | "error";
      errorIfAny: string | null;
    }>;
  };
  startedAt: string;
  plannedAt: string | null;
  runStartedAt: string | null;
  finishedAt: string | null;
};

export type PlannerResponse = {
  runId: string;
  status: RunStatus;
  plan: StructuredTestPlan;
  plannerDiagnostics: PlannerDiagnostics;
  logs: RunLogEntry[];
  usage: RunUsage;
};

export type RunStateResponse = RunRecord & {
  planStepLogs: TestStepLog[];
};
