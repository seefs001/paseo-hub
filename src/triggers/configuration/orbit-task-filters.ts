import type { TriggerDocument } from "./schema.js";

/** The Orbit task events whose scope filters the form edits beyond the shared ones. */
const ORBIT_TASK_FORM_EVENTS = ["orbit.task_entered_scope", "orbit.task_assigned"] as const;

type Filters = TriggerDocument["on"][string]["filters"];

/** The Orbit task filter values the form owns. Each is absent when it narrows nothing. */
export interface OrbitTaskFormFilters {
  /** Orbit workspace member user IDs that match the task's assignees. Never an empty list. */
  assignees?: string[];
  /** Orbit project workflow status IDs eligible to match. Never an empty list. */
  states?: string[];
  /** Orbit project label IDs that must all be present on the task. Never an empty list. */
  labels?: string[];
}

export const ORBIT_TASK_FILTER_KEYS = ["assignees", "states", "labels"] as const;

export function isOrbitTaskFormEvent(event: string): boolean {
  return ORBIT_TASK_FORM_EVENTS.some((candidate) => candidate === event);
}

export function readOrbitTaskFilters(event: string, filters: Filters): OrbitTaskFormFilters {
  if (!isOrbitTaskFormEvent(event)) return {};
  const assignees = filters?.assignees ?? [];
  const states = filters?.states ?? [];
  const labels = filters?.labels ?? [];
  return {
    ...(assignees.length === 0 ? {} : { assignees: [...assignees] }),
    ...(states.length === 0 ? {} : { states: [...states] }),
    ...(labels.length === 0 ? {} : { labels: [...labels] }),
  };
}

/** The YAML filter values for an Orbit task event, `undefined` for each empty or inapplicable list. */
export function authoredOrbitTaskFilters(
  event: string,
  value: OrbitTaskFormFilters,
): { assignees?: string[]; states?: string[]; labels?: string[] } {
  if (!isOrbitTaskFormEvent(event)) return {};
  const assignees = dedupeNonEmpty(value.assignees);
  const states = dedupeNonEmpty(value.states);
  const labels = dedupeNonEmpty(value.labels);
  return {
    ...(assignees.length === 0 ? {} : { assignees }),
    ...(states.length === 0 ? {} : { states }),
    ...(labels.length === 0 ? {} : { labels }),
  };
}

/** Orbit task scope filters survive switching between Orbit task events and drop on any other event. */
export function carriedOrbitTaskFilters(
  previous: string,
  next: string,
  value: OrbitTaskFormFilters,
): OrbitTaskFormFilters {
  if (!isOrbitTaskFormEvent(previous) || !isOrbitTaskFormEvent(next)) return {};
  return {
    ...(value.assignees === undefined ? {} : { assignees: value.assignees }),
    ...(value.states === undefined ? {} : { states: value.states }),
    ...(value.labels === undefined ? {} : { labels: value.labels }),
  };
}

function dedupeNonEmpty(values: readonly string[] | undefined): string[] {
  if (values === undefined) return [];
  return [...new Set(values.map((entry) => entry.trim()).filter(Boolean))];
}
