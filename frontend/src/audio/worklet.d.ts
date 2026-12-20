declare const sampleRate: number;
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;
declare module "virtual:dsp-kernel-wasm-b64" {
  const base64: string;
  export default base64;
}
declare module "*?audio-worklet" {
  const url: string;
  export default url;
}
