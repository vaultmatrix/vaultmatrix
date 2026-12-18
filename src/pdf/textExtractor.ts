import { loadPdfJs } from "obsidian";

export interface PdfTextResult {
  pageCount: number;
  pageTexts: string[];
}

export type PdfTextExtractor = (bytes: Uint8Array) => Promise<PdfTextResult>;

interface PdfJsTextItem {
  str?: unknown;
}

interface PdfJsTextContent {
  items: PdfJsTextItem[];
}

interface PdfJsPage {
  getTextContent(): Promise<PdfJsTextContent>;
}

interface PdfJsDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfJsPage>;
  destroy(): Promise<void>;
}

interface PdfJsLoadingTask {
  promise: Promise<PdfJsDocument>;
}

export interface PdfJsLike {
  getDocument(params: { data: Uint8Array }): PdfJsLoadingTask;
}

function isPdfJsLike(value: unknown): value is PdfJsLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "getDocument" in value &&
    typeof (value as { getDocument: unknown }).getDocument === "function"
  );
}

export async function extractTextWithPdfJs(
  pdfjs: PdfJsLike,
  bytes: Uint8Array
): Promise<PdfTextResult> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  try {
    const pageTexts: string[] = [];
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
      const page = await doc.getPage(pageNo);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => (typeof item.str === "string" ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      pageTexts.push(text);
    }
    return { pageCount: doc.numPages, pageTexts };
  } finally {
    await doc.destroy();
  }
}

export function createObsidianPdfExtractor(): PdfTextExtractor {
  return async (bytes: Uint8Array): Promise<PdfTextResult> => {
    const lib: unknown = await loadPdfJs();
    if (!isPdfJsLike(lib)) {
      throw new Error("Obsidian PDF.js runtime could not be loaded.");
    }
    return extractTextWithPdfJs(lib, bytes);
  };
}
