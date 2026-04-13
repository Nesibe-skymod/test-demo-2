import fs from "node:fs";
import path from "node:path";
import { runStateStore } from "@/src/runner/runStateStore";
import { BrowserHarness } from "@/src/harness/browserHarness";
import { getServerConfig } from "@/src/utils/env";
import { AppError, ManualInterventionRequiredError } from "@/src/utils/errors";
import { buildArtifactRelativePath } from "@/src/utils/fs";
import { OpenAIItemExecutor } from "@/src/agent/executor";
import { TestItemPlan } from "@/src/types/testPlan";
import { writeExecutorResponseArtifact } from "@/src/artifacts/evidenceCollector";

function toReadableError(error: unknown): string {
  if (error instanceof ManualInterventionRequiredError) {
    return error.message;
  }
  if (error instanceof AppError) {
    return `${error.code}: ${error.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Bilinmeyen hata";
}

type RunContext = {
  runId: string;
  harness: BrowserHarness;
  executor: OpenAIItemExecutor;
  loggedIn: boolean;
  wizardContext: {
    active: boolean;
    lastStepSignature: string | null;
    enteredAtItemId: string | null;
  };
  expectedAssistantName: string;
  expectedSystemPrompt: string;
};

type WizardStepKind =
  | "assistant_name"
  | "knowledge_upload"
  | "system_prompt"
  | "next_step"
  | "finish"
  | "other";

type ItemExecutionOutcome = {
  status: "completed" | "completed_unverified";
  reason: string;
};

type VerificationOutcome = {
  verified: boolean;
  reasons: string[];
};

function isDeterministicAssistantWizardStep(stepKind: WizardStepKind): boolean {
  return (
    stepKind === "assistant_name" ||
    stepKind === "knowledge_upload" ||
    stepKind === "system_prompt" ||
    stepKind === "next_step" ||
    stepKind === "finish"
  );
}

function itemText(item: TestItemPlan): string {
  return `${item.title} ${item.action} ${item.expectedHint}`.toLocaleLowerCase("tr-TR");
}

function classifyWizardStep(item: TestItemPlan): WizardStepKind {
  const text = itemText(item);

  if (/name|isim|ad\b|assistant adı|assistant adi/.test(text)) {
    return "assistant_name";
  }
  if (/knowledge|upload|yükle|yukle|dosya|pdf|xlsx|docx/.test(text)) {
    return "knowledge_upload";
  }
  if (/system prompt|prompt|talimat|instruction/.test(text)) {
    return "system_prompt";
  }
  if (/next|sonraki|devam|ileri/.test(text)) {
    return "next_step";
  }
  if (/finish|tamamla|oluştur|olustur|create assistant|kaydet/.test(text)) {
    return "finish";
  }
  return "other";
}

function extractAssistantName(item: TestItemPlan, fallbackValue: string): string {
  const text = `${item.title} ${item.action} ${item.expectedHint}`;
  const quoted = text.match(/["'`“”]([^"'`“”]{2,40})["'`“”]/);
  if (quoted?.[1]) {
    const candidate = quoted[1].trim();
    if (/fatih/i.test(candidate)) {
      return "Fatih";
    }
    return candidate;
  }

  if (/fatih/i.test(text)) {
    return "Fatih";
  }
  return fallbackValue;
}

function extractSystemPrompt(item: TestItemPlan, fallbackValue: string): string {
  const text = `${item.title} ${item.action} ${item.expectedHint}`;
  const quoted = text.match(/["'`“”]([^"'`“”]{1,120})["'`“”]/);
  if (quoted?.[1]) {
    const candidate = quoted[1].trim();
    if (/test/i.test(candidate)) {
      return "Test";
    }
    return candidate;
  }
  if (/test/i.test(text)) {
    return "Test";
  }
  return fallbackValue;
}

async function captureRunScreenshotSafe(
  runId: string,
  harness: BrowserHarness,
  label: string
): Promise<void> {
  try {
    const shot = await harness.captureScreenshot(label);
    runStateStore.setLatestScreenshot(runId, shot.relativePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bilinmeyen screenshot hatası";
    await runStateStore.addRunLog(runId, "warn", `run screenshot atlandı (${label}): ${message}`);
  }
}

async function captureItemScreenshotSafe(
  runId: string,
  itemId: string,
  harness: BrowserHarness,
  label: string
): Promise<void> {
  try {
    const shot = await harness.captureScreenshot(label);
    runStateStore.setLatestScreenshot(runId, shot.relativePath, itemId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bilinmeyen screenshot hatası";
    await runStateStore.addItemStepLog(runId, itemId, "warn", `screenshot atlandı (${label}): ${message}`);
  }
}

async function runLoginFlow(context: RunContext, item: TestItemPlan): Promise<void> {
  const config = getServerConfig();
  const { runId, harness } = context;

  await runStateStore.addItemStepLog(runId, item.id, "info", "Login adımı başlıyor.");

  await captureItemScreenshotSafe(runId, item.id, harness, `${item.id}-before-login-navigate`);

  const navigation = await harness.navigateToLogin(config.PLAYWRIGHT_NAVIGATION_TIMEOUT_MS_INT);
  await runStateStore.addItemStepLog(
    runId,
    item.id,
    navigation.loaded ? "info" : "warn",
    `Login navigation: loaded=${navigation.loaded}, timeout=${navigation.timeoutOccurred}, url=${navigation.finalUrl || "-"}, title=${navigation.finalTitle || "-"}, suspected_white_screen=${navigation.suspectedWhiteScreen}`
  );

  await captureItemScreenshotSafe(
    runId,
    item.id,
    harness,
    navigation.loaded ? `${item.id}-after-login-navigate` : `${item.id}-login-navigate-failed`
  );

  if (!navigation.loaded) {
    throw new AppError(
      `Login sayfası yüklenemedi. ${navigation.timeoutOccurred ? "page.goto timeout oluştu." : ""} ${navigation.errorMessage ?? ""}`.trim(),
      "LOGIN_PAGE_NOT_LOADED"
    );
  }

  await harness.performLogin(config.SKYSTUDIO_USERNAME, config.SKYSTUDIO_PASSWORD);
  await runStateStore.addItemStepLog(runId, item.id, "info", "Login formu test hesabı ile gönderildi.");

  await captureItemScreenshotSafe(runId, item.id, harness, `${item.id}-post-login-submit`);

  const success = await harness.verifySuccess();
  if (!success) {
    throw new AppError(
      "Login sonrası success indicator doğrulanamadı. Yanlış bilgi, 2FA veya beklenmeyen akış olabilir.",
      "LOGIN_NOT_VERIFIED"
    );
  }

  await runStateStore.addItemStepLog(runId, item.id, "info", "Success indicator doğrulandı.");
  context.loggedIn = true;
}

async function navigateToRequiredSurface(context: RunContext, item: TestItemPlan): Promise<void> {
  const config = getServerConfig();
  const { runId, harness } = context;

  if (!item.precondition.requiredSurface || item.precondition.requiredSurface === "generic") {
    return;
  }

  if (item.precondition.requiredSurface === "login") {
    return;
  }

  let navigationResult:
    | Awaited<ReturnType<BrowserHarness["goToChat"]>>
    | Awaited<ReturnType<BrowserHarness["goToAssistant"]>>
    | Awaited<ReturnType<BrowserHarness["goToWorkflow"]>>
    | Awaited<ReturnType<BrowserHarness["goToIntegrations"]>>;

  if (item.precondition.requiredSurface === "chat") {
    navigationResult = await harness.goToChat({
      fallbackUrl: config.SKYSTUDIO_CHAT_URL,
      navigationTimeoutMs: config.PLAYWRIGHT_NAVIGATION_TIMEOUT_MS_INT
    });
  } else if (item.precondition.requiredSurface === "assistant") {
    navigationResult = await harness.goToAssistant({
      fallbackUrl: config.SKYSTUDIO_ASSISTANT_URL,
      navigationTimeoutMs: config.PLAYWRIGHT_NAVIGATION_TIMEOUT_MS_INT
    });
  } else if (item.precondition.requiredSurface === "workflow") {
    navigationResult = await harness.goToWorkflow({
      fallbackUrl: config.SKYSTUDIO_WORKFLOW_URL,
      navigationTimeoutMs: config.PLAYWRIGHT_NAVIGATION_TIMEOUT_MS_INT
    });
  } else if (item.precondition.requiredSurface === "integrations") {
    navigationResult = await harness.goToIntegrations({
      fallbackUrl: config.SKYSTUDIO_IFRAME_URL,
      navigationTimeoutMs: config.PLAYWRIGHT_NAVIGATION_TIMEOUT_MS_INT
    });
  } else {
    return;
  }

  runStateStore.addNavigationDiagnostic(runId, {
    surface: navigationResult.surface,
    attempt: navigationResult.attempt,
    finalResult: navigationResult.finalResult,
    errorIfAny: navigationResult.errorIfAny
  });

  for (const debugLog of navigationResult.debugLogs) {
    await runStateStore.addItemStepLog(runId, item.id, "info", `nav_debug: ${debugLog}`);
  }

  await runStateStore.addItemStepLog(
    runId,
    item.id,
    navigationResult.finalResult === "success" ? "info" : "error",
    `surface=${navigationResult.surface} attempt=${navigationResult.attempt} final_result=${navigationResult.finalResult} error_if_any=${navigationResult.errorIfAny ?? "-"}`
  );

  if (navigationResult.surface === "assistant") {
    if (navigationResult.beforeClickScreenshotPath) {
      await runStateStore.addItemStepLog(
        runId,
        item.id,
        navigationResult.finalResult === "error" ? "warn" : "info",
        `assistant click öncesi screenshot: ${navigationResult.beforeClickScreenshotPath}`
      );
    }
    if (navigationResult.afterClickScreenshotPath) {
      await runStateStore.addItemStepLog(
        runId,
        item.id,
        navigationResult.finalResult === "error" ? "warn" : "info",
        `assistant click sonrası screenshot: ${navigationResult.afterClickScreenshotPath}`
      );
      runStateStore.setLatestScreenshot(runId, navigationResult.afterClickScreenshotPath, item.id);
    }
  }

  if (navigationResult.finalResult === "error") {
    throw new AppError(
      `Yüzey navigation başarısız: ${navigationResult.errorIfAny ?? "bilinmeyen hata"}`,
      "SURFACE_NAVIGATION_FAILED"
    );
  }

  await captureItemScreenshotSafe(runId, item.id, harness, `${item.id}-surface-${navigationResult.surface}`);
}

async function ensureRequiredSurfaceWithWizardContext(
  context: RunContext,
  item: TestItemPlan
): Promise<void> {
  const requiredSurface = item.precondition.requiredSurface;
  if (!requiredSurface || requiredSurface === "generic") {
    return;
  }

  if (requiredSurface !== "assistant") {
    if (context.wizardContext.active) {
      context.wizardContext.active = false;
      context.wizardContext.lastStepSignature = null;
      context.wizardContext.enteredAtItemId = null;
      await runStateStore.addItemStepLog(
        context.runId,
        item.id,
        "info",
        "Wizard context kapatıldı: assistant dışı surface item işleniyor."
      );
    }
    await navigateToRequiredSurface(context, item);
    return;
  }

  const wizardStateBefore = await context.harness.getAssistantWizardState();
  if (context.wizardContext.active && wizardStateBefore.active) {
    context.wizardContext.lastStepSignature = wizardStateBefore.stepSignature;
    await runStateStore.addItemStepLog(
      context.runId,
      item.id,
      "info",
      "Navigation yapılmadı çünkü wizard context aktif ve sayfa wizard içinde."
    );
    return;
  }

  if (context.wizardContext.active && !wizardStateBefore.active) {
    context.wizardContext.active = false;
    context.wizardContext.lastStepSignature = null;
    context.wizardContext.enteredAtItemId = null;
    await runStateStore.addItemStepLog(
      context.runId,
      item.id,
      "warn",
      "Wizard context aktifti ancak wizard dışına çıkılmış görünüyor. Assistant navigation yeniden denenecek."
    );
  }

  await navigateToRequiredSurface(context, item);

  const wizardStateAfter = await context.harness.getAssistantWizardState();
  if (wizardStateAfter.active) {
    context.wizardContext.active = true;
    context.wizardContext.lastStepSignature = wizardStateAfter.stepSignature;
    if (!context.wizardContext.enteredAtItemId) {
      context.wizardContext.enteredAtItemId = item.id;
    }
    await runStateStore.addItemStepLog(
      context.runId,
      item.id,
      "info",
      `Wizard context aktif edildi. step_signature=${wizardStateAfter.stepSignature}`
    );
  }
}

function validateRequiredFiles(item: TestItemPlan): string[] {
  const missing: string[] = [];
  for (const required of item.requiredFiles) {
    const absolutePath = path.resolve(process.cwd(), required.path);
    if (!fs.existsSync(absolutePath)) {
      missing.push(required.path);
    }
  }
  return missing;
}

async function applyAssistantWizardAction(
  context: RunContext,
  item: TestItemPlan,
  stepKind: WizardStepKind
): Promise<VerificationOutcome> {
  const { runId, harness } = context;
  const reasons: string[] = [];
  let verified = true;

  if (stepKind === "assistant_name") {
    const expectedName = extractAssistantName(item, context.expectedAssistantName);
    context.expectedAssistantName = expectedName;
    const filled = await harness.fillAssistantName(expectedName);
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      filled ? "info" : "warn",
      filled
        ? `Assistant name alanı dolduruldu: ${expectedName}`
        : `Assistant name alanı doldurulamadı. Beklenen değer: ${expectedName}`
    );
    if (!filled) {
      verified = false;
      reasons.push(`assistant_name_fill_failed(expected=${expectedName})`);
    }
  }

  if (stepKind === "knowledge_upload") {
    if (item.requiredFiles.length === 0) {
      await runStateStore.addItemStepLog(
        runId,
        item.id,
        "warn",
        "Knowledge upload adımı için requiredFiles tanımlı değil."
      );
      verified = false;
      reasons.push("knowledge_upload_required_files_missing");
    } else {
      let uploadedCount = 0;
      for (const requiredFile of item.requiredFiles) {
        const absolutePath = path.resolve(process.cwd(), requiredFile.path);
        const uploaded = await harness.uploadFirstVisibleFileInput(absolutePath);
        await runStateStore.addItemStepLog(
          runId,
          item.id,
          uploaded ? "info" : "warn",
          uploaded
            ? `Fixture dosyası input'a verildi: ${requiredFile.path}`
            : `Dosya input bulunamadı, upload atlandı: ${requiredFile.path}`
        );
        if (uploaded) {
          uploadedCount += 1;
          await harness.wait(900);
        }
      }

      if (uploadedCount === 0) {
        verified = false;
        reasons.push("knowledge_upload_input_not_found");
      }
    }
  }

  if (stepKind === "system_prompt") {
    const expectedPrompt = extractSystemPrompt(item, context.expectedSystemPrompt);
    context.expectedSystemPrompt = expectedPrompt;
    const filled = await harness.fillSystemPrompt(expectedPrompt);
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      filled ? "info" : "warn",
      filled
        ? `System prompt alanı dolduruldu: ${expectedPrompt}`
        : `System prompt alanı doldurulamadı. Beklenen değer: ${expectedPrompt}`
    );
    if (!filled) {
      verified = false;
      reasons.push(`system_prompt_fill_failed(expected=${expectedPrompt})`);
    }
  }

  if (stepKind === "next_step") {
    if (!context.wizardContext.lastStepSignature) {
      const stateBefore = await harness.getAssistantWizardState();
      context.wizardContext.lastStepSignature = stateBefore.stepSignature;
      await runStateStore.addItemStepLog(
        runId,
        item.id,
        "info",
        `Wizard step signature hazırlandı: ${stateBefore.stepSignature}`
      );
    }
    const nextClicked = await harness.clickWizardNext();
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      nextClicked ? "info" : "warn",
      nextClicked
        ? "Wizard Next/Devam butonuna tıklandı."
        : "Wizard Next/Devam butonu bulunamadı veya tıklanamadı."
    );
    if (!nextClicked) {
      verified = false;
      reasons.push("wizard_next_click_failed");
    }
  }

  if (stepKind === "finish") {
    const finishClicked = await harness.clickWizardFinish();
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      finishClicked ? "info" : "warn",
      finishClicked
        ? "Wizard Finish/Create butonuna tıklandı."
        : "Wizard Finish/Create butonu bulunamadı veya tıklanamadı."
    );
    if (!finishClicked) {
      verified = false;
      reasons.push("wizard_finish_click_failed");
    }
  }

  return { verified, reasons };
}

