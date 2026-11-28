// Deterministic 44.1 kHz mono PCM. Each second has a different combination of tones
// and noise. The alternating complexity also exercises multiple MP3 bitrates.
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const rate = 44100, seconds = 4320;
export const dir = path.resolve('tests/tmp/pcm-seek');
export const inputs = Object.fromEntries(Object.entries({
  vbr:'vbr-q2.mp3', wav:'reference.wav', cbr:'cbr-128.mp3', aac:'aac-q2.m4a',
}).map(([k,v])=>[k,path.join(dir,v)]));

function wave(filename) {
  const size = seconds*rate*2, head = Buffer.alloc(44);
  head.write('RIFF');head.writeUInt32LE(size+36,4);head.write('WAVEfmt ',8);
  head.writeUInt32LE(16,16);head.writeUInt16LE(1,20);head.writeUInt16LE(1,22);
  head.writeUInt32LE(rate,24);head.writeUInt32LE(rate*2,28);head.writeUInt16LE(2,32);
  head.writeUInt16LE(16,34);head.write('data',36);head.writeUInt32LE(size,40);
  const fd=openSync(filename,'wx'), pcm=Buffer.alloc(rate*2);
  const sine=Float32Array.from({length:16384},(_,i)=>Math.sin(i*2*Math.PI/16384));
  let seed=70921, phase=0, other=0;
  try {
    writeSync(fd,head);
    for (let t=0;t<seconds;t++) {
      const step=(193+(t*73)%1319)*16384/rate, step2=(311+(t*197)%2309)*16384/rate;
      for (let i=0;i<rate;i++) {
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        const noise=(seed/2**32-.5)*(t%7<3 ? .28 : .003);
        const value=(.38*sine[phase&16383]+.19*sine[other&16383]+noise)*32767;
        pcm.writeInt16LE(Math.round(value),i*2);
        phase=(phase+step)%16384;other=(other+step2)%16384;
      }
      writeSync(fd,pcm);
    }
  } finally {closeSync(fd);}
}
export function prepare() {
  mkdirSync(dir,{recursive:true});
  for (const key of ['wav','vbr','cbr','aac']) {
    if (existsSync(inputs[key])) continue;
    const tmp=path.join(dir,randomUUID()+path.extname(inputs[key]));
    try {
      console.log('Generating',key);
      if (key==='wav') wave(tmp);
      else {
        const flags=key==='aac' ? ['-c:a','aac','-q:a','2'] :
          ['-c:a','libmp3lame',...(key==='vbr'?['-q:a','2']:['-b:a','128k']),'-write_xing','1'];
        execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-nostdin','-v','error','-i',inputs.wav,...flags,tmp]);
      }
      renameSync(tmp,inputs[key]);
    } finally {rmSync(tmp,{force:true});}
  }
}
if (import.meta.url===pathToFileURL(process.argv[1]).href) prepare();
