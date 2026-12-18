import { requestUrl } from "obsidian";
import { uint8ToBase64 } from "./hash";
import type {
  ExtractResponse,
  ExtractionSchema,
  SynthesizeResponse,
  VerificationStatus
} from "./types";

export interface HttpResponseData {
  status: number;
  json: unknown;
}

export interface HttpRequestData {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

export type HttpTransport = (req: HttpRequestData) => Promise<HttpResponseData>;

export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;
  partialBaseFilePath: string | null = null;
  processedBeforeFailure = 0;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const obsidianHttpTransport: HttpTransport = async (req) => {
  const response = await requestUrl({
    url: req.url,
    method: req.method,
    headers: req.headers,
    contentType: "application/json",
    body: req.body,
    throw: false
  });
  let parsed: unknown = null;
  try {
    parsed = response.json;
  } catch {
    parsed = null;
  }
  return { status: response.status, json: parsed };
};

function parseErrorCode(payload: unknown): string {
  if (typeof payload === "object" && payload !== null && "error" in payload) {
    const err = (payload as { error: unknown }).error;
    if (typeof err === "string") return err;
  }
  return "gateway_error";
}

function friendlyMessage(status: number, code: string): string {
  switch (code) {
    case "missing_license_key":
      return "Add your Polar License Key and Gateway URL in Settings to run cloud extraction.";
    case "invalid_license_key":
      return "Your Polar License Key was rejected. Check your key in Settings.";
    case "quota_exhausted":
    case "license_quota_exhausted":
      return "Your Polar license quota is exhausted. Already-extracted notes were saved locally; top up or upgrade in Polar to finish the rest.";
    case "budget_exhausted":
      return "Monthly AI gateway safety cap reached. Already-extracted notes are saved; try again later or contact support.";
    case "too_many_pages":
      return "PDF exceeds the 40-page limit. Split or select <=40 pages before extracting.";
    case "too_large":
      return "Request exceeds the 20 MB limit.";
    default:
      return `Gateway error (${status}: ${code}).`;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export interface SynthesisInputRow {
  file_name: string;
  paper_title: string;
  authors_year: string;
  fields: Record<string, { value: string; verbatim_quote?: string; page_number?: number; status: VerificationStatus }>;
}

export class VaultMatrixClient {
  private readonly baseUrl: string;
  private readonly licenseKey: string;
  private readonly transport: HttpTransport;

  constructor(params: {
    gatewayUrl: string;
    licenseKey: string;
    transport?: HttpTransport;
  }) {
    this.baseUrl = params.gatewayUrl.replace(/\/+$/, "");
    this.licenseKey = params.licenseKey.trim();
    this.transport = params.transport ?? obsidianHttpTransport;
  }

  private async postJson<T>(
    path: string,
    body: Record<string, unknown>,
    validate: (data: unknown) => data is T
  ): Promise<T> {
    if (!this.baseUrl) {
      throw new GatewayError(0, "missing_gateway_url", "Set the VaultMatrix Gateway URL in Settings.");
    }
    if (!this.licenseKey) {
      throw new GatewayError(401, "missing_license_key", friendlyMessage(401, "missing_license_key"));
    }
    const response = await this.transport({
      url: `${this.baseUrl}${path}`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Polar-License-Key": this.licenseKey
      },
      body: JSON.stringify(body)
    });
    if (response.status !== 200) {
      const code = parseErrorCode(response.json);
      throw new GatewayError(response.status, code, friendlyMessage(response.status, code));
    }
    if (!validate(response.json)) {
      throw new GatewayError(502, "bad_gateway_response", "Gateway returned an unexpected JSON shape.");
    }
    return response.json;
  }

  async extractPdf(params: {
    fileName: string;
    pdfBytes: Uint8Array;
    schema: ExtractionSchema;
  }): Promise<ExtractResponse> {
    return this.postJson<ExtractResponse>(
      "/v1/vaultmatrix/extract",
      {
        file_name: params.fileName,
        pdf_base64: uint8ToBase64(params.pdfBytes),
        schema: params.schema
      },
      (data): data is ExtractResponse =>
        isRecord(data) &&
        typeof data.file_name === "string" &&
        typeof data.pages === "number" &&
        isRecord(data.extraction) &&
        isRecord(data.extraction.fields)
    );
  }

  async synthesizeFolder(params: {
    folderName: string;
    schema: ExtractionSchema;
    rows: SynthesisInputRow[];
  }): Promise<SynthesizeResponse> {
    return this.postJson<SynthesizeResponse>(
      "/v1/vaultmatrix/synthesize",
      {
        folder_name: params.folderName,
        schema: params.schema,
        rows: params.rows
      },
      (data): data is SynthesizeResponse =>
        isRecord(data) &&
        typeof data.folder_name === "string" &&
        typeof data.paper_count === "number" &&
        isRecord(data.synthesis)
    );
  }
}
