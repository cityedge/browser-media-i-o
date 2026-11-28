// Test worker, bundled against the public entry. Retain short windows for comparison only.
import { openMedia } from '../dist/public.js';

const sr = 44100, duration = 4320, length = sr/2, endSample = sr*duration;
// Include edges, backward jumps and requests off both the sample and codec packet grids.
const indices = [endSample-sr+479, 0, 9713, 873*sr+2537, 2160*sr+733, 3753*sr+1949, endSample-length];
const startOf = n => n===0 ? 0 : (n-.25)/sr;
const now = () => performance.now();
const check = (condition,message) => {if(!condition) throw Error(message);};
let reply, receiveSeek;
function snapshot(label,gc=false) {
  return new Promise(resolve=>{reply=resolve;postMessage({type:'snapshot',label,gc});});
}
async function timedFirst(input,start,capture) {
  const begin=now(), reader=input.audioPcmBlocks({start});
  try {
    const {value,done}=await reader.next(), ms=now()-begin;
    check(!done,'unexpected EOF at '+start);
    const firstSample=Math.round(value.timestamp*sr);
    if(capture) {
      let block=value;
      while(block) {
        const at=Math.round(block.timestamp*sr);
        collect(capture,block,at);
        if(at+block.length>=capture.start+length)break;
        block=(await reader.next()).value;
      }
    }
    return {ms,timestamp:value.timestamp,firstSample};
  } finally {await reader.return();}
}
async function coldTrials(file,capture) {
  const result=[];
  for(let i=0;i<5;i++) {
    const begin=now(), input=await openMedia(file), openMs=now()-begin;
    try {
      const cold=await timedFirst(input,startOf(indices[0]),i===0?capture:null);
      const warm=await timedFirst(input,startOf(indices[0]));
      result.push({openMs,cold,warm});
    } finally {input.close();}
  }
  return result;
}

// Copy by the returned sample clock, so a shifted timestamp cannot silently move the reference too.
function collect(window,block,at) {
  const lo=Math.max(at,window.start), hi=Math.min(at+block.length,window.start+length);
  if(hi>lo) {
    window.pcm.set(block.channelData[0].subarray(lo-at,hi-at),lo-window.start);
    window.filled+=hi-lo;
  }
}
function makeWindow(start) {return {start,pcm:new Float32Array(length),filled:0};}
function compare(expected,actual) {
  let first=-1,last=-1,peak=0,sum=0,bad=0;
  for(let i=0;i<length;i++) {
    const d=Math.abs(actual.pcm[i]-expected.pcm[i]);peak=Math.max(peak,d);sum+=d*d;
    if(d>1e-4) {if(first<0) first=i;last=i;bad++;}
  }
  return {firstBad:first,lastBad:last,mismatched:bad,peak,rmse:Math.sqrt(sum/length)};
}
async function readSpan(input,start,end,onBlock,{profile=false,blockSize=4096}={}) {
  const reader=input.audioPcmBlocks({start,end,maxBlockSamples:blockSize});
  let previousEnd, firstSample, firstTimestamp, firstLatencyMs, count=0, blocks=0, maxBlock=0;
  let gapSamples=0,overlapSamples=0,maxBoundaryError=0,nextSnapshot=duration/4;
  let measuredSince=now(),elapsed=0,windowMs=0,windowSamples=0,minSpeed=null,maxWaitMs=0;
  try {
    while(true) {
      const before=now(), {value:b,done}=await reader.next(), after=now();
      maxWaitMs=Math.max(maxWaitMs,after-before);
      if(done) break;
      check(b.sampleRate===sr && b.numberOfChannels===1 && b.length>0,'unexpected PCM format');
      const at=Math.round(b.timestamp*sr);
      if(previousEnd===undefined) {firstTimestamp=b.timestamp;firstSample=at;firstLatencyMs=after-measuredSince;}
      else {
        const delta=at-previousEnd;
        if(delta>0) gapSamples+=delta;else overlapSamples-=delta;
        maxBoundaryError=Math.max(maxBoundaryError,Math.abs(b.timestamp*sr-previousEnd));
      }
      onBlock?.(b,at);
      previousEnd=at+b.length;count+=b.length;blocks++;maxBlock=Math.max(maxBlock,b.length);
      windowSamples+=b.length;
      if(windowSamples>=sr*10) {
        const speed=windowSamples/sr*1000/(now()-measuredSince+windowMs);
        minSpeed=minSpeed===null?speed:Math.min(minSpeed,speed);
        elapsed+=now()-measuredSince;measuredSince=now();windowMs=0;windowSamples=0;
      }
      if(profile && previousEnd/sr>=nextSnapshot) {
        const used=now()-measuredSince;elapsed+=used;windowMs+=used;
        await snapshot('linear-'+nextSnapshot);
        measuredSince=now();nextSnapshot+=duration/4;
      }
    }
    elapsed+=now()-measuredSince;
    return {firstSample,firstTimestamp,firstLatencyMs,lastExclusive:previousEnd,count,blocks,maxBlock,
      gapSamples,overlapSamples,maxBoundaryError,elapsedMs:elapsed,min10sSpeed:minSpeed,maxWaitMs};
  } finally {await reader.return();}
}

