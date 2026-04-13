import { AgentAction, AgentRunStatus } from "@/src/types/agent";
import { runStore } from "@/src/agent/runStore";
import { BrowserHarness } from "@/src/harness/browserHarness";
import { OpenAIActionPlanner } from "@/src/openai/actionPlanner";
import { buildArtifactRelativePath } from "@/src/utils/fs";
import { getServerConfig } from "@/src/utils/env";
import { AppError, ManualInterventionRequiredError, UnsupportedCommandError } from "@/src/utils/errors";

const SUPPORTED_COMMAND = "skystudio ya log in ol";
const MAX_STEPS = 8;

function normalizeCommand(input: string): string {
  return input.trim().replace(/\s+/g, " ").toLocaleLowerCase("tr-TR");
}

function isSupportedCommand(input: string): boolean {
  return normalizeCommand(input) === SUPPORTED_COMMAND;
}

function errorToUserMessage(error: unknown): string {
  if (error instanceof ManualInterventionRequiredError) {
    return error.message;
  }
  if (error instanceof UnsupportedCommandError) {
    return error.message;
  }
  if (error instanceof AppError) {
    return error.message;
  }
  if (error instanceof Error) {
    if (error.message.includes("Timeout")) {
      return `Timeout: ${error.message}`;
    }
    return error.message;
  }
  return "Bilinmeyen hata oluştu.";
}

