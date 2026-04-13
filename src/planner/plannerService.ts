import { randomUUID } from "node:crypto";
import { OpenAIPlanner } from "@/src/planner/openaiPlanner";
import { buildPlanWithFallbackParser } from "@/src/planner/fallbackPlanner";
import { StructuredTestPlan } from "@/src/types/testPlan";
import { PlannerDiagnostics } from "@/src/types/run";
import { TokenUsage, ZERO_TOKEN_USAGE } from "@/src/types/usage";

export type PlannerServiceInput = {
  runId: string;
  prompt: string;
  openAiApiKey: string;
  model: string;
};

export type PlannerServiceResult = {
  plan: StructuredTestPlan;
  diagnostics: PlannerDiagnostics;
  usage: TokenUsage;
  plannerRawOutput: string | null;
};

export async function buildStructuredPlan(input: PlannerServiceInput): Promise<PlannerServiceResult> {
  const planId = randomUUID();
  const planner = new OpenAIPlanner(input.openAiApiKey, input.model);

  try {
    const openAiResult = await planner.createPlan({
      runId: input.runId,
      planId,
      prompt: input.prompt
    });

    return {
      plan: openAiResult.plan,
      diagnostics: {
        parserStrategy: "openai",
        parserMessage: openAiResult.plan.parserMessage,
        parseErrorMessage: null
      },
      usage: openAiResult.usage,
      plannerRawOutput: openAiResult.rawOutput
    };
  } catch (error) {
    const parseError = error instanceof Error ? error.message : "Planner bilinmeyen hata";
    const fallbackPlan = buildPlanWithFallbackParser({
      runId: input.runId,
      planId,
      prompt: input.prompt
    });

    return {
      plan: fallbackPlan,
      diagnostics: {
        parserStrategy: "fallback",
        parserMessage: fallbackPlan.parserMessage,
        parseErrorMessage: parseError
      },
      usage: { ...ZERO_TOKEN_USAGE },
      plannerRawOutput: null
    };
  }
}