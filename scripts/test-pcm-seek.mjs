// npm run build, then node scripts/test-pcm-seek.mjs [chrome|msedge] [vbr|wav|cbr|aac ...]
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { prepare, dir, inputs, rate } from './pcm-seek-fixtures.mjs';

const args=process.argv.slice(2), checkOnly=args[0]==='--check';
if(checkOnly) args.shift();
const [channel='chrome',...selected]=args;
const formats=selected.length ? selected : ['vbr','wav','cbr','aac'];
assert.ok(['chrome','msedge'].includes(channel));
if(checkOnly) {
  for(const format of formats) {
    verify(JSON.parse(await readFile(path.join(dir,channel+'-'+format+'.json'),'utf8')),format);
    console.log(channel,format,'verified');
  }
  process.exit(0);
}
prepare();
const html=path.join(dir,'reader.html');
await writeFile(html,'<!doctype html><meta charset="utf-8"><input type="file">');
const bundle=await build({entryPoints:['scripts/pcm-seek-worker.js'],bundle:true,format:'iife',
  platform:'browser',target:'es2022',minify:true,write:false});
const source=bundle.outputFiles[0].text;
const browser=await chromium.launch({channel,headless:true,args:['--enable-precise-memory-info']});
const cdp=await browser.newBrowserCDPSession();
// Use the worker's own V8 isolate. Window heap measurements would miss PCM and packet indexes.
async function memory(label,gc) {
  const {targetInfos}=await cdp.send('Target.getTargets');
  const target=targetInfos.find(t=>t.type==='worker');
  assert.ok(target,'worker CDP target');
  const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:false});
  let id=0;
  function command(method) {
    const request=++id;
    return new Promise((resolve,reject)=>{
      function cleanup(){clearTimeout(timer);cdp.off('Target.receivedMessageFromTarget',receive);}
      function receive(e) {
        if(e.sessionId!==sessionId) return;
        const m=JSON.parse(e.message);
        if(m.id!==request)return;
        cleanup();if(m.error) reject(Error(m.error.message)); else resolve(m.result);
      }
      const timer=setTimeout(()=>{cleanup();reject(Error('CDP timeout: '+method));},15000);
      cdp.on('Target.receivedMessageFromTarget',receive);
      cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id:request,method})})
        .catch(e=>{cleanup();reject(e);});
    });
  }
  try {
    const heap=await command('Runtime.getHeapUsage');
    let retained=null, workingSet=null;
    if(gc) {await command('HeapProfiler.collectGarbage');retained=await command('Runtime.getHeapUsage');}
    if(process.platform==='win32'){
      const ids=(await cdp.send('SystemInfo.getProcessInfo')).processInfo.map(p=>p.id);
      workingSet=Number((await promisify(execFile)('powershell.exe',['-NoProfile','-Command',
        '(Get-Process -ErrorAction SilentlyContinue -Id '+ids.join(',')+' | Measure-Object WorkingSet64 -Sum).Sum'])).stdout.trim());
    }
    return {label,heap,retained,workingSet};
  } finally {await cdp.send('Target.detachFromTarget',{sessionId});}
}
function packetEvidence(file) {
  const output=execFileSync(process.env.FFPROBE_PATH||'ffprobe',['-v','error','-select_streams','a:0',
    '-show_entries','packet=size','-of','csv=p=0',file],{encoding:'utf8',maxBuffer:16*1024*1024});
  const sizes=output.split(/\r?\n/).map(x=>Number.parseInt(x,10)).filter(Number.isFinite);
  const counts={}; // MPEG-1 Layer III, 1152 samples/frame. Rounding removes padding-byte variation.
  for(const size of sizes){
    const kbps=Math.round(size*8*rate/1152/1000);counts[kbps]=(counts[kbps]||0)+1;
  }
  return counts;
}
// Save observations even on a regression. Timing is reported, never a machine-independent limit.
function verify(report,format) {
  const total=report.sr*report.duration, mid=report.indices[4], windowSamples=report.sr/2;
  for(const [span,start] of [[report.linear,0],[report.continuous,mid]]) {
    assert.equal(span.firstSample,start);
    assert.equal(span.lastExclusive,total);
    assert.equal(span.count,total-start);
    assert.equal(span.gapSamples,0);
    assert.equal(span.overlapSamples,0);
  }
  assert.equal(report.beyondDone,true);
  assert.equal(report.coldWave.covered,windowSamples);
  for(const {cold,warm} of report.cold) {
    assert.equal(cold.firstSample,report.indices[0]);
    assert.equal(warm.firstSample,report.indices[0]);
  }
  for(const p of report.probes) {
    assert.equal(p.span.firstSample,p.expectedFirst);
    assert.equal(p.span.count,windowSamples);
    assert.equal(p.covered,windowSamples);
    assert.equal(p.span.gapSamples+p.span.overlapSamples,0);
    if(format==='wav') assert.equal(p.wave.peak,0);
    if(p.preroll){assert.equal(p.preroll.covered,windowSamples);assert.equal(p.preroll.mismatched,0);}
  }
  for(const w of report.tailWindows) {
    assert.equal(w.covered,windowSamples);
    if(w.at!==mid) assert.equal(w.mismatched,0);
  }
  assert.equal(report.interrupted.resumed.firstSample,report.interrupted.expectedFirst);
  if(report.interrupted.pendingAtAbort) assert.equal(report.interrupted.oldResult,'ABORTED');
  assert.equal(report.repeated.outcomes.ABORTED,report.repeated.rounds.length);
  assert.equal(report.repeated.rounds.length,200);
  for(const round of report.repeated.rounds) assert.equal(round.actual,round.expected);
}
try {
  for(const format of formats){
    const file=inputs[format];assert.ok(file,'unknown format '+format);
    const context=await browser.newContext({offline:true});
    try {
      const page=await context.newPage(), snapshots=[];
      await page.goto(pathToFileURL(html).href);
      await page.locator('input').setInputFiles(file);
      await page.exposeFunction('snapshotWorker',async(label,gc)=>snapshots.push(await memory(label,gc)));
      page.on('console',m=>console.log(channel,format,m.text()));
      const report=await page.evaluate(source=>new Promise((resolve,reject)=>{
        const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'})), worker=new Worker(url);
        const end=(fn,value)=>{clearTimeout(timer);worker.terminate();URL.revokeObjectURL(url);fn(value);};
        const timer=setTimeout(()=>end(reject,Error('format timed out')),20*60_000);
        worker.onerror=e=>end(reject,Error(e.message));
        worker.onmessage=async({data})=>{
          if(data.type==='error') end(reject,Error(data.stack||data.message));
          else if(data.type==='done') end(resolve,data.report);
          else if(data.type==='arm-seek') {
            setTimeout(()=>worker.postMessage({seekSent:performance.timeOrigin+performance.now()}),5);
          } else if(data.type==='snapshot') {
            try {await window.snapshotWorker(data.label,data.gc);worker.postMessage({ack:true});}
            catch(e){end(reject,e);}
          } else console.log(JSON.stringify(data));
        };
        worker.postMessage({file:document.querySelector('input').files[0]});
      }),source);
      const bitrates=file.endsWith('.mp3')?packetEvidence(file):null;
      if(format==='vbr') assert.ok(Object.keys(bitrates).length>2,'expected variable bitrates');
      if(format==='cbr') assert.equal(Object.keys(bitrates).length,1);
      const evidence={channel,version:browser.version(),format,bytes:(await stat(file)).size,bitrates,
        os:os.version(),cpu:os.cpus()[0].model,memory:snapshots,...report};
      await writeFile(path.join(dir,channel+'-'+format+'.json'),JSON.stringify(evidence,null,2)+'\n');
      verify(report,format);
      console.log(channel,format,'recorded',report.linear.count,'samples;',report.repeated.outcomes);
    } finally {await context.close();}
  }
} finally {await browser.close();}
