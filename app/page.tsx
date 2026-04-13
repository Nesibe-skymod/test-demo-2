"use client";

import { FormEvent, KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RunStateResponse, RunStatus } from "@/src/types/run";
import { StructuredTestPlan } from "@/src/types/testPlan";
import { RunUsage } from "@/src/types/usage";

type PlanApiResponse = {
  runId: string;
  status: RunStatus;
  plan: StructuredTestPlan;
  plannerDiagnostics: RunStateResponse["plannerDiagnostics"];
  logs: RunStateResponse["logs"];
  usage: RunUsage;
};

const SAMPLE_PROMPT = "skystudio ya log in ol";

function createEmptyUsage(): RunUsage {
  return {
    planner: { inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0 },
    executor: { inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0 },
    total: { inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0 },
    byItem: {}
  };
}

export default function HomePage() {
  const [prompt, setPrompt] = useState(SAMPLE_PROMPT);
  const [runId, setRunId] = useState<string | null>(null);
  const [status, setStatus] = useState<RunStatus>("idle");
  const [plan, setPlan] = useState<StructuredTestPlan | null>(null);
  const [logs, setLogs] = useState<RunStateResponse["logs"]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [plannerDiagnostics, setPlannerDiagnostics] =
    useState<RunStateResponse["plannerDiagnostics"]>(null);
  const [usage, setUsage] = useState<RunUsage>(createEmptyUsage());
  const [currentItemId, setCurrentItemId] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<RunStateResponse["artifacts"] | null>(null);
  const [navigationDiagnostics, setNavigationDiagnostics] =
    useState<RunStateResponse["navigationDiagnostics"]>({ bySurface: [] });
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const hydrateRunState = useCallback((state: RunStateResponse) => {
    setStatus(state.status);
    setPlan(state.plan);
    setLogs(state.logs);
    setErrorMessage(state.errorMessage);
    setPlannerDiagnostics(state.plannerDiagnostics);
    setUsage(state.usage);
    setCurrentItemId(state.currentItemId);
    setArtifacts(state.artifacts);
    setNavigationDiagnostics(state.navigationDiagnostics);
  }, []);

  const fetchRunState = useCallback(
    async (id: string) => {
      const response = await fetch(`/api/agent/run/${id}`, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`Run state alınamadı (${response.status}).`);
      }
      const state = (await response.json()) as RunStateResponse;
      hydrateRunState(state);
      if (state.status !== "running") {
        stopPolling();
      }
    },
    [hydrateRunState, stopPolling]
  );

  const startPlanning = useCallback(async () => {
    setErrorMessage(null);
    setStatus("planning");
    setRunId(null);
    setPlan(null);
    setLogs([]);
    setArtifacts(null);
    setUsage(createEmptyUsage());
    setCurrentItemId(null);
    setNavigationDiagnostics({ bySurface: [] });

    const response = await fetch("/api/agent/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt })
    });

    const data = (await response.json()) as PlanApiResponse & { error?: string };
    if (!response.ok) {
      setStatus("error");
      setErrorMessage(data.error ?? "Plan oluşturulamadı.");
      return;
    }

    setRunId(data.runId);
    setStatus(data.status);
    setPlan(data.plan);
    setLogs(data.logs);
    setPlannerDiagnostics(data.plannerDiagnostics);
    setUsage(data.usage ?? createEmptyUsage());
  }, [prompt]);

  const startRun = useCallback(async () => {
    if (!runId) {
      setErrorMessage("Run başlatmak için önce plan oluşturun.");
      return;
    }

    setErrorMessage(null);
    setStatus("running");

    const response = await fetch("/api/agent/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId })
    });

    const data = (await response.json()) as { error?: string };
    if (!response.ok) {
      setStatus("error");
      setErrorMessage(data.error ?? "Run başlatılamadı.");
      return;
    }

    await fetchRunState(runId);
    pollRef.current = setInterval(() => {
      void fetchRunState(runId).catch((error) => {
        setStatus("error");
        setErrorMessage(error instanceof Error ? error.message : "Bilinmeyen polling hatası.");
        stopPolling();
      });
    }, 1200);
  }, [fetchRunState, runId, stopPolling]);

  const onSubmit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      await startPlanning();
    },
    [startPlanning]
  );

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const statusClassName = useMemo(() => {
    if (status === "planning") return "status-badge status-planning";
    if (status === "running") return "status-badge status-running";
    if (status === "done") return "status-badge status-done";
    if (status === "error") return "status-badge status-error";
    return "status-badge status-idle";
  }, [status]);

  const screenshotUrl = useMemo(() => {
    const latest = artifacts?.latestScreenshotPath;
    if (!latest) {
      return null;
    }
    return `/api/artifacts?path=${encodeURIComponent(latest)}&t=${Date.now()}`;
  }, [artifacts?.latestScreenshotPath]);

  const videoUrl = useMemo(() => {
    const videoPath = artifacts?.videoFilePath;
    if (!videoPath) {
      return null;
    }
    return `/api/artifacts?path=${encodeURIComponent(videoPath)}&t=${Date.now()}`;
  }, [artifacts?.videoFilePath]);

  const canRun = status === "idle" && !!runId && !!plan;

  return (
    <main className="container">
      <section className="panel chat-panel">
        <h2>Komut / Planner</h2>
        <div className="status-row">
          <span className={statusClassName}>{status.toUpperCase()}</span>
          <span className="hint">Enter ile plan oluşturulur, sonra Run ile yürütme başlar.</span>
        </div>

        <form onSubmit={onSubmit}>
          <textarea
            className="chat-input"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Doğal dil veya checklist komutu girin"
            disabled={status === "planning" || status === "running"}
          />
        </form>

        <div className="actions-row">
          <button
            type="button"
            className="action-button"
            onClick={() => void startPlanning()}
            disabled={status === "planning" || status === "running"}
          >
            Planla
          </button>
          <button type="button" className="action-button secondary" onClick={() => void startRun()} disabled={!canRun}>
            Run
          </button>
        </div>

        {errorMessage ? <div className="error-text">{errorMessage}</div> : null}
        {plannerDiagnostics?.parseErrorMessage ? (
          <div className="warning-text">Planner fallback nedeni: {plannerDiagnostics.parseErrorMessage}</div>
        ) : null}

        <div className="meta">
          {runId ? `runId: ${runId}` : "runId: -"}
          {" | "}
          {artifacts?.logFilePath ? `log: ${artifacts.logFilePath}` : "log: -"}
          {" | "}
          {artifacts?.traceFilePath ? `trace: ${artifacts.traceFilePath}` : "trace: -"}
          {" | "}
          {artifacts?.videoFilePath ? `video: ${artifacts.videoFilePath}` : "video: -"}
        </div>
      </section>

      <section className="panel">
        <h2>Plan Görünümü</h2>
        {!plan ? (
          <div className="screenshot-empty">Henüz plan yok.</div>
        ) : (
          <div className="plan-list">
            <div className="meta">
              planId: {plan.planId} | parser: {plan.parserStrategy} | message: {plan.parserMessage}
            </div>
            {plan.testItems.map((item) => (
              <div key={item.id} className="plan-item">
                <div className="plan-item-head">
                  <strong>{item.id}</strong>
                  <span className={`pill pill-${item.executionStatus}`}>{item.executionStatus}</span>
                  <span className="pill">{item.surface}</span>
                  <span className="pill">priority:{item.priority}</span>
                  {currentItemId === item.id ? <span className="pill current">active</span> : null}
                </div>
                <div className="plan-item-title">{item.title}</div>
                <div className="plan-item-meta">action: {item.action}</div>
                <div className="plan-item-meta">expectedHint: {item.expectedHint}</div>
                <div className="plan-item-meta">
                  requiredFiles: {item.requiredFiles.length ? item.requiredFiles.map((f) => f.path).join(", ") : "-"}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Adım Günlüğü</h2>
        <div className="log-list">
          {logs.length === 0 ? (
            <div className="screenshot-empty">Henüz log yok.</div>
          ) : (
            logs.map((log) => (
              <div key={log.id} className="log-item">
                <span className="log-time">[{new Date(log.timestamp).toLocaleTimeString("tr-TR")}]</span>
                <span className={`log-level-${log.level}`}>[{log.level.toUpperCase()}]</span> <span>{log.message}</span>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="panel">
        <h2>Kanıtlar</h2>

        <div className="evidence-grid">
          <div>
            <h3>Son Screenshot</h3>
            <div className="screenshot-wrap">
              {screenshotUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={screenshotUrl} alt="latest screenshot" />
              ) : (
                <div className="screenshot-empty">Screenshot henüz oluşmadı.</div>
              )}
            </div>
          </div>

          <div>
            <h3>Video</h3>
            <div className="video-wrap">
              {videoUrl ? (
                <video className="video-player" controls preload="metadata" src={videoUrl}>
                  Tarayıcınız video oynatmayı desteklemiyor.
                </video>
              ) : status === "running" ? (
                <div className="screenshot-empty">Video hazırlanıyor...</div>
              ) : (
                <div className="screenshot-empty">Bu run için video henüz hazır değil.</div>
              )}
            </div>

            <div className="meta">
              {artifacts?.videoFilePath ? `video_path: ${artifacts.videoFilePath}` : "video_path: -"}
              {" | "}
              {artifacts?.videoSourcePath ? `video_source: ${artifacts.videoSourcePath}` : "video_source: -"}
              {" | "}
              {artifacts?.videoFileSizeBytes ? `video_size_bytes: ${artifacts.videoFileSizeBytes}` : "video_size_bytes: -"}
              {" | "}
              {videoUrl ? (
                <>
                  <a href={videoUrl} target="_blank" rel="noreferrer">
                    videoyu yeni sekmede aç
                  </a>
                </>
              ) : (
                "video_link: -"
              )}
            </div>
          </div>
        </div>

        <div className="meta">
          response_artifacts: {artifacts?.responseFiles.length ? artifacts.responseFiles.join(", ") : "-"}
        </div>
      </section>

      <section className="panel">
        <h2>Token Paneli</h2>
        <div className="token-grid">
          <div>
            <h3>Planner</h3>
            <div className="meta">input: {usage.planner.inputTokens}</div>
            <div className="meta">output: {usage.planner.outputTokens}</div>
            <div className="meta">total: {usage.planner.totalTokens}</div>
            <div className="meta">reasoning: {usage.planner.reasoningTokens}</div>
          </div>
          <div>
            <h3>Executor</h3>
            <div className="meta">input: {usage.executor.inputTokens}</div>
            <div className="meta">output: {usage.executor.outputTokens}</div>
            <div className="meta">total: {usage.executor.totalTokens}</div>
            <div className="meta">reasoning: {usage.executor.reasoningTokens}</div>
          </div>
          <div>
            <h3>Run Toplam</h3>
            <div className="meta">input: {usage.total.inputTokens}</div>
            <div className="meta">output: {usage.total.outputTokens}</div>
            <div className="meta">total: {usage.total.totalTokens}</div>
            <div className="meta">reasoning: {usage.total.reasoningTokens}</div>
          </div>
        </div>

        <h3>Item Bazlı Token</h3>
        <div className="meta">
          {Object.keys(usage.byItem).length === 0
            ? "Henüz item bazlı token yok."
            : Object.entries(usage.byItem)
                .map(
                  ([itemId, token]) =>
                    `${itemId}: in=${token.inputTokens}, out=${token.outputTokens}, total=${token.totalTokens}, reasoning=${token.reasoningTokens}`
                )
                .join(" | ")}
        </div>
      </section>

      <section className="panel">
        <h2>Navigation Tanılama</h2>
        {navigationDiagnostics.bySurface.length === 0 ? (
          <div className="screenshot-empty">Henüz surface navigation kaydı yok.</div>
        ) : (
          navigationDiagnostics.bySurface.map((entry, index) => (
            <div key={`${entry.surface}-${index}`} className="meta">
              surface={entry.surface} | attempt={entry.attempt} | final_result={entry.finalResult} | error_if_any=
              {entry.errorIfAny ?? "-"}
            </div>
          ))
        )}
      </section>
    </main>
  );
}