async function verifyAssistantWizardStep(context: RunContext, item: TestItemPlan): Promise<VerificationOutcome> {
  const { runId, harness } = context;
  const reasons: string[] = [];
  let verified = true;
  const stepKind = classifyWizardStep(item);

  if (stepKind === "assistant_name") {
    const expectedName = extractAssistantName(item, context.expectedAssistantName);
    context.expectedAssistantName = expectedName;
    const nameOk = await harness.verifyAssistantName(expectedName);
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      nameOk ? "info" : "warn",
      nameOk
        ? `Assistant name doğrulandı: ${expectedName}`
        : `Assistant name doğrulanamadı. Beklenen değer: ${expectedName}`
    );
    if (!nameOk) {
      verified = false;
      reasons.push(`assistant_name_verify_failed(expected=${expectedName})`);
    }
  } else if (stepKind === "knowledge_upload") {
    const fileNames = item.requiredFiles.map((f) => path.basename(f.path));
    const knowledgeOk = await harness.verifyKnowledgeUpload(fileNames);
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      knowledgeOk ? "info" : "warn",
      knowledgeOk
        ? `Knowledge upload UI doğrulandı (dosyalar: ${fileNames.join(", ") || "-"})`
        : `Knowledge upload UI doğrulanamadı (dosyalar: ${fileNames.join(", ") || "-"})`
    );
    if (!knowledgeOk) {
      verified = false;
      reasons.push("knowledge_upload_verify_failed");
    }
  } else if (stepKind === "system_prompt") {
    const expectedPrompt = extractSystemPrompt(item, context.expectedSystemPrompt);
    context.expectedSystemPrompt = expectedPrompt;
    const promptOk = await harness.verifySystemPrompt(expectedPrompt);
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      promptOk ? "info" : "warn",
      promptOk
        ? `System prompt doğrulandı: ${expectedPrompt}`
        : `System prompt doğrulanamadı. Beklenen değer: ${expectedPrompt}`
    );
    if (!promptOk) {
      verified = false;
      reasons.push(`system_prompt_verify_failed(expected=${expectedPrompt})`);
    }
  } else if (stepKind === "next_step") {
    const stepProgress = await harness.verifyWizardStepProgress(context.wizardContext.lastStepSignature);
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      stepProgress.changed ? "info" : "warn",
      stepProgress.changed
        ? `Wizard next-step doğrulandı. signature değişti.`
        : `Wizard next-step doğrulanamadı. signature değişmedi.`
    );
    context.wizardContext.lastStepSignature = stepProgress.currentSignature;
    if (!stepProgress.changed) {
      verified = false;
      reasons.push("wizard_next_step_verify_failed");
    }
  } else if (stepKind === "finish") {
    const finishOk = await harness.verifyAssistantFinish(context.expectedAssistantName);
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      finishOk ? "info" : "warn",
      finishOk
        ? `Finish doğrulandı. Assistant görünür: ${context.expectedAssistantName}`
        : `Finish doğrulanamadı. Assistant görünür değil: ${context.expectedAssistantName}`
    );
    if (finishOk) {
      context.wizardContext.active = false;
      context.wizardContext.lastStepSignature = null;
      context.wizardContext.enteredAtItemId = null;
    } else {
      verified = false;
      reasons.push("wizard_finish_verify_failed");
    }
  }

  return { verified, reasons };
}

