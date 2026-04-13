export type SurfaceType = "login" | "chat" | "assistant" | "workflow" | "integrations" | "api_smoke" | "generic";

export type TestItemPriority = "high" | "medium" | "low";

export type TestItemExecutionStatus =
  | "pending"
  | "running"
  | "completed"
  | "completed_unverified"
  | "error"
  | "skipped";

export type Precondition = {
  requiresLogin: boolean;
  requiredSurface: SurfaceType | null;
  requiredFilesReady: boolean;
};

export type RequiredFileSpec = {
  id: string;
  type: "pdf" | "docx" | "xlsx" | "txt" | "other";
  path: string;
  sizeHint: string;
  surfaceUsage: SurfaceType;
};

export type TestStepLog = {
  id: string;
  timestamp: string;
  level: "info" | "warn" | "error";
  message: string;
};

export type TestItemPlan = {
  id: string;
  title: string;
  surface: SurfaceType;
  action: string;
  expectedHint: string;
  evidence: string[];
  requiredFiles: RequiredFileSpec[];
  priority: TestItemPriority;
  precondition: Precondition;
  executionStatus: TestItemExecutionStatus;
  stepLogs: TestStepLog[];
};

export type StructuredTestPlan = {
  planId: string;
  runId: string;
  sourcePrompt: string;
  parserStrategy: "openai" | "fallback";
  parserMessage: string;
  testItems: TestItemPlan[];
};
