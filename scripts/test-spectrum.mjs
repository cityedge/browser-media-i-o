// Run after npm run example:stream-save. Outputs, fixture media and measurements stay in tests/tmp.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { spectrumFixtures } from './spectrum-fixtures.mjs';

const [ext = 'wav', duration = '4320', resolution = '720x280', count = '1'] = process.argv.slice(2);
const seconds = Number(duration), [width,height] = resolution.split('x').map(Number);
const root = path.resolve('tests/tmp/spectrum');
const input = spectrumFixtures(root, seconds).find(f => f.endsWith('.' + ext));
assert.ok(input && [1,2].includes(+count) && seconds >= 4);
const tag = [ext,seconds,resolution,count].join('-');
const browser = await chromium.launch({ channel: 'chrome', executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args:['--enable-precise-memory-info'] });
const probe = (tool,args) => execFileSync(process.env[tool.toUpperCase()+'_PATH'] || tool,['-v','error',...args],{maxBuffer:16*1024*1024});
try {
  const page = await browser.newPage();
  const cdp = await browser.newBrowserCDPSession(), pageCdp = await page.context().newCDPSession(page);
  const gpu = (await cdp.send('SystemInfo.getInfo')).gpu.devices;
  await page.route('https://spectrum.test/',route => route.fulfill({path:'dist/examples/stream-save/index.html',contentType:'text/html; charset=utf-8'}));
  await page.goto('https://spectrum.test/');
  await page.locator('#file').setInputFiles(input);
  let frames = 0, sampling = false;
  const memory = [], started = Date.now();
  await page.exposeFunction('observeFrames', value => { frames = value; });
  const timer = setInterval(async () => {
    if (sampling) return;
    sampling = true;
    try {
      const targets = await cdp.send('Target.getTargets');
      const heap = await pageCdp.send('Runtime.getHeapUsage');
      let workingSet = null;
      if (process.platform === 'win32') {
        const ids = (await cdp.send('SystemInfo.getProcessInfo')).processInfo.map(p => p.id);
        workingSet = Number(execFileSync('powershell.exe',['-NoProfile','-Command','(Get-Process -ErrorAction SilentlyContinue -Id '+ids.join(',')+' | Measure-Object WorkingSet64 -Sum).Sum']).toString().trim());
      }
      const worker = targets.targetInfos.find(t => t.type === 'worker');
      let workerHeap = null;
      if (worker) {
        const {sessionId} = await cdp.send('Target.attachToTarget',{targetId:worker.targetId,flatten:false});
        try {
          workerHeap = await new Promise((resolve,reject) => {
            const timeout = setTimeout(() => {cleanup(); reject(Error('heap timeout'));},2000);
            const cleanup = () => {clearTimeout(timeout);cdp.off('Target.receivedMessageFromTarget',handler);};
            const handler = e => { const m = JSON.parse(e.message); if (e.sessionId === sessionId && m.id === 1) {cleanup();resolve(m.result ?? null);} };
            cdp.on('Target.receivedMessageFromTarget',handler);
            cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id:1,method:'Runtime.getHeapUsage'})}).catch(e => {cleanup();reject(e);});
          });
        } finally { await cdp.send('Target.detachFromTarget',{sessionId}).catch(()=>{}); }
      }
      memory.push({ elapsedMs:Date.now()-started, frames, workingSet, pageHeap:heap.usedSize, workerHeap:workerHeap?.usedSize, workerBacking:workerHeap?.backingStorageSize });
      console.log(tag,frames,Math.round((Date.now()-started)/1000)+'s');
    } catch(e) { console.error('memory sample:',e.message); } finally {sampling=false;}
  },15000);
  let exportResult;
  try {
    exportResult = await page.evaluate(async ({width,height,seconds,count}) => {
      const dir = await navigator.storage.getDirectory();
      const names = ['front.mp4','matte.mp4'].slice(0,+count);
      const destinations = await Promise.all(names.map(n => dir.getFileHandle(n,{create:true})));
      const r = await runExport({file:el('file').files[0],destinations,width,height,end:seconds}, data => { void observeFrames(data.frames); });
      return { ...r, names };
    },{width,height,seconds,count});
  } finally {clearInterval(timer);}
  const elapsedMs = Date.now()-started;
  assert.equal(exportResult.reason,'complete',JSON.stringify(exportResult));
  const checks = [];
  for (const [i,name] of exportResult.names.entries()) {
    const output = path.join(root,tag+'-'+name);
    const download = page.waitForEvent('download');
    await page.evaluate(async name => {
      const dir = await navigator.storage.getDirectory();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await (await dir.getFileHandle(name)).getFile());
      a.download = name; a.click();
    }, name);
    await (await download).saveAs(output);
    const meta = JSON.parse(probe('ffprobe',['-show_streams','-show_format','-count_packets','-of','json',output]));
    const [v] = meta.streams;
    assert.equal(meta.streams.length,1); assert.equal(v.codec_name,'h264');
    assert.equal(v.width,width); assert.equal(v.height,height);
    assert.equal(+v.nb_read_packets,seconds*30); assert.equal(+v.nb_frames,seconds*30);
    assert.equal(+v.duration,seconds); assert.equal(v.avg_frame_rate,'30/1');
    const timebase = v.time_base.split('/').map(Number);
    const pts = probe('ffprobe',['-select_streams','v','-show_entries','packet=pts','-of','csv=p=0',output])
      .toString().trim().split(/\s+/).map(Number).sort((a,b)=>a-b);
    assert.equal(pts.length,seconds*30);
    for(let n=0;n<pts.length;n++) assert.ok(Math.abs(pts[n]-n*timebase[1]/(30*timebase[0]))<=1,'PTS '+n);
    assert.equal(exportResult.outputs[i].bytes,(await stat(output)).size);
    const markers = [];
    for (const [t,on] of [[0.2,true],[0.8,false],[seconds/2-.2,false],[seconds/2+.2,true],[seconds-.8,false],[seconds-.2,true]]) {
      const [gray] = probe('ffmpeg',['-ss',String(t),'-i',output,'-frames:v','1','-vf','crop=2:2:2:ih/2,scale=1:1','-pix_fmt','gray','-f','rawvideo','pipe:1']);
      assert.ok(i ? (on ? gray<80 : gray>200) : (on ? gray>100 : gray<50),'marker '+name+' '+t+' gray='+gray);
      markers.push({t,gray});
    }
    const transitions = [];
    for (const onset of [seconds/2, seconds-.5]) {
      const first = Math.round(onset*30)-4;
      const samples = probe('ffmpeg',['-ss',String(first/30),'-i',output,'-frames:v','10','-vf','crop=2:2:2:ih/2,scale=1:1','-pix_fmt','gray','-f','rawvideo','pipe:1']);
      const hit = samples.findIndex(pixel=>i ? pixel<80 : pixel>100);
      assert.ok(hit>=0 && Math.abs(first+hit-onset*30)<=2,'marker onset '+onset+' frame '+(first+hit));
      transitions.push({onset,frame:first+hit});
    }
    checks.push({name,packets:+v.nb_read_packets,duration:+v.duration,bytes:+meta.format.size,markers,transitions});
  }
  const report = {tag,browser:browser.version(),os:os.version(),cpu:os.cpus()[0].model,gpu,elapsedMs,exportResult,checks,memory};
  await writeFile(path.join(root,tag+'.json'),JSON.stringify(report,null,2)+'\n');
  console.log(tag,'PASS',elapsedMs,checks.map(c=>c.bytes));
} finally {await browser.close();}
