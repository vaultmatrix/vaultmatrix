import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import YAML from "yaml";
import { VaultMatrixClient, GatewayError, type HttpTransport } from "../src/client";
import { extractTextWithPdfJs, type PdfJsLike } from "../src/pdf/textExtractor";
import { runVaultMatrix, scanFolderPreflight, type PdfFileEntry, type VaultAdapter } from "../src/runner";
import { parseEnumOptions, PRESET_SCHEMAS, validateSchema } from "../src/schemas";
import type { ExtractionSchema } from "../src/types";
import {
  formatDoneStatus,
  formatPreflightSummary,
  getErrorRecoveryPlan,
  resolveInitialFolder
} from "../src/ui/matrixModal";
import { verifyQuoteAgainstPages } from "../src/verifier";

class MemoryVault implements VaultAdapter {
  private readonly binaries = new Map<string, Uint8Array>();
  readonly texts = new Map<string, string>();

  addPdf(path: string, bytes: Uint8Array): void {
    this.binaries.set(path, bytes);
  }

  async listPdfsInFolder(folderPath: string): Promise<PdfFileEntry[]> {
    const prefix = folderPath ? `${folderPath.replace(/\/+$/, "")}/` : "";
    const out: PdfFileEntry[] = [];
    for (const fullPath of this.binaries.keys()) {
      if (!fullPath.startsWith(prefix)) continue;
      const rel = fullPath.slice(prefix.length);
      if (rel.includes("/") || !rel.toLowerCase().endsWith(".pdf")) continue;
      out.push({
        name: rel,
        baseName: rel.replace(/\.pdf$/i, ""),
        path: fullPath
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const buf = this.binaries.get(path);
    if (!buf) throw new Error(`Missing binary: ${path}`);
    return buf;
  }

  async readTextIfExists(path: string): Promise<string | null> {
    return this.texts.get(path) ?? null;
  }

  async writeText(path: string, content: string): Promise<void> {
    this.texts.set(path, content);
  }
}

async function createMultiPagePdf(pagesText: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pagesText) {
    const page = doc.addPage([612, 792]);
    page.drawText(text, { x: 48, y: 720, size: 11, font, maxWidth: 516, lineHeight: 15 });
  }
  return doc.save();
}

const nodePdfExtractor = async (bytes: Uint8Array) =>
  extractTextWithPdfJs(pdfjsLib as unknown as PdfJsLike, bytes);

interface PaperSpec {
  fileName: string;
  title: string;
  authorsYear: string;
  pages: string[];
  quotes: Record<string, { value: string; quote: string; page: number; visual?: boolean }>;
}

const PAPER_SPECS: PaperSpec[] = [
  {
    fileName: "PaperA.pdf",
    title: "Randomized Batch Pooling in Distributed Inference",
    authorsYear: "Chen et al. 2025",
    pages: [
      "Abstract: We conducted a randomized controlled trial across 120 production GPU clusters evaluating dynamic batch pooling.",
      "Methods: Target population consisted of latency-sensitive inference endpoints using micro-batch size 32 and pooled connections.",
      "Results: Primary endpoint was p99 tail latency in milliseconds. Pooling reduced p99 latency by 22% (d = 0.64, p < 0.001). Limitations: single cloud region tested."
    ],
    quotes: {
      study_design: { value: "RCT", quote: "We conducted a randomized controlled trial across 120 production GPU clusters", page: 1 },
      sample_size: { value: "120", quote: "across 120 production GPU clusters", page: 1 },
      population: { value: "Latency-sensitive inference endpoints", quote: "latency-sensitive inference endpoints using micro-batch size 32", page: 2 },
      intervention: { value: "Dynamic batch pooling (size 32)", quote: "evaluating dynamic batch pooling", page: 1 },
      outcome_measure: { value: "p99 tail latency in milliseconds", quote: "Primary endpoint was p99 tail latency in milliseconds", page: 3 },
      key_finding: { value: "Dynamic batch pooling reduced p99 latency by 22%.", quote: "Pooling reduced p99 latency by 22%", page: 3 },
      effect_size: { value: "d = 0.64, p < 0.001", quote: "d = 0.64, p < 0.001", page: 3 },
      limitations: { value: "Single cloud region tested", quote: "Limitations: single cloud region tested.", page: 3 }
    }
  },
  {
    fileName: "PaperB.pdf",
    title: "Observational Cohort of Large-Batch Throughput",
    authorsYear: "Patel et al. 2026",
    pages: [
      "Introduction: This prospective cohort study analyzed 240 enterprise workloads running unpooled batch size 128 pipelines.",
      "Design: Workloads spanned multi-tenant analytics pipelines with asynchronous queue scheduling.",
      "Findings: Throughput rose by 18% (95% CI 12% to 24%), though cold-start memory spikes remained unmeasured due to telemetry gaps."
    ],
    quotes: {
      study_design: { value: "Cohort", quote: "This prospective cohort study analyzed 240 enterprise workloads", page: 1 },
      sample_size: { value: "240", quote: "analyzed 240 enterprise workloads", page: 1 },
      population: { value: "Multi-tenant analytics pipelines", quote: "multi-tenant analytics pipelines with asynchronous queue scheduling", page: 2 },
      intervention: { value: "Unpooled batch size 128", quote: "running unpooled batch size 128 pipelines", page: 1 },
      outcome_measure: { value: "Batch throughput gain", quote: "Throughput rose by 18%", page: 3 },
      key_finding: { value: "Large batch size 128 raised throughput by 18%.", quote: "Throughput rose by 18% (95% CI 12% to 24%)", page: 3 },
      effect_size: { value: "18% (95% CI 12% to 24%)", quote: "18% (95% CI 12% to 24%)", page: 3 },
      limitations: { value: "Cold-start memory spikes unmeasured", quote: "cold-start memory spikes remained unmeasured due to telemetry gaps.", page: 3 }
    }
  },
  {
    fileName: "PaperC.pdf",
    title: "Cross-Sectional Audit of Clinical Triage Assistants",
    authorsYear: "Gomez 2025",
    pages: [
      "Overview: A cross-sectional evaluation of 85 outpatient triage deployments comparing structured checklists against free-text intake.",
      "Cohort: Rural primary care clinics using offline-capable tablets.",
      "Conclusion: Structured checklists cut intake errors by 31% (OR = 0.69), while figure table OCR quality varied across clinics."
    ],
    quotes: {
      study_design: { value: "Cross-Sectional", quote: "A cross-sectional evaluation of 85 outpatient triage deployments", page: 1 },
      sample_size: { value: "85", quote: "85 outpatient triage deployments", page: 1 },
      population: { value: "Rural primary care clinics", quote: "Rural primary care clinics using offline-capable tablets.", page: 2 },
      intervention: { value: "Structured intake checklists", quote: "comparing structured checklists against free-text intake", page: 1 },
      outcome_measure: { value: "Intake error rate", quote: "cut intake errors by 31%", page: 3 },
      key_finding: { value: "Structured checklists reduced intake errors by 31%.", quote: "Structured checklists cut intake errors by 31% (OR = 0.69)", page: 3 },
      effect_size: { value: "OR = 0.69", quote: "OR = 0.69", page: 3 },
      limitations: { value: "Table values came from scanned clinic forms", quote: "Clinic OCR Figure 2 summary", page: 3, visual: true }
    }
  },
  {
    fileName: "PaperD.pdf",
    title: "Qualitative Field Study on Evidence Matrices",
    authorsYear: "Kim 2026",
    pages: [
      "Background: Qualitative interview study with 18 systematic review authors preparing Cochrane-style matrices.",
      "Themes: Researchers reported quote verification as the top missing safeguard in AI synthesis tools.",
      "Discussion: Direct page deep links reduced manual re-reading time during peer review. Hallucinated citations break trust."
    ],
    quotes: {
      study_design: { value: "Qualitative", quote: "Qualitative interview study with 18 systematic review authors", page: 1 },
      sample_size: { value: "18", quote: "18 systematic review authors", page: 1 },
      population: { value: "Systematic review authors", quote: "18 systematic review authors preparing Cochrane-style matrices.", page: 1 },
      intervention: { value: "Page-linked evidence drawers", quote: "Direct page deep links reduced manual re-reading time", page: 3 },
      outcome_measure: { value: "Reviewer trust and re-reading time", quote: "reduced manual re-reading time during peer review", page: 3 },
      key_finding: { value: "Quote verification is the top missing safeguard.", quote: "quote verification as the top missing safeguard in AI synthesis tools.", page: 2 },
      effect_size: { value: "Not stated in source", quote: "", page: 0 },
      // Deliberately inject a fabricated quote that does NOT exist anywhere in PaperD.pdf:
      limitations: { value: "Small sample size from three universities", quote: "Completely fabricated quote from page ninety nine not in PDF.", page: 2 }
    }
  },
  {
    fileName: "PaperE.pdf",
    title: "Systematic Review of Reproducible Lit Extraction",
    authorsYear: "Alvarez et al. 2026",
    pages: [
      "Scope: Systematic review of 42 empirical studies evaluating LLM literature extraction accuracy.",
      "Methods: Studies were scored on schema adherence, deterministic quote matching, and contradiction recall.",
      "Findings: Verbatim-quote gating lowered hallucinated cell rates from 14% to under 2%. Cross-paper synthesis remained rare."
    ],
    quotes: {
      study_design: { value: "Review", quote: "Systematic review of 42 empirical studies", page: 1 },
      sample_size: { value: "42", quote: "42 empirical studies", page: 1 },
      population: { value: "Empirical LLM extraction evaluations", quote: "42 empirical studies evaluating LLM literature extraction accuracy.", page: 1 },
      intervention: { value: "Deterministic verbatim-quote gating", quote: "Verbatim-quote gating lowered hallucinated cell rates", page: 3 },
      outcome_measure: { value: "Hallucinated cell rate", quote: "lowered hallucinated cell rates from 14% to under 2%", page: 3 },
      key_finding: { value: "Verbatim-quote gating cut hallucinations below 2%.", quote: "Verbatim-quote gating lowered hallucinated cell rates from 14% to under 2%.", page: 3 },
      effect_size: { value: "14% -> <2% hallucination rate", quote: "from 14% to under 2%", page: 3 },
      limitations: { value: "Cross-paper synthesis rarely evaluated", quote: "Cross-paper synthesis remained rare.", page: 3 }
    }
  }
];

describe("VaultMatrix Stage 1 E2E (5 synthetic multi-page PDFs + real PDF.js)", () => {
  it("validates all 4 preset schemas and rejects invalid custom schemas", () => {
    expect(PRESET_SCHEMAS).toHaveLength(4);
    for (const s of PRESET_SCHEMAS) {
      expect(validateSchema(s)).toBeNull();
    }
    const tooManyCols: ExtractionSchema = {
      id: "too-many",
      name: "Too Many",
      columns: Array.from({ length: 11 }, (_, i) => ({
        key: `col_${i}`,
        label: `Col ${i}`,
        type: "text",
        instruction: "x"
      }))
    };
    expect(validateSchema(tooManyCols)).toContain("between 1 and 10");
  });

  it("extracts 5 PDFs, verifies >=90% quotes, catches hallucination, skips on SHA-256 re-run, and writes valid .base + synthesis", async () => {
    const vault = new MemoryVault();
    for (const spec of PAPER_SPECS) {
      const pdfBytes = await createMultiPagePdf(spec.pages);
      vault.addPdf(`Research/${spec.fileName}`, pdfBytes);
    }

    const extractCalls: string[] = [];
    const synthesizeCalls: string[] = [];

    const transport: HttpTransport = async (req) => {
      expect(req.headers["X-Polar-License-Key"]).toBe("VM-TEST-LICENSE-0001");
      const body = JSON.parse(req.body) as Record<string, unknown>;
      if (req.url.endsWith("/v1/vaultmatrix/extract")) {
        const fileName = String(body.file_name);
        extractCalls.push(fileName);
        const spec = PAPER_SPECS.find((p) => p.fileName === fileName)!;
        const fields: Record<string, unknown> = {};
        for (const [key, q] of Object.entries(spec.quotes)) {
          fields[key] = {
            value: q.value,
            verbatim_quote: q.quote,
            page_number: q.page,
            is_visual_table_or_scan: Boolean(q.visual)
          };
        }
        return {
          status: 200,
          json: {
            file_name: fileName,
            pages: spec.pages.length,
            extraction: {
              paper_title: spec.title,
              authors_year: spec.authorsYear,
              fields
            },
            usage: { input_tokens: 2400, output_tokens: 900 },
            cost_micro_usd: 10350
          }
        };
      }
      if (req.url.endsWith("/v1/vaultmatrix/synthesize")) {
        synthesizeCalls.push(String(body.folder_name));
        return {
          status: 200,
          json: {
            folder_name: "Research",
            paper_count: 5,
            synthesis: {
              executive_summary: "Batch pooling improves tail latency while larger batches raise throughput.",
              consensus_findings: [
                {
                  claim: "Structured verification and pooling reduce operational variance.",
                  citations: [
                    { file_name: "PaperA.pdf", page_number: 3, quote: "Pooling reduced p99 latency by 22%" },
                    { file_name: "PaperE.pdf", page_number: 3, quote: "Verbatim-quote gating lowered hallucinated cell rates from 14% to under 2%." }
                  ]
                }
              ],
              contradictions: [
                {
                  topic: "Optimal batch size",
                  summary: "PaperA reports optimal p99 latency at batch size 32 whereas PaperB reports higher throughput at batch size 128.",
                  paper_a: {
                    file_name: "PaperA.pdf",
                    position: "Micro-batch size 32",
                    page_number: 2,
                    quote: "latency-sensitive inference endpoints using micro-batch size 32"
                  },
                  paper_b: {
                    file_name: "PaperB.pdf",
                    position: "Unpooled batch size 128",
                    page_number: 1,
                    quote: "running unpooled batch size 128 pipelines"
                  }
                }
              ],
              gaps: [
                {
                  column_key: "effect_size",
                  missing_files: ["PaperD.pdf"],
                  note: "Not stated in source"
                }
              ]
            },
            usage: { input_tokens: 3000, output_tokens: 800 },
            cost_micro_usd: 10500
          }
        };
      }
      return { status: 404, json: { error: "not_found" } };
    };

    const client = new VaultMatrixClient({
      gatewayUrl: "https://gateway.example.test",
      licenseKey: "VM-TEST-LICENSE-0001",
      transport
    });
    const schema = PRESET_SCHEMAS[0]; // Systematic Lit Review

    // Run 1: extracts all 5 PDFs + synthesizes once
    const run1 = await runVaultMatrix({
      vault,
      client,
      pdfExtractor: nodePdfExtractor,
      folderPath: "Research",
      schema
    });

    expect(extractCalls).toHaveLength(5);
    expect(synthesizeCalls).toHaveLength(1);
    expect(run1.processedCount).toBe(5);
    expect(run1.skippedCount).toBe(0);
    expect(run1.visualCount).toBe(1); // PaperC limitations flagged visual_table_or_scan
    expect(run1.needsCheckCount).toBe(1); // PaperD injected hallucinated quote caught as needs_check

    // Genuine quote verification ratio (>=90% of genuine quotes verified on exact page):
    // 40 total cells across 5 papers - 1 visual - 1 injected hallucinated = 38 genuine non-visual cells -> all 38 verified!
    expect(run1.verifiedCount).toBe(38);
    expect(run1.verifiedCount / 38).toBeGreaterThanOrEqual(0.9);

    // Check PaperA note YAML + Evidence Drawer deep links
    const paperANote = vault.texts.get("Research/PaperA.md")!;
    expect(paperANote).toContain('vm_source_pdf: "[[PaperA.pdf]]"');
    expect(paperANote).toContain("sample_size: 120");
    expect(paperANote).toContain("[[PaperA.pdf#page=3]]");

    // Check PaperD caught the injected hallucination as needs_check (never silently verified!)
    const paperDNote = vault.texts.get("Research/PaperD.md")!;
    expect(paperDNote).toContain("vm_needs_check_count: 1");
    expect(paperDNote).toContain('vm_status: "needs_check"');
    expect(paperDNote).toContain("`needs_check`");

    // Check PaperC flagged visual_table_or_scan
    const paperCNote = vault.texts.get("Research/PaperC.md")!;
    expect(paperCNote).toContain("`visual_table_or_scan`");

    // Check .base YAML parses cleanly and contains table, grouped, and needs_check filter views
    const baseText = vault.texts.get("Research/Research-Matrix.base")!;
    const parsedBase = YAML.parse(baseText) as {
      filters: { and: string[] };
      views: Array<{ type: string; name: string; groupBy?: { property: string }; filters?: { and: string[] } }>;
    };
    expect(parsedBase.filters.and).toContain('file.inFolder("Research")');
    expect(parsedBase.views).toHaveLength(3);
    expect(parsedBase.views[0].type).toBe("table");
    expect(parsedBase.views[1].groupBy?.property).toBe("study_design");
    expect(parsedBase.views[2].filters?.and).toContain("vm_needs_check_count > 0");

    // Check _Synthesis-and-Contradictions.md cites both PaperA and PaperB with page deep links
    const synthNote = vault.texts.get("Research/_Synthesis-and-Contradictions.md")!;
    expect(synthNote).toContain("[[PaperA.pdf#page=2]]");
    expect(synthNote).toContain("[[PaperB.pdf#page=1]]");

    // Run 2: SHA-256 + schema_hash deduplication skips all 5 PDFs with 0 API calls
    extractCalls.length = 0;
    synthesizeCalls.length = 0;
    const run2 = await runVaultMatrix({
      vault,
      client,
      pdfExtractor: nodePdfExtractor,
      folderPath: "Research",
      schema
    });

    expect(run2.skippedCount).toBe(5);
    expect(run2.processedCount).toBe(0);
    expect(run2.extractApiCalls).toBe(0);
    expect(run2.synthesizeApiCalls).toBe(0);
    expect(extractCalls).toHaveLength(0);
    expect(synthesizeCalls).toHaveLength(0);
  });

  it("blocks PDFs exceeding 40 pages locally before making any gateway call", async () => {
    const vault = new MemoryVault();
    const pages41 = Array.from({ length: 41 }, (_, i) => `Synthetic page ${i + 1}`);
    vault.addPdf("BigFolder/TooLong.pdf", await createMultiPagePdf(pages41));

    let calls = 0;
    const client = new VaultMatrixClient({
      gatewayUrl: "https://gateway.example.test",
      licenseKey: "VM-TEST-LICENSE-0001",
      transport: async () => {
        calls++;
        return { status: 500, json: {} };
      }
    });

    const summary = await runVaultMatrix({
      vault,
      client,
      pdfExtractor: nodePdfExtractor,
      folderPath: "BigFolder",
      schema: PRESET_SCHEMAS[0]
    });

    expect(calls).toBe(0);
    expect(summary.processedCount).toBe(0);
    expect(summary.overCapFiles).toHaveLength(1);
    expect(summary.overCapFiles[0].reason).toContain("41 pages");
  });

  it("verifies +/-1 page tolerance, fuzzy matching >=0.85, and surfaces 402/403/429 gateway errors", async () => {
    const pages = [
      "Introduction: baseline model results appear on page one.",
      "Methods: randomized trial with 150 participants across three clinics.",
      "Conclusion: latency dropped sharply."
    ];
    // Quote is actually on page 2 while model reported page 3 (+/-1 tolerance)
    const adjacent = verifyQuoteAgainstPages(
      "randomized trial with 150 participants across three clinics",
      3,
      pages,
      false,
      "150"
    );
    expect(adjacent.status).toBe("verified");
    expect(adjacent.matchedPage).toBe(2);

    // Slight hyphenation/punctuation drift still >=0.85
    const fuzzy = verifyQuoteAgainstPages(
      "randomized trial with 150 participants across 3 clinics",
      2,
      pages,
      false,
      "150"
    );
    expect(fuzzy.matchScore).toBeGreaterThanOrEqual(0.85);
    expect(fuzzy.status).toBe("verified");

    // Unmatched quote with visual_table_or_scan=false must NEVER be marked verified
    const bad = verifyQuoteAgainstPages("completely invented claim", 1, pages, false, "yes");
    expect(bad.status).toBe("needs_check");

    for (const [status, code] of [
      [402, "quota_exhausted"],
      [403, "invalid_license_key"],
      [429, "budget_exhausted"]
    ] as const) {
      const errClient = new VaultMatrixClient({
        gatewayUrl: "https://gateway.example.test",
        licenseKey: "VM-KEY-1234",
        transport: async () => ({ status, json: { error: code } })
      });
      await expect(
        errClient.extractPdf({
          fileName: "a.pdf",
          pdfBytes: new Uint8Array([1, 2, 3]),
          schema: PRESET_SCHEMAS[0]
        })
      ).rejects.toBeInstanceOf(GatewayError);
    }
  });

  it("scans pre-flight folder counts, resolves lastFolderPath, parses custom enum options, and keeps matrixModal free of em-dashes", async () => {
    const emptyVault = new MemoryVault();
    const emptyPreflight = await scanFolderPreflight({
      vault: emptyVault,
      folderPath: "Empty",
      schema: PRESET_SCHEMAS[0]
    });
    expect(emptyPreflight.totalPdfs).toBe(0);
    const formattedEmpty = formatPreflightSummary(emptyPreflight);
    expect(formattedEmpty.isEmpty).toBe(true);
    expect(formattedEmpty.text).toBe(
      "No PDF files found in this folder. Pick a folder containing .pdf files."
    );

    const vault = new MemoryVault();
    const pdf1 = await createMultiPagePdf(["Page 1 text"]);
    const pdf2 = await createMultiPagePdf(["Page 2 text"]);
    vault.addPdf("Lab/One.pdf", pdf1);
    vault.addPdf("Lab/Two.pdf", pdf2);
    // Simulate One.pdf already cached for PRESET_SCHEMAS[0]
    const client = new VaultMatrixClient({
      gatewayUrl: "https://gateway.example.test",
      licenseKey: "VM-KEY-1234",
      transport: async (req) => {
        const body = JSON.parse(req.body) as { file_name?: string };
        return {
          status: 200,
          json: {
            file_name: body.file_name ?? "One.pdf",
            pages: 1,
            extraction: { paper_title: "One", authors_year: "Doe 2025", fields: {} },
            usage: null,
            cost_micro_usd: 0
          }
        };
      }
    });
    // Pre-populate cache only for One.pdf by running on a vault with just One.pdf first
    const seedVault = new MemoryVault();
    seedVault.addPdf("Lab/One.pdf", pdf1);
    await runVaultMatrix({
      vault: seedVault,
      client,
      pdfExtractor: nodePdfExtractor,
      folderPath: "Lab",
      schema: PRESET_SCHEMAS[0]
    });
    vault.texts.set("Lab/One.md", seedVault.texts.get("Lab/One.md")!);

    const preflight = await scanFolderPreflight({
      vault,
      folderPath: "Lab",
      schema: PRESET_SCHEMAS[0]
    });
    expect(preflight).toEqual({
      folderPath: "Lab",
      totalPdfs: 2,
      newCount: 1,
      cachedCount: 1,
      overSizeCapCount: 0
    });
    const formatted = formatPreflightSummary(preflight);
    expect(formatted.isEmpty).toBe(false);
    expect(formatted.text).toContain("2 PDFs found (1 new, 1 cached, 0 credits)");

    expect(resolveInitialFolder(["/", "Inbox", "Lab"], "Lab")).toBe("Lab");
    expect(resolveInitialFolder(["/", "Inbox", "Lab"], "Deleted")).toBe("Inbox");

    const parsedOpts = parseEnumOptions(" RCT , Cohort, , Review ");
    expect(parsedOpts).toEqual(["RCT", "Cohort", "Review"]);
    const customSchema: ExtractionSchema = {
      id: "custom-1",
      name: "Custom",
      columns: [
        { key: "design", label: "Design", type: "enum", options: parsedOpts, instruction: "Study type" }
      ]
    };
    expect(validateSchema(customSchema)).toBeNull();
    expect(validateSchema({ ...customSchema, columns: [{ key: "design", label: "Design", type: "enum", options: parseEnumOptions(" , "), instruction: "x" }] })).toContain("requires at least one option");

    const modalSource = readFileSync(
      path.resolve(__dirname, "..", "src", "ui", "matrixModal.ts"),
      "utf8"
    );
    expect(/\u2014/.test(modalSource)).toBe(false);
  });

  it("writes partial .base and preserves already-extracted notes when quota_exhausted fires mid-batch", async () => {
    const vault = new MemoryVault();
    vault.addPdf("Partial/A.pdf", await createMultiPagePdf(["Alpha paper content"]));
    vault.addPdf("Partial/B.pdf", await createMultiPagePdf(["Beta paper content"]));
    vault.addPdf("Partial/C.pdf", await createMultiPagePdf(["Gamma paper content"]));

    let callNum = 0;
    const client = new VaultMatrixClient({
      gatewayUrl: "https://gateway.example.test",
      licenseKey: "VM-KEY-1234",
      transport: async (req) => {
        callNum++;
        if (callNum === 1) {
          const body = JSON.parse(req.body) as { file_name: string };
          return {
            status: 200,
            json: {
              file_name: body.file_name,
              pages: 1,
              extraction: { paper_title: "Alpha", authors_year: "Kim 2025", fields: {} },
              usage: null,
              cost_micro_usd: 0
            }
          };
        }
        return { status: 402, json: { error: "quota_exhausted" } };
      }
    });

    let caught: unknown = null;
    try {
      await runVaultMatrix({
        vault,
        client,
        pdfExtractor: nodePdfExtractor,
        folderPath: "Partial",
        schema: PRESET_SCHEMAS[0]
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(GatewayError);
    expect(callNum).toBe(2);
    expect(vault.texts.has("Partial/A.md")).toBe(true);
    expect(vault.texts.has("Partial/B.md")).toBe(false);
    expect(vault.texts.has("Partial/Partial-Matrix.base")).toBe(true);

    const plan = getErrorRecoveryPlan(caught);
    expect(plan.showPolarPortal).toBe(true);
    expect(plan.showOpenSettings).toBe(false);
    expect(plan.partialBaseFilePath).toBe("Partial/Partial-Matrix.base");
    expect(plan.message).toContain("Already-extracted notes were saved locally");

    const invalidPlan = getErrorRecoveryPlan(
      new GatewayError(401, "invalid_license_key", "Your Polar License Key was rejected. Check your key in Settings.")
    );
    expect(invalidPlan.showOpenSettings).toBe(true);

    const budgetPlan = getErrorRecoveryPlan(
      new GatewayError(429, "budget_exhausted", "Monthly AI gateway safety cap reached. Already-extracted notes are saved; try again later or contact support.")
    );
    expect(budgetPlan.showClose).toBe(true);

    expect(
      formatDoneStatus({
        folderPath: "Partial",
        schemaId: PRESET_SCHEMAS[0].id,
        schemaHash: "h",
        totalPdfs: 5,
        processedCount: 0,
        skippedCount: 5,
        overCapFiles: [],
        verifiedCount: 0,
        visualCount: 0,
        needsCheckCount: 0,
        extractApiCalls: 0,
        synthesizeApiCalls: 0,
        baseFilePath: "Partial/Partial-Matrix.base",
        synthesisFilePath: null,
        noteFilePaths: []
      })
    ).toBe("All 5 PDFs are up to date for this schema (0 credits used).");
  });
});