async function executePlaybook(context: RunContext, item: TestItemPlan): Promise<VerificationOutcome> {
  const { runId, harness } = context;
  const reasons: string[] = [];
  let verified = true;
  const stepKind = item.surface === "assistant" ? classifyWizardStep(item) : "other";

  if (item.surface === "assistant" && isDeterministicAssistantWizardStep(stepKind)) {
    const actionOutcome = await applyAssistantWizardAction(context, item, stepKind);
    if (!actionOutcome.verified) {
      verified = false;
      reasons.push(...actionOutcome.reasons);
    }
  }

  await harness.wait(900);

  if (item.surface === "assistant" && isDeterministicAssistantWizardStep(stepKind)) {
    const expectedFound = await harness.textExists(item.expectedHint);
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      expectedFound ? "info" : "warn",
      expectedFound
        ? `Expected hint tespit edildi: ${item.expectedHint}`
        : "Expected hint doğrudan bulunamadı; wizard adımlarında metin yerine deterministic verify kullanılıyor."
    );
  } else {
    const expectedFound = await harness.textExists(item.expectedHint);
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      expectedFound ? "info" : "warn",
      expectedFound
        ? `Expected hint tespit edildi: ${item.expectedHint}`
        : `Expected hint doğrudan bulunamadı: ${item.expectedHint}`
    );

    if (!expectedFound) {
      verified = false;
      reasons.push("expected_hint_not_found");
    }
  }

  if (item.surface === "assistant") {
    const wizardVerification = await verifyAssistantWizardStep(context, item);
    if (!wizardVerification.verified) {
      verified = false;
      reasons.push(...wizardVerification.reasons);
    }
  }

  runStateStore.addItemEvidenceNote(
    runId,
    item.id,
    verified
      ? `Adım doğrulandı. expected_hint=${item.expectedHint}`
      : `Adım unverified. nedenler=${reasons.join("; ")}`
  );

  return { verified, reasons };
}

