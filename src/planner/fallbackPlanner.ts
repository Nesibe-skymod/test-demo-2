import fs from "node:fs";
import { StructuredTestPlan, SurfaceType, TestItemPlan } from "@/src/types/testPlan";
import { resolveRequiredFilesFromText } from "@/src/planner/fixtureCatalog";

function normalizeText(input: string): string {
  return input.toLocaleLowerCase("tr-TR");
}

function splitChecklist(prompt: string): string[] {
  const byLines = prompt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[-*\d.)\s]+/, "").trim())
    .filter(Boolean);

  if (byLines.length > 1) {
    return byLines;
  }

  return prompt
    .split(/[,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function detectSurfaces(text: string): SurfaceType[] {
  const normalized = normalizeText(text);
  const surfaces: SurfaceType[] = [];

  if (/\blog[ -]?in\b|giriş|giris/.test(normalized)) {
    surfaces.push("login");
  }
  if (/\bchat\b|sohbet/.test(normalized)) {
    surfaces.push("chat");
  }
  if (/assistant|asistan/.test(normalized)) {
    surfaces.push("assistant");
  }
  if (/workflow|iş akışı|is akisi|akış/.test(normalized)) {
    surfaces.push("workflow");
  }
  if (/integration|integrations|entegrasyon|iframe|script|publish/.test(normalized)) {
    surfaces.push("integrations");
  }
  if (/api|smoke/.test(normalized)) {
    surfaces.push("api_smoke");
  }

  if (surfaces.length === 0) {
    surfaces.push("generic");
  }

  return [...new Set(surfaces)];
}

function defaultsForSurface(surface: SurfaceType) {
  if (surface === "login") {
    return {
      title: "SkyStudio login akışını çalıştır",
      action: "Login sayfasına git, test hesabı ile giriş dene, success indicator doğrula.",
      expectedHint: "Giriş sonrası başarı göstergesi metni görünmeli."
    };
  }
  if (surface === "chat") {
    return {
      title: "Chat yüzeyi smoke adımı",
      action: "Chat yüzeyine git ve temel etkileşim alanlarının yüklendiğini doğrula.",
      expectedHint: "Chat başlığı veya konuşma alanı görünmeli."
    };
  }
  if (surface === "assistant") {
    return {
      title: "Assistant yüzeyi smoke adımı",
      action: "Assistant yüzeyine git, gerekirse fixture dosyalarını yükle ve yanıt alanını gözlemle.",
      expectedHint: "Assistant ekranı ve yükleme/mesaj alanı görünmeli."
    };
  }
  if (surface === "workflow") {
    return {
      title: "Workflow yüzeyi smoke adımı",
      action: "Workflow yüzeyine git ve temel liste/başlık bileşenlerini kontrol et.",
      expectedHint: "Workflow başlığı veya akış listesi görünmeli."
    };
  }
  if (surface === "integrations") {
    return {
      title: "Integrations yüzeyi smoke adımı",
      action: "Integrations ekranına git, iframe/script publish alanlarını açmayı dene.",
      expectedHint: "Integrations başlığı veya publish ayarları görünmeli."
    };
  }
  if (surface === "api_smoke") {
    return {
      title: "API smoke adımı",
      action: "Uygulama içinde API smoke tetikleme yüzeyi varsa açmayı dene ve logla.",
      expectedHint: "API smoke tetikleyiciye dair görünür bir işaret olmalı."
    };
  }

  return {
    title: "Genel test adımı",
    action: "İlgili yüzeyde istenen testi çalıştır ve kanıt topla.",
    expectedHint: "İstenen aksiyona dair görünür kanıt oluşmalı."
  };
}

export type FallbackPlannerInput = {
  runId: string;
  planId: string;
  prompt: string;
};

export function buildPlanWithFallbackParser(input: FallbackPlannerInput): StructuredTestPlan {
  const clauses = splitChecklist(input.prompt);
  const detectedSurfaces = new Set<SurfaceType>();
  const testItems: TestItemPlan[] = [];
  let itemIndex = 1;

  for (const clause of clauses) {
    const surfaces = detectSurfaces(clause);
    for (const surface of surfaces) {
      detectedSurfaces.add(surface);
      const defaults = defaultsForSurface(surface);
      const requiredFiles = resolveRequiredFilesFromText(clause, surface).map((file, idx) => {
        const exists = fs.existsSync(file.path);
        return {
          ...file,
          id: `${surface}-${idx + 1}`,
          sizeHint: exists ? file.sizeHint : "missing"
        };
      });

      testItems.push({
        id: `item-${String(itemIndex).padStart(2, "0")}`,
        title: defaults.title,
        surface,
        action: `${defaults.action} (istek: ${clause})`,
        expectedHint: defaults.expectedHint,
        evidence: ["screenshot", "video", "log", "trace", "response"],
        requiredFiles,
        priority: surface === "login" ? "high" : "medium",
        precondition: {
          requiresLogin: surface !== "login",
          requiredSurface: surface === "generic" ? null : surface,
          requiredFilesReady: requiredFiles.every((file) => file.sizeHint !== "missing")
        },
        executionStatus: "pending",
        stepLogs: []
      });

      itemIndex += 1;
    }
  }

  if (testItems.length === 0) {
    const defaults = defaultsForSurface("generic");
    testItems.push({
      id: "item-01",
      title: defaults.title,
      surface: "generic",
      action: `${defaults.action} (istek: ${input.prompt})`,
      expectedHint: defaults.expectedHint,
      evidence: ["screenshot", "video", "log", "trace", "response"],
      requiredFiles: [],
      priority: "medium",
      precondition: {
        requiresLogin: true,
        requiredSurface: null,
        requiredFilesReady: true
      },
      executionStatus: "pending",
      stepLogs: []
    });
  }

  if (!detectedSurfaces.has("login") && testItems.some((item) => item.surface !== "login")) {
    testItems.unshift({
      id: "item-00",
      title: "Önkoşul: SkyStudio login",
      surface: "login",
      action: "Login sayfasına git ve test hesabı ile giriş doğrulamasını tamamla.",
      expectedHint: "Başarı göstergesi metni görünmeli.",
      evidence: ["screenshot", "video", "log", "trace", "response"],
      requiredFiles: [],
      priority: "high",
      precondition: {
        requiresLogin: false,
        requiredSurface: "login",
        requiredFilesReady: true
      },
      executionStatus: "pending",
      stepLogs: []
    });

    testItems.forEach((item, index) => {
      item.id = `item-${String(index + 1).padStart(2, "0")}`;
    });
  }

  return {
    planId: input.planId,
    runId: input.runId,
    sourcePrompt: input.prompt,
    parserStrategy: "fallback",
    parserMessage: "OpenAI planner yanıtı parse edilemediği için deterministic fallback parser kullanıldı.",
    testItems
  };
}