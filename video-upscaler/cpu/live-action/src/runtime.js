// BrowserSR, CPU 2x for opaque RGBA8. Quality mixed INT8, last layer FP32.
(function(root){
  'use strict';
  const kernel='__KERNEL__', weights='__MODEL__', offsets=__OFFSETS__;
  const fastKernel='__FAST__',fastModel='__COMPACT__',fastOffsets=__FAST_OFFSETS__;
  let tested;
  function supportsFast(){
    if(tested!==undefined)return tested;
    tested=false;
    try{
      const mod=new WebAssembly.Module(Uint8Array.from(atob(fastKernel),c=>c.charCodeAt(0)));
      const {memory,probe}=new WebAssembly.Instance(mod).exports;
      const v=new Int8Array(memory.buffer,0,16),b=new Uint8Array(memory.buffer,16,16);
      const result=new Int32Array(memory.buffer,0,4);b.fill(255);
      for(let i=0;i<256;i++){
        v.fill(127,0,4);v.fill(-127,4,8);v.fill(1,8,12);v.fill(-1,12);
        probe(0,0,0,0,0);
        if(result[0]!==129540||result[1]!==-129540||result[2]!==1020||result[3]!==-1020)return false
      }
      tested=true;
    }catch{}
    return tested;
  }
  function engine(w,h,wasm,model,offsets,fast){
    const unit=fast?1:2;
    const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
    const pitch=((w+3)&~3)+4, area=pitch*(h+2), blocks=(w+3)>>>2;
    const coeff=decode(model);
    const base=(coeff.length+63)&~63, tmp=base+area*(32*unit);
    const {memory,first,hidden,last}=new WebAssembly.Instance(new WebAssembly.Module(decode(wasm))).exports;
    const pages=Math.ceil((tmp+area*(32*unit))/65536);
    if(pages>1)memory.grow(pages-1);
    const bytes=new Uint8Array(memory.buffer);
    bytes.set(coeff);
    const input=new (fast?Uint8Array:Uint16Array)(memory.buffer,base,area);
    const residual=new Float32Array(memory.buffer,tmp,area*4);
    function pad(p,stride,pixel) {
      for(let i=1;i<=h;i++){
        const addr=p+i*stride;
        bytes.copyWithin(addr,addr+pixel,addr+2*pixel);
        bytes.copyWithin(addr+(w+1)*pixel,addr+w*pixel,addr+(w+1)*pixel);
      }
      bytes.copyWithin(p,p+stride,p+2*stride);
      bytes.copyWithin(p+(h+1)*stride,p+h*stride,p+(h+1)*stride);
    }
    const f=Math.fround, yr=f(.2126), yg=f(.7152), yb=f(.0722), inv=f(1/255);
    const levels=Float32Array.from({length:256},(_,i)=>i/255);
    function scale(src,trim=0,rows=h){
      for(let y=0;y<h;y++){
        for(let x=0,a=(y+1)*pitch+1,i=y*w*4;x<w;x++,a++,i+=4){
          const l=f(f(f(levels[src[i]]*yr)+f(levels[src[i+1]]*yg))+f(levels[src[i+2]]*yb));
          const t=f(l/inv), r=(t+.5)|0;
          input[a]=(r&1)&&r-t===.5?r-1:r;
        }
      }
      let a=base,b=tmp;
      for(let layer=0;layer<7;layer++){
        const step=layer===0?unit:32*unit, stride=step*pitch, fn=layer===0?first:layer===6?last:hidden;
        pad(a,stride,step);
        for(let y=0;y<h;y++)fn(a+y*stride,b+(layer===6?16*pitch*y:32*unit*((y+1)*pitch+1)),offsets[layer],stride,blocks);
        const old=a;a=b;b=old;
      }
      // At integer 2x, the half-pixel bilinear interpolation weights are 9:3:3:1.
      const out=new Uint8ClampedArray(w*rows*16);
      for(let y=trim;y<trim+rows;y++){
        for(let dy=0;dy<2;dy++){
          const yy=dy?Math.min(h-1,y+1):Math.max(0,y-1);
          let dst=((y-trim)*2+dy)*w*8;
          for(let x=0;x<w;x++){
            const cur=(y*w+x)*4,other=(yy*w+x)*4;
            for(let dx=0;dx<2;dx++){
              const off=dx?(x===w-1?0:4):(x===0?0:-4);
              const delta=residual[(y*pitch+x)*4+2*dy+dx]*255;
              for(let c=0;c<3;c++){
                const p=cur+c,q=other+c;
                const main=(9*src[p]+3*(src[p+off]+src[q])+src[q+off])*.0625;
                out[dst++]=Math.floor(main+delta+.5);
              }
              out[dst++]=255;
            }
          }
        }
      }
      return out;
    }
    return scale;
  }

  // A horizontal band has all seven rows of context at either seam.
  // Results are cropped after inference, so no intermediate image is shared.
  function workerMain(engine,port) {
    let run;
    port.listen(msg=>{
      try{
        if(msg.init) {
          run=engine(msg.width,msg.height,msg.wasm,msg.model,msg.offsets,msg.fast);
          port.send({ready:true});
        } else {
          const output=run(msg.src,msg.trim,msg.rows);
          port.send({output},[output.buffer]);
        }
      }catch(error){port.send({error:String(error && error.message || error)})}
    });
  }
  const node=typeof module==='object' && !!module.exports && typeof require==='function' && typeof process==='object' && !!process.versions?.node;
  const version='0.1.0';
  function aborted(){return new DOMException('Operation aborted','AbortError')}
  function spawn(width,height,settings) {
    const code='('+workerMain.toString()+')('+engine.toString()+',';
    let w,url,rejectPending,resolvePending,problem;
    if(node){
      const {Worker}=require('node:worker_threads');
      w=new Worker("const port=require('node:worker_threads').parentPort;"+code+
        "{listen:f=>port.on('message',f),send:(x,t)=>port.postMessage(x,t)});",{eval:true});
    } else {
      const text=code+'{listen:f=>self.onmessage=e=>f(e.data),send:(x,t)=>self.postMessage(x,t)});';
      url=URL.createObjectURL(new Blob([text],{type:'text/javascript'}));
      try{w=new Worker(url)}catch(e){URL.revokeObjectURL(url);throw e}
    }
    function freeUrl(){if(url){URL.revokeObjectURL(url);url=null}}
    function fail(err){
      problem=err instanceof Error?err:new Error(err?.message||'Worker failed. Check worker-src blob: and WebAssembly access.');
      freeUrl();const reject=rejectPending;resolvePending=rejectPending=null;reject?.(problem)
    }
    function receive(msg){
      if(msg.error)return fail(new Error(msg.error));
      if(msg.ready)freeUrl();
      const resolve=resolvePending;resolvePending=rejectPending=null;resolve?.(msg.output);
    }
    if(node){
      w.on('message',receive);w.on('error',fail);w.on('exit',n=>{if(!problem)fail(Error('Worker exited '+n))});
    }else{
      w.onmessage=e=>receive(e.data);w.onerror=fail;w.onmessageerror=fail;
    }
    function send(msg,transfer=[]){
      if(problem)return Promise.reject(problem);
      return new Promise((resolve,reject)=>{
        resolvePending=resolve;rejectPending=reject;
        try{w.postMessage(msg,transfer)}catch(e){fail(e)}
      });
    }
    return {init:()=>send({init:true,width,height,...settings}),
      run:(src,trim,rows)=>send({src,trim,rows},[src.buffer]),
      close(){fail(aborted());w.terminate()}};
  }
  async function create({width,height,workers,signal,simd="auto"}={}){
    if(!Number.isSafeInteger(width)||width<1||!Number.isSafeInteger(height)||height<1||width*height>16777216||width>16384||height>16384)
      throw new RangeError('Expected integer dimensions 1..16384, up to 16 megapixels');
    if(signal?.aborted)throw signal.reason??aborted();
    if(workers===undefined)workers=Math.min(6,Math.max(1,Math.floor((root.navigator?.hardwareConcurrency||4)/2)),Math.ceil(height/48));
    if(!Number.isInteger(workers)||workers<0||workers>16)throw new RangeError('workers must be an integer from 0 to 16');
    if(simd!=='auto'&&simd!=='strict')throw new TypeError('simd must be auto or strict');
    const fast=simd==='auto'&&supportsFast();
    const settings=fast?{wasm:fastKernel,model:fastModel,offsets:fastOffsets,fast}:{wasm:kernel,model:weights,offsets,fast};
    const count=Math.min(workers,height);
    let closed=false,busy=false;
    let direct;
    const parts=[];
    function close(){
      if(closed)return;
      closed=true;
      signal?.removeEventListener('abort',close);
      for(const p of parts)p.worker.close();
      parts.length=0;direct=null;
    }
    signal?.addEventListener('abort',close,{once:true});
    try{
      if(!count)direct=engine(width,height,settings.wasm,settings.model,settings.offsets,fast);
      else{
        for(let i=0;i<count;i++){
          const start=Math.floor(height*i/count),end=Math.floor(height*(i+1)/count);
          const lo=Math.max(0,start-7),hi=Math.min(height,end+7);
          parts.push({start,end,lo,hi,worker:spawn(width,hi-lo,settings)});
        }
        await Promise.all(parts.map(p=>p.worker.init()));
      }
    }catch(e){close();throw e}
    async function upscale(rgba,{signal:frameSignal}={}){
      if(closed)throw Error('BrowserSR session is closed');
      if(busy)throw Error('Await the previous upscale before starting another');
      if(!ArrayBuffer.isView(rgba)||rgba.BYTES_PER_ELEMENT!==1||rgba.length!==4*width*height||
         !['[object Uint8Array]','[object Uint8ClampedArray]'].includes(Object.prototype.toString.call(rgba)))
        throw TypeError('Expected width * height * 4 RGBA8 bytes');
      if(frameSignal?.aborted)throw frameSignal.reason??aborted();
      busy=true;
      frameSignal?.addEventListener('abort',close,{once:true});
      try{
        if(direct)return direct(rgba);
        const out=new Uint8ClampedArray(16*width*height);
        await Promise.all(parts.map(async p=>{
          const input=new Uint8Array(rgba.subarray(p.lo*width*4,p.hi*width*4));
          const result=await p.worker.run(input,p.start-p.lo,p.end-p.start);
          out.set(result,p.start*width*16);
        }));
        if(closed)throw aborted();
        return out;
      }catch(e){close();throw e}
      finally{frameSignal?.removeEventListener('abort',close);busy=false}
    }
    return Object.freeze({width:width*2,height:height*2,workers:count,simd:fast?"dot8":"strict",upscale,close});
  }

  // Adapts to the asynchronous frameProcessor option in export-mp4.js.
  async function createFrameProcessor({width,height,workers,signal,simd="auto"}={}){
    const source=new OffscreenCanvas(width,height),target=new OffscreenCanvas(2*width,2*height);
    const read=source.getContext('2d',{alpha:false,willReadFrequently:true});
    const write=target.getContext('2d',{alpha:false});
    if(!read||!write)throw Error('2D canvas unavailable');
    const sr=await create({width,height,workers,signal,simd});
    return {width:sr.width,height:sr.height,
      async render(frame,{signal:stop}={}){
        if(stop?.aborted)throw stop.reason??aborted();
        frame.draw(read,0,0,width,height);
        const result=await sr.upscale(read.getImageData(0,0,width,height).data,{signal:stop});
        write.putImageData(new ImageData(result,sr.width,sr.height),0,0);return target;
      },
      close(){sr.close();source.width=source.height=target.width=target.height=1}
    };
  }
  const api=Object.freeze({version,create,createFrameProcessor});
  if(node)module.exports=api;
  else root.BrowserSR=api;
})(globalThis);
