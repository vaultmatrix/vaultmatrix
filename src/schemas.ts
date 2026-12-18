import { sha256Hex } from "./hash";
import type { ExtractionSchema, SchemaColumn } from "./types";

export const MAX_SCHEMA_COLUMNS = 10;
const KEY_RE = /^[a-z][a-z0-9_]{0,47}$/;

export const PRESET_SCHEMAS: readonly ExtractionSchema[] = [
  {
    id: "systematic-lit-review",
    name: "Systematic Lit Review",
    columns: [
      {
        key: "study_design",
        label: "Study Design",
        type: "enum",
        options: ["RCT", "Cohort", "Cross-Sectional", "Qualitative", "Review", "Other"],
        instruction: "Primary empirical or review study design."
      },
      {
        key: "sample_size",
        label: "Sample Size",
        type: "number",
        instruction: "Total number of participants, records, or items analyzed (integer only)."
      },
      {
        key: "population",
        label: "Population",
        type: "text",
        instruction: "Target cohort, setting, or domain studied."
      },
      {
        key: "intervention",
        label: "Intervention / Exposure",
        type: "text",
        instruction: "Primary intervention, treatment, or exposure evaluated."
      },
      {
        key: "outcome_measure",
        label: "Outcome Measure",
        type: "text",
        instruction: "Primary endpoint or evaluation metric reported."
      },
      {
        key: "key_finding",
        label: "Key Finding",
        type: "text",
        instruction: "Main quantitative or qualitative conclusion in one concise sentence."
      },
      {
        key: "effect_size",
        label: "Effect Size",
        type: "text",
        instruction: "Reported effect size, p-value, or confidence interval."
      },
      {
        key: "limitations",
        label: "Limitations",
        type: "text",
        instruction: "Author-stated methodological limitations or bias risks."
      }
    ]
  },
  {
    id: "empirical-paper-matrix",
    name: "Empirical Paper Matrix",
    columns: [
      {
        key: "research_question",
        label: "Research Question",
        type: "text",
        instruction: "Core hypothesis or research question investigated."
      },
      {
        key: "dataset_source",
        label: "Dataset / Corpus",
        type: "text",
        instruction: "Named datasets, benchmarks, or data collection sources."
      },
      {
        key: "methodology",
        label: "Methodology",
        type: "text",
        instruction: "Model architecture, statistical estimator, or experimental setup."
      },
      {
        key: "headline_metric",
        label: "Headline Metric",
        type: "number",
        instruction: "Primary numeric benchmark score or accuracy reported."
      },
      {
        key: "baseline_delta",
        label: "Baseline Comparison",
        type: "text",
        instruction: "Improvement or regression relative to the primary baseline."
      },
      {
        key: "reproducible_artifacts",
        label: "Code / Data Released",
        type: "boolean",
        instruction: "Whether code or dataset artifacts are publicly released (true or false)."
      },
      {
        key: "caveats",
        label: "Caveats",
        type: "text",
        instruction: "Scope restrictions or failure conditions reported."
      }
    ]
  },
  {
    id: "ux-interview-synthesis",
    name: "UX/Interview Synthesis",
    columns: [
      {
        key: "participant_segment",
        label: "Participant Segment",
        type: "text",
        instruction: "Role, persona, or user cohort interviewed."
      },
      {
        key: "participant_count",
        label: "Participant Count",
        type: "number",
        instruction: "Number of participants in this study or session."
      },
      {
        key: "research_method",
        label: "Method",
        type: "enum",
        options: ["Interview", "Usability Test", "Diary Study", "Survey", "Field Observation", "Mixed"],
        instruction: "Primary UX research method used."
      },
      {
        key: "top_pain_point",
        label: "Top Pain Point",
        type: "text",
        instruction: "Most severe user friction or unmet need identified."
      },
      {
        key: "current_workaround",
        label: "Current Workaround",
        type: "text",
        instruction: "Manual tool or workaround users rely on today."
      },
      {
        key: "severity",
        label: "Severity",
        type: "enum",
        options: ["Critical", "High", "Medium", "Low"],
        instruction: "Overall severity of the workflow friction."
      },
      {
        key: "requested_capability",
        label: "Requested Capability",
        type: "text",
        instruction: "Specific capability or outcome users asked for."
      }
    ]
  },
  {
    id: "technical-spec-comparison",
    name: "Technical Spec Comparison",
    columns: [
      {
        key: "system_name",
        label: "System / Protocol",
        type: "text",
        instruction: "Name and version of the system, RFC, or architecture."
      },
      {
        key: "consistency_model",
        label: "Consistency Model",
        type: "enum",
        options: ["Linearizable", "Sequential", "Causal", "Eventual", "Snapshot", "Not Applicable"],
        instruction: "Data consistency or transaction isolation guarantee."
      },
      {
        key: "max_latency_ms",
        label: "Target Latency (ms)",
        type: "number",
        instruction: "Reported p95/p99 or SLA latency in milliseconds."
      },
      {
        key: "auth_mechanism",
        label: "Auth Mechanism",
        type: "text",
        instruction: "Authentication and authorization mechanism specified."
      },
      {
        key: "hard_limits",
        label: "Hard Limits",
        type: "text",
        instruction: "Payload size, rate, page, or concurrency limits."
      },
      {
        key: "fail_closed",
        label: "Fail-Closed Default",
        type: "boolean",
        instruction: "Whether errors or timeouts fail closed (true or false)."
      },
      {
        key: "failure_mode",
        label: "Primary Failure Mode",
        type: "text",
        instruction: "Documented degradation or recovery behavior under faults."
      }
    ]
  }
];

export function validateSchema(schema: ExtractionSchema): string | null {
  if (!schema.id.trim() || !schema.name.trim()) {
    return "Schema id and name are required.";
  }
  if (schema.columns.length < 1 || schema.columns.length > MAX_SCHEMA_COLUMNS) {
    return `Schema must have between 1 and ${MAX_SCHEMA_COLUMNS} columns.`;
  }
  const seen = new Set<string>();
  for (const col of schema.columns) {
    if (!KEY_RE.test(col.key)) {
      return `Invalid column key "${col.key}". Use lowercase letters, digits, and underscores.`;
    }
    if (seen.has(col.key)) {
      return `Duplicate column key "${col.key}".`;
    }
    seen.add(col.key);
    if (!col.label.trim()) {
      return `Column "${col.key}" requires a label.`;
    }
    if (col.type === "enum" && col.options.length === 0) {
      return `Enum column "${col.key}" requires at least one option.`;
    }
  }
  return null;
}

function canonicalizeColumn(col: SchemaColumn): Record<string, unknown> {
  if (col.type === "enum") {
    return {
      key: col.key,
      label: col.label,
      type: col.type,
      options: [...col.options],
      instruction: col.instruction
    };
  }
  return {
    key: col.key,
    label: col.label,
    type: col.type,
    instruction: col.instruction
  };
}

export async function computeSchemaHash(schema: ExtractionSchema): Promise<string> {
  const canonical = JSON.stringify({
    id: schema.id,
    columns: schema.columns.map(canonicalizeColumn)
  });
  const encoded = new TextEncoder().encode(canonical);
  return sha256Hex(encoded);
}

export function allSchemas(customSchemas: readonly ExtractionSchema[]): ExtractionSchema[] {
  return [...PRESET_SCHEMAS, ...customSchemas];
}

export function parseEnumOptions(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function findSchema(
  schemaId: string,
  customSchemas: readonly ExtractionSchema[]
): ExtractionSchema {
  return (
    allSchemas(customSchemas).find((s) => s.id === schemaId) ??
    PRESET_SCHEMAS[0]
  );
}
