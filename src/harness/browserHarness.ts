import path from "node:path";
import fs from "node:fs/promises";
import { Browser, BrowserContext, BrowserContextOptions, Locator, Page, chromium } from "playwright";
import {
  getArtifactsRoot,
  ensurePathInsideArtifacts,
  buildArtifactRelativePath,
  ensureArtifactDirectories,
  resolveArtifactPath,
  sanitizeFileName,
  resolveVideoDirectory
} from "@/src/utils/fs";
import { PageState } from "@/src/types/agent";
import { ManualInterventionRequiredError } from "@/src/utils/errors";

type HarnessConfig = {
  runId: string;
  baseUrl: string;
  loginUrl: string;
  successIndicatorText: string;
  headless: boolean;
  recordVideo: boolean;
  videoDir: string;
};

type ScreenshotResult = {
  relativePath: string;
  base64: string;
};

export type NavigationResult = {
  loaded: boolean;
  attempts: number;
  timeoutOccurred: boolean;
  finalUrl: string;
  finalTitle: string;
  errorMessage: string | null;
  suspectedWhiteScreen: boolean;
};

export type SurfaceNavigationResult = {
  surface: "chat" | "assistant" | "workflow" | "integrations";
  attempt: "ui" | "url_fallback";
  finalResult: "success" | "error";
  errorIfAny: string | null;
  finalUrl: string;
  finalTitle: string;
  debugLogs: string[];
  beforeClickScreenshotPath: string | null;
  afterClickScreenshotPath: string | null;
};

export type AssistantWizardState = {
  active: boolean;
  stepSignature: string;
  hints: string[];
};

type SurfaceProfile = {
  surface: "chat" | "assistant" | "workflow" | "integrations";
  menuKeywords: string[];
  headingHints: string[];
  urlHints: string[];
};

const SURFACE_PROFILES: Record<SurfaceProfile["surface"], SurfaceProfile> = {
  chat: {
    surface: "chat",
    menuKeywords: ["chat", "sohbet"],
    headingHints: ["chat", "sohbet"],
    urlHints: ["chat", "conversation"]
  },
  assistant: {
    surface: "assistant",
    menuKeywords: ["assistant", "asistan"],
    headingHints: ["assistant", "asistan"],
    urlHints: ["assistant"]
  },
  workflow: {
    surface: "workflow",
    menuKeywords: ["workflow", "workflows", "akış", "is akisi", "iş akışı"],
    headingHints: ["workflow", "akış", "iş akışı"],
    urlHints: ["workflow"]
  },
  integrations: {
    surface: "integrations",
    menuKeywords: ["integrations", "integration", "entegrasyon", "iframe", "script", "publish"],
    headingHints: ["integrations", "integration", "entegrasyon", "iframe", "script", "publish"],
    urlHints: ["integration", "iframe", "script"]
  }
};

export class BrowserHarness {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private screenshotCounter = 0;

  constructor(private readonly config: HarnessConfig) {}

  async start(): Promise<void> {
    await ensureArtifactDirectories();

    this.browser = await chromium.launch({
      headless: this.config.headless,
      slowMo: this.config.headless ? 0 : 180,
      args: this.config.headless ? [] : ["--start-maximized"]
    });

    const contextOptions: BrowserContextOptions = {
      viewport: this.config.headless ? { width: 1440, height: 900 } : null
    };

    if (this.config.recordVideo) {
      const videoDirAbsolute = resolveVideoDirectory(this.config.videoDir);
      await fs.mkdir(videoDirAbsolute, { recursive: true });
      contextOptions.recordVideo = {
        dir: videoDirAbsolute,
        size: { width: 1280, height: 720 }
      };
    }

    this.context = await this.browser.newContext(contextOptions);
    this.context.setDefaultTimeout(30_000);
    await this.context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    this.page = await this.context.newPage();
    await this.page.bringToFront().catch(() => null);
  }

  async navigateToLogin(navigationTimeoutMs: number): Promise<NavigationResult> {
    return this.navigateToUrl(this.config.loginUrl, navigationTimeoutMs);
  }

  async navigateToUrl(url: string, navigationTimeoutMs: number): Promise<NavigationResult> {
    const page = this.requirePage();
    const maxAttempts = 3;
    let timeoutOccurred = false;
    let lastErrorMessage: string | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await page.goto(url, {
          // `commit` daha toleranslıdır; bazı SPA sayfalar domcontentloaded'da takılabiliyor.
          waitUntil: "commit",
          timeout: navigationTimeoutMs
        });

        await page
          .waitForLoadState("domcontentloaded", {
            timeout: Math.max(5_000, Math.floor(navigationTimeoutMs / 3))
          })
          .catch(() => null);

        await page
          .waitForLoadState("networkidle", {
            timeout: Math.max(5000, Math.floor(navigationTimeoutMs / 3))
          })
          .catch(() => null);

        const state = await this.inspectNavigationState(url);
        if (!state.finalUrl || state.finalUrl.startsWith("about:blank")) {
          throw new Error(`Geçersiz hedef URL (${state.finalUrl || "boş"}).`);
        }

        if (!state.loaded) {
          throw new Error(state.reason);
        }

        return {
          loaded: true,
          attempts: attempt,
          timeoutOccurred,
          finalUrl: state.finalUrl,
          finalTitle: state.finalTitle,
          errorMessage: null,
          suspectedWhiteScreen: state.suspectedWhiteScreen
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Bilinmeyen navigation hatası.";
        lastErrorMessage = message;
        if (/timeout/i.test(message)) {
          timeoutOccurred = true;
        }

        if (attempt < maxAttempts) {
          await page.waitForTimeout(1400);
        }
      }
    }

