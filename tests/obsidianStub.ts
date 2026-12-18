export function loadPdfJs(): Promise<never> {
  return Promise.reject(new Error("loadPdfJs is only available inside Obsidian runtime"));
}

export function requestUrl(): Promise<never> {
  return Promise.reject(new Error("requestUrl is only available inside Obsidian runtime"));
}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
}

export class Modal {}
export class Plugin {}
export class PluginSettingTab {}
export class Setting {}
export class Notice {}
export class TFile {}
export class TFolder {}
