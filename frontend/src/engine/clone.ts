function cloneTypedArray(value: ArrayBufferView): ArrayBufferView {
  if (value instanceof DataView) {
    return new DataView(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  const Ctor = value.constructor as new (src: ArrayBufferView) => ArrayBufferView;
  return new Ctor(value);
}

/**
 * Fallback deep clone for environments like AudioWorkletGlobalScope
 * where `structuredClone` is not exposed.
 */
export function deepCloneFallback<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => deepCloneFallback(item)) as unknown as T;
  if (ArrayBuffer.isView(value)) return cloneTypedArray(value) as unknown as T;
  if (value instanceof ArrayBuffer) return value.slice(0) as unknown as T;
  if (value instanceof Set) {
    return new Set(Array.from(value, (item) => deepCloneFallback(item))) as unknown as T;
  }
  if (value instanceof Map) {
    return new Map(
      Array.from(value.entries(), ([k, v]) => [deepCloneFallback(k), deepCloneFallback(v)])
    ) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = deepCloneFallback(v);
  }
  return out as T;
}

/** Worklet-safe deep clone for session/patch data and typed arrays. */
export function cloneData<T>(value: T): T {
  if (typeof globalThis.structuredClone === "function") {
    return globalThis.structuredClone(value);
  }
  return deepCloneFallback(value);
}