    const state = await this.inspectNavigationState(url);
    const fallbackLoaded = state.loaded;
    const fallbackError =
      lastErrorMessage ??
      (fallbackLoaded ? null : state.reason || "Sayfa yüklenemedi.");

    return {
      loaded: fallbackLoaded,
      attempts: maxAttempts,
      timeoutOccurred,
      finalUrl: state.finalUrl,
      finalTitle: state.finalTitle,
      errorMessage: fallbackError,
      suspectedWhiteScreen: state.suspectedWhiteScreen
    };
  }

  async wait(ms: number): Promise<void> {
    const page = this.requirePage();
    await page.waitForTimeout(ms);
  }

  async performLogin(username: string, password: string): Promise<void> {
    const page = this.requirePage();

    const usernameSelector = await this.findFirstVisibleSelector([
      "input[name='email']",
      "input[type='email']",
      "input[name='username']",
      "input[name='user']",
      "input[id*='email' i]",
      "input[id*='user' i]",
      "input[placeholder*='mail' i]",
      "input[placeholder*='kullan' i]",
      "input[type='text']"
    ]);

    if (!usernameSelector) {
      throw new Error("Kullanıcı adı alanı bulunamadı.");
    }

    const passwordSelector = await this.findFirstVisibleSelector([
      "input[name='password']",
      "input[type='password']",
      "input[id*='password' i]",
      "input[placeholder*='password' i]",
      "input[placeholder*='şifre' i]"
    ]);

    if (!passwordSelector) {
      throw new Error("Şifre alanı bulunamadı.");
    }

    await page.locator(usernameSelector).first().fill(username);
    await page.locator(passwordSelector).first().fill(password);

    const submitSelector = await this.findFirstVisibleSelector([
      "button[type='submit']",
      "input[type='submit']",
      "button:has-text('Log in')",
      "button:has-text('Login')",
      "button:has-text('Sign in')",
      "button:has-text('Giriş')",
      "button:has-text('Giris')"
    ]);

    if (submitSelector) {
      await Promise.allSettled([
        page.waitForLoadState("domcontentloaded", { timeout: 10_000 }),
        page.locator(submitSelector).first().click()
      ]);
    } else {
      await page.keyboard.press("Enter");
      await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => null);
    }

    await page.waitForTimeout(1200);
  }

  async verifySuccess(): Promise<boolean> {
    const page = this.requirePage();
    const selector = `text=${this.config.successIndicatorText}`;
    const locator = page.locator(selector).first();

    if ((await locator.count()) > 0) {
      const visible = await locator.isVisible().catch(() => false);
      if (visible) {
        return true;
      }
    }

    const bodyText = await page.locator("body").innerText().catch(() => "");
    return bodyText.includes(this.config.successIndicatorText);
  }

  async textExists(text: string): Promise<boolean> {
    if (!text.trim()) {
      return false;
    }
    const page = this.requirePage();
    const locator = page.locator(`text=${text}`).first();
    if ((await locator.count()) > 0) {
      return locator.isVisible().catch(() => false);
    }
    const bodyText = await page.locator("body").innerText().catch(() => "");
    return bodyText.includes(text);
  }

  async getAssistantWizardState(): Promise<AssistantWizardState> {
    const page = this.requirePage();
    const bodyText = (await page.locator("body").innerText().catch(() => "")).toLowerCase();
    const title = (await page.title().catch(() => "")).toLowerCase();
    const url = page.url().toLowerCase();

    const hints: string[] = [];
    const hasDialog = await this.pageHasAnyVisibleSelectors(["[role='dialog']", "[aria-modal='true']"]);
    const hasNextButton = await this.pageHasAnyVisibleSelectors([
      "button:has-text('Next')",
      "button:has-text('Sonraki')",
      "button:has-text('Devam')"
    ]);
    const hasFinishButton = await this.pageHasAnyVisibleSelectors([
      "button:has-text('Finish')",
      "button:has-text('Tamamla')",
      "button:has-text('Create')",
      "button:has-text('Oluştur')"
    ]);
    const hasStepIndicator = await this.pageHasAnyVisibleSelectors([
      "[aria-current='step']",
      "[data-testid*='step' i]",
      "[class*='step' i]"
    ]);

    if (hasDialog) hints.push("dialog");
    if (hasNextButton) hints.push("next_btn");
    if (hasFinishButton) hints.push("finish_btn");
    if (hasStepIndicator) hints.push("step_indicator");
    if (bodyText.includes("assistant")) hints.push("assistant_text");
    if (bodyText.includes("wizard")) hints.push("wizard_text");

    const active =
      hasDialog ||
      hasNextButton ||
      hasFinishButton ||
      hasStepIndicator ||
      (url.includes("assistant") && (bodyText.includes("create") || bodyText.includes("oluştur")));

    const activeStepText = await this.getFirstVisibleInnerText([
      "[aria-current='step']",
      "[data-testid*='step' i]",
      "[class*='step-active' i]",
      "h1",
      "h2"
    ]);
    const stepSignature = `${url}|${title}|${activeStepText || "-"}|${hints.join(",")}`;

    return { active, stepSignature, hints };
  }

  async verifyAssistantName(expectedName: string): Promise<boolean> {
    const page = this.requirePage();
    const normalizedExpected = expectedName.trim().toLowerCase();
    const candidateSelectors = [
      "input[name='name']",
      "input[id*='name' i]",
      "input[placeholder*='name' i]",
      "input[placeholder*='isim' i]",
      "input[type='text']"
    ];

    for (const selector of candidateSelectors) {
      const locator = page.locator(selector).first();
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }
      const value = ((await locator.inputValue().catch(() => "")) || "").trim().toLowerCase();
      if (value === normalizedExpected) {
        return true;
      }
    }

    const bodyText = await page.locator("body").innerText().catch(() => "");
    return bodyText.toLowerCase().includes(normalizedExpected);
  }

  async fillAssistantName(name: string): Promise<boolean> {
    const page = this.requirePage();
    const normalizedExpected = name.trim().toLowerCase();
    const candidateLocators: Locator[] = [
      page.getByLabel(/assistant\s*name|name|isim|ad/i).first(),
      page.locator("input[name='name']").first(),
      page.locator("input[id*='name' i]").first(),
      page.locator("input[placeholder*='assistant' i]").first(),
      page.locator("input[placeholder*='name' i]").first(),
      page.locator("input[placeholder*='isim' i]").first(),
      page.locator("input[type='text']").first()
    ];

    for (const locator of candidateLocators) {
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }

      try {
        await locator.click({ timeout: 3_000 });
      } catch {
        // click başarısız olsa da fill denensin.
      }

      try {
        await locator.fill("");
        await locator.fill(name);
        await page.waitForTimeout(120);
        const value = ((await locator.inputValue().catch(() => "")) || "").trim().toLowerCase();
        if (value === normalizedExpected) {
          return true;
        }
      } catch {
        // Sonraki locator denenecek.
      }
    }

    return false;
  }

  async verifySystemPrompt(expectedPrompt: string): Promise<boolean> {
    const page = this.requirePage();
    const normalizedExpected = expectedPrompt.trim().toLowerCase();
    const candidateSelectors = [
      "textarea[name*='prompt' i]",
      "textarea[id*='prompt' i]",
      "textarea[placeholder*='prompt' i]",
      "textarea[name*='instruction' i]",
      "textarea[id*='instruction' i]",
      "textarea",
      "[contenteditable='true']"
    ];

    for (const selector of candidateSelectors) {
      const locator = page.locator(selector).first();
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }

      if (selector === "[contenteditable='true']") {
        const text = ((await locator.innerText().catch(() => "")) || "").trim().toLowerCase();
        if (text.includes(normalizedExpected)) {
          return true;
        }
      } else {
        const value = ((await locator.inputValue().catch(() => "")) || "").trim().toLowerCase();
        if (value.includes(normalizedExpected)) {
          return true;
        }
      }
    }

    const bodyText = await page.locator("body").innerText().catch(() => "");
    return bodyText.toLowerCase().includes(normalizedExpected);
  }

  async fillSystemPrompt(prompt: string): Promise<boolean> {
    const page = this.requirePage();
    const normalizedExpected = prompt.trim().toLowerCase();
    const candidateSelectors = [
      "textarea[name*='prompt' i]",
      "textarea[id*='prompt' i]",
      "textarea[placeholder*='prompt' i]",
      "textarea[name*='instruction' i]",
      "textarea[id*='instruction' i]",
      "textarea[placeholder*='instruction' i]",
      "textarea",
      "[contenteditable='true']"
    ];

    for (const selector of candidateSelectors) {
      const locator = page.locator(selector).first();
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }

      try {
        await locator.click({ timeout: 3_000 });
      } catch {
        // click başarısız olsa da yazma denensin.
      }

      try {
        if (selector === "[contenteditable='true']") {
          await page.keyboard.press("Control+A").catch(() => null);
          await page.keyboard.type(prompt, { delay: 8 });
          await page.waitForTimeout(120);
          const text = ((await locator.innerText().catch(() => "")) || "").trim().toLowerCase();
          if (text.includes(normalizedExpected)) {
            return true;
          }
        } else {
          await locator.fill("");
          await locator.fill(prompt);
          await page.waitForTimeout(120);
          const value = ((await locator.inputValue().catch(() => "")) || "").trim().toLowerCase();
          if (value.includes(normalizedExpected)) {
            return true;
          }
        }
      } catch {
        // Sonraki locator denenecek.
      }
    }

    return false;
  }

  async verifyKnowledgeUpload(fileNames: string[]): Promise<boolean> {
    const page = this.requirePage();
    const bodyText = (await page.locator("body").innerText().catch(() => "")).toLowerCase();

    const normalizedNames = fileNames
      .map((name) => path.basename(name).toLowerCase().trim())
      .filter(Boolean);

    if (normalizedNames.length > 0) {
      const matchedAny = normalizedNames.some((name) => bodyText.includes(name));
      if (matchedAny) {
        return true;
      }

      for (const name of normalizedNames) {
        const locator = page.locator(`text=${name}`).first();
        const count = await locator.count().catch(() => 0);
        if (count > 0 && (await locator.isVisible().catch(() => false))) {
          return true;
        }
      }
    }

    const hasAttachmentSignals = await this.pageHasAnyVisibleSelectors([
      "[data-testid*='file' i]",
      "[data-testid*='knowledge' i]",
      "[class*='upload' i]",
      "[class*='attachment' i]",
      "text=Uploaded",
      "text=Yüklendi"
    ]);

    return hasAttachmentSignals;
  }

  async verifyWizardStepProgress(previousStepSignature: string | null): Promise<{
    changed: boolean;
    currentSignature: string;
  }> {
    const current = await this.getAssistantWizardState();
    if (!previousStepSignature) {
      return { changed: false, currentSignature: current.stepSignature };
    }
    return {
      changed: current.stepSignature !== previousStepSignature,
      currentSignature: current.stepSignature
    };
  }

  async verifyAssistantFinish(expectedAssistantName: string): Promise<boolean> {
    const wizardState = await this.getAssistantWizardState();
    if (wizardState.active) {
      return false;
    }

    const nameFound = await this.textExists(expectedAssistantName);
    if (nameFound) {
      return true;
    }

    const page = this.requirePage();
    const url = page.url().toLowerCase();
    if (!url.includes("assistant")) {
      return false;
    }

    const bodyText = (await page.locator("body").innerText().catch(() => "")).toLowerCase();
    return bodyText.includes("assistant");
  }

  async uploadFirstVisibleFileInput(filePath: string): Promise<boolean> {
    const page = this.requirePage();
    const inputLocators = [
      page.locator("input[type='file']").first(),
      page.locator("label:has-text('Upload') input[type='file']").first(),
      page.locator("[data-testid*='upload' i] input[type='file']").first()
    ];

    for (const locator of inputLocators) {
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      await locator.setInputFiles(filePath);
      return true;
    }

    return false;
  }

  async clickWizardNext(): Promise<boolean> {
    const page = this.requirePage();
    const guardResult = await this.runGlobalOverlayGuard();
    void guardResult;

    const nextLocators: Locator[] = [
      page.getByRole("button", { name: /next|sonraki|devam|ileri/i }).first(),
      page.locator("button:has-text('Next')").first(),
      page.locator("button:has-text('Sonraki')").first(),
      page.locator("button:has-text('Devam')").first(),
      page.locator("button:has-text('İleri')").first()
    ];

    for (const locator of nextLocators) {
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }
      const disabled = await locator.isDisabled().catch(() => false);
      if (disabled) {
        continue;
      }
      try {
        await locator.click({ timeout: 6_000 });
        await page.waitForTimeout(900);
        await page.waitForLoadState("domcontentloaded").catch(() => null);
        return true;
      } catch {
        // Sonraki locator denenecek.
      }
    }

    return false;
  }

  async clickWizardFinish(): Promise<boolean> {
    const page = this.requirePage();
    const guardResult = await this.runGlobalOverlayGuard();
    void guardResult;

    const finishLocators: Locator[] = [
      page.getByRole("button", { name: /finish|tamamla|oluştur|olustur|create|kaydet|save/i }).first(),
      page.locator("button:has-text('Finish')").first(),
      page.locator("button:has-text('Tamamla')").first(),
      page.locator("button:has-text('Oluştur')").first(),
      page.locator("button:has-text('Create')").first(),
      page.locator("button:has-text('Kaydet')").first()
    ];

    for (const locator of finishLocators) {
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }
      const disabled = await locator.isDisabled().catch(() => false);
      if (disabled) {
        continue;
      }
      try {
        await locator.click({ timeout: 6_000 });
        await page.waitForTimeout(1_100);
        await page.waitForLoadState("domcontentloaded").catch(() => null);
        return true;
      } catch {
        // Sonraki locator denenecek.
      }
    }

    return false;
  }

  async goToChat(options: {
    fallbackUrl?: string;
    navigationTimeoutMs: number;
  }): Promise<SurfaceNavigationResult> {
    return this.goToSurface("chat", options.fallbackUrl, options.navigationTimeoutMs);
  }

  async goToAssistant(options: {
    fallbackUrl?: string;
    navigationTimeoutMs: number;
  }): Promise<SurfaceNavigationResult> {
    return this.goToSurface("assistant", options.fallbackUrl, options.navigationTimeoutMs);
  }

  async goToWorkflow(options: {
    fallbackUrl?: string;
    navigationTimeoutMs: number;
  }): Promise<SurfaceNavigationResult> {
    return this.goToSurface("workflow", options.fallbackUrl, options.navigationTimeoutMs);
  }

  async goToIntegrations(options: {
    fallbackUrl?: string;
    navigationTimeoutMs: number;
  }): Promise<SurfaceNavigationResult> {
    return this.goToSurface("integrations", options.fallbackUrl, options.navigationTimeoutMs);
  }

  async captureScreenshot(label: string): Promise<ScreenshotResult> {
    const page = this.requirePage();
    this.screenshotCounter += 1;
    const fileName = `${this.config.runId}-${String(this.screenshotCounter).padStart(2, "0")}-${sanitizeFileName(
      label
    )}.png`;
    const relativePath = buildArtifactRelativePath("screenshots", fileName);
    const absolutePath = resolveArtifactPath(relativePath);
    let screenshotBuffer: Buffer;
    try {
      screenshotBuffer = await page.screenshot({
        fullPage: true,
        path: absolutePath,
        timeout: 45_000
      });
    } catch (fullPageError) {
      try {
        screenshotBuffer = await page.screenshot({
          fullPage: false,
          path: absolutePath,
          timeout: 20_000
        });
      } catch (viewportError) {
        const fullPageMessage =
          fullPageError instanceof Error ? fullPageError.message : "fullPage screenshot hatası";
        const viewportMessage =
          viewportError instanceof Error ? viewportError.message : "viewport screenshot hatası";
        throw new Error(
          `Screenshot alınamadı (fullPage ve viewport denendi). fullPage=${fullPageMessage}; viewport=${viewportMessage}`
        );
      }
    }

    const base64 = screenshotBuffer.toString("base64");

    return { relativePath, base64 };
  }

  async getPageState(): Promise<PageState> {
    const page = this.requirePage();
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const collapsedText = bodyText.replace(/\s+/g, " ").trim();
    const snippet = collapsedText.slice(0, 2500);

    return {
      url: page.url(),
      title: await page.title().catch(() => ""),
      textSnippet: snippet,
      successIndicatorVisible: collapsedText.includes(this.config.successIndicatorText),
      manualInterventionReason: this.detectManualInterventionReason(collapsedText)
    };
  }

  async assertNoManualInterventionRequired(): Promise<void> {
    const pageState = await this.getPageState();
    if (pageState.manualInterventionReason) {
      throw new ManualInterventionRequiredError(pageState.manualInterventionReason);
    }
  }

  async close(
    traceFileRelativePath: string
  ): Promise<{
    videoRelativePath: string | null;
    videoError: string | null;
    videoFileSizeBytes: number | null;
  }> {
    let videoRelativePath: string | null = null;
    let videoError: string | null = null;
    let videoFileSizeBytes: number | null = null;
    const pageVideo = this.page?.video();

    if (this.context) {
      const tracePath = resolveArtifactPath(traceFileRelativePath);
      await this.context.tracing.stop({ path: tracePath }).catch(() => null);
      await this.context.close().catch(() => null);
      this.context = null;
    }

    if (this.browser) {
      await this.browser.close().catch(() => null);
      this.browser = null;
    }

    if (pageVideo) {
      try {
        const currentVideoPath = await pageVideo.path();
        if (!currentVideoPath) {
          videoError = "Video kaydı etkin olmasına rağmen video dosyası yolu alınamadı.";
        } else {
          const extension = path.extname(currentVideoPath) || ".webm";
          const videoDirAbsolute = resolveVideoDirectory(this.config.videoDir);
          const preferredName = `${this.config.runId}${extension}`;
          let targetPath = path.join(videoDirAbsolute, preferredName);

          try {
            await fs.access(targetPath);
            targetPath = path.join(videoDirAbsolute, `${this.config.runId}-${Date.now()}${extension}`);
          } catch {
            // target name boşta
          }

          if (path.resolve(currentVideoPath) !== path.resolve(targetPath)) {
            try {
              await fs.rename(currentVideoPath, targetPath);
            } catch {
              await fs.copyFile(currentVideoPath, targetPath);
              await fs.unlink(currentVideoPath).catch(() => null);
            }
          }

          if (ensurePathInsideArtifacts(targetPath)) {
            videoRelativePath = path.relative(getArtifactsRoot(), targetPath).replace(/\\/g, "/");
            const stats = await fs.stat(targetPath);
            videoFileSizeBytes = stats.size;
          } else {
            videoError = "Video dosyası artifacts klasörü dışında kaldı.";
          }
        }
      } catch (error) {
        videoRelativePath = null;
        videoError =
          error instanceof Error ? `Video kaydı finalize edilemedi: ${error.message}` : "Video finalize hatası.";
      }
    }

    this.page = null;
    return { videoRelativePath, videoError, videoFileSizeBytes };
  }

  private async goToSurface(
    surface: SurfaceProfile["surface"],
    fallbackUrl: string | undefined,
    navigationTimeoutMs: number
  ): Promise<SurfaceNavigationResult> {
    const profile = SURFACE_PROFILES[surface];
    const uiAttempt = await this.tryUiNavigation(profile, navigationTimeoutMs);

    if (uiAttempt.success) {
      return {
        surface,
        attempt: "ui",
        finalResult: "success",
        errorIfAny: null,
        finalUrl: uiAttempt.finalUrl,
        finalTitle: uiAttempt.finalTitle,
        debugLogs: uiAttempt.debugLogs,
        beforeClickScreenshotPath: uiAttempt.beforeClickScreenshotPath,
        afterClickScreenshotPath: uiAttempt.afterClickScreenshotPath
      };
    }

    if (fallbackUrl) {
      const fallbackNav = await this.navigateToUrl(fallbackUrl, navigationTimeoutMs);
      if (fallbackNav.loaded && (await this.isSurfaceVisible(profile))) {
        return {
          surface,
          attempt: "url_fallback",
          finalResult: "success",
          errorIfAny: uiAttempt.error,
          finalUrl: fallbackNav.finalUrl,
          finalTitle: fallbackNav.finalTitle,
          debugLogs: [
            ...uiAttempt.debugLogs,
            `URL fallback başarıyla çalıştı: ${fallbackNav.finalUrl}`
          ],
          beforeClickScreenshotPath: uiAttempt.beforeClickScreenshotPath,
          afterClickScreenshotPath: uiAttempt.afterClickScreenshotPath
        };
      }

      const fallbackError =
        fallbackNav.errorMessage ??
        `URL fallback sonrası '${surface}' yüzeyi doğrulanamadı. finalUrl=${fallbackNav.finalUrl}`;

      return {
        surface,
        attempt: "url_fallback",
        finalResult: "error",
        errorIfAny: `UI denemesi başarısız: ${uiAttempt.error ?? "-"}. URL fallback hatası: ${fallbackError}`,
        finalUrl: fallbackNav.finalUrl,
        finalTitle: fallbackNav.finalTitle,
        debugLogs: [
          ...uiAttempt.debugLogs,
          `URL fallback hatası: ${fallbackError}`
        ],
        beforeClickScreenshotPath: uiAttempt.beforeClickScreenshotPath,
        afterClickScreenshotPath: uiAttempt.afterClickScreenshotPath
      };
    }

    const page = this.requirePage();
    return {
      surface,
      attempt: "ui",
      finalResult: "error",
      errorIfAny: uiAttempt.error ?? "UI navigation başarısız.",
      finalUrl: page.url(),
      finalTitle: await page.title().catch(() => ""),
      debugLogs: uiAttempt.debugLogs,
      beforeClickScreenshotPath: uiAttempt.beforeClickScreenshotPath,
      afterClickScreenshotPath: uiAttempt.afterClickScreenshotPath
    };
  }

  private async tryUiNavigation(
    profile: SurfaceProfile,
    navigationTimeoutMs: number
  ): Promise<{
    success: boolean;
    error: string | null;
    finalUrl: string;
    finalTitle: string;
    debugLogs: string[];
    beforeClickScreenshotPath: string | null;
    afterClickScreenshotPath: string | null;
  }> {
    const page = this.requirePage();
    const debugLogs: string[] = [];
    let beforeClickScreenshotPath: string | null = null;
    let afterClickScreenshotPath: string | null = null;

    // Uygulama menüsüne dönmek için gerekirse ana sayfaya gitmeyi dene.
    if (page.url().startsWith("about:blank")) {
      await this.navigateToUrl(this.config.baseUrl, navigationTimeoutMs).catch(() => null);
    }

    for (const keyword of profile.menuKeywords) {
      const guardResult = await this.runGlobalOverlayGuard();
      debugLogs.push(...guardResult.logs);

      if (profile.surface === "assistant") {
        beforeClickScreenshotPath = await this.captureScreenshotPathForDebug(
          `assistant-nav-before-click-${keyword}`
        );
        if (beforeClickScreenshotPath) {
          debugLogs.push(`Assistant navigation pre-click screenshot: ${beforeClickScreenshotPath}`);
        }
      }

      const clicked = await this.clickByKeyword(keyword);
      if (!clicked) {
        debugLogs.push(`Navigation keyword bulunamadı veya tıklanamadı: ${keyword}`);
        if (profile.surface === "assistant") {
          afterClickScreenshotPath = await this.captureScreenshotPathForDebug(
            `assistant-nav-after-click-miss-${keyword}`
          );
          if (afterClickScreenshotPath) {
            debugLogs.push(`Assistant navigation post-click screenshot: ${afterClickScreenshotPath}`);
          }
        }
        continue;
      }

      debugLogs.push(`Navigation click başarılı: ${keyword}`);
      await page.waitForTimeout(900);
      await page.waitForLoadState("domcontentloaded").catch(() => null);

      if (profile.surface === "assistant") {
        afterClickScreenshotPath = await this.captureScreenshotPathForDebug(
          `assistant-nav-after-click-${keyword}`
        );
        if (afterClickScreenshotPath) {
          debugLogs.push(`Assistant navigation post-click screenshot: ${afterClickScreenshotPath}`);
        }
      }

      const ok = await this.isSurfaceVisible(profile);
      if (ok) {
        debugLogs.push(`Surface doğrulandı: ${profile.surface}`);
        return {
          success: true,
          error: null,
          finalUrl: page.url(),
          finalTitle: await page.title().catch(() => ""),
          debugLogs,
          beforeClickScreenshotPath,
          afterClickScreenshotPath
        };
      }
      debugLogs.push(`Surface henüz doğrulanamadı: ${profile.surface}`);
    }

    if (profile.surface === "assistant" && !afterClickScreenshotPath) {
      afterClickScreenshotPath = await this.captureScreenshotPathForDebug(
        "assistant-nav-after-click-final-failed"
      );
      if (afterClickScreenshotPath) {
        debugLogs.push(`Assistant navigation final post-click screenshot: ${afterClickScreenshotPath}`);
      }
    }

    return {
      success: false,
      error: `UI üzerinde '${profile.surface}' menüsü bulunamadı veya doğrulanamadı.`,
      finalUrl: page.url(),
      finalTitle: await page.title().catch(() => ""),
      debugLogs,
      beforeClickScreenshotPath,
      afterClickScreenshotPath
    };
  }

  private async clickByKeyword(keyword: string): Promise<boolean> {
    const page = this.requirePage();
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(escaped, "i");
    const clickTimeoutMs = 6_000;

    const roleLocators = [
      page.getByRole("link", { name: pattern }).first(),
      page.getByRole("button", { name: pattern }).first(),
      page.getByRole("menuitem", { name: pattern }).first(),
      page.getByRole("tab", { name: pattern }).first()
    ];

    for (const locator of roleLocators) {
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }
      try {
        await locator.click({ timeout: clickTimeoutMs });
        return true;
      } catch {
        // Sonraki locator denenecek.
      }
    }

    const cssLocators: Locator[] = [
      page.locator(`nav :text("${keyword}")`).first(),
      page.locator(`aside :text("${keyword}")`).first(),
      page.locator(`a:has-text("${keyword}")`).first(),
      page.locator(`button:has-text("${keyword}")`).first(),
      page.locator(`text=${keyword}`).first()
    ];

    for (const locator of cssLocators) {
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }
      try {
        await locator.click({ timeout: clickTimeoutMs });
        return true;
      } catch {
        // Sonraki locator denenecek.
      }
    }

    return false;
  }

  private async runGlobalOverlayGuard(): Promise<{ logs: string[] }> {
    const page = this.requirePage();
    const logs: string[] = [];
    const initialOverlayCount = await this.countBlockingOverlaySignals();
    if (initialOverlayCount === 0) {
      return { logs };
    }

    logs.push(`Overlay guard: ${initialOverlayCount} adet olası overlay/modal sinyali tespit edildi.`);

    const closeTextClicks = await this.clickCloseTextButtons();
    if (closeTextClicks > 0) {
      logs.push(`Overlay guard: metinli kapatma butonu tıklandı (adet=${closeTextClicks}).`);
    }

    const closeIconClicks = await this.clickCloseIconButtons();
    if (closeIconClicks > 0) {
      logs.push(`Overlay guard: close/X butonu tıklandı (adet=${closeIconClicks}).`);
    }

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await page.keyboard.press("Escape").catch(() => null);
      await page.waitForTimeout(220);
      const remaining = await this.countBlockingOverlaySignals();
      logs.push(`Overlay guard: Escape denemesi ${attempt}, kalan sinyal=${remaining}.`);
      if (remaining === 0) {
        break;
      }
    }

    const backdropCleared = await this.waitForBackdropClear(2_000);
    const finalOverlayCount = await this.countBlockingOverlaySignals();
    logs.push(
      `Overlay guard sonucu: backdrop_cleared=${backdropCleared}, final_overlay_signal=${finalOverlayCount}.`
    );

    return { logs };
  }

  private async clickCloseTextButtons(): Promise<number> {
    const page = this.requirePage();
    const closeTexts = ["Kapat", "Close", "Tamam", "OK", "Anladım", "Dismiss", "Got it"];
    let clicks = 0;

    for (const text of closeTexts) {
      const locators: Locator[] = [
        page.getByRole("button", { name: new RegExp(`^${text}$`, "i") }).first(),
        page.getByRole("button", { name: new RegExp(text, "i") }).first(),
        page.locator(`button:has-text("${text}")`).first(),
        page.locator(`[role='button']:has-text("${text}")`).first()
      ];

      for (const locator of locators) {
        const count = await locator.count().catch(() => 0);
        if (count === 0) {
          continue;
        }
        const visible = await locator.isVisible().catch(() => false);
        if (!visible) {
          continue;
        }
        try {
          await locator.click({ timeout: 2_000 });
          clicks += 1;
          await page.waitForTimeout(180);
          break;
        } catch {
          // sonraki locator/text
        }
      }
    }

    return clicks;
  }

  private async clickCloseIconButtons(): Promise<number> {
    const page = this.requirePage();
    let clicks = 0;
    const closeSelectors = [
      "button[aria-label*='close' i]",
      "button[aria-label*='kapat' i]",
      "[role='button'][aria-label*='close' i]",
      "[role='button'][aria-label*='kapat' i]",
      "button[title*='close' i]",
      "button[title*='kapat' i]",
      "[data-testid*='close' i]",
      "button:has-text('×')",
      "button:has-text('✕')",
      "button:has-text('x')"
    ];

    for (const selector of closeSelectors) {
      const locator = page.locator(selector).first();
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }
      try {
        await locator.click({ timeout: 2_000 });
        clicks += 1;
        await page.waitForTimeout(180);
      } catch {
        // sonraki selector
      }
    }

    return clicks;
  }

  private async waitForBackdropClear(timeoutMs: number): Promise<boolean> {
    const page = this.requirePage();
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      const hasBackdrop = await this.pageHasAnyVisibleSelectors([
        ".modal-backdrop",
        "[class*='backdrop' i]",
        "[data-testid*='backdrop' i]"
      ]);
      if (!hasBackdrop) {
        return true;
      }
      await page.waitForTimeout(150);
    }
    return false;
  }

  private async countBlockingOverlaySignals(): Promise<number> {
    const overlaySelectors = [
      "[role='dialog']",
      "[aria-modal='true']",
      ".modal",
      "[class*='modal' i]",
      ".modal-backdrop",
      "[class*='backdrop' i]",
      "[class*='onboarding' i]",
      "[data-testid*='onboarding' i]",
      "[data-testid*='whats-new' i]",
      "[class*='whats-new' i]"
    ];

    let visibleCount = 0;
    for (const selector of overlaySelectors) {
      visibleCount += await this.countVisibleWithLimit(selector, 6);
    }

    return visibleCount;
  }

  private async countVisibleWithLimit(selector: string, limit: number): Promise<number> {
    const page = this.requirePage();
    const locator = page.locator(selector);
    const count = await locator.count().catch(() => 0);
    if (count === 0) {
      return 0;
    }

    let visible = 0;
    const max = Math.min(count, limit);
    for (let index = 0; index < max; index += 1) {
      const item = locator.nth(index);
      const isVisible = await item.isVisible().catch(() => false);
      if (isVisible) {
        visible += 1;
      }
    }
    return visible;
  }

  private async captureScreenshotPathForDebug(label: string): Promise<string | null> {
    try {
      const screenshot = await this.captureScreenshot(label);
      return screenshot.relativePath;
    } catch {
      return null;
    }
  }

  private async isSurfaceVisible(profile: SurfaceProfile): Promise<boolean> {
    const page = this.requirePage();
    const url = page.url().toLowerCase();
    const title = (await page.title().catch(() => "")).toLowerCase();
    const text = (await page.locator("body").innerText().catch(() => "")).toLowerCase();

    const hasUrlHint = profile.urlHints.some((hint) => url.includes(hint.toLowerCase()));
    const hasTitleHint = profile.headingHints.some((hint) => title.includes(hint.toLowerCase()));
    const hasTextHint = profile.headingHints.some((hint) => text.includes(hint.toLowerCase()));

    return hasUrlHint || hasTitleHint || hasTextHint;
  }

  private async inspectNavigationState(targetUrl: string): Promise<{
    loaded: boolean;
    finalUrl: string;
    finalTitle: string;
    suspectedWhiteScreen: boolean;
    reason: string;
  }> {
    const page = this.requirePage();
    const finalUrl = page.url();
    const finalTitle = await page.title().catch(() => "");
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const suspectedWhiteScreen = this.isLikelyWhiteScreen(finalUrl, finalTitle, bodyText);
    const hasLoginInput = await this.pageHasAnyVisibleSelectors([
      "input[type='email']",
      "input[name='email']",
      "input[name='username']",
      "input[type='password']",
      "button[type='submit']"
    ]);

    const normalizedTarget = this.normalizeUrlForCompare(targetUrl);
    const normalizedFinal = this.normalizeUrlForCompare(finalUrl);
    const reachedTarget = normalizedFinal.startsWith(normalizedTarget);
    const hasMeaningfulBody = bodyText.replace(/\s+/g, " ").trim().length >= 16;
    const loaded = reachedTarget && (!suspectedWhiteScreen || hasLoginInput || hasMeaningfulBody);

    let reason = "Sayfa yüklenemedi.";
    if (!reachedTarget) {
      reason = `Hedef URL'e ulaşılamadı. current=${finalUrl}`;
    } else if (suspectedWhiteScreen && !hasLoginInput && !hasMeaningfulBody) {
      reason = "Sayfa beyaz/boş görünüyor ve login bileşenleri tespit edilemedi.";
    } else if (!loaded) {
      reason = "Sayfa load heuristiği başarısız oldu.";
    }

    return {
      loaded,
      finalUrl,
      finalTitle,
      suspectedWhiteScreen,
      reason
    };
  }

  private async pageHasAnyVisibleSelectors(selectors: string[]): Promise<boolean> {
    const page = this.requirePage();
    for (const selector of selectors) {
      const locator = page.locator(selector).first();
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (visible) {
        return true;
      }
    }
    return false;
  }

  private async getFirstVisibleInnerText(selectors: string[]): Promise<string | null> {
    const page = this.requirePage();
    for (const selector of selectors) {
      const locator = page.locator(selector).first();
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }
      const text = (await locator.innerText().catch(() => "")).trim();
      if (text) {
        return text.slice(0, 240);
      }
    }
    return null;
  }

  private normalizeUrlForCompare(value: string): string {
    if (!value) {
      return "";
    }
    try {
      const parsed = new URL(value);
      const normalizedPath = parsed.pathname.endsWith("/")
        ? parsed.pathname.slice(0, -1)
        : parsed.pathname;
      return `${parsed.origin}${normalizedPath}`.toLowerCase();
    } catch {
      return value.toLowerCase();
    }
  }

  private requirePage(): Page {
    if (!this.page) {
      throw new Error("Playwright page başlatılmadı.");
    }
    return this.page;
  }

  private async findFirstVisibleSelector(selectors: string[]): Promise<string | null> {
    const page = this.requirePage();
    for (const selector of selectors) {
      const locator: Locator = page.locator(selector).first();
      const count = await locator.count().catch(() => 0);
      if (count === 0) {
        continue;
      }
      const visible = await locator.isVisible().catch(() => false);
      if (visible) {
        return selector;
      }
    }
    return null;
  }

  private detectManualInterventionReason(text: string): string | null {
    const normalized = text.toLowerCase();

    if (
      normalized.includes("captcha") ||
      normalized.includes("i'm not a robot") ||
      normalized.includes("robot değilim")
    ) {
      return "CAPTCHA tespit edildi. Manuel müdahale gerekiyor.";
    }

    if (
      normalized.includes("2fa") ||
      normalized.includes("two-factor") ||
      normalized.includes("authenticator") ||
      normalized.includes("verification code") ||
      normalized.includes("doğrulama kodu")
    ) {
      return "2FA/doğrulama adımı tespit edildi. Manuel müdahale gerekiyor.";
    }

    return null;
  }

  private isLikelyWhiteScreen(url: string, title: string, bodyText: string): boolean {
    const trimmedBody = bodyText.replace(/\s+/g, " ").trim();
    const looksBlankUrl = !url || url.startsWith("about:blank");
    const hasVeryShortContent = trimmedBody.length < 8;
    const hasNoTitle = title.trim().length === 0;
    return looksBlankUrl || (hasVeryShortContent && hasNoTitle);
  }
}
