import { App, Modal, Notice, Setting, TFile } from "obsidian";
import { GatewayError, VaultMatrixClient } from "../client";
import { listVaultFolders, ObsidianVaultAdapter } from "../obsidianVaultAdapter";
import { createObsidianPdfExtractor } from "../pdf/textExtractor";
import { runVaultMatrix, scanFolderPreflight } from "../runner";
import { allSchemas, findSchema, MAX_SCHEMA_COLUMNS, parseEnumOptions, validateSchema } from "../schemas";
import type {
  ColumnType,
  ExtractionSchema,
  FolderPreflightSummary,
  RunProgressEvent,
  RunSummary,
  SchemaColumn,
  VaultMatrixSettings
} from "../types";

export const POLAR_PORTAL_URL = "https://polar.sh";

export function resolveInitialFolder(folders: readonly string[], lastFolderPath?: string): string {
  const saved = (lastFolderPath ?? "").trim();
  if (saved && folders.includes(saved)) {
    return saved;
  }
  return folders.find((f) => f !== "/") ?? folders[0] ?? "/";
}

export function formatPreflightSummary(summary: FolderPreflightSummary): {
  text: string;
  isEmpty: boolean;
} {
  if (summary.totalPdfs === 0) {
    return {
      isEmpty: true,
      text: "No PDF files found in this folder. Pick a folder containing .pdf files."
    };
  }
  const noun = summary.totalPdfs === 1 ? "PDF" : "PDFs";
  const capSuffix = summary.overSizeCapCount > 0 ? ` · ${summary.overSizeCapCount} over 20 MB cap` : "";
  return {
    isEmpty: false,
    text: `${summary.totalPdfs} ${noun} found (${summary.newCount} new, ${summary.cachedCount} cached, 0 credits${capSuffix})`
  };
}

export function formatDoneStatus(summary: RunSummary): string {
  if (summary.processedCount === 0 && summary.skippedCount > 0 && summary.overCapFiles.length === 0) {
    return `All ${summary.skippedCount} PDFs are up to date for this schema (0 credits used).`;
  }
  return `Done: ${summary.processedCount} extracted, ${summary.skippedCount} cached, ${summary.needsCheckCount} cells flagged needs_check.`;
}

export interface ErrorRecoveryPlan {
  message: string;
  showOpenSettings: boolean;
  showPolarPortal: boolean;
  showClose: boolean;
  partialBaseFilePath: string | null;
}

export function getErrorRecoveryPlan(err: unknown): ErrorRecoveryPlan {
  if (err instanceof GatewayError) {
    const showOpenSettings =
      err.code === "invalid_license_key" ||
      err.code === "missing_license_key" ||
      err.code === "missing_gateway_url";
    const showPolarPortal =
      err.code === "quota_exhausted" || err.code === "license_quota_exhausted";
    const showClose = !showOpenSettings && !showPolarPortal;
    return {
      message: err.message,
      showOpenSettings,
      showPolarPortal,
      showClose,
      partialBaseFilePath: err.partialBaseFilePath
    };
  }
  return {
    message: err instanceof Error ? err.message : "Extraction failed.",
    showOpenSettings: false,
    showPolarPortal: false,
    showClose: true,
    partialBaseFilePath: null
  };
}

export class VaultMatrixModal extends Modal {
  private settings: VaultMatrixSettings;
  private readonly onSaveSettings: (next: VaultMatrixSettings) => Promise<void>;
  private selectedFolder: string;
  private selectedSchemaId: string;
  private customDraft: ExtractionSchema | null = null;
  private isRunning = false;
  private isFolderEmpty = false;
  private preflightSeq = 0;

  constructor(
    app: App,
    settings: VaultMatrixSettings,
    onSaveSettings: (next: VaultMatrixSettings) => Promise<void>
  ) {
    super(app);
    this.settings = settings;
    this.onSaveSettings = onSaveSettings;
    const folders = listVaultFolders(app.vault);
    this.selectedFolder = resolveInitialFolder(folders, settings.lastFolderPath);
    this.selectedSchemaId = settings.defaultSchemaId;
  }

