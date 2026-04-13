import { NextRequest, NextResponse } from "next/server";
import { getServerConfig } from "@/src/utils/env";
import { runStateStore } from "@/src/runner/runStateStore";
import { buildStructuredPlan } from "@/src/planner/plannerService";
import { writePlannerResponseArtifact } from "@/src/artifacts/evidenceCollector";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PlanRequestBody = {
  prompt?: string;
};

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as PlanRequestBody;
    const prompt = (body.prompt ?? "").trim();

    if (!prompt) {
      return NextResponse.json({ error: "Prompt boş olamaz." }, { status: 400 });
    }

    const config = getServerConfig();
    const run = await runStateStore.createPlanningRun(prompt);
    await runStateStore.addRunLog(run.id, "info", "Planning başladı.");

    const planningResult = await buildStructuredPlan({
      runId: run.id,
      prompt,
      openAiApiKey: config.OPENAI_API_KEY,
      model: config.OPENAI_MODEL
    });

    runStateStore.addUsage(run.id, "planner", planningResult.usage);
    runStateStore.setPlan(run.id, planningResult.plan, planningResult.diagnostics);

    await runStateStore.addRunLog(
      run.id,
      planningResult.diagnostics.parserStrategy === "openai" ? "info" : "warn",
      `Planner strategy: ${planningResult.diagnostics.parserStrategy}`
    );

    if (planningResult.diagnostics.parseErrorMessage) {
      await runStateStore.addRunLog(
        run.id,
        "warn",
        `Planner fallback nedeni: ${planningResult.diagnostics.parseErrorMessage}`
      );
    }

    if (planningResult.plannerRawOutput) {
      const responsePath = await writePlannerResponseArtifact(run.id, planningResult.plannerRawOutput);
      runStateStore.addRunResponseArtifact(run.id, responsePath);
      await runStateStore.addRunLog(run.id, "info", `Planner response artifact: ${responsePath}`);
    }

    const state = runStateStore.get(run.id);
    return NextResponse.json({
      runId: run.id,
      status: state?.status ?? "idle",
      plan: state?.plan,
      plannerDiagnostics: state?.plannerDiagnostics,
      logs: state?.logs ?? [],
      usage: state?.usage
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Plan oluşturulamadı.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}