async function executeSingleItem(context: RunContext, item: TestItemPlan): Promise<ItemExecutionOutcome> {
  const { runId, harness, executor } = context;
  await harness.assertNoManualInterventionRequired();

  if (item.precondition.requiresLogin && !context.loggedIn) {
    await runLoginFlow(context, item);
  }

  if (item.surface === "login") {
    await runLoginFlow(context, item);
    return {
      status: "completed",
      reason: "login_verified"
    };
  }

  await ensureRequiredSurfaceWithWizardContext(context, item);

  const missingFiles = validateRequiredFiles(item);
  if (missingFiles.length > 0) {
    throw new AppError(`Fixture dosyaları eksik: ${missingFiles.join(", ")}`, "REQUIRED_FILES_MISSING");
  }

  const pageState = await harness.getPageState();
  const decision = await executor.decide(item, pageState);
  runStateStore.addUsage(runId, "executor", decision.usage, item.id);

  if (decision.rawOutput) {
    const responsePath = await writeExecutorResponseArtifact(runId, item.id, decision.rawOutput);
    runStateStore.addResponseArtifact(runId, item.id, responsePath);
    await runStateStore.addItemStepLog(runId, item.id, "info", `Executor response kaydedildi: ${responsePath}`);
  }

  await runStateStore.addItemStepLog(
    runId,
    item.id,
    decision.source === "model" ? "info" : "warn",
    `Executor decision: source=${decision.source}, action=${decision.action}, parse_error=${decision.parseError ?? "-"}`
  );
  await runStateStore.addItemStepLog(runId, item.id, "info", `Executor notes: ${decision.notes}`);

  if (decision.action === "wait") {
    await harness.wait(decision.waitMs ?? 1000);
  } else if (decision.action === "verify_text" && decision.verifyText) {
    const exists = await harness.textExists(decision.verifyText);
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      exists ? "info" : "warn",
      exists
        ? `verify_text bulundu: ${decision.verifyText}`
        : `verify_text bulunamadı: ${decision.verifyText}`
    );
  }

  const verification = await executePlaybook(context, item);
  if (item.surface === "assistant") {
    const wizardState = await harness.getAssistantWizardState();
    if (wizardState.active) {
      context.wizardContext.active = true;
      context.wizardContext.lastStepSignature = wizardState.stepSignature;
      if (!context.wizardContext.enteredAtItemId) {
        context.wizardContext.enteredAtItemId = item.id;
      }
    } else if (context.wizardContext.active) {
      context.wizardContext.active = false;
      context.wizardContext.lastStepSignature = null;
      context.wizardContext.enteredAtItemId = null;
      await runStateStore.addItemStepLog(
        runId,
        item.id,
        "info",
        "Wizard context otomatik kapatıldı: wizard state artık aktif değil."
      );
    }
  }
  if (!verification.verified) {
    const reason = verification.reasons.join("; ");
    await runStateStore.addItemStepLog(
      runId,
      item.id,
      "warn",
      `verify_failed: ${reason}`
    );
    return {
      status: "completed_unverified",
      reason
    };
  }

  await runStateStore.addItemStepLog(runId, item.id, "info", "verify_success: adım doğrulandı.");
  return {
    status: "completed",
    reason: "verified"
  };
}

