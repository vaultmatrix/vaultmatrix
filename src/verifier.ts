import type {
  ColumnType,
  ExtractionSchema,
  PaperExtraction,
  RawExtractedCell,
  VerificationStatus,
  VerifiedCell
} from "./types";

export const FUZZY_VERIFY_THRESHOLD = 0.85;

export function normalizeForMatch(input: string): string {
  return input
    .normalize("NFKC")
    .replace(/\u00ad/g, "")
    .replace(/ﬁ/g, "fi")
    .replace(/ﬂ/g, "fl")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/-\s+/g, "")
    .replace(/[^\p{L}\p{N}.%$+-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function charBigrams(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  if (text.length < 2) {
    if (text.length === 1) counts.set(text, 1);
    return counts;
  }
  for (let i = 0; i < text.length - 1; i++) {
    const gram = text.slice(i, i + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

export function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const mapA = charBigrams(a);
  const mapB = charBigrams(b);
  let totalA = 0;
  let totalB = 0;
  let intersection = 0;
  for (const count of mapA.values()) totalA += count;
  for (const count of mapB.values()) totalB += count;
  for (const [gram, countA] of mapA.entries()) {
    const countB = mapB.get(gram) ?? 0;
    if (countB > 0) intersection += Math.min(countA, countB);
  }
  return totalA + totalB === 0 ? 0 : (2 * intersection) / (totalA + totalB);
}

function bestWindowSimilarity(normQuote: string, normPage: string): number {
  if (!normQuote || !normPage) return 0;
  if (normPage.includes(normQuote)) return 1.0;

  const quoteWords = normQuote.split(" ");
  const pageWords = normPage.split(" ");
  if (pageWords.length === 0) return 0;
  if (pageWords.length <= quoteWords.length) {
    return diceSimilarity(normQuote, normPage);
  }

  let best = 0;
  const minWin = Math.max(1, quoteWords.length - 2);
  const maxWin = Math.min(pageWords.length, quoteWords.length + 2);
  for (let winLen = minWin; winLen <= maxWin; winLen++) {
    for (let start = 0; start <= pageWords.length - winLen; start++) {
      const candidate = pageWords.slice(start, start + winLen).join(" ");
      const score = diceSimilarity(normQuote, candidate);
      if (score > best) best = score;
      if (best >= 0.99) return best;
    }
  }
  return best;
}

export function verifyQuoteAgainstPages(
  quote: string,
  pageNumber: number,
  pageTexts: readonly string[],
  isVisualTableOrScan: boolean,
  rawValue: string
): { status: VerificationStatus; matchedPage: number; matchScore: number } {
  const missing = rawValue.trim().toLowerCase() === "not stated in source";
  const normQuote = normalizeForMatch(quote);

  if (missing && !normQuote) {
    return { status: "verified", matchedPage: 0, matchScore: 1 };
  }
  if (!normQuote) {
    return {
      status: isVisualTableOrScan ? "visual_table_or_scan" : "needs_check",
      matchedPage: pageNumber > 0 ? pageNumber : 0,
      matchScore: 0
    };
  }

  const candidatePages: number[] = [];
  for (const offset of [0, -1, 1]) {
    const p = pageNumber + offset;
    if (p >= 1 && p <= pageTexts.length && !candidatePages.includes(p)) {
      candidatePages.push(p);
    }
  }
  if (candidatePages.length === 0 && pageTexts.length > 0) {
    for (let p = 1; p <= pageTexts.length; p++) {
      candidatePages.push(p);
    }
  }

  let bestScore = 0;
  let bestPage = pageNumber;
  for (const p of candidatePages) {
    const normPage = normalizeForMatch(pageTexts[p - 1] ?? "");
    const score = bestWindowSimilarity(normQuote, normPage);
    if (score > bestScore) {
      bestScore = score;
      bestPage = p;
    }
    if (bestScore >= 1.0) break;
  }

  if (bestScore >= FUZZY_VERIFY_THRESHOLD) {
    return { status: "verified", matchedPage: bestPage, matchScore: Number(bestScore.toFixed(3)) };
  }
  if (isVisualTableOrScan) {
    return {
      status: "visual_table_or_scan",
      matchedPage: pageNumber > 0 ? pageNumber : 0,
      matchScore: Number(bestScore.toFixed(3))
    };
  }
  return {
    status: "needs_check",
    matchedPage: pageNumber > 0 ? pageNumber : 0,
    matchScore: Number(bestScore.toFixed(3))
  };
}

export function coerceTypedValue(
  rawValue: string,
  type: ColumnType,
  allowedOptions?: readonly string[]
): string | number | boolean | null {
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed.toLowerCase() === "not stated in source") {
    return null;
  }
  switch (type) {
    case "number": {
      const cleaned = trimmed.replace(/,/g, "");
      const numMatch = cleaned.match(/-?\d+(?:\.\d+)?/);
      if (!numMatch) return null;
      const parsed = Number(numMatch[0]);
      return Number.isFinite(parsed) ? parsed : null;
    }
    case "boolean": {
      const lower = trimmed.toLowerCase();
      if (["true", "yes", "1"].includes(lower)) return true;
      if (["false", "no", "0"].includes(lower)) return false;
      return null;
    }
    case "enum": {
      if (allowedOptions && allowedOptions.length > 0) {
        const hit = allowedOptions.find((o) => o.toLowerCase() === trimmed.toLowerCase());
        return hit ?? trimmed;
      }
      return trimmed;
    }
    case "text":
      return trimmed;
  }
}

export function verifyExtraction(
  extraction: PaperExtraction,
  schema: ExtractionSchema,
  pageTexts: readonly string[]
): VerifiedCell[] {
  return schema.columns.map((col) => {
    const raw: RawExtractedCell = extraction.fields[col.key] ?? {
      value: "Not stated in source",
      verbatim_quote: "",
      page_number: 0,
      is_visual_table_or_scan: false
    };
    const check = verifyQuoteAgainstPages(
      raw.verbatim_quote,
      raw.page_number,
      pageTexts,
      raw.is_visual_table_or_scan,
      raw.value
    );
    const typedValue = coerceTypedValue(
      raw.value,
      col.type,
      col.type === "enum" ? col.options : undefined
    );
    return {
      key: col.key,
      label: col.label,
      type: col.type,
      rawValue: raw.value,
      typedValue,
      verbatimQuote: raw.verbatim_quote,
      pageNumber: raw.page_number,
      matchedPage: check.matchedPage,
      matchScore: check.matchScore,
      status: check.status
    };
  });
}
