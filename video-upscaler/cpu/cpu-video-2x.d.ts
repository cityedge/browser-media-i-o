/** Browser global provided by the classic script cpu-video-2x.js. */
declare namespace CpuVideo2x {
  const version: string;
  type Pixels = Uint8ClampedArray | Uint8Array;
  interface Options {
    /** 0–4, default 0. Presets: off 0, low 1, medium 2, high 4. */
    sharpness?: number;
  }
  interface Scaler {
    /** Opaque row-major RGBA8. The output is reused by this scaler's next call. */
    scale(rgba: Pixels): Uint8ClampedArray<ArrayBuffer>;
  }
  function create(width: number, height: number, options?: Options): Scaler;
  type SessionOptions = {
    width: number;
    height: number;
    signal?: AbortSignal;
  } & (
    | {model?: 'classic'; sharpness?: number}
    | {model: 'live-action'; sharpness?: 0; workers?: number}
  );
  interface Session {
    readonly width: number;
    readonly height: number;
    /** Consume before the next call. The classic model reuses its output buffer. */
    upscale(rgba: Pixels, options?: {signal?: AbortSignal}): Promise<Uint8ClampedArray<ArrayBuffer>>;
    close(): void;
  }
  function createSession(options: SessionOptions): Promise<Session>;
  /** At zero strength the input itself is returned. */
  function sharpen<T extends Pixels>(pixels: T, width: number, height: number, strength: 0): T;
  function sharpen<T extends Pixels>(pixels: T, width: number, height: number, strength: number): T | Uint8ClampedArray<ArrayBuffer>;
}
