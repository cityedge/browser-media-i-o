import { BlobSource, EncodedPacketSink, Input, MP4, type InputVideoTrack } from 'mediabunny';
import { checkAbort } from './errors.js';
import { AvcCopyValidator } from './video-copy-avc.js';
import { inspectCopyContainer } from './video-copy-container.js';
import { copyFail, copyProofFail, type VideoCopyReason } from './video-copy-errors.js';
import { CopyWarnings, type VideoCopyValidation, type VideoCopyDiagnosticCode } from './video-copy-diagnostics.js';
import type { VideoCopyInfo, VideoCopyBoundary, VideoCopyOperation } from './video-copy.js';

export type Record = { tick: number; duration: number; sequence: number; bytes: number; key: boolean };
export type Boundary = VideoCopyBoundary & { index: number };
const freeze = Object.freeze;
export const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
export function copyInput(file: Blob) {
  return new Input({ formats: [MP4], source: new BlobSource(file, { maxCacheSize: 8 * 1024 * 1024 }) });
}

export async function inspectCopyTrack(file: Blob, track: InputVideoTrack, validation: VideoCopyValidation,
  signal: AbortSignal, onProgress?: VideoCopyOperation['onProgress']) {
  if (await track.getCodec() !== 'avc') copyFail('CODEC', 'Video copy requires H.264/AVC.');
  const container = await inspectCopyContainer(file, track.id, signal);
  const scale = await track.getTimeResolution();
  if (!Number.isSafeInteger(scale) || scale < 1 || scale > 1_000_000) copyFail('TIMELINE', 'Unsupported track time resolution.');
  const config = await track.getDecoderConfig();
  if (!config?.description) copyFail('CODEC', 'AVC decoder configuration is missing.');
  const raw = config.description;
  const description = ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice() : new Uint8Array(raw).slice();
  const relaxed = validation === 'container', warnings = new CopyWarnings();
  let packetTime: number | undefined;
  const unverified = (code: VideoCopyDiagnosticCode, message: string, reason?: VideoCopyReason) => {
    if (!relaxed) copyProofFail(code, message, reason);
    warnings.add(code, message, { time: packetTime });
  };
  if (relaxed) warnings.add('CONTAINER_SYNC_UNVERIFIED', 'Container sync samples are used without guaranteeing independently decodable cuts.');
  // The validator is never disabled. NAL framing and SPS/PPS checks continue after every warning.
  const validator = new AvcCopyValidator(description, relaxed ? unverified : undefined), sink = new EncodedPacketSink(track);
  const aspect = container.pixelAspectRatio ?? validator.pixelAspectRatio ?? { num: 1, den: 1 };
  // Preserve the rational SAR. The input convenience display width rounds to whole pixels (e.g. 4:3 -> 213:160).
  const aspectWidth = config.codedWidth! * aspect.num, aspectHeight = config.codedHeight! * aspect.den;
  if (!Number.isSafeInteger(aspectWidth) || !Number.isSafeInteger(aspectHeight) || aspectWidth > 0xffffffff || aspectHeight > 0xffffffff) copyFail('DISPLAY_METADATA', 'Aspect ratio exceeds the supported range.');
  config.displayAspectWidth = aspectWidth; config.displayAspectHeight = aspectHeight;
  const records: Record[] = [], boundaries: Boundary[] = [];
  let gopStart = 0, gopTick = 0, duration = 0, presentationEnd = 0;
  const seenTicks = new Set<number>();
  const finishGop = (end: number, eof = false) => {
    if (!eof && end !== gopTick + duration) unverified('GOP_TIMING_MISMATCH', 'GOP decode durations and presentation boundaries disagree.', 'TIMELINE');
    const sorted = records.slice(gopStart).sort((a, b) => a.tick - b.tick);
    if (!sorted.length || sorted[0].tick !== gopTick || sorted.at(-1)!.tick >= end) unverified('GOP_PRESENTATION_CROSSING', 'Pictures cross an IDR presentation boundary.');
    for (let i = 1; i < sorted.length; i++) if (sorted[i].tick <= sorted[i - 1].tick) copyFail('TIMELINE', 'Duplicate presentation timestamps.');
    if (!relaxed) {
      sorted.at(-1)!.duration = end - sorted.at(-1)!.tick;
      records.at(-1)!.duration = end - sorted.at(-1)!.tick;
    }
  };
  onProgress?.({ stage: 'inspecting', fraction: null, videoPackets: 0, audioSamples: 0 });
  let packet = await sink.getFirstPacket();
  while (packet) {
    checkAbort(signal);
    if (records.length >= 4_000_000 || packet.byteLength > 32 * 1024 * 1024) copyFail('LIMIT', 'Video copy index/packet limit exceeded.', 'RESOURCE_LIMIT');
    const tick = Math.round(packet.timestamp * scale), length = Math.round(packet.duration * scale);
    if (!Number.isSafeInteger(tick) || !Number.isSafeInteger(length) || !Number.isSafeInteger(tick + length) || tick < 0 || length <= 0 || Math.abs(packet.timestamp * scale - tick) > 1e-4
      || Math.abs(packet.duration * scale - length) > 1e-4) copyFail('TIMELINE', 'Unsupported negative, fractional or zero packet timing.');
    packetTime = packet.timestamp;
    if (seenTicks.has(tick)) copyFail('TIMELINE', 'Duplicate presentation timestamps.');
    seenTicks.add(tick);
    const idr = validator.inspect(packet.data), key = relaxed ? packet.type === 'key' : idr;
    if (idr !== (packet.type === 'key')) unverified('SYNC_IDR_MISMATCH', 'Sync-sample flag and IDR content disagree; open GOP is unsupported.');
    if (!records.length && !key) copyFail('NO_SAFE_BOUNDARY', relaxed ? 'Video must begin with a container sync sample.' : 'Video must begin with an IDR picture.');
    if (key) {
      if (records.length && tick <= gopTick) copyFail('TIMELINE', 'Start boundaries must increase in presentation time.');
      if (records.length) finishGop(tick);
      gopStart = records.length; gopTick = tick; duration = 0;
      const kind = relaxed ? 'sync' : 'idr';
      boundaries.push({ id: `${kind}:${packet.sequenceNumber}`, time: tick / scale, tick, kind, index: records.length });
    }
    if (records.length && packet.sequenceNumber <= records.at(-1)!.sequence) copyFail('GOP_STRUCTURE', 'Invalid decode order or leading pictures.');
    if (tick < gopTick) unverified('LEADING_PICTURE', 'Invalid decode order or leading pictures.');
    records.push({ tick, duration: length, sequence: packet.sequenceNumber, bytes: packet.byteLength, key });
    duration += length; presentationEnd = Math.max(presentationEnd, tick + length);
    if (!Number.isSafeInteger(duration)) copyFail('TIMELINE', 'GOP duration exceeds integer precision.');
    if (records.length % 128 === 0) { onProgress?.({ stage: 'inspecting', fraction: null, videoPackets: records.length, audioSamples: 0 }); await turn(); }
    packet = await sink.getNextPacket(packet);
  }
  if (!records.length) copyFail('NO_SAFE_BOUNDARY', 'Video track is empty.');
  let end = relaxed ? presentationEnd : gopTick + duration;
  const lastPresentation = records.slice(gopStart).reduce((max, r) => Math.max(max, r.tick), gopTick);
  if (container.editDuration !== null) {
    const editedEnd = boundaries[0].tick + Math.round(container.editDuration * scale);
    // A final edit may shorten the last displayed picture without removing any access units.
    // Other trims require preroll/discard logic and are deliberately rejected.
    if (editedEnd <= lastPresentation || editedEnd > end + Math.ceil(scale / container.movieScale)) copyFail('TIMELINE', 'The edit list discards pictures or extends the timeline.');
    end = Math.min(end, editedEnd);
  }
  finishGop(end, true);
  // The muxer derives DTS from sorted PTS. Its final decode sample therefore needs the final display interval.
  if (!relaxed) records.at(-1)!.duration = end - lastPresentation;
  boundaries.push({ id: 'eof', time: end / scale, tick: end, kind: 'eof', index: records.length });
  const intervals = boundaries.slice(1).map((b, i) => (b.tick - boundaries[i].tick) / scale);
  const matrix = await track.getTransformationMatrix();
  if (matrix.some(x => !Number.isFinite(x)) || matrix[6] !== 0 || matrix[7] !== 0 || matrix[8] !== 1) copyFail('DISPLAY_METADATA', 'Perspective transformation is unsupported.');
  const info: VideoCopyInfo = freeze({ supported: true, validation, warnings: warnings.snapshot(), videoTrackId: track.id, codec: 'h264', timeResolution: scale,
    startTime: boundaries[0].time, endTime: end / scale, videoPackets: records.length,
    width: await track.getCodedWidth(), height: await track.getCodedHeight(),
    displayWidth: await track.getDisplayWidth(), displayHeight: await track.getDisplayHeight(),
    rotation: await track.getRotation(), pixelAspectRatio: freeze(aspect),
    colorSpace: freeze({ ...config.colorSpace }), transformationMatrix: freeze([...matrix]),
    boundaries: freeze(boundaries.map(({ index: _, ...b }) => freeze(b))),
    keyframeInterval: freeze({ min: intervals.reduce((a, b) => Math.min(a, b), Infinity), max: intervals.reduce((a, b) => Math.max(a, b), 0), mean: (end - boundaries[0].tick) / scale / intervals.length }) });
  checkAbort(signal);
  return { info, records, boundaries, config: { ...config, description }, matrix, colorTag: container.colorTag };
}
