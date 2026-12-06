import { AudioSample, AudioSampleSource, EncodedAudioPacketSource, EncodedVideoPacketSource, Mp4OutputFormat,
  Output, StreamTarget, canEncodeAudio, type EncodedPacket, type TransformationMatrix } from 'mediabunny';
import { abortable, checkAbort, fail, mediaError, positive } from './errors.js';
import { PagedBytes, type Mp4Target, type PositionedWrite } from './output.js';
import { validatePcm, type PcmAudio } from './pcm.js';
import { aacPrimingSamples } from './aac-state.js';
import { trimCopyMoov } from './video-copy-moov.js';
import { copyFail } from './video-copy-errors.js';
import { turn } from './video-copy-track.js';
import type { VideoCopyAudio, VideoCopyOperation, VideoCopyProgress } from './video-copy.js';

export const sampleAt = (tick: number, rate: number, scale: number) => Number((BigInt(tick) * BigInt(rate) * 2n + BigInt(scale)) / (2n * BigInt(scale)));

interface CopyWriterOptions extends VideoCopyOperation {
  plan: { duration: number; audioSamples: number | null; audioSampleRate: number | null; videoPackets: number };
  target?: Mp4Target;
  audio?: VideoCopyAudio | { mode: 'none' };
}
export interface CopyPacketWriter {
  video(packet: EncodedPacket): Promise<void>;
  audio(packet: EncodedPacket): Promise<void>;
  progress(): void;
}
export async function writeCopyOutput(o: CopyWriterOptions, signal: AbortSignal, config: VideoDecoderConfig,
  matrix: TransformationMatrix, timeResolution: number, writePackets: (writer: CopyPacketWriter) => Promise<void>,
  copiedAudio?: AudioDecoderConfig, presentation?: { scale: number; ticks: number }) {
  const plan = o.plan, audio = o.audio?.mode === 'pcm' ? o.audio : undefined;
  if (o.audio && !['pcm', 'none'].includes(o.audio.mode)) fail('INVALID_ARGUMENT', 'Unknown audio mode.');
  if (audio) {
    positive(audio.sampleRate, 'audio.sampleRate', true); positive(audio.channels, 'audio.channels', true); positive(audio.bitrate, 'audio.bitrate', true);
    if (audio.codec !== undefined && audio.codec !== 'aac') fail('INVALID_ARGUMENT', 'Video copy accepts AAC audio only.');
    if (plan.audioSampleRate !== audio.sampleRate || typeof audio.blocks !== 'function') copyFail('PCM_FORMAT', 'Plan sample rate and PCM supplier must match the audio configuration.', 'INVALID_ARGUMENT');
    if (!await canEncodeAudio('aac', { sampleRate: audio.sampleRate, numberOfChannels: audio.channels, bitrate: audio.bitrate })) fail('UNSUPPORTED', 'AAC is unavailable for this exact configuration. Enable the AAC fallback with matching sampleRate, channels and audioBitrate.');
  }
  const target = o.target ?? { kind: 'blob' };
  if (target.kind === 'blob') positive(target.maxBytes ?? 256 * 1024 * 1024, 'maxBytes', true);
  else if (target.kind !== 'stream' || !target.stream || target.stream.locked) fail('INVALID_ARGUMENT', 'Expected an unlocked positioned stream.');
  checkAbort(signal);
  const store = target.kind === 'blob' ? new PagedBytes(target.maxBytes ?? 256 * 1024 * 1024) : undefined;
  const destination = target.kind === 'stream' ? target.stream.getWriter() : undefined;
  const readController = new AbortController(), abortRead = () => readController.abort();
  signal.addEventListener('abort', abortRead, { once: true });
  let ended = false, bytes = 0, videoBytes = 0, videoPackets = 0, audioSamples = 0;
  let iterator: AsyncIterator<PcmAudio> | undefined, pendingRead: Promise<IteratorResult<PcmAudio>> | undefined;
  let block: PcmAudio | undefined, offset = 0, exhausted = false, output: Output | undefined;
  let movie: { data: Uint8Array; position: number } | undefined;
  const progress = (stage: VideoCopyProgress['stage']) => o.onProgress?.({ stage, fraction: stage === 'complete' ? 1 : Math.min(.99, .99 * videoPackets / plan.videoPackets), videoPackets, audioSamples });
  const endDestination = async (error?: unknown) => {
    if (ended) return; ended = true;
    if (destination) try { if (error) await destination.abort(error); else await destination.close(); } finally { destination.releaseLock(); }
  };
  try {
    output = new Output({ format: new Mp4OutputFormat({ fastStart: false, onMoov: (data, position) => { movie = { data, position }; } }), target: new StreamTarget(new WritableStream<PositionedWrite>({
      async write(command) { checkAbort(signal); if (store) store.write(command); else await destination!.write(command); bytes = Math.max(bytes, command.position + command.data.length); },
    }), { chunked: true, chunkSize: 1024 * 1024 }) });
    const video = new EncodedVideoPacketSource('avc');
    // This is a tick grid, NOT a requested display fps. Every original timestamp is already on this grid.
    // 1.61.0 derives MP4 timescale from this metadata; no frames are created/dropped or resampled here.
    output.addVideoTrack(video, { decoderConfig: config, transformationMatrix: matrix, frameRate: timeResolution });
    const audioSource = audio ? new AudioSampleSource({ codec: 'aac', bitrate: audio.bitrate }) : undefined;
    if (audioSource) output.addAudioTrack(audioSource);
    const packetAudio = copiedAudio ? new EncodedAudioPacketSource('aac') : undefined;
    if (packetAudio) output.addAudioTrack(packetAudio, { decoderConfig: copiedAudio });
    await output.start(); checkAbort(signal);
    if (audio) iterator = audio.blocks(readController.signal)[Symbol.asyncIterator]();
    const nextBlock = async () => {
      pendingRead = Promise.resolve(iterator!.next());
      const next = await abortable(pendingRead, signal); pendingRead = undefined; checkAbort(signal);
      if (next.done) { exhausted = true; block = undefined; return; }
      validatePcm(next.value);
      if (next.value.sampleRate !== audio!.sampleRate || next.value.numberOfChannels !== audio!.channels) copyFail('PCM_FORMAT', 'PCM rate/channels changed.', 'INVALID_ARGUMENT');
      if (next.value.length > audio!.sampleRate * 10) copyFail('LIMIT', 'Supply PCM blocks of at most 10 seconds.', 'RESOURCE_LIMIT');
      if (audioSamples + next.value.length > plan.audioSamples!) copyFail('PCM_LENGTH', 'PCM exceeds the planned sample count.', 'INVALID_ARGUMENT');
      block = next.value; offset = 0;
    };
    const appendUntil = async (until: number) => {
      if (!audio || !audioSource) return;
      until = Math.min(until, plan.audioSamples!);
      while (audioSamples < until) {
        checkAbort(signal);
        if (!block || offset === block.length) await nextBlock();
        if (exhausted) copyFail('PCM_LENGTH', 'PCM ended before the planned sample count.', 'INVALID_ARGUMENT');
        const count = Math.min(4096, until - audioSamples, block!.length - offset), data = new Float32Array(count * audio.channels);
        for (let ch = 0; ch < audio.channels; ch++) {
          const values = block!.channelData[ch].subarray(offset, offset + count);
          if (values.some(x => !Number.isFinite(x))) copyFail('PCM_FORMAT', 'PCM values must be finite.', 'INVALID_ARGUMENT');
          data.set(values, ch * count);
        }
        const sample = new AudioSample({ data, format: 'f32-planar', sampleRate: audio.sampleRate, numberOfChannels: audio.channels,
          timestamp: (audioSamples - aacPrimingSamples()) / audio.sampleRate });
        try { await audioSource.add(sample); } finally { sample.close(); }
        checkAbort(signal); audioSamples += count; offset += count;
      }
    };
    let horizon = 0;
    await writePackets({
      async video(packet) {
        checkAbort(signal);
        await video.add(packet, { decoderConfig: config });
        videoPackets++; videoBytes += packet.byteLength;
        horizon = Math.max(horizon, Math.round((packet.timestamp + packet.duration) * timeResolution));
        if (audio) await appendUntil(sampleAt(horizon, audio.sampleRate, timeResolution));
        if (videoPackets % 128 === 0) { progress('copying'); await turn(); }
      },
      async audio(packet) {
        checkAbort(signal);
        await packetAudio!.add(packet, { decoderConfig: copiedAudio });
        audioSamples += Math.round(packet.duration * copiedAudio!.sampleRate);
      },
      progress: () => progress('copying'),
    });
    if (audio) {
      await appendUntil(plan.audioSamples!);
      if (block && offset !== block.length) copyFail('PCM_LENGTH', 'PCM exceeds the planned sample count.', 'INVALID_ARGUMENT');
      await nextBlock(); if (!exhausted) copyFail('PCM_LENGTH', 'PCM has extra blocks.', 'INVALID_ARGUMENT');
    }
    video.close(); audioSource?.close(); packetAudio?.close(); progress('finalizing'); checkAbort(signal);
    await output.finalize(); checkAbort(signal);
    if (!movie || movie.position + movie.data.length !== bytes) copyFail('CONTAINER', 'Expected final moov box at end of output.');
    const patched = { type: 'write' as const, data: trimCopyMoov(movie.data, plan.duration, presentation), position: movie.position };
    if (store) store.write(patched); else await destination!.write(patched);
    bytes = Math.max(bytes, patched.position + patched.data.length); checkAbort(signal);
    await endDestination(); checkAbort(signal);
    const result = { blob: store?.blob() ?? null, bytes, videoBytes, videoPackets, audioSamples,
      averageVideoBitrate: videoBytes * 8 / plan.duration };
    progress('complete'); return result;
  } catch (error) {
    readController.abort();
    try { if (output && output.state !== 'finalized') await output.cancel(); } catch { /* Original error wins. */ }
    try { await endDestination(error); } catch { /* Original error wins. */ }
    store?.clear(); checkAbort(signal); throw mediaError(error, 'ENCODE_FAILED');
  } finally {
    readController.abort(); signal.removeEventListener('abort', abortRead);
    // Do not call return concurrently with a pending next. Non-cooperative suppliers may delay this await.
    try { await pendingRead; } catch { /* Original error wins. */ }
    try { await iterator?.return?.(); } catch { /* Do not replace a media error. */ }
  }
}
