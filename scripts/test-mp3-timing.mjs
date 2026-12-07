import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { root } from './distribution.mjs';
import { ffmpeg } from './generate-fixtures.mjs';

const dir = path.join(root, 'tests/tmp/mp3-timing');
await mkdir(dir, { recursive: true });
const inputs = [];
for (const [name, rate, channels, encoding, tag] of [
  ['cbr', 44100, 1, ['-b:a', '128k'], true],
  ['vbr', 48000, 2, ['-q:a', '2'], true],
  ['untagged', 48000, 2, ['-q:a', '2'], false],
]) {
  const file = path.join(dir, name + '.mp3');
  // Real leading silence and a changing signal expose accidental silence trimming or a shift.
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=733:sample_rate=' + rate + ':duration=3.1',
    '-af', 'adelay=150,afade=t=in:st=0.15:d=0.4', '-ac', String(channels),
    '-c:a', 'libmp3lame', ...encoding, '-write_xing', tag ? '1' : '0', file]);
  inputs.push({ name, file, tag });
}
// Optional additional Lavc/LAME-tagged material. Its name and data stay local.
if (process.argv[2]) inputs.push({ name: 'additional', file: path.resolve(process.argv[2]), tag: true });

const browser = await chromium.launch({ channel: 'chrome', executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
try {
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage();
  const bundle = process.env.MP3_TIMING_BUNDLE_DIR || path.join(root, 'dist/browser');
  await page.goto(pathToFileURL(path.resolve(bundle, 'examples/local/index.html')).href);
  await page.evaluate(() => {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.id = 'timing-file';
    document.body.append(picker);
  });
  for (const { name, file, tag } of inputs) {
    const { packets } = JSON.parse(execFileSync(process.env.FFPROBE_PATH || 'ffprobe',
      ['-v', 'error', '-select_streams', 'a:0', '-show_packets', '-show_entries',
        'packet_side_data=skip_samples,discard_padding', '-of', 'json', file],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
    const lead = packets[0].side_data_list?.[0]?.skip_samples || 0;
    const tail = packets.at(-1).side_data_list?.[0]?.discard_padding || 0;
    assert.equal(lead > 0, tag, name + ' fixture tag');
    await page.locator('#timing-file').setInputFiles(file);
    const result = await page.evaluate(async () => {
      const source = document.querySelector('#timing-file').files[0];
      const input = await BrowserMediaIO.openMedia(source);
      try {
        const { tracks } = await input.probe();
        const track = tracks.find(t => t.kind === 'audio');
        const rate = track.audio.sampleRate;
        const native = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await source.arrayBuffer());
        const reference = Array.from({ length: native.numberOfChannels }, (_, ch) => native.getChannelData(ch));
        async function compare(start, end, media = input) {
          let position = Math.round(start * rate), differentFrames = 0, gaps = 0;
          let maxError = 0, lastDifference = null;
          for await (const block of media.audioPcmBlocks({ start, end })) {
            if (Math.round(block.timestamp * rate) !== position) gaps++;
            if (block.sampleRate !== rate || block.channelData.length !== reference.length) throw Error('PCM format changed');
            for (let i = 0; i < block.length && position + i < native.length; i++) {
              let difference = 0;
              for (let ch = 0; ch < reference.length; ch++) {
                difference = Math.max(difference, Math.abs(block.channelData[ch][i] - reference[ch][position + i]));
              }
              if (difference > 0) {
                differentFrames++;
                lastDifference = position + i;
                maxError = Math.max(maxError, difference);
              }
            }
            position += block.length;
          }
          return { endSample: position, gaps, differentFrames, maxError, lastDifference };
        }
        const full = await compare(0);
        const seeks = [];
        for (const start of [0.5, 2, 10, 90, 180, 223]) {
          if (start + 0.5 <= native.duration) seeks.push({ start, ...await compare(start, start + 0.5) });
        }
        const endStart = Math.max(0, Math.floor(native.duration) - 1);
        const boundedEnd = await compare(endStart, native.length / rate);
        const newlyOpened = await BrowserMediaIO.openMedia(source);
        const coldStart = native.duration >= 90.5 ? 90 : Math.max(0, Math.floor(native.duration) - 1);
        const coldEnd = Math.min(native.duration, coldStart + 0.5);
        let coldSeek;
        try {
          coldSeek = await compare(coldStart, coldEnd, newlyOpened);
        } finally { newlyOpened.close(); }
        return { rate, packetStart: track.startTime, packetEnd: track.duration.seconds,
          nativeSamples: native.length, full, seeks, boundedEnd, coldSeek, coldEnd };
      } finally { input.close(); }
    });
    console.log(JSON.stringify({ name, browser: browser.version(), lead, tail, ...result }));
    assert.equal(Math.round(-result.packetStart * result.rate) || 0, lead, name + ' first packet');
    assert.equal(result.full.gaps, 0, name + ' continuous timestamps');
    assert.equal(result.full.endSample, Math.round(result.packetEnd * result.rate), name + ' packet end');
    assert.equal(result.full.differentFrames, 0, name + ' native PCM alignment');
    assert.equal(result.coldSeek.endSample, Math.round(result.coldEnd * result.rate), name + ' cold seek end');
    for (const seek of result.seeks) {
      assert.equal(seek.gaps, 0, name + ' seek timestamps');
      assert.equal(seek.endSample, Math.round((seek.start + 0.5) * result.rate), name + ' seek end');
      if (tag) assert.equal(seek.differentFrames, 0, name + ' native PCM at ' + seek.start + ' s');
    }
    if (tag) {
      assert.equal(result.full.endSample - result.nativeSamples, tail, name + ' trailing padding');
      assert.equal(result.boundedEnd.endSample, result.nativeSamples, name + ' explicit end');
      assert.equal(result.boundedEnd.differentFrames, 0, name + ' final interval PCM');
      assert.equal(result.coldSeek.gaps, 0, name + ' cold seek timestamps');
      assert.equal(result.coldSeek.differentFrames, 0, name + ' cold seek PCM');
    }
  }
} finally { await browser.close(); }
