import assert from 'node:assert/strict';
import path from 'node:path';
import { openAsBlob } from 'node:fs';
import { mkdir, writeFile, open } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { Input, BlobSource, MP4, EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource,
  BufferTarget, Output, Mp4OutputFormat } from 'mediabunny';
import { openVideoConcat, VideoConcatError } from '../dist/index.js';
import { ffmpeg } from './generate-fixtures.mjs';
import { boxes } from './generate-stream-fixtures.mjs';

const dir = path.resolve('tests/tmp/video-concat');
await mkdir(dir, { recursive: true });
const file = name => path.join(dir, name + '.mp4');
const vcodec = ['-c:v','libx264','-threads','2','-pix_fmt','yuv420p','-x264-params','keyint=25:min-keyint=25:scenecut=0:bframes=2'];
for (const [name, color, hz, channels] of [['a','red',440,1],['b','blue',880,1],['stereo','green',600,2]]) {
  ffmpeg(['-f','lavfi','-i','color=c='+color+':s=160x96:r=25:d=3.2','-f','lavfi','-i',
    'aevalsrc=if(between(t\\,0.4\\,2.8)\\,0.4*sin(2*PI*'+hz+'*t)\\,0):s=48000:d=3.2',...vcodec,'-c:a','aac','-ac',String(channels),file(name+'-encoded')]);
  // Author an identity presentation of exactly 150 complete AAC packets, including the initial encoded silence.
  const input = new Input({formats:[MP4],source:new BlobSource(await openAsBlob(file(name+'-encoded')))});
  try {
    const output = new Output({format:new Mp4OutputFormat({fastStart:false}),target:new BufferTarget()});
    const vt = (await input.getVideoTracks())[0], at = (await input.getAudioTracks())[0];
    const video = new EncodedVideoPacketSource('avc'), audio = new EncodedAudioPacketSource('aac');
    output.addVideoTrack(video,{decoderConfig:await vt.getDecoderConfig(),frameRate:await vt.getTimeResolution()});
    output.addAudioTrack(audio,{decoderConfig:await at.getDecoderConfig()});
    await output.start();
    for await (const packet of new EncodedPacketSink(vt).packets()) await video.add(packet);
    let i=0;
    for await (const packet of new EncodedPacketSink(at).packets()) {
      await audio.add(packet.clone({timestamp:i*1024/48000,duration:1024/48000})); if (++i===150) break;
    }
    assert.equal(i,150); await output.finalize();
    const bytes = Buffer.from(output.target.buffer);
    if (name === 'a') await writeFile(file('a-roll'), bytes);
    // Reproduce the 0.8.0 synthetic fixture with no declared sample groups. Keep the
    // unmodified 1.64 muxer output above as a separate strict-rejection case.
    const groups = boxes(bytes).filter(b => b.type === 'sgpd' || b.type === 'sbgp');
    assert.deepEqual(groups.map(b => b.type).sort(), ['sbgp', 'sgpd']);
    for (const { at } of groups) {
      assert.equal(bytes.toString('ascii', at + 12, at + 16), 'roll');
      bytes.write('free', at + 4, 'ascii');
    }
    await writeFile(file(name), bytes);
  } finally { input.dispose(); }
}
ffmpeg(['-i',file('a'),'-an','-c:v','copy',file('silent')]);
ffmpeg(['-i',file('a'),'-an','-vf','scale=128:80',...vcodec,file('small')]);
ffmpeg(['-i',file('a'),'-an',...vcodec,'-bf','0','-profile:v','baseline',file('baseline')]);
ffmpeg(['-i',file('a'),'-an','-c:v','copy','-video_track_timescale','24000',file('grid')]);
ffmpeg(['-i',file('a'),'-c:v','copy','-c:a','libmp3lame',file('mp3')]);
ffmpeg(['-f','lavfi','-i','color=s=160x96:r=30000/1001','-frames:v','1',...vcodec,file('fractional')]);
for (const [name, seconds] of [['short',1],['equal',3.2],['long',5]]) {
  ffmpeg(['-f','lavfi','-i','sine=frequency=900:sample_rate=48000:duration='+seconds,path.join(dir,name+'.wav')]);
}
ffmpeg(['-i',path.join(dir,'long.wav'),'-c:a','libmp3lame',path.join(dir,'long.mp3')]);
const blobs = new Map();
async function session(names) {
  for (const name of names) if (!blobs.has(name)) blobs.set(name, await openAsBlob(file(name)));
  return openVideoConcat(names.map((name,i)=>({file:blobs.get(name),sourceId:name,placementId:'p'+i})));
}
async function planned(names,options) {
  const s = await session(names);
  try { return await s.plan(options); } finally { await s.close(); }
}
const errorAt = (reason, index) => e => e instanceof VideoConcatError && e.reason === reason && e.clipIndex === index && e.placementId === 'p'+index;
await assert.rejects(openVideoConcat([]), e => e.code === 'INVALID_ARGUMENT');
assert.equal((await planned(['silent'])).audioCodec,null);
assert.equal((await planned(['silent','silent'])).audioCodec,null);
await assert.rejects(planned(['a','silent']),errorAt('AUDIO_PRESENCE',1));
await assert.rejects(planned(['a','stereo']),errorAt('AAC_CONFIG',1));
await assert.rejects(planned(['a','mp3']),errorAt('AUDIO_CODEC',1));
await assert.rejects(planned(['a','a-encoded']),errorAt('AAC_PRIMING',1));
await assert.rejects(planned(['a','a-roll']),errorAt('AAC_SAMPLE_GROUP',1));
assert.equal((await planned(['a-roll'], {audioMode:'none'})).audioCodec, null);
await assert.rejects(planned(['a','small'],{audioMode:'none'}),errorAt('VIDEO_DIMENSIONS',1));
assert.equal((await planned(['mp3','silent'],{audioMode:'pcm',audioSampleRate:48000})).audioSamples,307200);
assert.equal((await planned(['mp3','silent'],{audioMode:'none'})).audioCodec,null);
await assert.rejects(planned(['a','baseline'],{audioMode:'none'}),errorAt('AVC_CONFIG',1));
await assert.rejects(planned(['a-encoded','silent']),errorAt('AUDIO_PRESENCE',1));
const grids=await session(['silent','grid']);
try {
  const ctrl=new AbortController();
  await assert.rejects(grids.inspect({signal:ctrl.signal,onProgress(){ctrl.abort();}}),e=>e.code==='ABORTED');
  const plan=await grids.plan(), out=await grids.exportMp4({plan});
  await writeFile(file('grids'),new Uint8Array(await out.blob.arrayBuffer()));
  verify(['silent','grid'],'grids','v');
} finally {await grids.close();}
const fractional = await planned(Array(60).fill('fractional'),{audioMode:'pcm',audioSampleRate:44100});
assert.equal(fractional.audioSamples,Math.round(60*1001/30000*44100));
for (const [i,p] of fractional.placements.entries()) assert.equal(p.audioEndSample,Math.round((i+1)*1001/30000*44100));

