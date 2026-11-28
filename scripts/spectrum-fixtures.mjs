// Generate compressible 72-minute audio with tone markers at the start, middle and end.
import { mkdirSync, existsSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
export function spectrumFixtures(dir, seconds) {
  mkdirSync(dir, { recursive: true });
  const file = ext => path.join(dir, 'levels-' + seconds + '.' + ext);
  const build = (ext,args) => {
    if (existsSync(file(ext))) return;
    const temp = path.join(dir,randomUUID()+'.'+ext);
    try {
      execFileSync(process.env.FFMPEG_PATH || 'ffmpeg',['-nostdin','-v','error',...args,temp]);
      if (!existsSync(file(ext))) {
        try { renameSync(temp,file(ext)); } catch (e) { if (!existsSync(file(ext))) throw e; }
      }
    } finally {rmSync(temp,{force:true});}
  };
  if (!existsSync(file('wav'))) {
    const markers = 'lt(t,0.5)+between(t,' + seconds/2 + ',' + (seconds/2+.5) + ')+gte(t,' + (seconds-.5) + ')';
    const tone = 'sin(2*PI*440*t)*(0.14+0.1*sin(2*PI*t/3)+0.65*(' + markers + '))';
    build('wav',['-f','lavfi','-i',"aevalsrc='" + tone + "':s=24000:d=" + seconds,'-c:a','pcm_s16le']);
  }
  for (const [ext, codec] of [['mp3','libmp3lame'],['m4a','aac']]) {
    build(ext,['-i',file('wav'),'-c:a',codec,'-b:a','64k']);
  }
  return ['wav','mp3','m4a'].map(file);
}
