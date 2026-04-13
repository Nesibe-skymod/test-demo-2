import { NextRequest, NextResponse } from "next/server";
import { runStateStore } from "@/src/runner/runStateStore";
import { executePlannedRun } from "@/src/runner/testRunner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RunRequestBody = {
  runId?: string;
};

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as RunRequestBody;
    const runId = (body.runId ?? "").trim();

    if (!runId) {
      return NextResponse.json({ error: "runId zorunludur. Önce plan oluşturun." }, { status: 400 });
    }

    const current = runStateStore.get(runId);
    if (!current) {
      return NextResponse.json({ error: "Run bulunamadı." }, { status: 404 });
    }

    if (!current.plan) {
      return NextResponse.json({ error: "Bu run için plan bulunamadı." }, { status: 400 });
    }

    if (current.status === "running") {
      return NextResponse.json({ error: "Run zaten çalışıyor." }, { status: 409 });
    }

    runStateStore.startRun(runId);
    void executePlannedRun(runId);

    return NextResponse.json({ runId, status: "running" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Run başlatılamadı.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}