  private async persistSettings(patch: Partial<VaultMatrixSettings>): Promise<void> {
    this.settings = { ...this.settings, ...patch };
    await this.onSaveSettings(this.settings);
  }

  private openPluginSettings(): void {
    const settingApi = (
      this.app as unknown as {
        setting?: { open?: () => void; openTabById?: (id: string) => void };
      }
    ).setting;
    this.close();
    settingApi?.open?.();
    settingApi?.openTabById?.("vaultmatrix");
  }

  private async openVaultFile(filePath: string | null): Promise<void> {
    if (!filePath) return;
    const target = this.app.vault.getAbstractFileByPath(filePath);
    if (target instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(target);
      this.close();
    }
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("vaultmatrix-modal");

    contentEl.createEl("h2", { text: "VaultMatrix: Multi-PDF Evidence Matrix" });
    contentEl.createEl("p", {
      cls: "vaultmatrix-muted",
      text: "Extracts PDFs (up to 40 pages / 20 MB) into typed Obsidian Bases notes, verifies quotes locally, and checks cross-paper contradictions."
    });

    const hasCredentials = Boolean(
      this.settings.licenseKey.trim() && this.settings.gatewayUrl.trim()
    );
    if (!hasCredentials) {
      const disclosure = contentEl.createDiv({ cls: "vaultmatrix-disclosure" });
      disclosure.createEl("p", {
        text: "Add your Polar License Key and Gateway URL in Settings to run cloud extraction."
      });
      const settingsShortcut = disclosure.createEl("button", {
        cls: "mod-cta",
        text: "Open Settings"
      });
      settingsShortcut.addEventListener("click", () => this.openPluginSettings());
    }

    const folders = listVaultFolders(this.app.vault);
    new Setting(contentEl)
      .setName("PDF folder")
      .setDesc("Only new or changed PDFs (by SHA-256) are sent to the gateway.")
      .addDropdown((dd) => {
        for (const folder of folders) {
          dd.addOption(folder, folder === "/" ? "Vault root (/)" : folder);
        }
        dd.setValue(this.selectedFolder);
        dd.onChange(async (val) => {
          this.selectedFolder = val;
          await this.persistSettings({ lastFolderPath: val });
          void refreshPreflight();
        });
      });

    const preflightEl = contentEl.createDiv({ cls: "vaultmatrix-preflight vaultmatrix-muted" });
    const emptyBannerEl = contentEl.createDiv({ cls: "vaultmatrix-empty-banner" });
    emptyBannerEl.hide();

    const schemas = allSchemas(this.settings.customSchemas);
    const schemaSection = contentEl.createDiv({ cls: "vaultmatrix-schema-section" });
    new Setting(schemaSection)
      .setName("Extraction schema")
      .setDesc("Choose a preset or customize up to 10 typed columns.")
      .addDropdown((dd) => {
        for (const s of schemas) {
          dd.addOption(s.id, s.name);
        }
        dd.addOption("__custom_new__", "+ Create custom schema");
        dd.setValue(this.selectedSchemaId);
        dd.onChange((val) => {
          if (val === "__custom_new__") {
            this.customDraft = {
              id: `custom-${Date.now().toString(36)}`,
              name: "Custom Matrix",
              columns: [
                {
                  key: "key_finding",
                  label: "Key Finding",
                  type: "text",
                  instruction: "Primary claim or result."
                }
              ]
            };
          } else {
            this.customDraft = null;
            this.selectedSchemaId = val;
          }
          renderCustomEditor();
          void refreshPreflight();
        });
      });

    const customEditorEl = contentEl.createDiv({ cls: "vaultmatrix-custom-editor" });
    const renderCustomEditor = (): void => {
      customEditorEl.empty();
      if (!this.customDraft) return;
      const draft = this.customDraft;

      new Setting(customEditorEl)
        .setName("Custom schema name")
        .addText((t) =>
          t.setValue(draft.name).onChange((v) => {
            draft.name = v;
          })
        );

      draft.columns.forEach((col, idx) => {
        const row = customEditorEl.createDiv({ cls: "vaultmatrix-col-row" });
        new Setting(row)
          .setName(`Column ${idx + 1}`)
          .addText((t) =>
            t
              .setPlaceholder("key_name")
              .setValue(col.key)
              .onChange((v) => {
                col.key = v.trim();
              })
          )
          .addText((t) =>
            t
              .setPlaceholder("Display label")
              .setValue(col.label)
              .onChange((v) => {
                col.label = v;
              })
          )
          .addDropdown((dd) => {
            for (const kind of ["text", "number", "enum", "boolean"] as const) {
              dd.addOption(kind, kind);
            }
            dd.setValue(col.type);
            dd.onChange((val) => {
              const nextType = val as ColumnType;
              const updated: SchemaColumn =
                nextType === "enum"
                  ? {
                      key: col.key,
                      label: col.label,
                      type: "enum",
                      options: col.type === "enum" ? col.options : ["Option A", "Option B"],
                      instruction: col.instruction
                    }
                  : { key: col.key, label: col.label, type: nextType, instruction: col.instruction };
              draft.columns[idx] = updated;
              renderCustomEditor();
            });
          })
          .addExtraButton((btn) =>
            btn.setIcon("trash").setTooltip("Remove column").onClick(() => {
              if (draft.columns.length > 1) {
                draft.columns.splice(idx, 1);
                renderCustomEditor();
              }
            })
          );

        const details = row.createEl("details", { cls: "vaultmatrix-col-details" });
        details.createEl("summary", { text: "Instruction & options" });

        new Setting(details)
          .setName("Extraction instruction")
          .addText((t) =>
            t
              .setPlaceholder("What should be extracted from each PDF?")
              .setValue(col.instruction)
              .onChange((v) => {
                col.instruction = v;
              })
          );

        if (col.type === "enum") {
          new Setting(details)
            .setName("Enum options (comma-separated)")
            .addText((t) =>
              t
                .setPlaceholder("Option A, Option B")
                .setValue(col.options.join(", "))
                .onChange((v) => {
                  col.options = parseEnumOptions(v);
                })
            );
        }
      });

      if (draft.columns.length < MAX_SCHEMA_COLUMNS) {
        new Setting(customEditorEl).addButton((btn) =>
          btn.setButtonText("Add column").onClick(() => {
            draft.columns.push({
              key: `col_${draft.columns.length + 1}`,
              label: `Column ${draft.columns.length + 1}`,
              type: "text",
              instruction: "Extract relevant evidence."
            });
            renderCustomEditor();
          })
        );
      }
    };
    renderCustomEditor();

    const statusBox = contentEl.createDiv({
      cls: "vaultmatrix-status",
      attr: { "aria-live": "polite" }
    });

    const progressTrack = contentEl.createDiv({
      cls: "vaultmatrix-progress-track",
      attr: {
        role: "progressbar",
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-valuenow": "0"
      }
    });
    const progressFill = progressTrack.createDiv({ cls: "vaultmatrix-progress-fill" });
    progressTrack.hide();

    const errorBannerEl = contentEl.createDiv({ cls: "vaultmatrix-error-banner" });
    errorBannerEl.hide();

    const logList = contentEl.createEl("ul", { cls: "vaultmatrix-log" });
    const actionsRow = contentEl.createDiv({ cls: "vaultmatrix-actions" });

    const runBtn = actionsRow.createEl("button", {
      cls: "mod-cta",
      text: "Extract & Verify Folder"
    });
    const openBaseBtn = actionsRow.createEl("button", {
      cls: "mod-cta",
      text: "Open Matrix (.base)"
    });
    openBaseBtn.hide();

    const openSynthesisBtn = actionsRow.createEl("button", {
      text: "Open Contradictions"
    });
    openSynthesisBtn.hide();

    let createdBasePath: string | null = null;
    let createdSynthesisPath: string | null = null;

    openBaseBtn.addEventListener("click", () => {
      void this.openVaultFile(createdBasePath);
    });
    openSynthesisBtn.addEventListener("click", () => {
      void this.openVaultFile(createdSynthesisPath);
    });

    const syncRunButtonState = (): void => {
      runBtn.disabled = !hasCredentials || this.isFolderEmpty || this.isRunning;
    };

    const setProgress = (current: number, total: number): void => {
      const pct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
      progressTrack.show();
      progressTrack.setAttribute("aria-valuenow", String(pct));
      progressFill.style.width = `${pct}%`;
    };

    const appendBadgeRow = (
      label: string,
      badges: Array<{ text: string; cls: string }>,
      rowClass = ""
    ): void => {
      const li = logList.createEl("li", { cls: `vaultmatrix-log-row ${rowClass}`.trim() });
      li.createSpan({ cls: "vaultmatrix-row-name", text: label });
      const badgeWrap = li.createSpan({ cls: "vaultmatrix-row-badges" });
      for (const b of badges) {
        badgeWrap.createSpan({ cls: `vm-badge ${b.cls}`, text: b.text });
      }
      logList.scrollTop = logList.scrollHeight;
    };

    const activeSchemaForPreflight = (): ExtractionSchema => {
      if (this.customDraft) return this.customDraft;
      return findSchema(this.selectedSchemaId, this.settings.customSchemas);
    };

    const refreshPreflight = async (): Promise<void> => {
      const seq = ++this.preflightSeq;
      preflightEl.setText("Scanning folder...");
      try {
        const folderPath = this.selectedFolder === "/" ? "" : this.selectedFolder;
        const summary = await scanFolderPreflight({
          vault: new ObsidianVaultAdapter(this.app.vault),
          folderPath,
          schema: activeSchemaForPreflight()
        });
        if (seq !== this.preflightSeq) return;
        const formatted = formatPreflightSummary(summary);
        this.isFolderEmpty = formatted.isEmpty;
        if (formatted.isEmpty) {
          preflightEl.setText("0 PDFs found");
          emptyBannerEl.setText(formatted.text);
          emptyBannerEl.show();
        } else {
          emptyBannerEl.hide();
          preflightEl.setText(formatted.text);
        }
      } catch {
        if (seq !== this.preflightSeq) return;
        this.isFolderEmpty = false;
        emptyBannerEl.hide();
        preflightEl.setText("Ready to scan folder.");
      }
      syncRunButtonState();
    };

    syncRunButtonState();
    void refreshPreflight();

    let totalPdfsInRun = 0;
    let completedPdfsInRun = 0;

    const handleProgress = (evt: RunProgressEvent): void => {
      switch (evt.kind) {
        case "scanning":
          totalPdfsInRun = evt.totalPdfs;
          completedPdfsInRun = 0;
          statusBox.setText(`Found ${evt.totalPdfs} PDF(s) in folder.`);
          setProgress(0, Math.max(1, totalPdfsInRun));
          break;
        case "skipped_cached":
          completedPdfsInRun++;
          setProgress(completedPdfsInRun, Math.max(1, totalPdfsInRun));
          appendBadgeRow(evt.fileName, [{ text: "cached · 0 credits", cls: "vm-badge-muted" }]);
          break;
        case "skipped_over_cap":
          completedPdfsInRun++;
          setProgress(completedPdfsInRun, Math.max(1, totalPdfsInRun));
          appendBadgeRow(
            `Skipped: ${evt.fileName} (${evt.reason}). Split pages locally to extract.`,
            [{ text: "skipped", cls: "vm-badge-visual" }],
            "vaultmatrix-warn"
          );
          break;
        case "extracting":
          statusBox.setText(`Extracting ${evt.index}/${evt.total}: ${evt.fileName}...`);
          break;
        case "verifying":
          completedPdfsInRun++;
          setProgress(completedPdfsInRun, Math.max(1, totalPdfsInRun));
          appendBadgeRow(evt.fileName, [
            { text: `${evt.verified} verified`, cls: "vm-badge-verified" },
            { text: `${evt.visual} visual_table_or_scan`, cls: "vm-badge-visual" },
            { text: `${evt.needsCheck} needs_check`, cls: "vm-badge-check" }
          ]);
          break;
        case "synthesizing":
          statusBox.setText(`Synthesizing contradictions across ${evt.paperCount} papers...`);
          break;
        case "writing_base":
          statusBox.setText(`Writing Bases view: ${evt.baseFilePath}`);
          break;
        case "done":
          createdBasePath = evt.summary.baseFilePath;
          createdSynthesisPath = evt.summary.synthesisFilePath;
          setProgress(1, 1);
          statusBox.setText(formatDoneStatus(evt.summary));
          if (createdBasePath) openBaseBtn.show();
          if (createdSynthesisPath) openSynthesisBtn.show();
          break;
      }
    };

    const renderErrorRecovery = (err: unknown): void => {
      const plan = getErrorRecoveryPlan(err);
      errorBannerEl.empty();
      errorBannerEl.createEl("p", { cls: "vaultmatrix-error", text: plan.message });
      const recoveryActions = errorBannerEl.createDiv({ cls: "vaultmatrix-recovery-actions" });

      if (plan.showOpenSettings) {
        const btn = recoveryActions.createEl("button", {
          cls: "mod-cta",
          text: "Open Settings"
        });
        btn.addEventListener("click", () => this.openPluginSettings());
      }
      if (plan.showPolarPortal) {
        const link = recoveryActions.createEl("a", {
          cls: "vaultmatrix-link-btn",
          text: "Open Polar Portal",
          href: POLAR_PORTAL_URL
        });
        link.setAttr("target", "_blank");
        link.setAttr("rel", "noopener noreferrer");
      }
      if (plan.partialBaseFilePath) {
        const partialBtn = recoveryActions.createEl("button", {
          cls: "mod-cta",
          text: "Open Partial Matrix"
        });
        partialBtn.addEventListener("click", () => {
          void this.openVaultFile(plan.partialBaseFilePath);
        });
      }
      if (plan.showClose) {
        const closeBtn = recoveryActions.createEl("button", { text: "Close" });
        closeBtn.addEventListener("click", () => this.close());
      }
      errorBannerEl.show();
    };

    runBtn.addEventListener("click", async () => {
      if (this.isRunning || !hasCredentials || this.isFolderEmpty) return;
      let activeSchema: ExtractionSchema;
      if (this.customDraft) {
        const err = validateSchema(this.customDraft);
        if (err) {
          new Notice(err);
          return;
        }
        activeSchema = this.customDraft;
        const nextCustom = [...this.settings.customSchemas, activeSchema];
        await this.persistSettings({
          defaultSchemaId: activeSchema.id,
          lastFolderPath: this.selectedFolder,
          customSchemas: nextCustom
        });
      } else {
        activeSchema = findSchema(this.selectedSchemaId, this.settings.customSchemas);
        await this.persistSettings({ lastFolderPath: this.selectedFolder });
      }

      this.isRunning = true;
      syncRunButtonState();
      logList.empty();
      errorBannerEl.empty();
      errorBannerEl.hide();
      openBaseBtn.hide();
      openSynthesisBtn.hide();
      createdBasePath = null;
      createdSynthesisPath = null;

      try {
        const folderPath = this.selectedFolder === "/" ? "" : this.selectedFolder;
        await runVaultMatrix({
          vault: new ObsidianVaultAdapter(this.app.vault),
          client: new VaultMatrixClient({
            gatewayUrl: this.settings.gatewayUrl,
            licenseKey: this.settings.licenseKey
          }),
          pdfExtractor: createObsidianPdfExtractor(),
          folderPath,
          schema: activeSchema,
          onProgress: handleProgress
        });
        void refreshPreflight();
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Extraction failed.";
        statusBox.setText(msg);
        renderErrorRecovery(err);
        new Notice(msg);
      } finally {
        this.isRunning = false;
        syncRunButtonState();
      }
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
