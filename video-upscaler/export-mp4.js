/* Example adapter for Browser Media I/O 0.8.1. The upscaler itself has no media I/O dependency. */
(() => {
  'use strict';
  async function createScaler(options) {
    if(options.filter!=='realesr')return BrowserVideoUpscaler.create(options);
    if(!globalThis.BrowserVideoUpscalerAI)throw Error('Real-ESRGAN extension not loaded.');
    return BrowserVideoUpscalerAI.create(options);
  }
  async function exportMp4(file, {output='2x', filter='realesr', strength=1, sharpness=0, signal, stream, onProgress,
    videoBitrateMode='quantizer', videoQuantizer, videoBitrate, startFrame=0, maxFrames, frameProcessor}={}) {
    const api=globalThis.BrowserMediaIO;
    let input, sound, pcmReader, scaler, writer, finished=false;
    try {
      input=await api.openMedia(file,{signal});
      const {tracks}=await input.probe({signal});
      const videos=tracks.filter(t=>t.video), audios=tracks.filter(t=>t.audio);
      if (videos.length!==1 || audios.length>1) throw Error('Expected one video and up to one audio track.');
      const video=videos[0], audio=audios[0], meta=video.video;
      const fps=meta.averageFrameRate, total=video.packetCount;
      if (!total || !Number.isFinite(fps) || fps<1 || fps>240 || video.startTime<0 || meta.cadence==='variable')
        throw Error('The example requires constant frame rate video with a nonnegative start time.');
      if (!Number.isSafeInteger(startFrame)||startFrame<0||startFrame>=total||
          (maxFrames!==undefined&&(!Number.isSafeInteger(maxFrames)||maxFrames<=0)))throw RangeError('Invalid preview range.');
      const count=Math.min(total-startFrame,maxFrames??total),base=video.startTime+startFrame/fps;
      if(frameProcessor)scaler=await frameProcessor({width:meta.width,height:meta.height,output,signal});
      const size=scaler??BrowserVideoUpscaler.layout(meta.width,meta.height,output);
      const options={width:size.width,height:size.height,fps,expectedFrames:count,signal,videoBitrateMode,
        videoQuantizer:videoQuantizer ?? (videoBitrateMode==='quantizer'?12:undefined),
        videoBitrate:videoBitrate ?? (videoBitrateMode==='quantizer'?undefined:60000000)};
      if (stream) options.target={kind:'stream',stream};
      let startSample=0, cursor=0, block;
      if (audio) {
        const {sampleRate,channels}=audio.audio;
        options.audio={sampleRate,channels,bitrate:192000};
        await api.enableAacFallback({width:size.width,height:size.height,sampleRate,channels});
        sound=await api.openMedia(file,{signal});
        startSample=Math.round(base*sampleRate);
        pcmReader=sound.audioPcmBlocks({trackId:audio.id,start:base,end:base+count/fps,maxBlockSamples:4096,signal});
      }
      writer=await api.createMp4Writer(options);
      scaler??=await createScaler({width:meta.width,height:meta.height,output,filter,strength,sharpness,signal});
      let ended=false;
      // Place decoded PCM on the video timeline. Fill only actual gaps, including a shorter audio tail.
      async function audioUntil(end) {
        const {sampleRate,channels}=audio.audio;
        while (cursor<end) {
          if (!block && !ended) {
            const read=await pcmReader.next();
            ended=!!read.done; block=read.value;
          }
          const at=block?Math.round(block.timestamp*sampleRate)-startSample:end;
          if (block && at+block.length<=cursor) {block=undefined; continue;}
          const use=block && at<=cursor;
          const length=Math.min(4096,end-cursor,use?at+block.length-cursor:at-cursor);
          const channelData=use?block.channelData.map(c=>c.subarray(cursor-at,cursor-at+length)):
            Array.from({length:channels},()=>new Float32Array(length));
          await writer.addPcm({sampleRate,numberOfChannels:channels,length,channelData});
          cursor+=length;
        }
      }
      let n=0;
      // Query inside the first and last presentation intervals to avoid rounding onto a neighbour.
      const range=startFrame||count!==total?{start:base+.25/fps,end:base+(count-.25)/fps}:{};
      for await (const frame of input.videoFrames({trackId:video.id,signal,...range})) {
        try {
          if (Math.abs((frame.timestamp-base)*fps-n)>0.05) throw Error('Discontinuous video timestamps.');
          await writer.addVideoFrame(await scaler.render(frame,{signal}));
        } finally {frame.close();}
        n++;
        if (audio) await audioUntil(Math.round(n*audio.audio.sampleRate/fps));
        onProgress?.(n,count);
      }
      if (n!==count) throw Error('Decoded frame count differs from the input timeline.');
      const result=await writer.finish();
      finished=true;
      return result;
    } finally {
      try {
        if (!finished) await writer?.cancel().catch(()=>{});
        if (!finished && stream && !stream.locked) await stream.abort().catch(()=>{});
      } finally {
        try {await pcmReader?.return();} finally {sound?.close();input?.close();scaler?.close();}
      }
    }
  }
  globalThis.VideoUpscaleExample=Object.freeze({exportMp4,createScaler});
})();
