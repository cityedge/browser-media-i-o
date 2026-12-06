import { EncodedPacketSink, type Input, type InputVideoTrack, type TransformationMatrix } from 'mediabunny';
import { checkAbort, fail, mediaError, positive } from './errors.js';
import type { Mp4Target } from './output.js';
import type { PcmAudio } from './pcm.js';
import { copyFail } from './video-copy-errors.js';
import { CopyWarnings, type VideoCopyValidation, type VideoCopyWarning } from './video-copy-diagnostics.js';
import { copyInput, inspectCopyTrack, turn, type Boundary, type Record } from './video-copy-track.js';
import { sampleAt, writeCopyOutput } from './video-copy-writer.js';
export { VideoCopyError, type VideoCopyReason } from './video-copy-errors.js';
export type { VideoCopyValidation, VideoCopyWarning, VideoCopyDiagnosticCode } from './video-copy-diagnostics.js';

export interface VideoCopyProgress {
  stage: 'inspecting' | 'copying' | 'finalizing' | 'complete';
  fraction: number | null; videoPackets: number; audioSamples: number;
}
export interface VideoCopyOperation { signal?: AbortSignal; onProgress?: (progress: VideoCopyProgress) => void }
export interface VideoCopyBoundary { readonly id: string; readonly time: number; readonly tick: number; readonly kind: 'idr' | 'sync' | 'eof' }
export interface VideoCopyInfo {
  readonly validation: VideoCopyValidation; readonly warnings: readonly VideoCopyWarning[];
  readonly supported: true; readonly videoTrackId: number; readonly codec: 'h264'; readonly timeResolution: number;
  readonly startTime: number; readonly endTime: number; readonly videoPackets: number;
  readonly width: number; readonly height: number; readonly displayWidth: number; readonly displayHeight: number;
  readonly rotation: number; readonly pixelAspectRatio: Readonly<{ num: number; den: number }>;
  readonly colorSpace: Readonly<VideoColorSpaceInit>; readonly transformationMatrix: readonly number[];
  readonly boundaries: readonly VideoCopyBoundary[];
  readonly keyframeInterval: Readonly<{ min: number; max: number; mean: number }>;
}
export interface VideoCopyRange {
  readonly omittedVideoPackets: number; readonly adjustedVideoPackets: number;
  readonly requestedStart: number; readonly requestedEnd: number;
  readonly sourceStart: number; readonly sourceEnd: number; readonly startAdjustment: number; readonly endAdjustment: number;
  readonly startBoundaryId: string; readonly endBoundaryId: string;
  readonly outputStart: number; readonly outputEnd: number;
  readonly audioStartSample: number | null; readonly audioEndSample: number | null; readonly audioSamples: number | null;
}
export interface VideoCopyPlan {
  readonly validation: VideoCopyValidation; readonly warnings: readonly VideoCopyWarning[];
  readonly omittedVideoPackets: number; readonly adjustedVideoPackets: number;
  readonly ranges: readonly VideoCopyRange[]; readonly duration: number;
  readonly audioSampleRate: number | null; readonly audioSamples: number | null; readonly videoPackets: number;
}
export interface VideoCopyPlanOptions extends VideoCopyOperation {
  keepRanges: readonly { start: number; end: number }[]; snap: 'strict' | 'inside'; audioSampleRate?: number;
}
export interface VideoCopyAudio {
  mode: 'pcm'; sampleRate: number; channels: number; codec?: 'aac'; bitrate: number;
  /** Produce bounded blocks. Borrowed until the next next() call. Non-cooperative next()/return() may delay cleanup. */
  blocks: (signal: AbortSignal) => AsyncIterable<PcmAudio>;
}
export interface VideoCopyExportOptions extends VideoCopyOperation {
  plan: VideoCopyPlan; audio?: VideoCopyAudio | { mode: 'none' }; target?: Mp4Target;
}
export interface VideoCopyResult {
  validation: VideoCopyValidation; warnings: readonly VideoCopyWarning[];
  omittedVideoPackets: number; adjustedVideoPackets: number;
  videoMode: 'copy'; plan: VideoCopyPlan; duration: number; blob: Blob | null; bytes: number;
  videoBytes: number; averageVideoBitrate: number; videoPackets: number; audioSamples: number;
  videoCodec: 'h264'; audioCodec: 'aac' | null;
  width: number; height: number; displayWidth: number; displayHeight: number; rotation: number;
}
type Span = { from: number; until: number; sourceTick: number; sourceEndTick: number; outputTick: number; lastCopied: number; lastPresentation: number };
const freeze = <T extends object>(x: T): Readonly<T> => Object.freeze(x);
const rejectEncodingOptions = (options: object) => {
  for (const key of ['fps', 'width', 'height', 'videoBitrate', 'videoBitrateMode', 'videoQuantizer', 'videoHardwareAcceleration', 'renderFrame']) {
    if (key in options) copyFail('CONFLICTING_OPTIONS', `Video copy does not accept ${key}.`, 'INVALID_ARGUMENT');
  }
};

