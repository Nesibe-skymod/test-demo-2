import { NextRequest, NextResponse } from "next/server";
import { runStateStore } from "@/src/runner/runStateStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteParams = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: NextRequest, context: RouteParams) {
  const { id } = await context.params;
  const run = runStateStore.get(id);

  if (!run) {
    return NextResponse.json({ error: "Run bulunamadı." }, { status: 404 });
  }

  return NextResponse.json(run);
}