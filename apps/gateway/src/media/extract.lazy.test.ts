import { expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => [] as string[]);
vi.mock("pdf-parse", () => { loaded.push("pdf-parse"); return { PDFParse: class {}, PasswordException: class {} }; });
vi.mock("mammoth", () => { loaded.push("mammoth"); return { default: { extractRawText: async () => ({ value: "text" }) } }; });
vi.mock("xlsx", () => { loaded.push("xlsx"); return { default: {} }; });

it("loads a document parser on first use, not when the gateway starts", async () => {
  const { extractText } = await import("./extract.js");
  expect(loaded).toEqual([]);
  await extractText("report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  expect(loaded).toEqual(["mammoth"]);
});
