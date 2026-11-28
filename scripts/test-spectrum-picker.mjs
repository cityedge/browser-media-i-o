// Windows integration test. The automation helper operates only on this browser process's Save dialog.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:https';
import { chromium } from '@playwright/test';
import { spectrumFixtures } from './spectrum-fixtures.mjs';

const root = path.resolve('tests/tmp/spectrum');
await mkdir(root,{recursive:true});
const dir = await mkdtemp(path.join(root,'保存 テスト-'));
const [wav] = spectrumFixtures(root,4);
const html = path.resolve('dist/examples/stream-save/index.html');
const certificate = execFileSync('pwsh.exe',['-NoProfile','-Command',
  "$rsa=[System.Security.Cryptography.RSA]::Create(2048); $r=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=localhost',$rsa,'SHA256',[System.Security.Cryptography.RSASignaturePadding]::Pkcs1); $c=$r.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1),[DateTimeOffset]::Now.AddDays(1)); @{key=$rsa.ExportPkcs8PrivateKeyPem();cert=$c.ExportCertificatePem()} | ConvertTo-Json -Compress; $c.Dispose(); $rsa.Dispose()"]);
const body = await readFile(html);
const server = createServer(JSON.parse(certificate),(req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(body);}
  else {res.writeHead(404);res.end();}
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const report = [];
try {
  for (const channel of ['chrome','msedge']) {
    const browser = await chromium.launch({channel,headless:false});
    try {
      const cdp = await browser.newBrowserCDPSession();
      const {id:pid} = (await cdp.send('SystemInfo.getProcessInfo')).processInfo.find(p=>p.type==='browser');
      for (const protocol of ['file','https']) {
        const page = await browser.newPage({ignoreHTTPSErrors:true});
        try {
          await page.goto(protocol==='file' ? pathToFileURL(html).href : 'https://127.0.0.1:'+server.address().port+'/');
          await page.locator('#file').setInputFiles(wav);
          await page.locator('#lang').selectOption('en');
          assert.ok(await page.locator('#front').isEnabled(),'picker unavailable');
          async function pick(id,filename) {
            const args = ['-NoProfile','-STA','-ExecutionPolicy','Bypass','-File','scripts/spectrum-save-dialog.ps1','-BrowserProcess',String(pid)];
            args.push(...(filename ? ['-OutputName',filename] : ['-Cancel']));
            await Promise.all([promisify(execFile)('powershell.exe',args,{timeout:45000}),page.locator('#'+id).click()]);
          }
          await pick('front');
          console.log(channel,protocol,'native Cancel invoked');
          await page.waitForFunction(()=>document.getElementById('status').textContent.includes('selection cancelled'));
          const target = path.join(dir,channel+' '+protocol+' 映像.mp4');
          await pick('front',target);
          console.log(channel,protocol,'native Save invoked');
          await page.locator('#start:enabled').waitFor();
          await page.locator('#start').click();
          await page.waitForFunction(()=>/^complete/.test(document.getElementById('status').textContent));
          const frames = Number(execFileSync(process.env.FFPROBE_PATH||'ffprobe',['-v','error','-count_packets','-select_streams','v:0','-show_entries','stream=nb_read_packets','-of','csv=p=0',target]).toString().trim());
          assert.equal(frames,120);
          report.push({channel,browser:browser.version(),protocol,frames,cancel:true,filename:path.basename(target)});
          console.log('PASS',channel,protocol,frames);
        } catch(e) {
          report.push({channel,browser:browser.version(),protocol,error:e.message,status:await page.locator('#status').textContent().catch(()=>null)});
          console.error(channel,protocol,e.message,report.at(-1).status,e.stdout?.toString() ?? ''); process.exitCode=1;
        } finally {await page.close();}
      }
    } finally {await browser.close();}
  }
} finally {
  server.close();
  await writeFile(path.join(root,'picker.json'),JSON.stringify(report,null,2)+'\n');
}
