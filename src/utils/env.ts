import { z } from "zod";

const optionalUrlFromEnv = (name: string) =>
  z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return value;
      }
      const trimmed = value.trim();
      return trimmed === "" ? undefined : trimmed;
    },
    z.string().url(`${name} geçerli URL olmalı.`).optional()
  );

const envSchema = z.object({
  OPENAI_API_KEY: z.string().min(1, "OPENAI_API_KEY zorunludur."),
  OPENAI_MODEL: z.string().min(1).default("gpt-5.4"),
  SKYSTUDIO_BASE_URL: z.string().url("SKYSTUDIO_BASE_URL geçerli bir URL olmalı."),
  SKYSTUDIO_LOGIN_URL: z.string().url("SKYSTUDIO_LOGIN_URL geçerli bir URL olmalı."),
  SKYSTUDIO_USERNAME: z.string().min(1, "SKYSTUDIO_USERNAME zorunludur."),
  SKYSTUDIO_PASSWORD: z.string().min(1, "SKYSTUDIO_PASSWORD zorunludur."),
  SKYSTUDIO_SUCCESS_INDICATOR_TEXT: z
    .string()
    .min(1, "SKYSTUDIO_SUCCESS_INDICATOR_TEXT zorunludur."),
  SKYSTUDIO_CHAT_URL: optionalUrlFromEnv("SKYSTUDIO_CHAT_URL"),
  SKYSTUDIO_ASSISTANT_URL: optionalUrlFromEnv("SKYSTUDIO_ASSISTANT_URL"),
  SKYSTUDIO_WORKFLOW_URL: optionalUrlFromEnv("SKYSTUDIO_WORKFLOW_URL"),
  SKYSTUDIO_IFRAME_URL: optionalUrlFromEnv("SKYSTUDIO_IFRAME_URL"),
  PLAYWRIGHT_NAVIGATION_TIMEOUT_MS: z.string().regex(/^\d+$/).optional(),
  PLAYWRIGHT_HEADLESS: z.enum(["true", "false"]).optional(),
  PLAYWRIGHT_RECORD_VIDEO: z.enum(["true", "false"]).optional(),
  PLAYWRIGHT_VIDEO_DIR: z.string().min(1).optional(),
  PLAYWRIGHT_VIDEO: z.enum(["true", "false"]).optional()
});

export type ServerConfig = z.infer<typeof envSchema> & {
  PLAYWRIGHT_HEADLESS_BOOL: boolean;
  PLAYWRIGHT_RECORD_VIDEO_BOOL: boolean;
  PLAYWRIGHT_VIDEO_DIR_EFFECTIVE: string;
  PLAYWRIGHT_NAVIGATION_TIMEOUT_MS_INT: number;
};

let configCache: ServerConfig | null = null;

function assertSameOrigin(baseUrl: string, targetUrl: string, name: string): void {
  const baseOrigin = new URL(baseUrl).origin;
  const targetOrigin = new URL(targetUrl).origin;
  if (baseOrigin !== targetOrigin) {
    throw new Error(
      `Environment doğrulama hatası: ${name} ile SKYSTUDIO_BASE_URL aynı origin üzerinde olmalı.`
    );
  }
}

export function getServerConfig(): ServerConfig {
  if (configCache) {
    return configCache;
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(" ");
    throw new Error(`Environment doğrulama hatası: ${message}`);
  }

  const data = parsed.data;
  assertSameOrigin(data.SKYSTUDIO_BASE_URL, data.SKYSTUDIO_LOGIN_URL, "SKYSTUDIO_LOGIN_URL");

  if (data.SKYSTUDIO_CHAT_URL) {
    assertSameOrigin(data.SKYSTUDIO_BASE_URL, data.SKYSTUDIO_CHAT_URL, "SKYSTUDIO_CHAT_URL");
  }
  if (data.SKYSTUDIO_ASSISTANT_URL) {
    assertSameOrigin(data.SKYSTUDIO_BASE_URL, data.SKYSTUDIO_ASSISTANT_URL, "SKYSTUDIO_ASSISTANT_URL");
  }
  if (data.SKYSTUDIO_WORKFLOW_URL) {
    assertSameOrigin(data.SKYSTUDIO_BASE_URL, data.SKYSTUDIO_WORKFLOW_URL, "SKYSTUDIO_WORKFLOW_URL");
  }
  if (data.SKYSTUDIO_IFRAME_URL) {
    assertSameOrigin(data.SKYSTUDIO_BASE_URL, data.SKYSTUDIO_IFRAME_URL, "SKYSTUDIO_IFRAME_URL");
  }

  const recordVideoRaw = data.PLAYWRIGHT_RECORD_VIDEO ?? data.PLAYWRIGHT_VIDEO;
  const shouldRecordVideo = recordVideoRaw !== "false";
  const videoDir = data.PLAYWRIGHT_VIDEO_DIR?.trim() || "artifacts/videos";

  const navigationTimeoutMsRaw = data.PLAYWRIGHT_NAVIGATION_TIMEOUT_MS ?? "60000";
  const navigationTimeoutMsInt = Number.parseInt(navigationTimeoutMsRaw, 10);
  if (!Number.isFinite(navigationTimeoutMsInt) || navigationTimeoutMsInt < 10000) {
    throw new Error(
      "Environment doğrulama hatası: PLAYWRIGHT_NAVIGATION_TIMEOUT_MS en az 10000 olmalı."
    );
  }

  configCache = {
    ...data,
    PLAYWRIGHT_HEADLESS_BOOL: data.PLAYWRIGHT_HEADLESS === "true",
    PLAYWRIGHT_RECORD_VIDEO_BOOL: shouldRecordVideo,
    PLAYWRIGHT_VIDEO_DIR_EFFECTIVE: videoDir,
    PLAYWRIGHT_NAVIGATION_TIMEOUT_MS_INT: navigationTimeoutMsInt
  };

  return configCache;
}
