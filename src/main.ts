import { Plugin } from "obsidian";
import type { VaultMatrixSettings } from "./types";
import { VaultMatrixModal } from "./ui/matrixModal";
import { DEFAULT_SETTINGS, VaultMatrixSettingTab } from "./ui/settingsTab";

export default class VaultMatrixPlugin extends Plugin {
  settings: VaultMatrixSettings = { ...DEFAULT_SETTINGS };

  async onload(): Promise<void> {
    await this.loadSettings();

    this.addRibbonIcon("table", "VaultMatrix: Extract PDF folder", () => {
      this.openMatrixModal();
    });

    this.addCommand({
      id: "open-vaultmatrix-modal",
      name: "Extract PDF folder into Bases Matrix",
      callback: () => {
        this.openMatrixModal();
      }
    });

    this.addSettingTab(
      new VaultMatrixSettingTab(
        this.app,
        this,
        () => this.settings,
        async (next) => {
          this.settings = next;
          await this.saveData(next);
        }
      )
    );
  }

  private openMatrixModal(): void {
    new VaultMatrixModal(this.app, this.settings, async (next) => {
      this.settings = next;
      await this.saveData(next);
    }).open();
  }

  async loadSettings(): Promise<void> {
    const loaded: unknown = await this.loadData();
    if (typeof loaded === "object" && loaded !== null) {
      this.settings = { ...DEFAULT_SETTINGS, ...(loaded as Partial<VaultMatrixSettings>) };
    }
  }
}
