export const VOICE_COUNTS = [1, 2, 3, 4, 6, 8] as const;

export function isValidVoiceCount(value: unknown): value is number {
  return typeof value === "number" && (VOICE_COUNTS as readonly number[]).includes(value);
}

export function formatVoiceLabel(voices: number, unison = 1): string {
  const base = voices === 1 ? "1 voice" : `${voices} voices`;
  return unison > 1 ? `${base} × ${unison}` : base;
}

export function formatVoiceOption(voices: number): string {
  return voices === 1 ? "1 voice (Mono)" : `${voices} voices`;
}

export function readDocVoiceCount(doc: Record<string, unknown>): number | null {
  const patch = doc.patch as { settings?: { voices?: unknown } } | undefined;
  const raw = patch?.settings?.voices;
  return isValidVoiceCount(raw) ? raw : null;
}

export function withDocVoiceCount(
  doc: Record<string, unknown>,
  voices: number
): Record<string, unknown> {
  if (!isValidVoiceCount(voices) || !doc.patch || typeof doc.patch !== "object") return doc;
  const patch = doc.patch as Record<string, unknown>;
  const settings =
    patch.settings && typeof patch.settings === "object"
      ? (patch.settings as Record<string, unknown>)
      : {};
  return {
    ...doc,
    patch: { ...patch, settings: { ...settings, voices } },
  };
}

export function maxSimultaneousNotes(
  notes: ReadonlyArray<readonly [number, number, number, ...unknown[]]> | undefined
): number {
  if (!notes || notes.length === 0) return 0;
  const events: Array<[number, number]> = [];
  for (const [start, , dur] of notes) {
    if (dur <= 0) continue;
    events.push([start, 1], [start + dur, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let active = 0;
  let peak = 0;
  for (const [, delta] of events) {
    active += delta;
    if (active > peak) peak = active;
  }
  return peak;
}