/** Input-bound, exclusive session using only public Mediabunny packet APIs. */
export class VideoCopySession {
  #input: Input; #track: InputVideoTrack; #file: Blob;
  #records: Record[] = []; #boundaries: Boundary[] = []; #info?: VideoCopyInfo;
  #config?: VideoDecoderConfig; #matrix?: TransformationMatrix;
  #plans = new WeakMap<VideoCopyPlan, Span[]>();
  #closing = false; #controller?: AbortController; #pending?: Promise<unknown>;
  readonly #validation: VideoCopyValidation;
  /** @internal */
  constructor(file: Blob, input: Input, track: InputVideoTrack, validation: VideoCopyValidation = 'strict') { this.#file = file; this.#input = input; this.#track = track; this.#validation = validation; }
  async #run<T>(options: VideoCopyOperation, job: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.#closing) fail('CLOSED', 'The video copy session is closed.');
    if (this.#pending) fail('BUSY', 'Await the previous video copy operation.');
    checkAbort(options.signal);
    const controller = new AbortController(), abort = () => controller.abort();
    this.#controller = controller; options.signal?.addEventListener('abort', abort, { once: true });
    const pending = Promise.resolve().then(() => job(controller.signal)); this.#pending = pending;
    try { return await pending; }
    catch (error) { checkAbort(controller.signal); throw mediaError(error, 'DECODE_FAILED'); }
    finally { options.signal?.removeEventListener('abort', abort); this.#pending = undefined; this.#controller = undefined; }
  }
  async inspect(options: VideoCopyOperation = {}): Promise<VideoCopyInfo> {
    return this.#run(options, signal => this.#inspect(signal, options.onProgress));
  }
  async #inspect(signal: AbortSignal, onProgress?: VideoCopyOperation['onProgress']): Promise<VideoCopyInfo> {
    checkAbort(signal); if (this.#info) return this.#info;
    const data = await inspectCopyTrack(this.#file, this.#track, this.#validation, signal, onProgress);
    this.#records = data.records; this.#boundaries = data.boundaries; this.#config = data.config;
    this.#matrix = data.matrix; this.#info = data.info;
    return data.info;
  }
  async findBoundaries(time: number, options: VideoCopyOperation = {}) {
    const info = await this.inspect(options);
    if (!Number.isFinite(time)) fail('INVALID_ARGUMENT', 'Time must be finite.');
    return { previous: info.boundaries.filter(b => b.time <= time).at(-1) ?? null, next: info.boundaries.find(b => b.time >= time) ?? null };
  }
  async plan(options: VideoCopyPlanOptions): Promise<VideoCopyPlan> {
    const keepRanges = Array.isArray(options.keepRanges) ? options.keepRanges.map(r => ({ ...r })) : undefined, snap = options.snap, rate = options.audioSampleRate;
    return this.#run(options, async signal => {
      const info = await this.#inspect(signal, options.onProgress), scale = info.timeResolution;
      if (!Array.isArray(keepRanges) || !keepRanges.length || !['strict', 'inside'].includes(snap)) copyFail('INVALID_RANGE', 'Provide nonempty keepRanges and strict/inside snapping.', 'INVALID_ARGUMENT');
      if (rate !== undefined) positive(rate, 'audioSampleRate', true);
      const ranges: VideoCopyRange[] = [], spans: Span[] = [], warnings = new CopyWarnings(info.warnings);
      let outputTick = 0, packets = 0, previousEnd = -Infinity, omittedVideoPackets = 0, adjustedVideoPackets = 0;
      for (const [index, r] of keepRanges.entries()) {
        checkAbort(signal);
        if (!Number.isFinite(r.start) || !Number.isFinite(r.end) || r.start < info.startTime || r.end > info.endTime || r.end <= r.start || r.start < previousEnd) copyFail('INVALID_RANGE', 'Keep ranges must be ordered, disjoint and within the video timeline.', 'INVALID_ARGUMENT', index);
        previousEnd = r.end;
        // Only accept numerical noise, not an arbitrary frame-sized snapping tolerance.
        const near = (t: number) => this.#boundaries.find(b => Math.abs(b.time - t) <= Math.max(1, Math.abs(t)) * Number.EPSILON * 8);
        const start = near(r.start) ?? (snap === 'inside' ? this.#boundaries.find(b => b.time > r.start) : undefined);
        const end = near(r.end) ?? (snap === 'inside' ? this.#boundaries.filter(b => b.time < r.end).at(-1) : undefined);
        if (!start || !end) copyFail('NO_SAFE_BOUNDARY', 'Requested boundary is unavailable in the selected validation mode.', 'INVALID_ARGUMENT', index);
        if (start.kind === 'eof' || start.tick >= end.tick) copyFail('EMPTY_RANGE', 'Snapping removed the entire keep range.', 'INVALID_ARGUMENT', index);
        const until = outputTick + end.tick - start.tick;
        if (!Number.isSafeInteger(until)) copyFail('LIMIT', 'Output timeline is too long.', 'RESOURCE_LIMIT');
        const fromSample = rate ? sampleAt(outputTick, rate, scale) : null, toSample = rate ? sampleAt(until, rate, scale) : null;
        if (toSample !== null && !Number.isSafeInteger(toSample)) copyFail('LIMIT', 'Audio timeline is too long.', 'RESOURCE_LIMIT');
        const span: Span = { from: start.index, until: end.index, sourceTick: start.tick, sourceEndTick: end.tick, outputTick, lastCopied: -1, lastPresentation: -1 };
        let omitted = 0, adjusted = 0;
        if (this.#validation === 'container') {
          for (let i = span.from; i < span.until; i++) {
            if ((i - span.from) % 4096 === 0) { await turn(); checkAbort(signal); }
            const record = this.#records[i];
            if (!this.#keepRecord(record, span)) {
              omitted++;
              warnings.add('PACKETS_OMITTED', 'Packets outside the retained presentation interval were omitted; references are not repaired.', { time: record.tick / scale, rangeIndex: index });
            } else { span.lastCopied = i; span.lastPresentation = Math.max(span.lastPresentation, record.tick); }
          }
          if (span.lastCopied < 0) copyFail('EMPTY_RANGE', 'No video pictures remain in this interval.', 'INVALID_ARGUMENT', index);
          for (let i = span.from; i < span.until; i++) {
            if ((i - span.from) % 4096 === 0) { await turn(); checkAbort(signal); }
            const record = this.#records[i];
            if (!this.#keepRecord(record, span)) continue;
            const duration = this.#recordDuration(record, i, span);
            if (duration !== record.duration) {
              adjusted++;
              warnings.add('PACKET_DURATION_ADJUSTED', 'Terminal packet duration was aligned to the planned boundary.',
                { time: record.tick / scale, rangeIndex: index, originalDuration: record.duration / scale, outputDuration: duration / scale });
            }
          }
        }
        omittedVideoPackets += omitted; adjustedVideoPackets += adjusted;
        ranges.push(freeze({ requestedStart: r.start, requestedEnd: r.end, sourceStart: start.time, sourceEnd: end.time,
          omittedVideoPackets: omitted, adjustedVideoPackets: adjusted,
          startAdjustment: start.time - r.start, endAdjustment: end.time - r.end, startBoundaryId: start.id, endBoundaryId: end.id,
          outputStart: outputTick / scale, outputEnd: until / scale,
          audioStartSample: fromSample, audioEndSample: toSample, audioSamples: toSample === null ? null : toSample - fromSample! }));
        spans.push(span); packets += end.index - start.index - omitted; outputTick = until;
      }
      const plan: VideoCopyPlan = freeze({ validation: this.#validation, warnings: warnings.snapshot(), omittedVideoPackets, adjustedVideoPackets,
        ranges: freeze(ranges), duration: outputTick / scale, audioSampleRate: rate ?? null,
        audioSamples: rate ? sampleAt(outputTick, rate, scale) : null, videoPackets: packets });
      this.#plans.set(plan, spans); return plan;
    });
  }
  #keepRecord(record: Record, span: Span) {
    return this.#validation !== 'container' || (record.tick >= span.sourceTick && record.tick < span.sourceEndTick);
  }
  #recordDuration(record: Record, index: number, span: Span) {
    return this.#validation === 'container' && (index === span.lastCopied || record.tick === span.lastPresentation)
      ? span.sourceEndTick - span.lastPresentation : record.duration;
  }
  async exportMp4(options: VideoCopyExportOptions): Promise<VideoCopyResult> {
    rejectEncodingOptions(options);
    const snapshot = { ...options, audio: options.audio && { ...options.audio }, target: options.target && { ...options.target } };
    return this.#run(snapshot, signal => this.#export(snapshot, signal));
  }
  async #export(o: VideoCopyExportOptions, signal: AbortSignal): Promise<VideoCopyResult> {
    const spans = this.#plans.get(o.plan), info = this.#info;
    if (!spans || !info) copyFail('PLAN_MISMATCH', 'Use an unchanged plan from this open session.', 'INVALID_ARGUMENT');
    const result = await writeCopyOutput(o, signal, this.#config!, this.#matrix!, info.timeResolution, async writer => {
      const sink = new EncodedPacketSink(this.#track);
      for (const span of spans) {
        let packet = await sink.getKeyPacket(span.sourceTick / info.timeResolution);
        for (let i = span.from; i < span.until; i++) {
          checkAbort(signal);
          const record = this.#records[i];
          if (!packet || packet.sequenceNumber !== record.sequence || packet.data.byteLength !== record.bytes) copyFail('PLAN_MISMATCH', 'Indexed packet changed or is missing.');
          if (!this.#keepRecord(record, span)) {
            if (i + 1 < span.until) packet = await sink.getNextPacket(packet);
            continue;
          }
          const tick = span.outputTick + record.tick - span.sourceTick;
          const duration = this.#recordDuration(record, i, span);
          await writer.video(packet.clone({ timestamp: tick / info.timeResolution, duration: duration / info.timeResolution }));
          if (i + 1 < span.until) packet = await sink.getNextPacket(packet);
        }
      }
    });
    return { ...result, videoMode: 'copy', validation: this.#validation, warnings: o.plan.warnings,
      omittedVideoPackets: o.plan.omittedVideoPackets, adjustedVideoPackets: o.plan.adjustedVideoPackets,
      plan: o.plan, duration: o.plan.duration, videoCodec: 'h264', audioCodec: o.audio?.mode === 'pcm' ? 'aac' : null,
      width: info.width, height: info.height, displayWidth: info.displayWidth, displayHeight: info.displayHeight, rotation: info.rotation };
  }
  async close(): Promise<void> {
    this.#closing = true; this.#controller?.abort();
    try { await this.#pending; } catch { /* The operation reports its own error. */ }
    this.#input.dispose(); this.#records = []; this.#boundaries = []; this.#plans = new WeakMap();
  }
}

export async function openVideoCopy(file: Blob, options: { videoTrackId?: number; signal?: AbortSignal; validation?: VideoCopyValidation } = {}): Promise<VideoCopySession> {
  checkAbort(options.signal);
  if (options.validation !== undefined && !['strict', 'container'].includes(options.validation)) fail('INVALID_ARGUMENT', 'Unknown video copy validation mode.');
  if (!(file instanceof Blob) || !file.size) fail('INVALID_ARGUMENT', 'Expected a nonempty MP4 Blob/File.');
  const input = copyInput(file);
  try {
    const tracks = await input.getVideoTracks(); checkAbort(options.signal);
    const track = options.videoTrackId === undefined ? tracks[0] : tracks.find(t => t.id === options.videoTrackId);
    if (!track) copyFail('CODEC', 'Requested video track is missing.');
    return new VideoCopySession(file, input, track, options.validation);
  } catch (error) { input.dispose(); throw mediaError(error, 'DECODE_FAILED'); }
}
