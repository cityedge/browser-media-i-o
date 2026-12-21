(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  function frameProcessor(mode,cut,adjust,{width,height}){
    const source=new OffscreenCanvas(width,height),out=new OffscreenCanvas(width*2,height*2);
    const input=source.getContext('2d',{alpha:false,willReadFrequently:true}),dest=out.getContext('2d',{alpha:false});
    const scaler=CpuVideo2x.create(width,height),boundary=Math.round(out.width*cut/100);
    return {width:out.width,height:out.height,render(frame){
      frame.draw(input,0,0,width,height);
      const base=scaler.scale(input.getImageData(0,0,width,height).data);
      const pixels=mode==='base'?base:adjust(base,out.width,out.height);
      if(mode==='split' && boundary){
        for(let y=0;y<out.height;y++){
          const start=y*out.width*4,end=start+boundary*4;
          pixels.set(base.subarray(start,end),start);
          if(boundary<out.width)pixels.set([69,236,219,255],end);
        }
      }
      dest.putImageData(new ImageData(pixels,out.width,out.height),0,0);
      return out;
    },close(){source.width=source.height=out.width=out.height=1;}};
  }
  function create({showFrame,message,getAdjustment=()=>AnimeLine2x.refine,createProcessor}){
    const player=$('player'),position=$('position');
    let session,task,url,segment,scrubbing=false;
    function start(){
      task?.abort();task=new AbortController();return task.signal;
    }
    function clearPlayer(){
      player.pause();player.removeAttribute('src');
      if(url){player.load();URL.revokeObjectURL(url);url=undefined;}
      segment=undefined;scrubbing=false;player.hidden=true;$('screen').hidden=false;$('mp4').hidden=true;$('mp4').removeAttribute('href');
    }
    function reset(){
      task?.abort();task=undefined;session=undefined;clearPlayer();$('motion').hidden=true;
    }
    function controls(busy){
      $('prepare').disabled=busy;$('cancel').disabled=!busy;
    }
    function label(n){
      if(!session)return;
      $('clock').textContent=(n/session.fps).toFixed(3)+' s · '+(n+1)+' / '+session.total;
    }
    function current(){
      return segment?segment.first+Math.min(segment.count-1,Math.floor(player.currentTime*session.fps+1e-6)):Number(position.value);
    }
    function report(error,signal){
      if(!signal.aborted)message('処理できませんでした。'+error.message,'Could not process video. '+error.message);
    }
    async function seek(n){
      if(!session)return;
      n=Math.min(session.total-1,Math.max(0,n));
      const signal=start(),{file,trackId,base,fps}=session;
      clearPlayer();controls(false);position.value=n;label(n);$('save').disabled=true;
      $('prepare').disabled=true;
      let input,frame;
      try{
        input=await BrowserMediaIO.openMedia(file,{signal});
        frame=await input.getVideoFrame(base+(n+.5)/fps,{trackId,signal});
        signal.throwIfAborted();if(!frame)throw Error('No frame at this position.');
        await showFrame(frame,frame.width,frame.height,signal);
        signal.throwIfAborted();
        $('save').disabled=false;$('prepare').disabled=false;
      }catch(e){report(e,signal);}
      finally{frame?.close();input?.close();}
    }
    async function open(file){
      reset();const signal=start();let input;
      $('save').disabled=true;
      message('動画を確認しています…','Inspecting video…');
      try{
        input=await BrowserMediaIO.openMedia(file,{signal});
        const {tracks}=await input.probe({signal}),videos=tracks.filter(t=>t.video);
        const track=videos[0],fps=track?.video.averageFrameRate,total=track?.packetCount;
        if(videos.length!==1||!total||!(fps>=1&&fps<=240)||track.video.cadence==='variable')
          throw Error('固定フレームレートの映像1トラックが必要です。 Expected one constant-frame-rate video track.');
        signal.throwIfAborted();
        session={file,fps,total,base:track.startTime,trackId:track.id};
        position.max=total-1;$('motion').hidden=false;controls(false);
        input.close();input=undefined;
        await seek(0);
      }catch(e){report(e,signal);}
      finally{input?.close();}
    }
    async function prepare(){
      if(!session)return;
      const {file,total,fps}=session,all=$('span').value==='all',first=all?0:current();
      const count=all?total:Math.min(total-first,Math.max(1,Math.round(Number($('span').value)*fps)));
      const mode=$('mode').value,cut=Number($('cut').value),signal=start();
      const adjust=createProcessor?null:getAdjustment();
      clearPlayer();controls(true);$('save').disabled=true;position.value=first;label(first);
      message('再生用MP4を準備中…','Preparing playback MP4…');
      try{
        const result=await VideoUpscaleExample.exportMp4(file,{signal,startFrame:first,maxFrames:count,
          frameProcessor:createProcessor??(options=>frameProcessor(mode,cut,adjust,options)),videoBitrateMode:'variable',videoBitrate:40000000,
          onProgress:(n,k)=>{if(!signal.aborted)message('2倍処理中 '+n+' / '+k,'Processing at 2× · '+n+' / '+k);}});
        signal.throwIfAborted();
        url=URL.createObjectURL(result.blob);segment={first,count};player.src=url;player.loop=!all;
        $('screen').hidden=true;player.hidden=false;$('mp4').href=url;$('mp4').hidden=false;
        const suffix=' · '+count+' frames · '+Number(fps.toFixed(2))+' fps';
        message('再生できます'+suffix,'Ready to play'+suffix);
        await player.play().catch(()=>{});
      }catch(e){report(e,signal);}
      finally{if(!signal.aborted)controls(false);}
    }
    position.oninput=()=>{scrubbing=true;player.pause();label(Number(position.value));};
    position.onchange=()=>seek(Number(position.value));
    $('back').onclick=()=>seek(current()-1);$('forward').onclick=()=>seek(current()+1);
    $('prepare').onclick=prepare;$('cancel').onclick=()=>seek(Number(position.value));
    player.ontimeupdate=()=>{if(segment&&!scrubbing){const n=current();position.value=n;label(n);}};
    return {open,reset,viewChanged(refresh=false){
      if(session&&(refresh||segment||$('cancel').disabled===false)){void seek(current());return true;}
      return false;
    }};
  }
  globalThis.AnimeMotionDemo={create};
})();
