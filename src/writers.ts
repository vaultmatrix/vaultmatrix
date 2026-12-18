import type {
  ExtractionSchema,
  SynthesisResult,
  VerifiedCell
} from "./types";

function yamlString(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/g, " ").trim());
}

function yamlScalar(value: string | number | boolean | null): string {
  if (value === null) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  return yamlString(value);
}

function overallStatus(cells: readonly VerifiedCell[]): "verified" | "has_visual" | "needs_check" {
  if (cells.some((c) => c.status === "needs_check")) return "needs_check";
  if (cells.some((c) => c.status === "visual_table_or_scan")) return "has_visual";
  return "verified";
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

export function renderPaperNote(params: {
  pdfFileName: string;
  pdfSha256: string;
  schema: ExtractionSchema;
  schemaHash: string;
  pageCount: number;
  paperTitle: string;
  authorsYear: string;
  cells: readonly VerifiedCell[];
}): string {
  const {
    pdfFileName,
    pdfSha256,
    schema,
    schemaHash,
    pageCount,
    paperTitle,
    authorsYear,
    cells
  } = params;
  const needsCheckCount = cells.filter((c) => c.status === "needs_check").length;
  const visualCount = cells.filter((c) => c.status === "visual_table_or_scan").length;
  const status = overallStatus(cells);

  const fm: string[] = [
    "---",
    `vm_source_pdf: ${yamlString(`[[${pdfFileName}]]`)}`,
    `vm_pdf_name: ${yamlString(pdfFileName)}`,
    `vm_pdf_sha256: ${yamlString(pdfSha256)}`,
    `vm_schema_id: ${yamlString(schema.id)}`,
    `vm_schema_hash: ${yamlString(schemaHash)}`,
    `vm_pages: ${pageCount}`,
    `vm_paper_title: ${yamlString(paperTitle || pdfFileName)}`,
    `vm_authors_year: ${yamlString(authorsYear || "Unknown")}`,
    `vm_needs_check_count: ${needsCheckCount}`,
    `vm_visual_count: ${visualCount}`,
    `vm_status: ${yamlString(status)}`
  ];

  for (const cell of cells) {
    fm.push(`${cell.key}: ${yamlScalar(cell.typedValue)}`);
  }
  fm.push("---", "");

  const lines: string[] = [
    ...fm,
    `# ${paperTitle || pdfFileName}`,
    "",
    `- **Source PDF:** [[${pdfFileName}]] (${pageCount} pages)`,
    `- **Authors / Year:** ${authorsYear || "Unknown"}`,
    `- **Schema:** ${schema.name} (\`${schema.id}\`)`,
    `- **Verification Summary:** ${cells.length - needsCheckCount - visualCount} verified · ${visualCount} visual_table_or_scan · ${needsCheckCount} needs_check`,
    "",
    "## Evidence Drawer",
    "",
    "| Field | Extracted Value | Status | Page Link | Verbatim Quote |",
    "| :--- | :--- | :--- | :--- | :--- |"
  ];

  for (const cell of cells) {
    const pageTarget = cell.matchedPage > 0 ? cell.matchedPage : cell.pageNumber;
    const pageLink = pageTarget > 0 ? `[[${pdfFileName}#page=${pageTarget}]]` : "—";
    const quote = cell.verbatimQuote ? `"${escapeCell(cell.verbatimQuote)}"` : "—";
    const displayVal = cell.rawValue || "Not stated in source";
    lines.push(
      `| ${escapeCell(cell.label)} | ${escapeCell(displayVal)} | \`${cell.status}\` | ${pageLink} | ${quote} |`
    );
  }

  lines.push("");
  return lines.join("\n");
}

export function renderBaseFile(params: {
  folderPath: string;
  folderName: string;
  schema: ExtractionSchema;
}): string {
  const { folderPath, folderName, schema } = params;
  const escapedFolder = yamlString(folderPath);
  const enumCol = schema.columns.find((c) => c.type === "enum");
  const groupCol = enumCol ? enumCol.key : "vm_status";

  const properties: string[] = [
    "properties:",
    "  file.name:",
    '    displayName: "Paper Note"',
    "  vm_paper_title:",
    '    displayName: "Title"',
    "  vm_authors_year:",
    '    displayName: "Authors / Year"',
    "  vm_status:",
    '    displayName: "Verify Status"',
    "  vm_needs_check_count:",
    '    displayName: "Needs Check"'
  ];
  for (const col of schema.columns) {
    properties.push(`  ${col.key}:`, `    displayName: ${yamlString(col.label)}`);
  }

  const orderLines: string[] = [
    "      - file.name",
    "      - vm_paper_title",
    "      - vm_authors_year",
    "      - vm_status",
    "      - vm_needs_check_count",
    ...schema.columns.map((c) => `      - ${c.key}`)
  ];

  const lines: string[] = [
    "filters:",
    "  and:",
    `    - file.inFolder(${escapedFolder})`,
    '    - file.ext == "md"',
    '    - "!vm_pdf_sha256.isEmpty()"',
    ...properties,
    "views:",
    "  - type: table",
    `    name: ${yamlString(`${folderName} Matrix`)}`,
    "    order:",
    ...orderLines,
    "  - type: table",
    `    name: ${yamlString(`Grouped by ${enumCol ? enumCol.label : "Verify Status"}`)}`,
    "    groupBy:",
    `      property: ${groupCol}`,
    "      direction: ASC",
    "    order:",
    ...orderLines,
    "  - type: table",
    '    name: "Needs Check"',
    "    filters:",
    "      and:",
    '        - "vm_needs_check_count > 0"',
    "    order:",
    "      - file.name",
    "      - vm_paper_title",
    "      - vm_status",
    "      - vm_needs_check_count"
  ];

  return lines.join("\n") + "\n";
}

export function renderSynthesisNote(params: {
  folderName: string;
  schema: ExtractionSchema;
  synthesis: SynthesisResult;
  paperCount: number;
}): string {
  const { folderName, schema, synthesis, paperCount } = params;
  const lines: string[] = [
    "---",
    `vm_synthesis_folder: ${yamlString(folderName)}`,
    `vm_schema_id: ${yamlString(schema.id)}`,
    `vm_paper_count: ${paperCount}`,
    "---",
    "",
    `# ${folderName} — Synthesis & Contradictions`,
    "",
    `Synthesized across **${paperCount} papers** using schema **${schema.name}** (\`${schema.id}\`).`,
    "",
    "## Executive Summary",
    "",
    synthesis.executive_summary || "No summary generated.",
    "",
    "## Consensus Findings",
    ""
  ];

  if (synthesis.consensus_findings.length === 0) {
    lines.push("- No shared consensus claims identified.", "");
  } else {
    for (const item of synthesis.consensus_findings) {
      const refs = item.citations
        .map((c) => `[[${c.file_name}#page=${c.page_number}]] ("${c.quote}")`)
        .join("; ");
      lines.push(`- **${item.claim}** — ${refs}`);
    }
    lines.push("");
  }

  lines.push("## Contradictions & Methodological Conflicts", "");
  if (synthesis.contradictions.length === 0) {
    lines.push("- No explicit contradictions detected across the extracted papers.", "");
  } else {
    for (const conflict of synthesis.contradictions) {
      lines.push(
        `### ${conflict.topic}`,
        "",
        conflict.summary,
        "",
        `- **Side A ([[${conflict.paper_a.file_name}#page=${conflict.paper_a.page_number}]]):** ${conflict.paper_a.position} — "${conflict.paper_a.quote}"`,
        `- **Side B ([[${conflict.paper_b.file_name}#page=${conflict.paper_b.page_number}]]):** ${conflict.paper_b.position} — "${conflict.paper_b.quote}"`,
        ""
      );
    }
  }

  lines.push("## Coverage Gaps", "");
  if (synthesis.gaps.length === 0) {
    lines.push("- All schema columns populated across every paper.", "");
  } else {
    for (const gap of synthesis.gaps) {
      const files = gap.missing_files.length > 0 ? gap.missing_files.join(", ") : "None";
      lines.push(`- **\`${gap.column_key}\`**: ${gap.note} (Missing in: ${files})`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
