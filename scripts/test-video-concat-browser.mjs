import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ffmpeg } from './generate-fixtures.mjs';

const dir = path.resolve('tests/tmp/video-concat'), bundle = path.resolve(process.env.VIDEO_CONCAT_BUNDLE_DIR || 'dist/browser');
const edge = process.argv.includes('--edge'), tls = process.argv.includes('--https'), real = process.argv.includes('--real');
await mkdir(dir,{recursive:true});
let server, url = pathToFileURL(path.join(bundle,'examples/video-concat/index.html')).href;
if (tls) {
  execFileSync('pwsh.exe',['-NoProfile','-Command',
    "$rsa=[System.Security.Cryptography.RSA]::Create(2048); $req=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=localhost',$rsa,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1); $cert=$req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddDays(-1),[DateTimeOffset]::UtcNow.AddDays(1)); [IO.File]::WriteAllText('tests/tmp/video-concat/cert.pem',$cert.ExportCertificatePem()); [IO.File]::WriteAllText('tests/tmp/video-concat/key.pem',$rsa.ExportPkcs8PrivateKeyPem()); $rsa.Dispose(); $cert.Dispose();"]);
  server=createServer({key:await readFile(path.join(dir,'key.pem')),cert:await readFile(path.join(dir,'cert.pem'))},async(req,res)=>{
    try {
      const file=path.resolve(bundle,'.'+new URL(req.url,'https://localhost').pathname);
      assert.ok(file.startsWith(bundle+path.sep)); res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');
      res.end(await readFile(file));
    } catch {res.writeHead(404);res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  url='https://127.0.0.1:'+server.address().port+'/examples/video-concat/index.html';
}
const browser=await chromium.launch({executablePath:edge?'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe':
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
try {
  const context=await browser.newContext({offline:!tls,ignoreHTTPSErrors:tls}),page=await context.newPage();
  const errors=[]; page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url);
  await page.locator('#lang').selectOption('en');
  assert.equal(await page.locator('h1').textContent(),'Join MP4 clips');
  await page.locator('#files').setInputFiles(['a','b'].map(n=>path.join(dir,n+'.mp4')));
  // Copy must work even when no codec constructor is available.
  await page.evaluate(()=>{for(const k of ['VideoDecoder','VideoEncoder','AudioDecoder','AudioEncoder']) globalThis[k]=undefined;});
  await page.locator('#plan').click();await page.locator('#blob:enabled').waitFor();
  await page.locator('#blob').click();await page.locator('#download:visible').waitFor();
  const workerSource=await readFile(path.join(bundle,'browser-media-io-public.js'),'utf8');
  const workerResult=await page.evaluate(async bundleText=>{
    const blob=await (await fetch(document.getElementById('download').href)).blob();
    const run=async function(event) {
      let s;
      try {
        for(const k of ['VideoDecoder','VideoEncoder','AudioDecoder','AudioEncoder']) globalThis[k]=undefined;
        s=await BrowserMediaIOPublic.openVideoConcat([0,1].map(i=>({file:event.data,sourceId:'same',placementId:'p'+i})));
        const p=await s.plan(),r=await s.exportMp4({plan:p});
        postMessage({packets:r.videoPackets,seconds:r.duration,audio:r.audioSamples});
      }catch(e){postMessage({error:e.message,reason:e.reason});}finally{await s?.close();}
    };
    const url=URL.createObjectURL(new Blob([bundleText,';onmessage='+run.toString()],{type:'application/javascript'}));
    const worker=new Worker(url);
    try{return await new Promise((res,rej)=>{worker.onmessage=e=>res(e.data);worker.onerror=e=>rej(Error(e.message));worker.postMessage(blob);});}
    finally{worker.terminate();URL.revokeObjectURL(url);}
  },workerSource);
  assert.deepEqual(workerResult,{packets:320,seconds:12.8,audio:614400});
  await page.reload();
  const inputNames = real ? ['real-1','real-2','real-3'] : ['silent'];
  await page.locator('#files').setInputFiles(inputNames.map(n=>path.join(dir,n+'.mp4')));
  await page.locator('#mode').selectOption('pcm');
  for(const name of (real?['short.wav']:['short.wav','equal.wav','long.mp3'])) {
    await page.locator('#music').setInputFiles(path.join(dir,name));
    await page.locator('#plan').click();await page.locator('#blob:enabled').waitFor();
    const plan=JSON.parse(await page.locator('#status').textContent());
    assert.equal(plan.audioSamples,Math.round(plan.duration*48000));
    await page.locator('#blob').click();await page.locator('#download:visible').waitFor({timeout:60000});
    const downloading=page.waitForEvent('download');await page.locator('#download').click();
    const out=path.join(dir,(edge?'edge':'chrome')+(tls?'-https':'-file')+'-'+name+'.mp4');
    await (await downloading).saveAs(out);
    const info=JSON.parse(execFileSync(process.env.FFPROBE_PATH || 'ffprobe',['-v','error','-show_streams','-of','json',out]));
    assert.equal(info.streams[1].codec_name,'aac');assert.equal(Number(info.streams[0].nb_frames),plan.videoPackets);
    assert.ok(Math.abs(Number(info.streams[1].duration)-plan.duration)<0.001);
    const pcm=ffmpeg(['-i',out,'-map','0:a','-ac','1','-f','f32le','pipe:1']);
    const rms=start=>{let sum=0;for(let i=0;i<1000;i++)sum+=pcm.readFloatLE((start+i)*4)**2;return Math.sqrt(sum/1000);};
    assert.ok(rms(24000)>0.02);if(name==='short.wav')assert.ok(rms(96000)<0.001);else assert.ok(rms(plan.audioSamples-4000)>0.02);
  }
  if(tls) {
    const direct=await page.evaluate(async()=>{
      const response=await fetch(document.getElementById('download').href),blob=await response.blob();
      const session=await BrowserMediaIO.openVideoConcat([{file:blob,placementId:'p',sourceId:'s'}]);
      const root=await navigator.storage.getDirectory(),h=await root.getFileHandle('concat.mp4',{create:true});
      try {
        const plan=await session.plan({audioMode:'none'}),stream=await h.createWritable();
        const out=await session.exportMp4({plan,target:{kind:'stream',stream}});
        return {size:(await h.getFile()).size,bytes:out.bytes,locked:stream.locked};
      }finally{await session.close();await root.removeEntry('concat.mp4');}
    });
    assert.equal(direct.bytes,direct.size);assert.equal(direct.locked,false);
  }
  assert.deepEqual(errors,[]);
  console.log((edge?'Edge ':'Chrome ')+browser.version(),tls?'HTTPS':'file://','sample, worker, codec-free copy, PCM and save passed',real?'(Colab)':'');
} finally { await browser.close(); if(server)await new Promise(resolve=>server.close(resolve)); }
