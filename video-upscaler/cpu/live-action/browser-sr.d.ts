export as namespace BrowserSR;
export = BrowserSR;
declare namespace BrowserSR {
  const version: string;
  interface Options {
    /** Input size in pixels. */
    width: number;
    height: number;
    /** 1..16 background workers; 0 runs on the calling thread. */
    workers?: number;
    /** "auto" probes for unsigned non-saturating dot products. */
    simd?: 'strict' | 'auto';
    /** Aborting the lifetime signal disposes of the session. */
    signal?: AbortSignal;
  }
  interface Session {
    /** Output dimensions, twice the input dimensions. */
    readonly width: number;
    readonly height: number;
    readonly workers: number;
    readonly simd: 'dot8' | 'strict';
    /** Use sequentially. In-flight abort closes the session. Returns owned RGBA8 pixels. */
    upscale(input: Uint8ClampedArray | Uint8Array, options?: {signal?: AbortSignal}): Promise<Uint8ClampedArray>;
    close(): void;
  }
  interface DrawableFrame {
    draw(ctx: OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number): void;
  }
  interface FrameProcessor {
    readonly width: number;
    readonly height: number;
    /** Returns a reused canvas. Consume it before requesting a subsequent frame. */
    render(frame: DrawableFrame, options?: {signal?: AbortSignal}): Promise<OffscreenCanvas>;
    close(): void;
  }
  function create(opts: Options): Promise<Session>;
  function createFrameProcessor(opts: Options): Promise<FrameProcessor>;
}
