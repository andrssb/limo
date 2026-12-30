// Workers que podem ser ligados um a um com LIMO_BACKGROUND_JOBS_ENABLED=false.
export const SELECTABLE_WORKERS = ["garimpo", "call-process"] as const;
export type SelectableWorker = (typeof SELECTABLE_WORKERS)[number];

export function parseBackgroundWorkers(value: string | undefined): { enabled: SelectableWorker[]; unknown: string[] } {
  const names = [...new Set((value ?? "").split(",").map((n) => n.trim().toLowerCase()).filter(Boolean))];
  return {
    enabled: SELECTABLE_WORKERS.filter((w) => names.includes(w)),
    unknown: names.filter((n) => !(SELECTABLE_WORKERS as readonly string[]).includes(n)),
  };
}