function probe(name, track) {
  return JSON.parse(execFileSync(process.env.FFPROBE_PATH || 'ffprobe',['-v','error','-select_streams',track,'-show_packets',
    '-show_entries','packet=pts_time,dts_time,data_hash','-show_data_hash','sha256','-of','json',file(name)],{maxBuffer:32*1024*1024})).packets;
}
function frames(name) {
  return ffmpeg(['-i',file(name),'-an','-fps_mode','passthrough','-f','framemd5','pipe:1']).toString().split(/\r?\n/).filter(l=>l && !l.startsWith('#')).map(l=>l.split(',').at(-1).trim());
}
function verify(names,target,track) {
  const groups = names.map(n=>probe(n,track)), original = groups.flat(), actual = probe(target,track);
  let offset=0, index=0;
  for(const [i,group] of groups.entries()) {
    const start=Math.min(...group.map(p=>Number(p.pts_time)));
    for(const packet of group) assert.ok(Math.abs(Number(actual[index++].pts_time)-(offset+Number(packet.pts_time)-start))<0.000003);
    const seconds=execFileSync(process.env.FFPROBE_PATH || 'ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=duration','-of','csv=p=0',file(names[i])]);
    offset+=Number(seconds.toString().trim());
  }
  assert.deepEqual(actual.map(p=>p.data_hash),original.map(p=>p.data_hash));
  assert.ok(actual.every((p,i)=>!i || Number(p.dts_time)>Number(actual[i-1].dts_time)));
  if (track === 'v') assert.deepEqual(frames(target),names.flatMap(frames));
}
const sess = await session(['b','a','b']);
try {
  const plan = await sess.plan();
  assert.deepEqual(plan.placements.map(p=>p.outputStart),[0,3.2,6.4]);
  const out = await sess.exportMp4({plan}); await writeFile(file('ordered'), new Uint8Array(await out.blob.arrayBuffer()));
  verify(['b','a','b'],'ordered','v'); verify(['b','a','b'],'ordered','a');
  const pcm = n=>ffmpeg(['-i',file(n),'-map','0:a','-ac','1','-f','f32le','pipe:1']);
  const samples = pcm('ordered'), reference=Buffer.concat(['b','a','b'].map(pcm));
  assert.equal(samples.length,reference.length);
  // AAC noise substitution can differ with decoder history. Compare sample alignment and waveform error.
  for (const offset of [0,153600,307200]) {
    let energy = 0, shiftedLeft = 0, shiftedRight = 0;
    for (let j = 1; j < 153599; j++) {
      const i = (offset + j) * 4, value = samples.readFloatLE(i);
      energy += (value - reference.readFloatLE(i)) ** 2;
      shiftedLeft += (value - reference.readFloatLE(i - 4)) ** 2;
      shiftedRight += (value - reference.readFloatLE(i + 4)) ** 2;
    }
    assert.ok(Math.sqrt(energy / 153600) < 0.0001 && energy < Math.min(shiftedLeft, shiftedRight));
  }
  for (const mode of ['abort','write','close']) {
    const ctrl = new AbortController(); let complete=false;
    const stream = new WritableStream({write(){if(mode==='write') throw Error('disk full');},close(){if(mode==='close')throw Error('close failure');}});
    await assert.rejects(sess.exportMp4({plan,target:{kind:'stream',stream},signal:ctrl.signal,onProgress:p=>{
      if(mode==='abort' && p.clipIndex===1 && p.stage==='copying')ctrl.abort();
      if(p.stage==='complete')complete=true;
    }}),e=>e.code===(mode==='abort'?'ABORTED':'ENCODE_FAILED'));
    assert.equal(stream.locked,false); assert.equal(complete,false);
  }
  const fh=await open(file('direct'),'w'); let closed=false,complete=false;
  const stream=new WritableStream({async write({data,position}){await fh.write(data,0,data.length,position);},async close(){await fh.close();closed=true;}});
  const direct=await sess.exportMp4({plan,target:{kind:'stream',stream},onProgress:p=>{if(p.stage==='complete'){assert.ok(closed);complete=true;}}});
  assert.ok(complete);assert.equal(direct.blob,null);verify(['b','a','b'],'direct','v');
} finally { await sess.close(); }
const many=await openVideoConcat(await Promise.all(Array.from({length:40},async (_,i)=>({
  file:await openAsBlob(file(i%2?'a':'b')), sourceId:'asset'+i, placementId:'p'+i,
}))));
try {
  const p=await many.plan(); const out=await many.exportMp4({plan:p,target:{kind:'stream',stream:new WritableStream({write(){}})}});
  assert.equal(out.duration,128);assert.equal(out.audioSamples,6144000);assert.equal(out.videoPackets,3200);
} finally {await many.close();}
if (process.argv.includes('--real')) {
  const names=['real-1','real-2','real-3'], s=await session(names);
  try {
    await assert.rejects(s.plan(),errorAt('AAC_PRIMING',0));
    const p=await s.plan({audioMode:'none'}), out=await s.exportMp4({plan:p});
    await writeFile(file('real-none'),new Uint8Array(await out.blob.arrayBuffer()));
    verify(names,'real-none','v');
    console.log('Real clip payloads and decoded images match:',out.videoPackets,'frames,',out.duration,'seconds');
  } finally {await s.close();}
}
console.log('Concat packet, frame, audio alignment, validation, storage, retry and 40-placement tests passed.');
