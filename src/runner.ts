import { GatewayError, VaultMatrixClient, type SynthesisInputRow } from "./client";
import { buildCachedSynthesisRow, isNoteUpToDate, sha256Hex } from "./hash";
import type { PdfTextExtractor } from "./pdf/textExtractor";
import { computeSchemaHash, validateSchema } from "./schemas";
import type {
  ExtractionSchema,
  FolderPreflightSummary,
  RunProgressEvent,
  RunSummary,
  VerifiedCell
} from "./types";
import { verifyExtraction } from "./verifier";
import { renderBaseFile, renderPaperNote, renderSynthesisNote } from "./writers";

export const MAX_PDF_PAGES = 40;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;

export interface PdfFileEntry {
  name: string;
  baseName: string;
  path: string;
}

export interface VaultAdapter {
  listPdfsInFolder(folderPath: string): Promise<PdfFileEntry[]>;
  readBinary(path: string): Promise<Uint8Array>;
  readTextIfExists(path: string): Promise<string | null>;
  writeText(path: string, content: string): Promise<void>;
}

function joinPath(folderPath: string, fileName: string): string {
  const clean = folderPath.replace(/\/+$/, "");
  return clean ? `${clean}/${fileName}` : fileName;
}

function folderDisplayName(folderPath: string): string {
  const clean = folderPath.replace(/\/+$/, "");
  if (!clean) return "Vault";
  const parts = clean.split("/");
  return parts[parts.length - 1] || "Vault";
}

function toSynthesisRow(
  fileName: string,
  paperTitle: string,
  authorsYear: string,
  cells: readonly VerifiedCell[]
): SynthesisInputRow {
  const fields: SynthesisInputRow["fields"] = {};
  for (const cell of cells) {
    fields[cell.key] = {
      value: cell.rawValue,
      verbatim_quote: cell.verbatimQuote,
      page_number: cell.matchedPage > 0 ? cell.matchedPage : cell.pageNumber,
      status: cell.status
    };
  }
  return { file_name: fileName, paper_title: paperTitle, authors_year: authorsYear, fields };
}

export async function scanFolderPreflight(params: {
  vault: VaultAdapter;
  folderPath: string;
  schema: ExtractionSchema;
}): Promise<FolderPreflightSummary> {
  const { vault, folderPath, schema } = params;
  const schemaHash = await computeSchemaHash(schema);
  const pdfs = await vault.listPdfsInFolder(folderPath);

  let newCount = 0;
  let cachedCount = 0;
  let overSizeCapCount = 0;

  for (const pdf of pdfs) {
    const notePath = joinPath(folderPath, `${pdf.baseName}.md`);
    const bytes = await vault.readBinary(pdf.path);
    if (bytes.byteLength > MAX_PDF_BYTES) {
      overSizeCapCount++;
      continue;
    }
    const pdfSha256 = await sha256Hex(bytes);
    const existingNote = await vault.readTextIfExists(notePath);
    if (isNoteUpToDate(existingNote, pdfSha256, schemaHash) && existingNote) {
      cachedCount++;
    } else {
      newCount++;
    }
  }

  return {
    folderPath,
    totalPdfs: pdfs.length,
    newCount,
    cachedCount,
    overSizeCapCount
  };
}

