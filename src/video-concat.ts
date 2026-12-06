import { EncodedPacketSink, type Input } from 'mediabunny';
import { checkAbort, fail, MediaError, mediaError, positive, type MediaErrorCode } from './errors.js';
import type { Mp4Target } from './output.js';
import type { VideoCopyAudio, VideoCopyInfo, VideoCopyProgress, VideoCopyRange } from './video-copy.js';
import { VideoCopyError, type VideoCopyReason } from './video-copy-errors.js';
import type { VideoCopyDiagnosticCode } from './video-copy-diagnostics.js';
import { inspectAacTable } from './video-copy-container.js';
import { copyInput, inspectCopyTrack } from './video-copy-track.js';
import { sampleAt, writeCopyOutput, type CopyPacketWriter } from './video-copy-writer.js';

export interface VideoConcatClip { readonly file: Blob; readonly sourceId: string; readonly placementId: string }
export type VideoConcatAudioMode = 'copy' | 'pcm' | 'none';
export interface VideoConcatOperation {
  signal?: AbortSignal;
  onProgress?: (progress: VideoCopyProgress & { clipIndex: number; placementId: string }) => void;
}
export interface VideoConcatPlacement extends Pick<VideoCopyRange, 'requestedStart' | 'requestedEnd' | 'sourceStart' |
  'sourceEnd' | 'outputStart' | 'outputEnd' | 'startAdjustment' | 'endAdjustment' | 'audioStartSample' | 'audioEndSample' | 'audioSamples'> {
  readonly sourceId: string; readonly placementId: string; readonly clipIndex: number;
}
export interface VideoConcatPlan {
  readonly placements: readonly VideoConcatPlacement[]; readonly duration: number; readonly videoPackets: number;
  readonly audioMode: VideoConcatAudioMode; readonly audioSampleRate: number | null; readonly audioSamples: number | null;
  readonly audioCodec: 'aac' | null;
}
export interface VideoConcatPlanOptions extends VideoConcatOperation { audioMode?: VideoConcatAudioMode; audioSampleRate?: number }
export interface VideoConcatExportOptions extends VideoConcatOperation { plan: VideoConcatPlan; audio?: VideoCopyAudio; target?: Mp4Target }
export type VideoConcatReason = MediaErrorCode | VideoCopyReason | VideoCopyDiagnosticCode
  | 'VIDEO_TRACK_COUNT' | 'VIDEO_DIMENSIONS' | 'AVC_CONFIG' | 'TIME_RESOLUTION' | 'AUDIO_TRACK_COUNT'
  | 'AUDIO_PRESENCE' | 'AUDIO_CODEC' | 'AAC_CONFIG' | 'AAC_TIMELINE' | 'AAC_ALIGNMENT'
  | 'VIDEO_PACKET' | 'PACKET_COUNT' | 'INVALID_PLACEMENT';
export class VideoConcatError extends MediaError {
  constructor(code: MediaErrorCode, public readonly reason: VideoConcatReason, public readonly clipIndex: number,
    public readonly placementId: string, public readonly sourceId: string, message: string) { super(code, message); this.name = 'VideoConcatError'; }
}
type Video = Awaited<ReturnType<typeof inspectCopyTrack>>;
type Audio = { config: AudioDecoderConfig; description: Uint8Array; samples: number; packets: number };
type Entry = VideoConcatClip & { clipIndex: number };

