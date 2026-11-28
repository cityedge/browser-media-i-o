// Short deterministic faults for the two-output example; native I/O is covered by the picker test.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { spectrumFixtures } from './spectrum-fixtures.mjs';

const root = path.resolve('tests/tmp/spectrum'), [input] = spectrumFixtures(root,8);
const browser = await chromium.launch({channel:'chrome',executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(path.resolve('dist/examples/stream-save/index.html')).href);
  await page.locator('#file').setInputFiles(input);
  const checks = [];
  for (const mode of ['zero','stop','cancel','write','close','encoder','finalizing','retry']) {
    const report = await page.evaluate(async mode => {
      const targets = [0,1].map(i => {
        const t = {open:false,closed:false,aborted:false,bytes:new Uint8Array(),pending:0,maxPending:0};
        t.createWritable = async () => {
          if (t.open) throw Error('still locked');
          t.open=true;
          return {
            async write({position,data}) {
              t.maxPending=Math.max(t.maxPending,++t.pending);
              try {
                await new Promise(resolve=>setTimeout(resolve,3));
                if (mode==='write' && i===1) throw Error('injected write');
                if (position+data.length > t.bytes.length) {
                  const next=new Uint8Array(position+data.length);next.set(t.bytes);t.bytes=next;
                }
                t.bytes.set(data,position);
              } finally { t.pending--; }
            },
            async close() {
              if (mode==='close' && i===1) throw Error('injected close');
              t.closed=true;t.open=false;
            },
            async abort() {t.aborted=true;t.open=false;},
          };
        };
        return t;
      });
      const source = el('worker-source'), original = source.textContent;
      const NativeWorker = Worker;
      if (mode==='zero') globalThis.Worker=class extends NativeWorker {
        postMessage(message,...args) {super.postMessage(message,...args); if(message.type==='start') super.postMessage({type:'stop'});}
      };
      if (mode==='encoder') source.textContent =
        "const seen=new Set(), encode=VideoEncoder.prototype.encode; VideoEncoder.prototype.encode=function(...args){seen.add(this);if(seen.size===2) throw Error('injected encode');return encode.apply(this,args);};\n"+original;
      try {
        let sent=false;
        const result = await runExport({file:el('file').files[0],destinations:targets,width:192,height:96}, data=>{
          if(!sent && data.type==='progress' && ['stop','cancel'].includes(mode)) {worker.postMessage({type:mode});sent=true;}
          if(data.type==='finalizing' && mode==='finalizing') worker.postMessage({type:'cancel'});
        });
        return {result, counters:targets.map(({open,closed,aborted,maxPending})=>({open,closed,aborted,maxPending})),
          early:mode==='stop'?targets.map(t=>Array.from(t.bytes)):undefined};
      } finally {source.textContent=original;globalThis.Worker=NativeWorker;}
    },mode);
    const {result,counters,early}=report, states=result.outputs.map(o=>o.state);
    assert.ok(counters.every(t=>!t.open && t.maxPending<=1),mode);
    if (mode==='zero'||mode==='cancel') {
      assert.equal(result.reason,mode==='zero'?'stopped':'cancelled');
      assert.deepEqual(states,['discarded','discarded']);assert.ok(counters.every(t=>t.aborted));
      if(mode==='zero') assert.equal(result.outputs[0].frames,0);
    } else if (['stop','retry','finalizing'].includes(mode)) {
      assert.deepEqual(states,['saved','saved']);assert.ok(counters.every(t=>t.closed));
      const n=result.outputs[0].frames;assert.equal(result.outputs[1].frames,n);
      assert.equal(result.reason,mode==='stop'?'stopped':'complete');
      if(mode==='stop') {
        assert.ok(n>0 && n<240);
        for(const [i,bytes] of early.entries()) {
          const file=path.join(root,'stopped-'+i+'.mp4');await writeFile(file,Buffer.from(bytes));
          const count=execFileSync(process.env.FFPROBE_PATH||'ffprobe',['-v','error','-count_frames','-select_streams','v:0','-show_entries','stream=nb_read_frames','-of','csv=p=0',file]);
          assert.equal(Number(count.toString().trim()),n);
        }
      } else assert.equal(n,240);
    } else {
      assert.equal(result.reason,'failed',JSON.stringify(result));assert.ok(counters[1].aborted);
      if(mode==='encoder') {assert.deepEqual(states,['discarded','failed']);assert.equal(result.error.operation,'addVideoFrame');}
      else {assert.deepEqual(states,['saved','failed']);assert.equal(result.error.operation,mode);}
    }
    checks.push({mode,result,counters});console.log(mode,'PASS',result.reason,states);
  }
  await writeFile(path.join(root,'stop.json'),JSON.stringify(checks,null,2)+'\n');
} finally {await browser.close();}