export async function executePlannedRun(runId: string): Promise<void> {
  const run = runStateStore.get(runId);
  if (!run || !run.plan) {
    runStateStore.finishRun(runId, "error", "Run veya plan bulunamadı.");
    return;
  }

  const config = getServerConfig();
  const tracePath = buildArtifactRelativePath("traces", `${runId}.zip`);

  const harness = new BrowserHarness({
    runId,
    baseUrl: config.SKYSTUDIO_BASE_URL,
    loginUrl: config.SKYSTUDIO_LOGIN_URL,
    successIndicatorText: config.SKYSTUDIO_SUCCESS_INDICATOR_TEXT,
    headless: config.PLAYWRIGHT_HEADLESS_BOOL,
    recordVideo: config.PLAYWRIGHT_RECORD_VIDEO_BOOL,
    videoDir: config.PLAYWRIGHT_VIDEO_DIR_EFFECTIVE
  });

  const executor = new OpenAIItemExecutor(config.OPENAI_API_KEY, config.OPENAI_MODEL);
  const context: RunContext = {
    runId,
    harness,
    executor,
    loggedIn: false,
    wizardContext: {
      active: false,
      lastStepSignature: null,
      enteredAtItemId: null
    },
    expectedAssistantName: "Fatih",
    expectedSystemPrompt: "Test"
  };

  let fatalError: string | null = null;

  try {
    await runStateStore.addRunLog(runId, "info", "Runner başlatıldı.");
    await runStateStore.addRunLog(
      runId,
      "info",
      `Browser ${config.PLAYWRIGHT_HEADLESS_BOOL ? "headless" : "visible"} modda başlatılıyor.`
    );
    await runStateStore.addRunLog(
      runId,
      "info",
      `Video kayıt: ${config.PLAYWRIGHT_RECORD_VIDEO_BOOL ? "enabled" : "disabled"}`
    );

    await harness.start();
    await captureRunScreenshotSafe(runId, harness, "run-initial");

    for (const item of run.plan.testItems) {
      runStateStore.setCurrentItem(runId, item.id);
      runStateStore.setItemExecutionStatus(runId, item.id, "running");
      await runStateStore.addRunLog(runId, "info", `Item başlatıldı: ${item.id} - ${item.title}`);

      try {
        await captureItemScreenshotSafe(runId, item.id, harness, `${item.id}-before`);

        const outcome = await executeSingleItem(context, item);

        await captureItemScreenshotSafe(runId, item.id, harness, `${item.id}-after`);

        runStateStore.setItemExecutionStatus(runId, item.id, outcome.status);
        if (outcome.status === "completed_unverified") {
          await runStateStore.addRunLog(
            runId,
            "warn",
            `Item completed_unverified: ${item.id} | reason=${outcome.reason}`
          );
        } else {
          await runStateStore.addRunLog(runId, "info", `Item tamamlandı: ${item.id}`);
        }
      } catch (itemError) {
        const readable = toReadableError(itemError);
        runStateStore.setItemExecutionStatus(runId, item.id, "error");
        await runStateStore.addItemStepLog(runId, item.id, "error", readable);
        await runStateStore.addRunLog(runId, "error", `Item hata verdi (${item.id}): ${readable}`);

        // Kritik manuel müdahale durumunda sonraki adımlara geçme.
        if (itemError instanceof ManualInterventionRequiredError) {
          throw itemError;
        }
      }
    }
  } catch (error) {
    fatalError = toReadableError(error);
    await runStateStore.addRunLog(runId, "error", `Runner fatal hata: ${fatalError}`);
  } finally {
    await captureRunScreenshotSafe(runId, harness, "run-final");

    const closeResult = await harness.close(tracePath);
    runStateStore.setTraceFile(runId, tracePath);
    await runStateStore.addRunLog(runId, "info", `Trace artifact: ${tracePath}`);

    if (closeResult.videoRelativePath) {
      runStateStore.setVideoArtifact(runId, closeResult.videoRelativePath, closeResult.videoFileSizeBytes);
      await runStateStore.addRunLog(runId, "info", `Video artifact: ${closeResult.videoRelativePath}`);
      if (typeof closeResult.videoFileSizeBytes === "number") {
        await runStateStore.addRunLog(
          runId,
          "info",
          `Video dosya boyutu: ${closeResult.videoFileSizeBytes} bytes`
        );
      }
    } else {
      runStateStore.setVideoArtifact(runId, null, closeResult.videoFileSizeBytes);
      await runStateStore.addRunLog(
        runId,
        "warn",
        closeResult.videoError ?? "Video artifact üretilemedi veya bulunamadı."
      );
    }

    if (fatalError) {
      runStateStore.finishRun(runId, "error", fatalError);
    } else {
      runStateStore.finishRun(runId, "done");
      await runStateStore.addRunLog(runId, "info", "Run tamamlandı.");
    }
  }
}
