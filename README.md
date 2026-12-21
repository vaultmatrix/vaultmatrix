# VaultMatrix

Batch-extract a folder of PDFs inside your Obsidian vault into native **Obsidian Bases** (`.base` + typed YAML notes), with local PDF.js verbatim-quote verification, clickable `[[paper.pdf#page=N]]` deep links, and a cross-paper contradiction summary.

Requires **Obsidian 1.9.0+** (for native Bases). The plugin client is open-source under the **MIT License** (`main.js` is ~58.4 KB, compiled without obfuscation).

---

## Paid Service & External AI Disclosure (Obsidian Developer Policy)

VaultMatrix is an open-source MIT Obsidian client paired with a paid cloud extraction gateway billed through **Polar.sh** (`vaultmatrix`).

- **Pricing tiers:**
  - **Free Trial:** `$0` (10 PDFs lifetime + 1 cross-paper synthesis, no card required) — [Start Free Trial](https://buy.polar.sh/polar_cl_B48GX8R1oXzQR6lJimBk1bIl16ef41J6LREgx4Uh9OP)
  - **Starter Pack (one-time):** `$19` (150 PDF credits + 6 syntheses, valid 12 months) — [Buy Starter Pack](https://buy.polar.sh/polar_cl_KFRu9ikm11V5eNIg3T9Rmg5LNDudFsSexJgKI2tebRq)
  - **Pro Monthly:** `$15/mo` (200 PDFs/mo + 10 syntheses/mo) — [Subscribe Pro Monthly](https://buy.polar.sh/polar_cl_h3jynpDakbwwtindTasALX3LhP4AIeBgqr9362JlhKy)
  - Manage licenses or cancel monthly subscriptions anytime in the [Polar Customer Portal](https://polar.sh/vaultmatrix/portal).
- **What leaves your device:** Only new or changed PDFs that pass local size and page checks (`<=40` pages, `<=20 MB`) and your active schema JSON are sent over HTTPS when you start a run.
- **External AI processing:** The VaultMatrix gateway (Google Cloud Run) validates your Polar license key and forwards PDF bytes strictly in RAM to **Google Vertex AI** (`gemini-3.8-flash` on the `global` endpoint, meaning Google may process requests outside your local region). PDF bytes are discarded immediately after extraction, with zero server disk or Cloud Storage retention. Under Google Cloud Service Specific Terms (`§5.2` and `§20(h)`), Vertex AI Customer Data is excluded from Google model training.
- **What stays local:** SHA-256 deduplication, file-size and page-count checks, and PDF.js verbatim-quote verification run locally inside Obsidian.
- **Zero telemetry:** VaultMatrix contains no hidden telemetry, usage analytics, or tracking scripts.

---

## How VaultMatrix Differs From Single-PDF Converters & Web Matrix Tools

| Workflow | Single-PDF Converters (`PDF -> MD`) | Closed Web Matrix Tools | VaultMatrix |
| :--- | :--- | :--- | :--- |
| **Unit of work** | One PDF converted into raw prose | Folder of PDFs in a cloud workspace | Folder of PDFs inside your Obsidian vault |
| **Structured comparison** | None (manual copy-paste into tables) | Hosted web table (CSV export only) | Native Obsidian `.base` views + typed YAML |
| **Citation deep links** | Manual or none | Web viewer only | Clickable `[[paper.pdf#page=N]]` inside Obsidian |
| **Hallucination check** | None | Model self-reported | Local PDF.js verbatim-quote verifier per cell |
| **Vendor lock-in** | None | High (tables live on external servers) | None (plain `.md` and `.base` files in your vault) |

---

## What VaultMatrix Writes to Your Vault

Running VaultMatrix on a folder produces three native vault artifacts:

1. **One Markdown note per PDF (`<PaperName>.md`):**
   - Typed YAML frontmatter (`vm_source_pdf`, `vm_pdf_sha256`, `vm_schema_id`, `vm_schema_hash`, `vm_pages`, `vm_paper_title`, `vm_authors_year`, `vm_status`, `vm_needs_check_count`, `vm_visual_count`, plus one typed property per schema column).
   - An **Evidence Drawer** table listing every extracted field, its verification tag, a clickable `[[paper.pdf#page=N]]` link (compatible with Obsidian's built-in PDF viewer and `PDF++`), and the verbatim supporting quote.
2. **A native Obsidian Bases file (`<Folder>-Matrix.base`):**
   - **Main Table (`<Folder> Matrix`):** All extracted columns alongside title, authors/year, and verification status.
   - **Grouped View:** Automatically grouped by your schema's first `enum` column (or `vm_status` if no enum column is present).
   - **Needs Check View:** Pre-filtered to `vm_needs_check_count > 0` so unverified cells are audited before you cite them.
3. **Cross-paper synthesis (`_Synthesis-and-Contradictions.md`):**
   - Executive Summary, Consensus Findings (with `[[file.pdf#page=N]]` citations), Contradictions & Methodological Conflicts (citing both Side A and Side B with page-linked quotes), and Coverage Gaps listing missing fields per file.

---

## Built-In Presets & Custom Schemas

Choose from 4 built-in presets or create custom schemas with **1 to 10 typed columns** (`text`, `number`, `enum`, `boolean`), each with its own extraction instruction:

1. **Systematic Lit Review (`systematic-lit-review`, 8 columns):** `study_design` (`enum`: RCT, Cohort, Cross-Sectional, Qualitative, Review, Other), `sample_size` (`number`), `population`, `intervention`, `outcome_measure`, `key_finding`, `effect_size`, `limitations`.
2. **Empirical Paper Matrix (`empirical-paper-matrix`, 7 columns):** `research_question`, `dataset_source`, `methodology`, `headline_metric` (`number`), `baseline_delta`, `reproducible_artifacts` (`boolean`), `caveats`.
3. **UX/Interview Synthesis (`ux-interview-synthesis`, 7 columns):** `participant_segment`, `participant_count` (`number`), `research_method` (`enum`: Interview, Usability Test, Diary Study, Survey, Field Observation, Mixed), `top_pain_point`, `current_workaround`, `severity` (`enum`: Critical, High, Medium, Low), `requested_capability`.
4. **Technical Spec Comparison (`technical-spec-comparison`, 7 columns):** `system_name`, `consistency_model` (`enum`: Linearizable, Sequential, Causal, Eventual, Snapshot, Not Applicable), `max_latency_ms` (`number`), `auth_mechanism`, `hard_limits`, `fail_closed` (`boolean`), `failure_mode`.

---

## Local Verbatim-Quote Verification & SHA-256 Deduplication

### Deterministic Local Quote Check
After extraction returns structured values, quotes, and page numbers, VaultMatrix extracts each PDF's text layer locally with PDF.js and checks every `verbatim_quote` against `page_number` (with a `+/-1` page tolerance after normalizing Unicode, ligatures, soft hyphens, and line-break hyphenation). Each cell receives one of three tags:

- **`verified`:** Exact substring match or sliding-window character-bigram similarity (`>= 0.85`) found on the cited page (or explicitly `"Not stated in source"` with no quote).
- **`visual_table_or_scan`:** The value came from a table, figure, chart, or scanned page where the local PDF text layer differs or is absent.
- **`needs_check`:** The returned quote did not match the local PDF text layer. Unmatched quotes are never silently marked verified; they are flagged in the Evidence Drawer and surfaced in the `.base` file's `Needs Check` view.

### Zero Duplicate Charges (SHA-256 Cache)
Each generated note stores `vm_pdf_sha256` (content hash of the PDF) and `vm_schema_hash` (canonical hash of the active schema). Re-running a folder after dropping in new papers skips unchanged PDFs locally with zero API calls and zero credit consumption.

---

## Limits & Current Scope (v0.1)

- **Per-PDF hard caps:** Maximum **40 pages** and **20 MB** per PDF. Both limits are checked locally before upload; oversized PDFs are skipped with a clear notice and never leave your machine.
- **Minimum Obsidian version:** Obsidian `1.9.0` or newer (native Bases support).
- **Not yet in v0.1 (roadmap):** Direct Zotero / Better BibTeX citekey sync is not included in v0.1; papers are indexed by vault filename and extracted title/authors.

---

## Installation

### Option 1: Install via BRAT (Recommended Before Community Directory Approval)
1. Install and enable the **BRAT** plugin from Obsidian Community Plugins.
2. Open **Settings -> BRAT -> Add Beta plugin**.
3. Paste the repository URL: `https://github.com/vaultmatrix/vaultmatrix`.
4. Enable **VaultMatrix** in **Settings -> Community plugins**.

### Option 2: Manual GitHub Release Install
1. Download `manifest.json`, `main.js`, and `styles.css` from the latest GitHub Release at `https://github.com/vaultmatrix/vaultmatrix/releases/tag/0.1.2`.
2. Copy all three files into `<your-vault>/.obsidian/plugins/vaultmatrix/`.
3. Reload Obsidian and enable **VaultMatrix** in **Settings -> Community plugins**.

### Option 3: Build From Source
```bash
npm install
npm run build
```
Copy `manifest.json`, `main.js`, and `styles.css` into `<your-vault>/.obsidian/plugins/vaultmatrix/`.

---

## Quick Start

1. Open **Settings -> VaultMatrix**, enter your **Polar License Key**, and set **Gateway Endpoint URL** (blank by default) to `https://vertex-gateway-588698782832.asia-southeast1.run.app`, then choose your default schema.
2. Click the **VaultMatrix** ribbon icon (or run `VaultMatrix: Extract PDF Folder` from the Command Palette).
3. Select a vault folder containing PDFs and pick a preset or custom schema.
4. Open the generated `<Folder>-Matrix.base` to sort/filter rows, audit the `Needs Check` view first, and review `_Synthesis-and-Contradictions.md`.

---

## License

MIT License. See [LICENSE](LICENSE) for full text.
