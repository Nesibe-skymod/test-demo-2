import OpenAI from "openai";
import { z } from "zod";
import { TestItemPlan } from "@/src/types/testPlan";
import { PageState } from "@/src/types/agent";
import { normalizeUsage } from "@/src/usage/usageCollector";
import { TokenUsage, ZERO_TOKEN_USAGE } from "@/src/types/usage";

const executorSchema = z.object({
  action: z.enum(["playbook", "wait", "verify_text"]),
  waitMs: z.number().int().min(500).max(12000).optional(),
  verifyText: z.string().min(1).optional(),
  notes: z.string().min(1).optional()
});

export type ExecutorDecision = {
  action: "playbook" | "wait" | "verify_text";
  waitMs?: number;
  verifyText?: string;
  notes: string;
  source: "model" | "fallback";
  rawOutput: string | null;
  usage: TokenUsage;
  parseError: string | null;
};

export class OpenAIItemExecutor {
  private readonly client: OpenAI;

  constructor(
    private readonly apiKey: string,
    private readonly model: string
  ) {
    this.client = new OpenAI({ apiKey: this.apiKey });
  }

  async decide(item: TestItemPlan, pageState: PageState): Promise<ExecutorDecision> {
    try {
      const completion = await this.client.chat.completions.create({
        model: this.model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You are a test step executor assistant. Return strict JSON only with fields: action, waitMs?, verifyText?, notes. " +
              "Allowed action values: playbook, wait, verify_text. Keep it short."
          },
          {
            role: "user",
            content:
              `Test item: ${item.title}\n` +
              `Surface: ${item.surface}\n` +
              `Action: ${item.action}\n` +
              `Expected hint: ${item.expectedHint}\n` +
              `Current URL: ${pageState.url}\n` +
              `Current title: ${pageState.title}\n` +
              `Page snippet: ${pageState.textSnippet}\n`
          }
        ]
      });

      const raw = completion.choices[0]?.message?.content ?? "";
      const usage = normalizeUsage(completion.usage);

      if (!raw) {
        return {
          action: "playbook",
          notes: "Model boş döndü, deterministic playbook uygulanacak.",
          source: "fallback",
          rawOutput: null,
          usage,
          parseError: "empty_response"
        };
      }

      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch (error) {
        return {
          action: "playbook",
          notes: "Model yanıtı JSON parse edilemedi, deterministic playbook uygulanacak.",
          source: "fallback",
          rawOutput: raw,
          usage,
          parseError: error instanceof Error ? error.message : "json_parse_error"
        };
      }

      const parsed = executorSchema.safeParse(json);
      if (!parsed.success) {
        const parseError = parsed.error.issues.map((issue) => issue.message).join("; ");
        return {
          action: "playbook",
          notes: "Model şemaya uymadığı için deterministic playbook uygulanacak.",
          source: "fallback",
          rawOutput: raw,
          usage,
          parseError
        };
      }

      return {
        action: parsed.data.action,
        waitMs: parsed.data.waitMs,
        verifyText: parsed.data.verifyText,
        notes: parsed.data.notes ?? "Model önerisi alındı.",
        source: "model",
        rawOutput: raw,
        usage,
        parseError: null
      };
    } catch (error) {
      return {
        action: "playbook",
        notes: `OpenAI executor hatası: ${error instanceof Error ? error.message : "unknown"}`,
        source: "fallback",
        rawOutput: null,
        usage: { ...ZERO_TOKEN_USAGE },
        parseError: error instanceof Error ? error.message : "openai_error"
      };
    }
  }
}