function reject(clip: Entry, reason: VideoConcatReason, message: string, code: MediaErrorCode = 'UNSUPPORTED'): never {
  throw new VideoConcatError(code, reason, clip.clipIndex, clip.placementId, clip.sourceId, message);
}
async function withInput<T>(clip: Entry, job: (input: Input) => Promise<T>, fallback: MediaErrorCode = 'DECODE_FAILED') {
  const input = copyInput(clip.file);
  try { return await job(input); }
  catch (error) {
    if (error instanceof VideoConcatError || (error instanceof MediaError && error.code === 'ABORTED')) throw error;
    const e = mediaError(error, fallback);
    reject(clip, e instanceof VideoCopyError ? e.diagnosticCode : e.code, e.message, e.code);
  } finally { input.dispose(); }
}
function sameBytes(a: Uint8Array, b: Uint8Array) { return a.length === b.length && a.every((v, i) => v === b[i]); }
function matchVideo(clip: Entry, a: Video, b: Video) {
  const x = a.info, y = b.info;
  if (x.width !== y.width || x.height !== y.height) reject(clip, 'VIDEO_DIMENSIONS', 'Coded dimensions differ.');
  if (!sameBytes(a.config.description, b.config.description)) reject(clip, 'AVC_CONFIG', 'AVC decoder configurations (including SPS/PPS) differ.');
  if (x.displayWidth !== y.displayWidth || x.displayHeight !== y.displayHeight || x.rotation !== y.rotation ||
      x.pixelAspectRatio.num !== y.pixelAspectRatio.num || x.pixelAspectRatio.den !== y.pixelAspectRatio.den ||
      a.matrix.some((v, i) => v !== b.matrix[i]) || JSON.stringify(x.colorSpace) !== JSON.stringify(y.colorSpace) ||
      a.colorTag !== b.colorTag) reject(clip, 'DISPLAY_METADATA', 'Video display metadata differs.');
}
async function inspectAudio(clip: Entry, video: Video, signal: AbortSignal): Promise<Audio | null> {
  return withInput(clip, async input => {
    const tracks = await input.getAudioTracks();
    if (!tracks.length) return null;
    if (tracks.length !== 1) reject(clip, 'AUDIO_TRACK_COUNT', 'Copy requires at most one audio track.');
    const track = tracks[0];
    if (await track.getCodec() !== 'aac') reject(clip, 'AUDIO_CODEC', 'Copy requires AAC-LC.');
    const config = await track.getDecoderConfig();
    if (!config?.description) reject(clip, 'AAC_CONFIG', 'Missing AAC configuration.');
    const raw = config.description, desc = ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array(raw);
    // AAC-LC, indexed sample rate, mono/stereo, 1024 samples, no core dependency, PCE, SBR or PS.
    const rates = [96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000,7350];
    const channels = (desc[1] >> 3) & 15;
    if (!(desc.length === 2 || (desc.length === 5 && desc[2] === 0x56 && desc[3] === 0xe5 && desc[4] === 0)) ||
        (desc[0] >> 3) !== 2 || (desc[1] & 7) || ![1, 2].includes(channels) || channels !== config.numberOfChannels ||
        rates[((desc[0] & 7) << 1) | (desc[1] >> 7)] !== config.sampleRate) reject(clip, 'AAC_CONFIG', 'Unsupported AAC-LC layout, frame size or extension.');
    let table;
    try { table = await inspectAacTable(clip.file, track.id, signal); }
    catch (e) {
      checkAbort(signal);
      if (e instanceof VideoCopyError && e.code === 'UNSUPPORTED') reject(clip, e.reason.startsWith('AAC_') ? e.reason : 'AAC_TIMELINE', e.message);
      throw e;
    }
    const { info, boundaries } = video, ticks = boundaries.at(-1)!.tick - boundaries[0].tick;
    if (table.rate !== config.sampleRate || boundaries[0].tick !== 0 ||
        BigInt(table.samples) * BigInt(info.timeResolution) !== BigInt(ticks) * BigInt(table.rate)) {
      reject(clip, 'AAC_ALIGNMENT', 'Complete AAC access units do not cover the exact video presentation window.');
    }
    checkAbort(signal);
    return { config, description: desc.slice(), samples: table.samples, packets: table.packets };
  });
}
function commonScale(a: number, b: number) {
  let x = a, y = b;
  while (y) { const next = x % y; x = y; y = next; }
  return (a / x) * b;
}
async function appendClip(clip: Entry, video: Video, audio: Audio | null, startTick: number,
  scale: number, writer: CopyPacketWriter, signal: AbortSignal) {
  await withInput(clip, async input => {
    const sink = new EncodedPacketSink((await input.getVideoTracks())[0]);
    const audioSink = audio ? new EncodedPacketSink((await input.getAudioTracks())[0]) : null;
    let ap = await audioSink?.getFirstPacket(), ai = 0;
    const startSample = audio ? sampleAt(startTick, audio.config.sampleRate, scale) : 0;
    const inputScale = video.info.timeResolution, factor = scale / inputScale;
    let vp = await sink.getFirstPacket();
    for (const record of video.records) {
      checkAbort(signal);
      if (!vp || vp.sequenceNumber !== record.sequence || vp.byteLength !== record.bytes) reject(clip, 'VIDEO_PACKET', 'Indexed video packet is missing.');
      const tick = startTick + (record.tick - video.boundaries[0].tick) * factor;
      await writer.video(vp.clone({ timestamp: tick / scale, duration: record.duration / inputScale }));
      if (audio && audioSink) {
        const until = sampleAt(tick + record.duration * factor, audio.config.sampleRate, scale);
        while (ap && startSample + ai * 1024 < until) {
          checkAbort(signal);
          if (Math.round(ap.timestamp * audio.config.sampleRate) !== ai * 1024 ||
              Math.round(ap.duration * audio.config.sampleRate) !== 1024) reject(clip, 'AAC_TIMELINE', 'Unexpected AAC packet timestamp.');
          await writer.audio(ap.clone({ timestamp: (startSample + ai * 1024) / audio.config.sampleRate }));
          ai++; ap = await audioSink.getNextPacket(ap);
        }
      }
      vp = await sink.getNextPacket(vp);
    }
    if (vp || (audio && (ap || ai !== audio.packets))) reject(clip, 'PACKET_COUNT', 'Packet count differs from the plan.');
  }, 'ENCODE_FAILED');
}