function truncateForLog(text: string, max = 320): string {
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, max)}...`;
}

export async function runSkystudioLoginTask(runId: string, command: string): Promise<void> {
  let tracePath: string | null = null;
  let harness: BrowserHarness | null = null;
  let finalStatus: AgentRunStatus = "error";
  let loginPageLoaded = false;
  let successVerified = false;
  let fallbackUsed = false;
  let modelParseErrorCount = 0;
  let recordVideoEnabled = false;
  let finalWarningMessage: string | null = null;
  let finalErrorMessage: string | null = null;
  let lastScreenshotPath: string | null = null;
  const actionHistory: AgentAction[] = [];

  try {
    if (!isSupportedCommand(command)) {
      throw new UnsupportedCommandError(
        `Bu sprintte sadece '${SUPPORTED_COMMAND}' komutu destekleniyor.`
      );
    }

    const config = getServerConfig();
    const planner = new OpenAIActionPlanner(config.OPENAI_API_KEY, config.OPENAI_MODEL);
    tracePath = buildArtifactRelativePath("traces", `${runId}.zip`);

    harness = new BrowserHarness({
      runId,
      baseUrl: config.SKYSTUDIO_BASE_URL,
      loginUrl: config.SKYSTUDIO_LOGIN_URL,
      successIndicatorText: config.SKYSTUDIO_SUCCESS_INDICATOR_TEXT,
      headless: config.PLAYWRIGHT_HEADLESS_BOOL,
      recordVideo: config.PLAYWRIGHT_RECORD_VIDEO_BOOL,
      videoDir: config.PLAYWRIGHT_VIDEO_DIR_EFFECTIVE
    });
    recordVideoEnabled = config.PLAYWRIGHT_RECORD_VIDEO_BOOL;
    runStore.setVideoRecordingEnabled(runId, config.PLAYWRIGHT_RECORD_VIDEO_BOOL);

    await runStore.addLog(runId, "info", "Agent run başlatıldı.");
    await harness.start();
    await runStore.addLog(
      runId,
      "info",
      config.PLAYWRIGHT_HEADLESS_BOOL
        ? "Playwright browser headless modda başlatıldı."
        : "Playwright browser görünür modda başlatıldı. Demo adımları canlı izlenebilir."
    );
    if (config.PLAYWRIGHT_RECORD_VIDEO_BOOL) {
      await runStore.addLog(
        runId,
        "info",
        `Video kaydı etkin. Hedef dizin: ${config.PLAYWRIGHT_VIDEO_DIR_EFFECTIVE}`
      );
    } else {
      await runStore.addLog(runId, "info", "Video kaydı devre dışı.");
    }
    await runStore.addLog(
      runId,
      "info",
      `Navigation timeout: ${config.PLAYWRIGHT_NAVIGATION_TIMEOUT_MS_INT}ms`
    );

    const initialScreenshot = await harness.captureScreenshot("initial");
    lastScreenshotPath = initialScreenshot.relativePath;
    runStore.setScreenshot(runId, initialScreenshot.relativePath);
    await runStore.addLog(runId, "info", `İlk screenshot alındı: ${initialScreenshot.relativePath}`);

    for (let step = 1; step <= MAX_STEPS; step += 1) {
      await harness.assertNoManualInterventionRequired();
      const pageState = await harness.getPageState();
      const planningScreenshot = await harness.captureScreenshot(`step-${step}-context`);
      lastScreenshotPath = planningScreenshot.relativePath;
      runStore.setScreenshot(runId, planningScreenshot.relativePath);

      const decision = await planner.decide({
        task: command,
        step,
        page: pageState,
        screenshotBase64: planningScreenshot.base64,
        history: actionHistory,
        successIndicatorText: config.SKYSTUDIO_SUCCESS_INDICATOR_TEXT
      });

      actionHistory.push(decision.action);
      if (decision.source === "fallback") {
        fallbackUsed = true;
        const fallbackReason = decision.fallback?.reason ?? "Fallback nedeni belirtilmedi.";
        runStore.setFallbackUsed(runId, fallbackReason);
        await runStore.addLog(runId, "warn", `Fallback devrede (adım ${step}): ${fallbackReason}`);
        if (decision.fallback?.parseError) {
          await runStore.addLog(
            runId,
            "warn",
            `Fallback parse detayı: ${truncateForLog(decision.fallback.parseError)}`
          );
        }
        if (decision.rawOutput) {
          await runStore.addLog(
            runId,
            "warn",
            `Model ham çıktısı: ${truncateForLog(decision.rawOutput)}`
          );
        }
        if (
          decision.fallback?.code === "model_json_parse_error" ||
          decision.fallback?.code === "model_schema_mismatch"
        ) {
          modelParseErrorCount += 1;
          runStore.incrementModelParseErrorCount(runId);
          await runStore.addLog(
            runId,
            "warn",
            "Model çıktısı beklenen aksiyon şemasına parse edilemedi."
          );
        }
      }

      await runStore.addLog(
        runId,
        decision.source === "model" ? "info" : "warn",
        `Adım ${step}: ${decision.action.type} (${decision.source})`
      );
      let shouldBreak = false;

      if (decision.action.type === "navigate_login") {
        const preNavScreenshot = await harness.captureScreenshot(`step-${step}-before-navigate`);
        lastScreenshotPath = preNavScreenshot.relativePath;
        runStore.setScreenshot(runId, preNavScreenshot.relativePath);
        await runStore.addLog(
          runId,
          "info",
          `Navigation öncesi screenshot: ${preNavScreenshot.relativePath}`
        );

        const navigation = await harness.navigateToLogin(config.PLAYWRIGHT_NAVIGATION_TIMEOUT_MS_INT);
        runStore.setGotoTimeoutOccurred(runId, navigation.timeoutOccurred);
        runStore.setLoginPageLoaded(runId, navigation.loaded);
        loginPageLoaded = navigation.loaded;

        const postNavLabel = navigation.loaded
          ? `step-${step}-after-navigate`
          : `step-${step}-navigate-failed`;
        const postNavScreenshot = await harness.captureScreenshot(postNavLabel);
        lastScreenshotPath = postNavScreenshot.relativePath;
        runStore.setScreenshot(runId, postNavScreenshot.relativePath);
        await runStore.addLog(
          runId,
          navigation.loaded ? "info" : "warn",
          `Navigation sonrası screenshot: ${postNavScreenshot.relativePath}`
        );

        await runStore.addLog(
          runId,
          navigation.loaded ? "info" : "warn",
          `Navigation sonucu: loaded=${navigation.loaded}, attempts=${navigation.attempts}, url=${navigation.finalUrl || "-"}, title=${navigation.finalTitle || "-"}`
        );

        if (navigation.timeoutOccurred) {
          await runStore.addLog(runId, "warn", "page.goto timeout tespit edildi.");
        }
        if (navigation.suspectedWhiteScreen) {
          await runStore.addLog(
            runId,
            "warn",
            "Sayfa beyaz/boş görünüyor olabilir (URL veya içerik heuristiği)."
          );
        }

        if (!navigation.loaded) {
          throw new AppError(
            `Login sayfası yüklenemedi. ${navigation.timeoutOccurred ? "page.goto timeout oluştu. " : ""}${navigation.errorMessage ?? ""}`.trim(),
            "LOGIN_PAGE_NOT_LOADED"
          );
        }

        await runStore.addLog(runId, "info", "Login sayfası başarıyla yüklendi.");
      } else if (decision.action.type === "login_with_env_credentials") {
        if (!loginPageLoaded) {
          throw new AppError(
            "Login sayfası yüklenmeden kullanıcı bilgileri doldurulamaz.",
            "LOGIN_PAGE_NOT_LOADED"
          );
        }
        await harness.performLogin(config.SKYSTUDIO_USERNAME, config.SKYSTUDIO_PASSWORD);
        await runStore.addLog(runId, "info", "Test kullanıcı bilgileri ile login denendi.");
      } else if (decision.action.type === "verify_success") {
        if (!loginPageLoaded) {
          throw new AppError("Login sayfası yüklenmediği için başarı doğrulanamaz.", "LOGIN_PAGE_NOT_LOADED");
        }
        const isSuccess = await harness.verifySuccess();
        if (isSuccess) {
          await runStore.addLog(runId, "info", "Login başarı göstergesi doğrulandı.");
          runStore.setSuccessVerified(runId, true);
          successVerified = true;
          shouldBreak = true;
        } else {
          const warningMessage =
            "Başarı göstergesi henüz tespit edilmedi. Run, doğrulama olmadan başarıya dönmez.";
          runStore.setWarning(runId, warningMessage);
          await runStore.addLog(runId, "warn", warningMessage);
        }
      } else if (decision.action.type === "wait") {
        await harness.wait(decision.action.ms);
        await runStore.addLog(runId, "info", `${decision.action.ms}ms beklendi.`);
      } else if (decision.action.type === "complete") {
        await runStore.addLog(
          runId,
          "warn",
          "Model 'complete' aksiyonu verdi. Başarı göstergesi doğrulanmadan run tamamlanmayacak."
        );
        if (decision.action.reason) {
          await runStore.addLog(runId, "warn", `Model complete notu: ${decision.action.reason}`);
        }
        if (!loginPageLoaded) {
          throw new AppError("Login sayfası yüklenmediği için complete güvenilir değil.", "LOGIN_PAGE_NOT_LOADED");
        }
        const isSuccess = await harness.verifySuccess();
        if (isSuccess) {
          await runStore.addLog(runId, "info", "Complete sonrası başarı göstergesi doğrulandı.");
          runStore.setSuccessVerified(runId, true);
          successVerified = true;
          shouldBreak = true;
        } else {
          const warningMessage = "Model complete verdi fakat başarı göstergesi bulunamadı.";
          runStore.setWarning(runId, warningMessage);
          await runStore.addLog(runId, "warn", warningMessage);
        }
      } else if (decision.action.type === "fail") {
        throw new AppError(decision.action.reason, "AGENT_FAILED_ACTION");
      }

      const postActionScreenshot = await harness.captureScreenshot(`step-${step}-post-action`);
      lastScreenshotPath = postActionScreenshot.relativePath;
      runStore.setScreenshot(runId, postActionScreenshot.relativePath);
      if (shouldBreak) {
        break;
      }
    }

    if (!loginPageLoaded) {
      throw new AppError("Login sayfası yüklenemediği için run başarıya çevrilemez.", "LOGIN_PAGE_NOT_LOADED");
    }

    if (!successVerified) {
      const verified = await harness.verifySuccess();
      if (verified) {
        successVerified = true;
        runStore.setSuccessVerified(runId, true);
        await runStore.addLog(runId, "info", "Final kontrol: başarı göstergesi doğrulandı.");
      } else {
        const warningMessage = "Final kontrolde başarı göstergesi bulunamadı.";
        runStore.setWarning(runId, warningMessage);
        await runStore.addLog(runId, "warn", warningMessage);
      }
    }

    if (!successVerified) {
      throw new AppError(
        "Login tamamlanamadı veya başarı göstergesi bulunamadı. Success durumu verilmedi.",
        "LOGIN_NOT_VERIFIED"
      );
    }

    if (modelParseErrorCount > 0) {
      const warningMessage =
        "Login doğrulandı ancak model çıktısı parse hataları nedeniyle fallback ile ilerledi.";
      runStore.setWarning(runId, warningMessage);
      await runStore.addLog(runId, "warn", warningMessage);
      await runStore.addLog(runId, "warn", "Final durum: WARNING (model parse hatası).");
      finalStatus = "warning";
      finalWarningMessage = warningMessage;
    } else if (fallbackUsed) {
      const warningMessage =
        "Login doğrulandı ancak süreçte fallback kullanıldı. Final durum warning olarak işaretlendi.";
      runStore.setWarning(runId, warningMessage);
      await runStore.addLog(runId, "warn", warningMessage);
      await runStore.addLog(runId, "warn", "Final durum: WARNING (fallback kullanıldı).");
      finalStatus = "warning";
      finalWarningMessage = warningMessage;
    } else {
      runStore.setWarning(runId, null);
      await runStore.addLog(runId, "info", "Agent run başarıyla tamamlandı.");
      finalStatus = "success";
    }
  } catch (error) {
    const message = errorToUserMessage(error);
    runStore.setError(runId, message);
    await runStore.addLog(runId, "error", message);
    finalErrorMessage = message;
    finalStatus = "error";
  } finally {
    if (harness) {
      try {
        const finalScreenshot = await harness.captureScreenshot("final");
        lastScreenshotPath = finalScreenshot.relativePath;
        runStore.setScreenshot(runId, finalScreenshot.relativePath);
        await runStore.addLog(runId, "info", `Final screenshot alındı: ${finalScreenshot.relativePath}`);
      } catch {
        if (!lastScreenshotPath) {
          runStore.setScreenshot(runId, null);
        }
      }

      if (tracePath) {
        const closeResult = await harness.close(tracePath);
        runStore.setTraceFile(runId, tracePath);
        await runStore.addLog(runId, "info", `Trace oluşturuldu: ${tracePath}`);
        if (closeResult.videoRelativePath) {
          runStore.setVideoFile(runId, closeResult.videoRelativePath);
          runStore.setVideoFileSize(runId, closeResult.videoFileSizeBytes);
          await runStore.addLog(
            runId,
            "info",
            `Video artifact oluşturuldu: ${closeResult.videoRelativePath}`
          );
          if (typeof closeResult.videoFileSizeBytes === "number") {
            await runStore.addLog(
              runId,
              "info",
              `Video dosya boyutu: ${closeResult.videoFileSizeBytes} bytes`
            );
          }
        } else if (closeResult.videoError) {
          await runStore.addLog(runId, "warn", closeResult.videoError);
          if (finalStatus === "success") {
            finalStatus = "warning";
            finalWarningMessage =
              "Test başarıyla bitti ancak video artifact finalize edilemedi. Logları kontrol edin.";
            runStore.setWarning(runId, finalWarningMessage);
          }
        } else {
          if (recordVideoEnabled) {
            const warningMessage = "Video kaydı etkin olmasına rağmen video artifact bulunamadı.";
            await runStore.addLog(runId, "warn", warningMessage);
            if (finalStatus === "success") {
              finalStatus = "warning";
              finalWarningMessage = warningMessage;
              runStore.setWarning(runId, warningMessage);
            }
          }
        }
      } else {
        await harness.close(buildArtifactRelativePath("traces", `${runId}.zip`));
      }
    }

    if (finalStatus === "error" && finalErrorMessage) {
      runStore.setError(runId, finalErrorMessage);
    }
    if (finalStatus === "warning") {
      runStore.setWarning(runId, finalWarningMessage ?? "Run warning ile tamamlandı.");
    }
    if (finalStatus === "success") {
      runStore.setWarning(runId, null);
    }
    runStore.setStatus(runId, finalStatus);
  }
}
