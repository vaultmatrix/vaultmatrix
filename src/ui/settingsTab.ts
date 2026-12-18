import { App, PluginSettingTab, Setting } from "obsidian";
import { allSchemas } from "../schemas";
import type { VaultMatrixSettings } from "../types";

export const DEFAULT_SETTINGS: VaultMatrixSettings = {
  gatewayUrl: "",
  licenseKey: "",
  defaultSchemaId: "systematic-lit-review",
  lastFolderPath: "",
  customSchemas: []
};

export class VaultMatrixSettingTab extends PluginSettingTab {
  private readonly getSettings: () => VaultMatrixSettings;
  private readonly saveSettings: (next: VaultMatrixSettings) => Promise<void>;

  constructor(
    app: App,
    plugin: ConstructorParameters<typeof PluginSettingTab>[1],
    getSettings: () => VaultMatrixSettings,
    saveSettings: (next: VaultMatrixSettings) => Promise<void>
  ) {
    super(app, plugin);
    this.getSettings = getSettings;
    this.saveSettings = saveSettings;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const settings = this.getSettings();

    containerEl.createEl("h2", { text: "VaultMatrix Settings" });

    const disclosure = containerEl.createDiv({ cls: "vaultmatrix-disclosure" });
    disclosure.createEl("strong", { text: "External AI & Paid Service Disclosure" });
    disclosure.createEl("p", {
      text: "VaultMatrix sends new/changed PDFs (<=40 pages, <=20 MB) to the configured VaultMatrix Cloud Run gateway, which validates your Polar.sh license key and routes the PDF in RAM to Google Vertex AI (gemini-3.8-flash, global endpoint). PDF bytes are never written to server storage and Vertex AI customer data is excluded from Google model training. Quote verification runs 100% locally in Obsidian via PDF.js."
    });

    new Setting(containerEl)
      .setName("Polar License Key")
      .setDesc("Required for cloud PDF extraction and cross-paper synthesis (purchased via Polar.sh).")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("VM-XXXX-XXXX-XXXX")
          .setValue(settings.licenseKey)
          .onChange(async (value) => {
            await this.saveSettings({ ...this.getSettings(), licenseKey: value.trim() });
          });
      });

    new Setting(containerEl)
      .setName("Gateway Endpoint URL")
      .setDesc("HTTPS URL of your VaultMatrix Cloud Run gateway.")
      .addText((text) =>
        text
          .setPlaceholder("https://your-gateway.run.app")
          .setValue(settings.gatewayUrl)
          .onChange(async (value) => {
            await this.saveSettings({ ...this.getSettings(), gatewayUrl: value.trim() });
          })
      );

    new Setting(containerEl)
      .setName("Default Schema")
      .setDesc("Preset or custom schema pre-selected when opening VaultMatrix.")
      .addDropdown((dd) => {
        for (const schema of allSchemas(settings.customSchemas)) {
          dd.addOption(schema.id, schema.name);
        }
        dd.setValue(settings.defaultSchemaId);
        dd.onChange(async (value) => {
          await this.saveSettings({ ...this.getSettings(), defaultSchemaId: value });
        });
      });
  }
}
