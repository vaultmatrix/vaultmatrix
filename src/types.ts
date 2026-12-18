export type ColumnType = "text" | "number" | "enum" | "boolean";

export type SchemaColumn =
  | {
      key: string;
      label: string;
      type: "enum";
      options: string[];
      instruction: string;
    }
  | {
      key: string;
      label: string;
      type: "text" | "number" | "boolean";
      instruction: string;
    };

export interface ExtractionSchema {
  id: string;
  name: string;
  columns: SchemaColumn[];
}

export type VerificationStatus = "verified" | "visual_table_or_scan" | "needs_check";

export interface RawExtractedCell {
  value: string;
  verbatim_quote: string;
  page_number: number;
  is_visual_table_or_scan: boolean;
}

export interface PaperExtraction {
  paper_title: string;
  authors_year: string;
  fields: Record<string, RawExtractedCell>;
}

export interface ExtractResponse {
  file_name: string;
  pages: number;
  extraction: PaperExtraction;
  usage: { input_tokens: number; output_tokens: number } | null;
  cost_micro_usd: number;
}

export interface VerifiedCell {
  key: string;
  label: string;
  type: ColumnType;
  rawValue: string;
  typedValue: string | number | boolean | null;
  verbatimQuote: string;
  pageNumber: number;
  matchedPage: number;
  matchScore: number;
  status: VerificationStatus;
}

export interface ConsensusCitation {
  file_name: string;
  page_number: number;
  quote: string;
}

export interface ConsensusFinding {
  claim: string;
  citations: ConsensusCitation[];
}

export interface ContradictionSide {
  file_name: string;
  position: string;
  page_number: number;
  quote: string;
}

export interface ContradictionItem {
  topic: string;
  summary: string;
  paper_a: ContradictionSide;
  paper_b: ContradictionSide;
}

export interface CoverageGap {
  column_key: string;
  missing_files: string[];
  note: string;
}

export interface SynthesisResult {
  executive_summary: string;
  consensus_findings: ConsensusFinding[];
  contradictions: ContradictionItem[];
  gaps: CoverageGap[];
}

export interface SynthesizeResponse {
  folder_name: string;
  paper_count: number;
  synthesis: SynthesisResult;
  usage: { input_tokens: number; output_tokens: number } | null;
  cost_micro_usd: number;
}

export interface VaultMatrixSettings {
  gatewayUrl: string;
  licenseKey: string;
  defaultSchemaId: string;
  lastFolderPath: string;
  customSchemas: ExtractionSchema[];
}

export interface FolderPreflightSummary {
  folderPath: string;
  totalPdfs: number;
  newCount: number;
  cachedCount: number;
  overSizeCapCount: number;
}

export type RunProgressEvent =
  | { kind: "scanning"; totalPdfs: number }
  | { kind: "skipped_cached"; fileName: string }
  | { kind: "skipped_over_cap"; fileName: string; reason: string }
  | { kind: "extracting"; fileName: string; index: number; total: number }
  | { kind: "verifying"; fileName: string; verified: number; visual: number; needsCheck: number }
  | { kind: "synthesizing"; paperCount: number }
  | { kind: "writing_base"; baseFilePath: string }
  | { kind: "done"; summary: RunSummary };

export interface RunSummary {
  folderPath: string;
  schemaId: string;
  schemaHash: string;
  totalPdfs: number;
  processedCount: number;
  skippedCount: number;
  overCapFiles: Array<{ fileName: string; reason: string }>;
  verifiedCount: number;
  visualCount: number;
  needsCheckCount: number;
  extractApiCalls: number;
  synthesizeApiCalls: number;
  baseFilePath: string;
  synthesisFilePath: string | null;
  noteFilePaths: string[];
}
