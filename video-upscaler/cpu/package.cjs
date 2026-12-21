const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),out=path.join(root,'output/video-upscaler/cpu');
const build=path.join(root,'build');
require('./cpu-2x.js');
const version=globalThis.CpuVideo2x.version,bundle='cpu-video-2x-'+version;
async function main(){
  const {archive}=await import('../../scripts/local-archive.mjs');
  fs.mkdirSync(build,{recursive:true});fs.mkdirSync(out,{recursive:true});
  const stage=fs.mkdtempSync(path.join(build,'cpu-package-'));
  const library=path.join(stage,'library'),demo=path.join(stage,'demo');
  const copy=(from,to)=>fs.copyFileSync(path.resolve(__dirname,from),to);
  function publish(dir,zipName){
    const zip=path.join(stage,zipName);
    archive('pack',dir,zip);
    fs.cpSync(dir,path.join(out,path.basename(dir)),{recursive:true});
    fs.renameSync(zip,path.join(out,zipName));
  }
  try{
    fs.mkdirSync(library);
    const script='cpu-video-2x.js';
    const source=['filter-table-trained.js','cpu-2x.js'].map(n=>fs.readFileSync(path.join(__dirname,n),'utf8'));
    fs.writeFileSync(path.join(library,script),'/* CPU Video 2x '+version+' | MIT | Copyright (c) 2026 cityedge */\n'+source.join('\n'));
    copy('cpu-video-2x.d.ts',path.join(library,'cpu-video-2x.d.ts'));
    copy('INTEGRATION.md',path.join(library,'README.md'));
    copy('../LICENSE.md',path.join(library,'LICENSE.md'));
    const liveFiles=['browser-sr.js','browser-sr.d.ts','LICENSE-LiveActionSR.txt','MODELS.md'];
    for(const name of liveFiles)copy('live-action/'+name,path.join(library,name));
    publish(library,bundle+'.zip');
    if(process.argv.includes('--library-only'))return;
    let vendor=process.env.CPU_DEMO_MEDIA_IO_DIR;
    if(!vendor){
      vendor=path.join(stage,'media-io');
      archive('unpack',path.join(root,'output/releases/browser-media-io-browser-0.8.1.zip'),vendor);
    }
    const mediaDir=path.join(demo,'vendor/browser-media-io');
    fs.mkdirSync(mediaDir,{recursive:true});
    for(const name of ['browser-media-io.js','LICENSE.md','SOURCES.md','THIRD_PARTY_NOTICES.md','licenses'])
      fs.cpSync(path.join(vendor,name),path.join(mediaDir,name),{recursive:true});
    fs.copyFileSync(path.join(library,script),path.join(demo,script));
    for(const name of liveFiles)fs.copyFileSync(path.join(library,name),path.join(demo,name));
    for(const name of ['index.html','anime/motion.js','still.js','../export-mp4.js','../LICENSE.md'])
      copy(name,path.join(demo,path.basename(name)));
    publish(demo,bundle+'-demo.zip');
  }finally{
    if(path.dirname(stage)===build&&path.basename(stage).startsWith('cpu-package-'))fs.rmSync(stage,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
