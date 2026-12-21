import { normalizePath, TFile, TFolder, type Vault } from "obsidian";
import type { PdfFileEntry, VaultAdapter } from "./runner";

export class ObsidianVaultAdapter implements VaultAdapter {
  private readonly vault: Vault;

  constructor(vault: Vault) {
    this.vault = vault;
  }

  async listPdfsInFolder(folderPath: string): Promise<PdfFileEntry[]> {
    const clean = normalizePath(folderPath);
    const abstract = clean
      ? this.vault.getAbstractFileByPath(clean)
      : this.vault.getRoot();
    if (!(abstract instanceof TFolder)) {
      throw new Error(`Folder not found: ${folderPath}`);
    }
    const entries: PdfFileEntry[] = [];
    for (const child of abstract.children) {
      if (child instanceof TFile && child.extension.toLowerCase() === "pdf") {
        entries.push({
          name: child.name,
          baseName: child.basename,
          path: child.path
        });
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return entries;
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const file = this.vault.getAbstractFileByPath(normalizePath(path));
    if (!(file instanceof TFile)) {
      throw new Error(`File not found: ${path}`);
    }
    const buf = await this.vault.readBinary(file);
    return new Uint8Array(buf);
  }

  async readTextIfExists(path: string): Promise<string | null> {
    const file = this.vault.getAbstractFileByPath(normalizePath(path));
    if (!(file instanceof TFile)) {
      return null;
    }
    return this.vault.read(file);
  }

  async writeText(path: string, content: string): Promise<void> {
    const normalized = normalizePath(path);
    const existing = this.vault.getAbstractFileByPath(normalized);
    if (existing instanceof TFile) {
      await this.vault.process(existing, () => content);
    } else {
      await this.vault.create(normalized, content);
    }
  }
}

export function listVaultFolders(vault: Vault): string[] {
  const folders: string[] = [];
  const walk = (folder: TFolder): void => {
    folders.push(folder.path || "/");
    for (const child of folder.children) {
      if (child instanceof TFolder) {
        walk(child);
      }
    }
  };
  walk(vault.getRoot());
  return folders.sort((a, b) => a.localeCompare(b));
}