export async function runVaultMatrix(params: {
  vault: VaultAdapter;
  client: VaultMatrixClient;
  pdfExtractor: PdfTextExtractor;
  folderPath: string;
  schema: ExtractionSchema;
  onProgress?: (event: RunProgressEvent) => void;
}): Promise<RunSummary> {
  const { vault, client, pdfExtractor, folderPath, schema, onProgress } = params;
  const schemaErr = validateSchema(schema);
  if (schemaErr) {
    throw new Error(schemaErr);
  }

  const schemaHash = await computeSchemaHash(schema);
  const pdfs = await vault.listPdfsInFolder(folderPath);
  onProgress?.({ kind: "scanning", totalPdfs: pdfs.length });

  let processedCount = 0;
  let skippedCount = 0;
  let verifiedCount = 0;
  let visualCount = 0;
  let needsCheckCount = 0;
  let extractApiCalls = 0;
  let synthesizeApiCalls = 0;

  const overCapFiles: Array<{ fileName: string; reason: string }> = [];
  const noteFilePaths: string[] = [];
  const synthRows: SynthesisInputRow[] = [];

  const folderName = folderDisplayName(folderPath);
  const baseFilePath = joinPath(folderPath, `${folderName}-Matrix.base`);
  const synthPath = joinPath(folderPath, "_Synthesis-and-Contradictions.md");
  let synthesisFilePath: string | null = null;

  try {
    for (let idx = 0; idx < pdfs.length; idx++) {
      const pdf = pdfs[idx];
      const notePath = joinPath(folderPath, `${pdf.baseName}.md`);
      const bytes = await vault.readBinary(pdf.path);
      const pdfSha256 = await sha256Hex(bytes);
      const existingNote = await vault.readTextIfExists(notePath);

      if (isNoteUpToDate(existingNote, pdfSha256, schemaHash) && existingNote) {
        skippedCount++;
        noteFilePaths.push(notePath);
        synthRows.push(buildCachedSynthesisRow(pdf.name, existingNote, schema));
        onProgress?.({ kind: "skipped_cached", fileName: pdf.name });
        continue;
      }

      if (bytes.byteLength > MAX_PDF_BYTES) {
        const reason = "Exceeds 20 MB size cap";
        overCapFiles.push({ fileName: pdf.name, reason });
        onProgress?.({ kind: "skipped_over_cap", fileName: pdf.name, reason });
        continue;
      }

      const { pageCount, pageTexts } = await pdfExtractor(bytes);
      if (pageCount > MAX_PDF_PAGES) {
        const reason = `Has ${pageCount} pages (max ${MAX_PDF_PAGES} pages per PDF)`;
        overCapFiles.push({ fileName: pdf.name, reason });
        onProgress?.({ kind: "skipped_over_cap", fileName: pdf.name, reason });
        continue;
      }

      onProgress?.({ kind: "extracting", fileName: pdf.name, index: idx + 1, total: pdfs.length });
      extractApiCalls++;
      const extracted = await client.extractPdf({
        fileName: pdf.name,
        pdfBytes: bytes,
        schema
      });

      const cells = verifyExtraction(extracted.extraction, schema, pageTexts);
      const vCount = cells.filter((c) => c.status === "verified").length;
      const visCount = cells.filter((c) => c.status === "visual_table_or_scan").length;
      const ncCount = cells.filter((c) => c.status === "needs_check").length;

      verifiedCount += vCount;
      visualCount += visCount;
      needsCheckCount += ncCount;
      processedCount++;

      onProgress?.({
        kind: "verifying",
        fileName: pdf.name,
        verified: vCount,
        visual: visCount,
        needsCheck: ncCount
      });

      const noteContent = renderPaperNote({
        pdfFileName: pdf.name,
        pdfSha256,
        schema,
        schemaHash,
        pageCount,
        paperTitle: extracted.extraction.paper_title,
        authorsYear: extracted.extraction.authors_year,
        cells
      });
      await vault.writeText(notePath, noteContent);
      noteFilePaths.push(notePath);
      synthRows.push(
        toSynthesisRow(
          pdf.name,
          extracted.extraction.paper_title,
          extracted.extraction.authors_year,
          cells
        )
      );
    }

    if (synthRows.length >= 2) {
      const existingSynth = await vault.readTextIfExists(synthPath);
      if (processedCount > 0 || !existingSynth) {
        onProgress?.({ kind: "synthesizing", paperCount: synthRows.length });
        synthesizeApiCalls++;
        const synthResp = await client.synthesizeFolder({
          folderName,
          schema,
          rows: synthRows
        });
        await vault.writeText(
          synthPath,
          renderSynthesisNote({
            folderName,
            schema,
            synthesis: synthResp.synthesis,
            paperCount: synthRows.length
          })
        );
      }
      synthesisFilePath = synthPath;
    }

    onProgress?.({ kind: "writing_base", baseFilePath });
    await vault.writeText(baseFilePath, renderBaseFile({ folderPath, folderName, schema }));
  } catch (err) {
    let partialBaseFilePath: string | null = null;
    if (noteFilePaths.length > 0) {
      try {
        await vault.writeText(baseFilePath, renderBaseFile({ folderPath, folderName, schema }));
        partialBaseFilePath = baseFilePath;
      } catch {
        // Ignore secondary write failure so original error propagates
      }
    }
    if (err instanceof GatewayError) {
      err.partialBaseFilePath = partialBaseFilePath;
      err.processedBeforeFailure = processedCount;
    }
    throw err;
  }

  const summary: RunSummary = {
    folderPath,
    schemaId: schema.id,
    schemaHash,
    totalPdfs: pdfs.length,
    processedCount,
    skippedCount,
    overCapFiles,
    verifiedCount,
    visualCount,
    needsCheckCount,
    extractApiCalls,
    synthesizeApiCalls,
    baseFilePath,
    synthesisFilePath,
    noteFilePaths
  };
  onProgress?.({ kind: "done", summary });
  return summary;
}
