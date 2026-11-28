import { openMedia, createMp4Writer } from '../../dist/public.js';

// Only one outstanding command per destination. The reply includes the real disk write/close result.
function destination(port) {
  const request = (type, command) => new Promise((resolve, reject) => {
    port.onmessage = ({ data }) => data.error ? reject(new DOMException(data.error.message, data.error.name)) : resolve();
    const bytes = command?.data.slice();
    port.postMessage({ type, position: command?.position, bytes }, bytes ? [bytes.buffer] : []);
  });
  return new WritableStream({
    write: command => request('write', command),
    close: () => request('close'),
    abort: () => request('abort'),
  });
}

// A short strip of level bars. Both outputs draw exactly the same geometry.
function draw(ctx, peak, matte) {
  const { width, height } = ctx.canvas;
  ctx.fillStyle = matte ? 'white' : 'black';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = matte ? 'black' : '#62e8c1';
  for (let n = 0; n < 16; n++) {
    const h = Math.round(peak * height * (1 - n / 24));
    ctx.fillRect(n * width / 16, height - h, Math.floor(width / 20), h);
  }
}

let stop = false, finalizing = false;
const controller = new AbortController();
async function generate({ file, ports, width, height, end }) {
  const outputs = ports.map(port => ({ stream: destination(port), writer: null, state: 'pending' }));
  const status = () => outputs.map(o => ({
    state: o.state, frames: o.writer?.videoFrames ?? 0, bytes: o.writer?.bytes ?? 0,
  }));
  let input, reader, currentOutput, operation = 'open', frames = 0, error, maxPcmBytes = 0;
  try {
    input = await openMedia(file, { signal: controller.signal });
    reader = input.audioPcmBlocks({ maxBlockSamples: 4096, end });
    const ctx = new OffscreenCanvas(width, height).getContext('2d', { alpha: false });
    for (const o of outputs) {
      operation = 'initialize';
      currentOutput = o;
      o.writer = await createMp4Writer({ width, height, fps: 30, signal: controller.signal,
        target: { kind: 'stream', stream: o.stream } });
    }
    let peak = 0, lastUpdate = -Infinity;
    async function emitFrame() {
      operation = 'addVideoFrame';
      for (const [i, o] of outputs.entries()) {
        currentOutput = o;
        draw(ctx, peak, i === 1);
        await o.writer.addVideoFrame(ctx.canvas);
      }
      frames++;
      peak = 0;
      if (performance.now() - lastUpdate >= 200) {
        lastUpdate = performance.now();
        postMessage({ type: 'progress', frames, outputs: status() });
      }
    }
    let lastSampleFrame = -1;
    while (!stop) {
      operation = 'readPcm';
      currentOutput = undefined;
      const item = await reader.next();
      if (item.done || stop) break;
      const block = item.value;
      maxPcmBytes = Math.max(maxPcmBytes, block.length * block.numberOfChannels * 4);
      // Recover the sample grid once per block; timestamps arrive rounded to microseconds.
      const base = Math.round(block.timestamp * block.sampleRate);
      for (let i = 0; i < block.length && !stop;) {
        const frame = Math.floor((base + i) * 30 / block.sampleRate);
        if (frame < frames) { i++; continue; }
        while (frames < frame && !stop) await emitFrame();
        if (stop) break;
        const next = Math.min(block.length, Math.ceil((frame + 1) * block.sampleRate / 30) - base);
        for (const channel of block.channelData) {
          for (let j = i; j < next; j++) peak = Math.max(peak, Math.min(1, Math.abs(channel[j])));
        }
        lastSampleFrame = frame;
        i = next;
      }
    }
    if (!stop && lastSampleFrame === frames) await emitFrame();
    if (frames) {
      finalizing = true;
      postMessage({ type: 'finalizing', frames, outputs: status() });
      for (const o of outputs) {
        operation = 'finish';
        currentOutput = o;
        await o.writer.finish();
        o.state = 'saved';
      }
    } else if (!stop) throw Error('No audio samples were available.');
  } catch (cause) {
    if (currentOutput && !controller.signal.aborted) currentOutput.state = 'failed';
    error = { operation: cause.operation ?? operation, code: cause.code, message: cause.message,
      source: cause.cause?.message, frames: cause.videoFrames, bytes: cause.bytes };
  } finally {
    await Promise.allSettled(outputs.filter(o => o.state !== 'saved').map(async o => {
      if (o.state !== 'failed') o.state = o.writer?.state === 'failed' ? 'failed' : 'discarded';
      if (o.writer) await o.writer.cancel();
      else if (!o.stream.locked) await o.stream.abort();
    }));
    try { await reader?.return(); }
    catch (cause) { error ??= { operation:'closeReader', code:cause.code, message:cause.message }; }
    finally { input?.close(); }
    for (const port of ports) port.close();
  }
  return { type: 'done', reason: controller.signal.aborted ? 'cancelled' : error ? 'failed' : stop ? 'stopped' : 'complete',
    outputs: status(), error, maxPcmBytes };
}
self.onmessage = async ({ data }) => {
  if (data.type === 'stop' && !finalizing) stop = true;
  else if (data.type === 'cancel' && !finalizing) controller.abort();
  else if (data.type === 'start') {
    try { postMessage(await generate(data)); }
    catch (cause) { postMessage({ type: 'fatal', message: cause.message }); }
  }
};
