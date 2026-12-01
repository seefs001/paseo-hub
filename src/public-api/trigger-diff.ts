import { parse } from "yaml";
import type { JsonValue } from "../config/compiler.js";

export interface TriggerDiffChange {
  readonly path: string;
  readonly kind: "added" | "removed" | "changed";
  readonly before?: JsonValue;
  readonly after?: JsonValue;
}

const MAX_DIFF_CHANGES = 100;
const SECRET_SEGMENT =
  /(?:^|[_.-])(secret|token|password|passwd|apikey|api_key|authorization|private_key|key)(?:$|[_.-])/iu;

function isSecretPath(path: string): boolean {
  const segments = path.split(".");
  return segments.some((segment) => SECRET_SEGMENT.test(segment));
}

function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (typeof value === "object") {
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toJsonValue(v);
    }
    return out;
  }
  if (typeof value === "bigint" || typeof value === "symbol") return String(value);
  return null;
}

function redactForPath(path: string, value: unknown): JsonValue {
  if (isSecretPath(path)) return "[redacted]";
  if (Array.isArray(value)) return value.map((item, idx) => redactForPath(`${path}[${idx}]`, item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        const childPath = path.length === 0 ? k : `${path}.${k}`;
        out[k] = redactForPath(childPath, v);
      }
    }
    return out;
  }
  return toJsonValue(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, i) => deepEqual(item, right[i]));
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left).filter((k) => left[k] !== undefined);
    const rightKeys = Object.keys(right).filter((k) => right[k] !== undefined);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((k) => k in right && deepEqual(left[k], right[k]));
  }
  return false;
}

function collectDiffs(
  path: string,
  before: unknown,
  after: unknown,
  out: TriggerDiffChange[],
): void {
  if (out.length >= MAX_DIFF_CHANGES || deepEqual(before, after)) return;
  if (before === undefined) {
    out.push({ path, kind: "added", after: redactForPath(path, after) });
    return;
  }
  if (after === undefined) {
    out.push({ path, kind: "removed", before: redactForPath(path, before) });
    return;
  }
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      if (out.length >= MAX_DIFF_CHANGES) return;
      const childPath = path.length === 0 ? key : `${path}.${key}`;
      collectDiffs(childPath, before[key], after[key], out);
    }
    return;
  }
  out.push({
    path,
    kind: "changed",
    before: redactForPath(path, before),
    after: redactForPath(path, after),
  });
}

export function diffTriggerYaml(
  beforeYaml: string | undefined,
  afterYaml: string,
): TriggerDiffChange[] {
  const afterDoc: unknown = parse(afterYaml);
  if (beforeYaml === undefined) {
    if (!isPlainObject(afterDoc)) {
      return [{ path: "$", kind: "added", after: redactForPath("$", afterDoc) }];
    }
    const changes: TriggerDiffChange[] = [];
    for (const key of Object.keys(afterDoc).sort()) {
      if (changes.length >= MAX_DIFF_CHANGES) break;
      const value = afterDoc[key];
      if (value !== undefined) {
        changes.push({ path: key, kind: "added", after: redactForPath(key, value) });
      }
    }
    return changes;
  }
  let beforeDoc: unknown;
  try {
    beforeDoc = parse(beforeYaml);
  } catch {
    return [{ path: "$", kind: "changed", before: beforeYaml, after: afterYaml }];
  }
  const changes: TriggerDiffChange[] = [];
  collectDiffs("", beforeDoc, afterDoc, changes);
  return changes;
}