async function interrupt(file) {
  const input=await openMedia(file);
  try {
    const ctrl=new AbortController(), start=now();
    const reader=input.audioPcmBlocks({start:startOf(indices[0]),signal:ctrl.signal});
    let settled=false;
    const incoming=new Promise(resolve=>{receiveSeek=resolve;});
    postMessage({type:'arm-seek'});
    const pending=reader.next().then(r=>r.done?'eof':'delivered',e=>e.code||e.name).finally(()=>{settled=true;});
    const sent=await incoming;
    const interruptedAt=now(), pendingAtAbort=!settled;
    ctrl.abort();await reader.return();
    const releaseMs=now()-interruptedAt, oldResult=await pending;
    const freshStart=now(), resumed=await timedFirst(input,startOf(indices[2]));
    return {pendingAtAbort,oldResult,abortAtMs:interruptedAt-start,releaseMs,resumed,
      pageCommandDelayMs:performance.timeOrigin+interruptedAt-sent,
      switchToFirstMs:performance.timeOrigin+freshStart+resumed.ms-sent,expectedFirst:indices[2]};
  } finally {input.close();}
}
async function stress(input) {
  const checkpoints=[1,25,100,200], rounds=[], outcomes={};
  for(let i=0;i<200;i++) {
    const old=indices[i%indices.length], next=indices[(i+3)%indices.length];
    const controller=new AbortController(), reader=input.audioPcmBlocks({start:startOf(old),signal:controller.signal});
    if(i%2) await reader.next(); // alternate interrupting the first and a subsequent read
    const pending=reader.next().then(r=>r.done?'eof':'delivered',e=>e.code||e.name);
    const begin=now();controller.abort();await reader.return();
    const released=now(), outcome=await pending;
    outcomes[outcome]=(outcomes[outcome]||0)+1;
    const fresh=await timedFirst(input,startOf(next));
    rounds.push({expected:next,actual:fresh.firstSample,releaseMs:released-begin,switchMs:released-begin+fresh.ms});
    if(checkpoints.includes(i+1)) await snapshot('repeat-'+(i+1),true);
  }
  return {outcomes,rounds};
}
async function run(file) {
  const firstWindow=makeWindow(indices[0]), cold=await coldTrials(file,firstWindow);
  postMessage({type:'progress',phase:'first seeks',cold:cold.map(x=>x.cold.ms)});
  const interrupted=await interrupt(file);
  const references=indices.map(makeWindow), input=await openMedia(file);
  try {
    // A separate, newly opened input for the uninterrupted reference, after the fresh-open trials.
    const ordered=[...references].sort((a,b)=>a.start-b.start);
    let index=0;
    const linear=await readSpan(input,0,duration,(b,at)=>{
      while(index<ordered.length && ordered[index].start+length<=at) index++;
      for(let j=index;j<ordered.length && ordered[j].start<at+b.length;j++) collect(ordered[j],b,at);
    },{profile:true});
    check(references.every(w=>w.filled===length),'incomplete sequential reference window');
    const probes=[];
    for(const ref of references) {
      const actual=makeWindow(ref.start);
      const span=await readSpan(input,startOf(ref.start),(ref.start+length-.25)/sr,(b,at)=>collect(actual,b,at),{blockSize:337});
      const wave=compare(ref,actual);
      let preroll=null;
      if(ref.start>0 && (wave.mismatched || actual.filled!==length)) {
        const corrected=makeWindow(ref.start);
        await readSpan(input,Math.max(0,startOf(ref.start)-.25),(ref.start+length-.25)/sr,(b,at)=>collect(corrected,b,at));
        preroll={seconds:.25,covered:corrected.filled,...compare(ref,corrected)};
      }
      probes.push({requested:startOf(ref.start),expectedFirst:ref.start,span,covered:actual.filled,wave,preroll});
    }
    // Read to the 72-minute boundary from the middle, then check true end-of-stream separately.
    const middle=indices[4], following=references.filter(w=>w.start>=middle).map(w=>makeWindow(w.start));
    const continuous=await readSpan(input,startOf(middle),duration,(b,at)=>{
      for(const w of following) if(at<w.start+length && at+b.length>w.start) collect(w,b,at);
    });
    const tailWindows=following.map(w=>({at:w.start,covered:w.filled,...compare(references.find(r=>r.start===w.start),w)}));
    const tail=await readSpan(input,startOf(indices[0]),undefined);
    const beyond=input.audioPcmBlocks({start:duration+1});
    let beyondDone;
    try {beyondDone=(await beyond.next()).done;} finally {await beyond.return();}
    const repeated=await stress(input);
    const coldWave={covered:firstWindow.filled,...compare(references[0],firstWindow)};
    return {sr,duration,indices,cold,coldWave,interrupted,linear,probes,continuous,tailWindows,tail,beyondDone,repeated};
  } finally {input.close();}
}
self.onmessage=async ({data})=>{
  if(data.ack) {reply();return;}
  if(data.seekSent!==undefined) {receiveSeek(data.seekSent);return;}
  try {const report=await run(data.file);await snapshot('closed',true);postMessage({type:'done',report});}
  catch(e) {postMessage({type:'error',message:e.message,stack:e.stack});}
};