export async function openVideoConcat(clips: readonly VideoConcatClip[], options: { signal?: AbortSignal } = {}) {
  checkAbort(options.signal);
  if (!Array.isArray(clips) || !clips.length) fail('INVALID_ARGUMENT', 'Provide at least one placement.');
  const ids = new Set<string>(), files = new Map<string, Blob>();
  const entries: Entry[] = Array.from(clips, (c: VideoConcatClip, clipIndex) => {
    if (!c || typeof c.sourceId !== 'string' || !c.sourceId || typeof c.placementId !== 'string' || !c.placementId) fail('INVALID_ARGUMENT', 'Each placement needs sourceId and placementId.');
    const entry = { file: c.file, sourceId: c.sourceId, placementId: c.placementId, clipIndex };
    if (!(c.file instanceof Blob) || !c.file.size || ids.has(c.placementId) || (files.has(c.sourceId) && files.get(c.sourceId) !== c.file))
      reject(entry, 'INVALID_PLACEMENT', 'Use a nonempty Blob, unique placementId and consistent sourceId.', 'INVALID_ARGUMENT');
    if (Object.keys(c).some(key => !['file','sourceId','placementId'].includes(key))) reject(entry, 'INVALID_PLACEMENT', 'Only complete contiguous placements are supported.', 'INVALID_ARGUMENT');
    ids.add(c.placementId); files.set(c.sourceId, c.file); return entry;
  });
  files.clear();
  const videos = new Map<Blob, Video>(), audios = new Map<Blob, Audio | null>();
  const audioCounts = new Map<Blob, number>();
  let plans = new WeakMap<VideoConcatPlan, { scale: number; ticks: number; starts: number[] }>();
  let closed = false, active: AbortController | undefined, pending: Promise<unknown> | undefined, indexedPackets = 0;
  async function run<T>(op: VideoConcatOperation, job: (signal: AbortSignal) => Promise<T>) {
    if (closed) fail('CLOSED', 'Concat session is closed.');
    if (active) fail('BUSY', 'Await the previous concat operation.');
    checkAbort(op.signal);
    const ctrl = new AbortController(), abort = () => ctrl.abort();
    active = ctrl; op.signal?.addEventListener('abort', abort, { once: true });
    const task = Promise.resolve().then(() => job(ctrl.signal)); pending = task;
    try { const result = await task; checkAbort(ctrl.signal); return result; }
    finally { op.signal?.removeEventListener('abort', abort); pending = undefined; active = undefined; }
  }
  function report(op: VideoConcatOperation, entry: Entry, p: VideoCopyProgress) {
    op.onProgress?.({ ...p, clipIndex: entry.clipIndex, placementId: entry.placementId });
  }
  async function inspect(op: VideoConcatOperation, signal: AbortSignal) {
    let scale = 1;
    for (const clip of entries) {
      checkAbort(signal);
      if (!videos.has(clip.file)) {
        const v = await withInput(clip, async input => {
          const tracks = await input.getVideoTracks();
          if (tracks.length !== 1) reject(clip, 'VIDEO_TRACK_COUNT', 'Exactly one video track is required.');
          return inspectCopyTrack(clip.file, tracks[0], 'strict', signal, p => report(op, clip, p));
        });
        if (indexedPackets + v.records.length > 4_000_000) reject(clip, 'LIMIT', 'Combined video index exceeds the packet limit.', 'RESOURCE_LIMIT');
        indexedPackets += v.records.length; videos.set(clip.file, v);
      }
      const video = videos.get(clip.file)!;
      matchVideo(clip, videos.get(entries[0].file)!, video);
      scale = commonScale(scale, video.info.timeResolution);
      if (scale > 1_000_000) reject(clip, 'TIME_RESOLUTION', 'No exact common video tick grid within the supported limit.');
    }
    return scale;
  }
  return {
    inspect(op: VideoConcatOperation = {}) {
      return run(op, async signal => {
        await inspect(op, signal);
        return Object.freeze(entries.map(({ clipIndex, placementId, sourceId, file }) =>
          Object.freeze({ clipIndex, placementId, sourceId, video: videos.get(file)!.info as VideoCopyInfo })));
      });
    },
    plan(op: VideoConcatPlanOptions = {}): Promise<VideoConcatPlan> {
      const mode = op.audioMode ?? 'copy', rate = op.audioSampleRate;
      return run(op, async signal => {
        if (!['copy','none','pcm'].includes(mode)) fail('INVALID_ARGUMENT', 'Unknown audio mode.');
        if (mode === 'pcm') positive(rate!, 'audioSampleRate', true);
        else if (rate !== undefined) fail('INVALID_ARGUMENT', 'audioSampleRate applies to PCM plans.');
        const scale = await inspect(op, signal), starts: number[] = [], placements: VideoConcatPlacement[] = [];
        if (mode === 'copy') {
          for (const clip of entries) {
            checkAbort(signal);
            if (!audioCounts.has(clip.file)) audioCounts.set(clip.file, await withInput(clip, async input => (await input.getAudioTracks()).length));
            const count = audioCounts.get(clip.file)!;
            if (count > 1) reject(clip, 'AUDIO_TRACK_COUNT', 'Copy requires at most one audio track.');
            if (count !== audioCounts.get(entries[0].file)) reject(clip, 'AUDIO_PRESENCE', 'Clips with and without audio cannot be mixed in copy mode.');
          }
        }
        let ticks = 0, packets = 0, firstAudio: Audio | null = null;
        for (const clip of entries) {
          checkAbort(signal);
          const video = videos.get(clip.file)!, info = video.info;
          if (mode === 'copy') {
            if (!audios.has(clip.file)) audios.set(clip.file, await inspectAudio(clip, video, signal));
            const audio = audios.get(clip.file)!;
            if (!clip.clipIndex) firstAudio = audio;
            if (firstAudio && audio && !sameBytes(firstAudio.description, audio.description)) reject(clip, 'AAC_CONFIG', 'AAC configurations differ.');
          }
          starts.push(ticks);
          const start = ticks;
          ticks += (video.boundaries.at(-1)!.tick - video.boundaries[0].tick) * (scale / info.timeResolution);
          packets += info.videoPackets;
          if (ticks > 0xffffffff || packets > 4_000_000) reject(clip, 'LIMIT', 'Output exceeds the MP4 movie tick or packet limit.', 'RESOURCE_LIMIT');
          const from = rate ? sampleAt(start, rate, scale) : null, to = rate ? sampleAt(ticks, rate, scale) : null;
          if (to !== null && !Number.isSafeInteger(to)) reject(clip, 'LIMIT', 'PCM timeline is too long.', 'RESOURCE_LIMIT');
          placements.push(Object.freeze({ clipIndex: clip.clipIndex, sourceId: clip.sourceId, placementId: clip.placementId,
            requestedStart: info.startTime, requestedEnd: info.endTime, sourceStart: info.startTime, sourceEnd: info.endTime,
            startAdjustment: 0, endAdjustment: 0, outputStart: start / scale, outputEnd: ticks / scale,
            audioStartSample: from, audioEndSample: to, audioSamples: to === null ? null : to - from! }));
        }
        const plan = Object.freeze({ placements: Object.freeze(placements), duration: ticks / scale, videoPackets: packets,
          audioMode: mode, audioCodec: mode === 'pcm' || firstAudio ? 'aac' as const : null,
          audioSampleRate: rate ?? null, audioSamples: placements.at(-1)!.audioEndSample });
        plans.set(plan, { scale, ticks, starts }); return plan;
      });
    },
    exportMp4(options: VideoConcatExportOptions) {
      const op = { ...options, audio: options.audio && { ...options.audio }, target: options.target && { ...options.target } };
      return run(op, async signal => {
        const data = plans.get(op.plan);
        if (!data) fail('INVALID_ARGUMENT', 'Use a plan created by this concat session.');
        if ((op.plan.audioMode === 'pcm') !== !!op.audio || (op.audio && op.audio.mode !== 'pcm')) fail('INVALID_ARGUMENT', 'Audio supplier must match the planned mode.');
        const first = videos.get(entries[0].file)!, copy = op.plan.audioMode === 'copy';
        let current = entries[0];
        const result = await writeCopyOutput({ ...op, onProgress: p => report(op, current, p) }, signal,
          first.config, first.matrix, data.scale, async writer => {
            for (const clip of entries) {
              current = clip; writer.progress(); checkAbort(signal);
              await appendClip(clip, videos.get(clip.file)!, copy ? audios.get(clip.file)! : null,
                data.starts[clip.clipIndex], data.scale, writer, signal);
            }
          }, copy ? audios.get(entries[0].file)?.config : undefined, data);
        return { ...result, plan: op.plan, duration: op.plan.duration, videoMode: 'copy' as const, audioMode: op.plan.audioMode, audioCodec: op.plan.audioCodec };
      });
    },
    async close() {
      closed = true; active?.abort();
      try { await pending; } catch { /* The operation reports its own error. */ }
      videos.clear(); audios.clear(); audioCounts.clear(); entries.length = 0; plans = new WeakMap();
    },
  };
}
export type VideoConcatSession = Awaited<ReturnType<typeof openVideoConcat>>;
