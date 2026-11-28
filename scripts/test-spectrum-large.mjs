// A real 4 GiB crossing by H.264 packet payload, written with normal positioned writes.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { chromium } from '@playwright/test';

const root = path.resolve('tests/tmp/spectrum');
await mkdir(root,{recursive:true});
const filename = path.join(root,'large.mp4');
const output = await open(filename,'w+');
const library = await readFile('dist/browser/browser-media-io.js');
async function encode() {
  importScripts('/library.js');
  const width = 960, height = 540;
  const ctx = new OffscreenCanvas(width,height).getContext('2d',{alpha:false});
  const pixels = ctx.createImageData(width,height), words = new Uint32Array(pixels.data.buffer);
  let state = 42, writes = 0;
  const stream = new WritableStream({async write({data,position}) {
    const res = await fetch('/disk?position='+position,{method:'POST',body:data});
    if (!res.ok) throw Error('disk write '+res.status);
    writes++;
  }});
  const config = { width,height,fps:30,videoBitrateMode:'variable',videoBitrate:96_000_000,videoHardwareAcceleration:'prefer-software' };
  const writer = await BrowserMediaIO.createMp4Writer({...config,target:{kind:'stream',stream}});
  try {
    let last = 0;
    while (writer.bytes < 2**32 + 24*1024*1024) {
      if (writer.videoFrames > 100000) throw Error('output too small');
      for (let j=0;j<words.length;j++) {
        state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
        words[j] = state | 0xff000000;
      }
      ctx.putImageData(pixels,0,0);
      await writer.addVideoFrame(ctx.canvas);
      if (writer.bytes - last > 256*1024*1024) {last=writer.bytes;postMessage({bytes:last});}
    }
    const result = await writer.finish();
    postMessage({result,config,writes,locked:stream.locked});
  } finally { await writer.cancel(); }
}
const workerSource = '('+encode.toString()+')().catch(e=>postMessage({error:[e.operation,e.videoFrames,e.message,e.cause?.message].join(" ")}));';
const server = createServer(async (req,res) => {
  try {
    const url = new URL(req.url,'http://localhost');
    if (req.method === 'GET' && url.pathname === '/') res.end('<!doctype html><title>Large MP4 test</title>');
    else if (req.method === 'GET' && ['/worker.js','/library.js'].includes(url.pathname)) {
      res.setHeader('Content-Type','text/javascript'); res.end(url.pathname === '/worker.js' ? workerSource : library);
    } else if (req.method === 'POST' && url.pathname === '/disk') {
      let position = Number(url.searchParams.get('position'));
      assert.ok(Number.isSafeInteger(position) && position >= 0);
      for await (const buffer of req) {
        for (let at = 0; at < buffer.length;) {
          const {bytesWritten} = await output.write(buffer,at,buffer.length-at,position);
          assert.ok(bytesWritten>0); position+=bytesWritten; at+=bytesWritten;
        }
      }
      res.end();
    } else {res.statusCode=404;res.end();}
  } catch(e) {res.statusCode=500;res.end(e.message);}
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch({channel:'chrome',executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
  const page = await browser.newPage();
  page.on('console',m=>console.log(m.text()));
  await page.goto('http://127.0.0.1:'+server.address().port);
  const start = Date.now();
  const report = await page.evaluate(() => new Promise((resolve,reject) => {
    const worker = new Worker('/worker.js');
    worker.onmessage = ({data}) => {
      if (data.error) reject(Error(data.error));
      else if (data.result) resolve(data);
      else console.log('large bytes',data.bytes);
    };
    worker.onerror = e => reject(Error(e.message));
  }));
  const elapsedMs = Date.now()-start;
  assert.equal(report.result.bytes,(await output.stat()).size);
  assert.ok(report.result.bytes > 2**32 && !report.locked);
  const boxes = [], buffer = Buffer.alloc(16);
  let moov;
  for (let pos=0; pos<report.result.bytes;) {
    await output.read(buffer,0,16,pos);
    const type = buffer.toString('ascii',4,8), size32 = buffer.readUInt32BE(0);
    const size = size32 === 1 ? Number(buffer.readBigUInt64BE(8)) : size32;
    assert.ok(size>=8 && pos+size<=report.result.bytes);
    boxes.push({type,pos,size});
    if (type === 'moov') {moov=Buffer.alloc(size);await output.read(moov,0,size,pos);}
    pos+=size;
  }
  const at = moov.indexOf('co64');
  assert.ok(at>=4 && moov.readUInt32BE(at+8)>0);
  const count = moov.readUInt32BE(at+8), lastOffset = Number(moov.readBigUInt64BE(at+12+8*(count-1)));
  assert.ok(lastOffset>2**32);
  const seconds = (report.result.videoFrames-3)/30;
  const packets = JSON.parse(execFileSync(process.env.FFPROBE_PATH||'ffprobe',['-v','error','-select_streams','v:0','-read_intervals',seconds+'%','-show_entries','packet=pos','-of','json',filename]));
  const lastPacket = Number(packets.packets.at(-1).pos);
  assert.ok(lastPacket>2**32);
  const frame = execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-ss',String(seconds),'-i',filename,'-frames:v','3','-vf','scale=32:18','-pix_fmt','gray','-f','rawvideo','pipe:1']);
  assert.equal(frame.length,3*32*18); assert.ok(new Set(frame).size>3);
  const evidence = {...report,browser:browser.version(),elapsedMs,boxes,lastOffset,lastPacket,decodedAt:seconds};
  await writeFile(path.join(root,'large.json'),JSON.stringify(evidence,null,2)+'\n');
  console.log('large PASS',report.result.bytes,lastPacket);
} finally {await browser?.close();await output.close();server.close();}
