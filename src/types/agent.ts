export type AgentRunStatus = "idle" | "running" | "success" | "warning" | "error";

export type AgentLogLevel = "info" | "warn" | "error";

export type AgentLogEntry = {
  id: string;
  timestamp: string;
  level: AgentLogLevel;
  message: string;
};

export type AgentAction =
  | { type: "navigate_login" }
  | { type: "login_with_env_credentials" }
  | { type: "verify_success" }
  | { type: "wait"; ms: number }
  | { type: "complete"; reason?: string }
  | { type: "fail"; reason: string };

export type PageState = {
  url: string;
  title: string;
  textSnippet: string;
  successIndicatorVisible: boolean;
  manualInterventionReason: string | null;
};

export type AgentDecisionContext = {
  task: string;
  step: number;
  page: PageState;
  screenshotBase64: string;
  history: AgentAction[];
  successIndicatorText: string;
};

export type AgentRunArtifacts = {
  logFilePath: string | null;
  traceFilePath: string | null;
  videoFilePath: string | null;
};

export type AgentRunRecord = {
  id: string;
  command: string;
  status: AgentRunStatus;
  logs: AgentLogEntry[];
  latestScreenshotPath: string | null;
  errorMessage: string | null;
  warningMessage: string | null;
  fallbackUsed: boolean;
  successVerified: boolean;
  modelParseErrorCount: number;
  lastFallbackReason: string | null;
  videoRecordingEnabled: boolean;
  videoReady: boolean;
  gotoTimeoutOccurred: boolean;
  loginPageLoaded: boolean;
  videoProduced: boolean;
  videoFileSizeBytes: number | null;
  videoSourcePath: string | null;
  artifacts: AgentRunArtifacts;
  startedAt: string;
  finishedAt: string | null;
};
