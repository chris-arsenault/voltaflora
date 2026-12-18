import { beforeAll, afterAll, vi } from "vitest";
export let Rack: any, report: any;
beforeAll(async () => {
  vi.stubGlobal("sampleRate", 48000);
  vi.stubGlobal(
    "AudioWorkletProcessor",
    class {
      port = { postMessage: (data: unknown) => (report = structuredClone(data)) };
    }
  );
  vi.stubGlobal("registerProcessor", (_name: string, ctor: unknown) => (Rack = ctor));
  await import("../src/audio/processor");
});
afterAll(() => {
  vi.unstubAllGlobals();
});
