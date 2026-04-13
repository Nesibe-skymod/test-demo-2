import OpenAI from "openai";
import { z } from "zod";
import { StructuredTestPlan, SurfaceType, TestItemPlan, RequiredFileSpec } from "@/src/types/testPlan";
import { normalizeUsage } from "@/src/usage/usageCollector";
import { TokenUsage } from "@/src/types/usage";
import { resolveRequiredFilesFromText } from "@/src/planner/fixtureCatalog";

const itemSchema = z.object({
  title: z.string().min(3),
  surface: z.enum(["login", "chat", "assistant", "workflow", "integrations", "api_smoke", "generic"]),
  action: z.string().min(3),
  expectedHint: z.string().min(3),
  priority: z.enum(["high", "medium", "low"]).optional(),
  evidence: z.array(z.string().min(1)).optional(),
  requiredFileTypes: z.array(z.enum(["pdf", "docx", "xlsx", "txt", "other"])).optional()
});

const plannerSchema = z.object({
  parserMessage: z.string().optional(),
  testItems: z.array(itemSchema).min(1)
});

type OpenAIPlannerInput = {
  runId: string;
  planId: string;
  prompt: string;
};

export type OpenAIPlannerResult = {
  plan: StructuredTestPlan;
  usage: TokenUsage;
  rawOutput: string;
};

export class OpenAIPlanner {
  private readonly client: OpenAI;

  constructor(
    private readonly apiKey: string,
    private readonly model: string
  ) {
    this.client = new OpenAI({ apiKey: this.apiKey });
  }

  async createPlan(input: OpenAIPlannerInput): Promise<OpenAIPlannerResult> {
    const completion = await this.client.chat.completions.create({
      model: this.model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are a QA checklist planner for SkyStudio. Return strict JSON only. " +
            "Do NOT produce pass/fail verdicts. Build executable test items. " +
            "Surface enum must be one of: login, chat, assistant, workflow, integrations, api_smoke, generic. " +
            "Keep items concise and deterministic."
        },
        {
          role: "user",
          content:
            `Prompt: ${input.prompt}\n` +
            "Return JSON with this shape: {\"parserMessage\":\"...\",\"testItems\":[{" +
            "\"title\":\"...\",\"surface\":\"chat\",\"action\":\"...\",\"expectedHint\":\"...\",\"priority\":\"medium\",\"evidence\":[\"screenshot\",\"video\",\"log\",\"trace\",\"response\"],\"requiredFileTypes\":[\"pdf\",\"xlsx\"]}]}."
        }
      ]
    });

    const usage = normalizeUsage(completion.usage);
    const raw = completion.choices[0]?.message?.content ?? "";
    if (!raw) {
      throw new Error("Planner model boş yanıt döndürdü.");
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Planner JSON parse hatası: ${error instanceof Error ? error.message : "unknown"}`);
    }

    const parsed = plannerSchema.safeParse(parsedJson);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => issue.message).join("; ");
      throw new Error(`Planner schema uyumsuzluğu: ${issues}`);
    }

    const planItems = parsed.data.testItems.map((item, index) =>
      this.toTestItemPlan(item, index, input.prompt)
    );

    const plan: StructuredTestPlan = {
      planId: input.planId,
      runId: input.runId,
      sourcePrompt: input.prompt,
      parserStrategy: "openai",
      parserMessage: parsed.data.parserMessage ?? "OpenAI planner ile plan üretildi.",
      testItems: planItems
    };

    return {
      plan,
      usage,
      rawOutput: raw
    };
  }

  private toTestItemPlan(
    item: z.infer<typeof itemSchema>,
    index: number,
    sourcePrompt: string
  ): TestItemPlan {
    const surface: SurfaceType = item.surface;
    const requiredFromPrompt = resolveRequiredFilesFromText(sourcePrompt, surface);
    const requiredFromModel = this.resolveRequiredFilesByTypes(item.requiredFileTypes, surface);

    const requiredMap = new Map<string, RequiredFileSpec>();
    [...requiredFromPrompt, ...requiredFromModel].forEach((required) => {
      requiredMap.set(required.path, required);
    });

    const requiredFiles = [...requiredMap.values()];

    return {
      id: `item-${String(index + 1).padStart(2, "0")}`,
      title: item.title,
      surface,
      action: item.action,
      expectedHint: item.expectedHint,
      evidence: item.evidence?.length
        ? item.evidence
        : ["screenshot", "video", "log", "trace", "response"],
      requiredFiles,
      priority: item.priority ?? "medium",
      precondition: {
        requiresLogin: surface !== "login",
        requiredSurface: surface === "generic" ? null : surface,
        requiredFilesReady: requiredFiles.length === 0
      },
      executionStatus: "pending",
      stepLogs: []
    };
  }

  private resolveRequiredFilesByTypes(
    types: Array<"pdf" | "docx" | "xlsx" | "txt" | "other"> | undefined,
    surface: SurfaceType
  ): RequiredFileSpec[] {
    if (!types?.length) {
      return [];
    }

    const resolved: RequiredFileSpec[] = [];
    for (const type of types) {
      if (type === "pdf") {
        resolved.push({
          id: `${surface}-pdf`,
          type,
          path: "fixtures/files/sample.pdf",
          sizeHint: "small",
          surfaceUsage: surface
        });
      }
      if (type === "docx") {
        resolved.push({
          id: `${surface}-docx`,
          type,
          path: "fixtures/files/sample.docx",
          sizeHint: "small",
          surfaceUsage: surface
        });
      }
      if (type === "xlsx") {
        resolved.push({
          id: `${surface}-xlsx`,
          type,
          path: "fixtures/files/sample.xlsx",
          sizeHint: "small",
          surfaceUsage: surface
        });
      }
    }

    return resolved;
  }
}