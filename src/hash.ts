import type { ExtractionSchema, VerificationStatus } from "./types";

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

export interface NoteFrontmatterMeta {
  pdfSha256?: string;
  schemaHash?: string;
  paperTitle?: string;
  authorsYear?: string;
  fields: Record<string, string>;
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    try {
      if (trimmed.startsWith('"')) {
        const parsed: unknown = JSON.parse(trimmed);
        return typeof parsed === "string" ? parsed : trimmed.slice(1, -1);
      }
      return trimmed.slice(1, -1).replace(/''/g, "'");
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

export function parseFrontmatterMeta(markdown: string): NoteFrontmatterMeta {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const meta: NoteFrontmatterMeta = { fields: {} };
  if (!match) {
    return meta;
  }
  for (const line of match[1].split(/\r?\n/)) {
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    const val = unquoteYaml(line.slice(sep + 1));
    if (key === "vm_pdf_sha256") meta.pdfSha256 = val;
    else if (key === "vm_schema_hash") meta.schemaHash = val;
    else if (key === "vm_paper_title") meta.paperTitle = val;
    else if (key === "vm_authors_year") meta.authorsYear = val;
    else meta.fields[key] = val;
  }
  return meta;
}

export function isNoteUpToDate(
  markdown: string | null,
  pdfSha256: string,
  schemaHash: string
): boolean {
  if (!markdown) return false;
  const meta = parseFrontmatterMeta(markdown);
  return meta.pdfSha256 === pdfSha256 && meta.schemaHash === schemaHash;
}

export interface CachedSynthesisRow {
  file_name: string;
  paper_title: string;
  authors_year: string;
  fields: Record<string, { value: string; status: VerificationStatus }>;
}

export function buildCachedSynthesisRow(
  pdfFileName: string,
  markdown: string,
  schema: ExtractionSchema
): CachedSynthesisRow {
  const meta = parseFrontmatterMeta(markdown);
  const fields: Record<string, { value: string; status: VerificationStatus }> = {};
  for (const col of schema.columns) {
    const raw = meta.fields[col.key] ?? "Not stated in source";
    fields[col.key] = {
      value: raw === "null" ? "Not stated in source" : raw,
      status: "verified"
    };
  }
  return {
    file_name: pdfFileName,
    paper_title: meta.paperTitle ?? pdfFileName,
    authors_year: meta.authorsYear ?? "",
    fields
  };
}
