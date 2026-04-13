import { RequiredFileSpec, SurfaceType } from "@/src/types/testPlan";

type FixtureTemplate = Omit<RequiredFileSpec, "id" | "surfaceUsage"> & {
  extension: "pdf" | "docx" | "xlsx";
};

const FIXTURE_TEMPLATES: FixtureTemplate[] = [
  {
    extension: "pdf",
    type: "pdf",
    path: "fixtures/files/sample.pdf",
    sizeHint: "small"
  },
  {
    extension: "docx",
    type: "docx",
    path: "fixtures/files/sample.docx",
    sizeHint: "small"
  },
  {
    extension: "xlsx",
    type: "xlsx",
    path: "fixtures/files/sample.xlsx",
    sizeHint: "small"
  }
];

export function resolveRequiredFilesFromText(text: string, surface: SurfaceType): RequiredFileSpec[] {
  const lower = text.toLocaleLowerCase("tr-TR");
  const files: RequiredFileSpec[] = [];

  for (const template of FIXTURE_TEMPLATES) {
    if (lower.includes(template.extension)) {
      files.push({
        id: `${surface}-${template.extension}`,
        type: template.type,
        path: template.path,
        sizeHint: template.sizeHint,
        surfaceUsage: surface
      });
    }
  }

  return files;
}
