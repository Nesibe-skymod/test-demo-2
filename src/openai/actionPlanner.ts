import OpenAI from "openai";
import { z } from "zod";
import { AgentAction, AgentDecisionContext } from "@/src/types/agent";

const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("navigate_login") }),
  z.object({ type: z.literal("login_with_env_credentials") }),
  z.object({ type: z.literal("verify_success") }),
  z.object({ type: z.literal("wait"), ms: z.number().int().min(500).max(10000) }),
  z.object({ type: z.literal("complete"), reason: z.string().optional() }),
  z.object({ type: z.literal("fail"), reason: z.string().min(1) })
]);

export type FallbackReasonCode =
  | "model_empty_response"
  | "model_json_parse_error"
  | "model_schema_mismatch"
  | "openai_api_error"
  | "other";

export type PlannerResult = {
  action: AgentAction;
  source: "model" | "fallback";
  rawOutput?: string;
  fallback?: {
    code: FallbackReasonCode;
    reason: string;
    parseError?: string;
  };
};

export class OpenAIActionPlanner {
  private readonly client: OpenAI;

  constructor(
    private readonly apiKey: string,
    private readonly model: string
  ) {
    this.client = new OpenAI({ apiKey: this.apiKey });
  }

  async decide(context: AgentDecisionContext): Promise<PlannerResult> {
    try {
      const completion = await this.client.chat.completions.create({
        model: this.model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You are a browser-first computer-use action planner. Return strict JSON with one action for the login task. " +
              "Allowed actions: navigate_login, login_with_env_credentials, verify_success, wait, complete, fail. " +
              "If CAPTCHA/2FA/verification appears, return fail with reason. " +
              "Only return JSON."
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text:
                  `Task: ${context.task}\n` +
                  `Step: ${context.step}\n` +
                  `Current URL: ${context.page.url}\n` +
                  `Page title: ${context.page.title}\n` +
                  `Success indicator visible: ${context.page.successIndicatorVisible}\n` +
                  `Success indicator target text: ${context.successIndicatorText}\n` +
                  `Manual intervention signal: ${context.page.manualInterventionReason ?? "none"}\n` +
                  `Page text snippet: ${context.page.textSnippet}\n` +
                  `History: ${JSON.stringify(context.history)}\n` +
                  "Respond with JSON object only, e.g. {\"type\":\"verify_success\"}."
              },
              {
                type: "image_url",
                image_url: {
                  url: `data:image/png;base64,${context.screenshotBase64}`
                }
              }
            ]
          }
        ]
      });

      const raw = completion.choices[0]?.message?.content;
      if (!raw) {
        return this.fallback(context, {
          code: "model_empty_response",
          reason: "Model boş yanıt döndürdü."
        });
      }

      let jsonValue: unknown;
      try {
        jsonValue = JSON.parse(raw);
      } catch (error) {
        return this.fallback(context, {
          code: "model_json_parse_error",
          reason: "Model çıktısı JSON olarak parse edilemedi.",
          parseError: error instanceof Error ? error.message : "JSON parse hatası.",
          rawOutput: raw
        });
      }

      const parsed = actionSchema.safeParse(jsonValue);
      if (!parsed.success) {
        const schemaMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
        return this.fallback(context, {
          code: "model_schema_mismatch",
          reason: "Model JSON formatı beklenen şemaya uymuyor.",
          parseError: schemaMessage,
          rawOutput: raw
        });
      }

      return {
        action: parsed.data,
        source: "model",
        rawOutput: raw
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Bilinmeyen OpenAI hatası.";
      return this.fallback(context, {
        code: "openai_api_error",
        reason: `OpenAI API hatası: ${message}`
      });
    }
  }

  private fallback(
    context: AgentDecisionContext,
    details: {
      code: FallbackReasonCode;
      reason: string;
      parseError?: string;
      rawOutput?: string;
    }
  ): PlannerResult {
    const historyTypes = context.history.map((item) => item.type);
    const hasNavigated = historyTypes.includes("navigate_login");
    const hasLoginAttempt = historyTypes.includes("login_with_env_credentials");
    const hasVerify = historyTypes.includes("verify_success");

    if (context.page.manualInterventionReason) {
      return {
        source: "fallback",
        action: { type: "fail", reason: context.page.manualInterventionReason },
        rawOutput: details.rawOutput,
        fallback: {
          code: details.code,
          reason: details.reason,
          parseError: details.parseError
        }
      };
    }

    if (context.page.successIndicatorVisible) {
      return {
        source: "fallback",
        action: { type: "verify_success" },
        rawOutput: details.rawOutput,
        fallback: {
          code: details.code,
          reason: details.reason,
          parseError: details.parseError
        }
      };
    }

    if (!hasNavigated) {
      return {
        source: "fallback",
        action: { type: "navigate_login" },
        rawOutput: details.rawOutput,
        fallback: {
          code: details.code,
          reason: details.reason,
          parseError: details.parseError
        }
      };
    }

    if (!hasLoginAttempt) {
      return {
        source: "fallback",
        action: { type: "login_with_env_credentials" },
        rawOutput: details.rawOutput,
        fallback: {
          code: details.code,
          reason: details.reason,
          parseError: details.parseError
        }
      };
    }

    if (!hasVerify) {
      return {
        source: "fallback",
        action: { type: "verify_success" },
        rawOutput: details.rawOutput,
        fallback: {
          code: details.code,
          reason: details.reason,
          parseError: details.parseError
        }
      };
    }

    return {
      source: "fallback",
      action: { type: "wait", ms: 1200 },
      rawOutput: details.rawOutput,
      fallback: {
        code: details.code,
        reason: details.reason,
        parseError: details.parseError
      }
    };
  }
}
