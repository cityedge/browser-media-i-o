(() => {
  const $=id=>document.getElementById(id);
  const elements=Array.from(document.querySelectorAll('[data-en]'),e=>[e,e.textContent]);
  let english=false,version=0,state,notice=['',''];
  function message(ja,en){notice=[ja,en];$('note').textContent=notice[+english];}
  $('lang').onclick=()=>{
    english=!english;document.documentElement.lang=english?'en':'ja';$('lang').textContent=english?'日本語':'English';
    for(const [el,ja] of elements)el.textContent=english?el.dataset.en:ja;
    $('note').textContent=notice[+english];
  };
  function surface(w,h){const c=document.createElement('canvas');c.width=w;c.height=h;return c;}
  function getAdjustment(){
    if(!$('sharpness'))return AnimeLine2x.refine;
    const strength=Number($('sharpness').value);
    return (pixels,w,h)=>CpuVideo2x.sharpen(pixels,w,h,strength);
  }
  function updateAdjustment(){
    if(!state)return;
    const {pixels,base,anime}=state,w=base.width,h=base.height;
    const adjusted=getAdjustment()(pixels,w,h);
    anime.getContext('2d').putImageData(new ImageData(adjusted,w,h),0,0);
  }
  function render(){
    if(!state)return;
    const {base,anime}=state,c=$('screen'),ctx=c.getContext('2d'),mode=$('mode').value;
    const split=mode==='split';
    $('wipe').hidden=!split;$('wipe').style.display=split?'inline-flex':'none';
    c.style.width=$('zoom').value==='fit'?'100%':(Number($('zoom').value)*c.width)+'px';
    $('player').style.width=c.style.width;
    c.style.imageRendering=$('zoom').value==='2'?'pixelated':'auto';
    ctx.drawImage(mode==='base'?base:anime,0,0);
    if(split){
      const x=Math.round(c.width*Number($('cut').value)/100);
      if(x)ctx.drawImage(base,0,0,x,c.height,0,0,x,c.height);
      if(x>0&&x<c.width){ctx.fillStyle='#45ecdb';ctx.fillRect(x,0,1,c.height);}
    }
  }
  function enlarge(source,w,h){
    const c=surface(w,h),ctx=c.getContext('2d',{willReadFrequently:true});
    ctx.fillStyle='white';ctx.fillRect(0,0,w,h);ctx.imageSmoothingQuality='high';
    if(typeof source.draw==='function')source.draw(ctx,0,0,w,h);else ctx.drawImage(source,0,0,w,h);
    const start=performance.now(),src=ctx.getImageData(0,0,w,h).data;
    const pixels=CpuVideo2x.create(w,h).scale(src),base=surface(w*2,h*2),anime=surface(w*2,h*2);
    base.getContext('2d').putImageData(new ImageData(pixels,w*2,h*2),0,0);
    $('screen').width=w*2;$('screen').height=h*2;state={pixels,base,anime};
    updateAdjustment();const ms=Math.round(performance.now()-start);
    $('view').hidden=false;$('save').disabled=false;render();const dims=w+' × '+h+' → '+w*2+' × '+h*2+' · '+ms+' ms';
    message(dims+'（透明部分は白地）',dims+' (transparent areas on white)');
  }
  const motion=AnimeMotionDemo.create({showFrame:enlarge,message,getAdjustment});
  if($('sharpness'))$('sharpness').onchange=()=>{motion.viewChanged();updateAdjustment();render();};
  function sample(){version++;motion.reset();$('file').value='';enlarge(LineStudyFixture.draw(),320,200);}
  if($('sample'))$('sample').onclick=sample;
  $('file').onchange=async()=>{
    const file=$('file').files[0];if(!file)return;
    const seq=++version;motion.reset();state=undefined;$('view').hidden=true;$('screen').width=1;$('screen').height=1;$('save').disabled=true;
    if(file.type.startsWith('video/')||/\.(mp4|m4v)$/i.test(file.name)){
      if(!$('sharpness'))$('mode').value='split';await motion.open(file);return;
    }
    let image;
    try{image=await createImageBitmap(file);if(version===seq)enlarge(image,image.width,image.height);}
    catch(e){if(version===seq)message('読み込みに失敗しました。'+e.message,'Image failed to load. '+e.message);}
    finally{image?.close();}
  };
  $('mode').onchange=$('cut').oninput=()=>{motion.viewChanged();render();};
  $('zoom').onchange=render;
  $('save').onclick=()=>state?.anime.toBlob(blob=>{
    if(!blob)return;
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=$('sharpness')?'cpu-2x.png':'anime-2x.png';a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  });
  if($('sample'))sample();
  else {$('save').disabled=true;$('view').hidden=true;}
})();
