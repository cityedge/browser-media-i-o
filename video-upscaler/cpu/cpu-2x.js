/* CPU Video 2× | MIT. The distribution includes the trained table. */
(() => {
  'use strict';
  const classes = 24;
  // Classify the direction of the local gradient and the variation across it.
  function classify(p) {
    const a=p[5], b=p[6], c=p[9], d=p[10];
    const gx=b+d-a-c, gy=c+d-a-b;
    const u=Math.abs(gx), v=Math.abs(gy);
    let direction;
    if (v < 0.20*u) direction=0;
    else if (u < 0.20*v) direction=4;
    else {
      const sector=v<0.67*u ? 1 : u<0.67*v ? 3 : 2;
      direction=gx*gy>=0 ? sector : 8-sector;
    }
    const curve=Math.abs(a-b-c+d)*2
      + Math.abs(p[4]-2*a+b)+Math.abs(a-2*b+p[7])
      + Math.abs(p[1]-2*a+c)+Math.abs(a-2*c+p[13]);
    const strength=u+v+4;
    return direction*3+(curve<strength ? 0 : curve<3*strength ? 1 : 2);
  }
  function checkStrength(strength){
    if(!Number.isFinite(strength)||strength<0||strength>4)throw RangeError('Sharpness must be between 0 and 4');
  }
  // Threshold small luma fluctuations; never extend the local luma range or clip a colour channel.
  function applySharpness(pixels,w,h,strength,lum,dst){
    const limit=12+4*Math.max(0,strength-2);
    for(let p=0;p<w*h;p++){
      const i=p*4;lum[p]=(54*pixels[i]+183*pixels[i+1]+19*pixels[i+2])/256;
    }
    for(let y=0;y<h;y++){
      const row=y*w,up=Math.max(y-1,0)*w,down=Math.min(y+1,h-1)*w;
      for(let x=0;x<w;x++){
        const l=Math.max(0,x-1),r=Math.min(w-1,x+1),p=row+x;
        const a=lum[up+l],b=lum[up+x],c=lum[up+r],d=lum[row+l],v=lum[p],e=lum[row+r];
        const f=lum[down+l],g=lum[down+x],j=lum[down+r];
        const detail=v-(a+c+f+j+2*(b+d+e+g)+4*v)/16;
        if(Math.abs(detail)<=1.5)continue;
        const lo=Math.min(a,b,c,d,v,e,f,g,j),hi=Math.max(a,b,c,d,v,e,f,g,j);
        const i=p*4,red=pixels[i],green=pixels[i+1],blue=pixels[i+2];
        const gain=Math.sign(detail)*(Math.abs(detail)-1.5)*strength;
        const floor=Math.max(-limit,Math.ceil(lo-v),-Math.min(red,green,blue));
        const ceiling=Math.min(limit,Math.floor(hi-v),255-Math.max(red,green,blue));
        const offset=Math.round(Math.max(floor,Math.min(ceiling,gain)));
        dst[i]=red+offset;dst[i+1]=green+offset;dst[i+2]=blue+offset;
      }
    }
    return dst;
  }
  function sharpen(pixels,w,h,strength){
    checkStrength(strength);
    if(![w,h].every(n=>Number.isSafeInteger(n)&&n>0)||pixels.length!==w*h*4)throw RangeError('Expected RGBA8 frame');
    if(!strength)return pixels;
    return applySharpness(pixels,w,h,strength,new Float32Array(w*h),new Uint8ClampedArray(pixels));
  }
  function create(width,height,{sharpness=0,model='classic'}={}) {
    if(model!=='classic')throw new TypeError('Use CpuVideo2x.createSession for model selection');
    checkStrength(sharpness);
    if (![width,height].every(n=>Number.isSafeInteger(n)&&n>0)) throw RangeError('Invalid dimensions');
    const table=globalThis.Cpu2xFilterTable;
    if (!table || table.length!==classes*4*16) throw Error('Missing CPU 2x filter table');
    const pitch=width+4;
    const lum=new Float32Array(pitch*(height+4));
    const patch=new Float32Array(16);
    const result=new Uint8ClampedArray(width*height*16);
    const outputLuma=sharpness?new Float32Array(width*height*4):null;
    function scale(rgba) {
      if (rgba.length!==width*height*4) throw RangeError('Expected opaque RGBA8 frame');
      for(let y=0;y<height;y++){
        const row=(y+2)*pitch;
        for(let x=0;x<width;x++){
          const i=(y*width+x)*4;
          lum[row+x+2]=(54*rgba[i]+183*rgba[i+1]+19*rgba[i+2])/256;
        }
        lum[row]=lum[row+1]=lum[row+2];
        lum[row+width+2]=lum[row+width+3]=lum[row+width+1];
      }
      for(const [to,from] of [[0,2],[1,2],[height+2,height+1],[height+3,height+1]])
        lum.copyWithin(to*pitch,from*pitch,(from+1)*pitch);
      for(let y=-1;y<height;y++){
        const top=Math.max(0,y)*width, bottom=Math.min(height-1,y+1)*width;
        for(let x=-1;x<width;x++){
          for(let j=0;j<4;j++){
            const k=(y+1+j)*pitch+x+1;
            for(let i=0;i<4;i++) patch[j*4+i]=lum[k+i];
          }
          const bank=classify(patch)*64;
          const l=Math.max(0,x), r=Math.min(width-1,x+1);
          const a=(top+l)*4,b=(top+r)*4,c=(bottom+l)*4,d=(bottom+r)*4;
          for(let phase=0;phase<4;phase++){
            const ox=x*2+1+(phase&1), oy=y*2+1+(phase>>1);
            if(ox<0||ox>=2*width||oy<0||oy>=2*height) continue;
            const fx=(phase&1)?0.75:0.25, fy=(phase>>1)?0.75:0.25;
            let delta=0;
            const coeff=bank+phase*16;
            for(let k=0;k<16;k++) delta+=table[coeff+k]*(patch[k]-patch[5]);
            const dst=(oy*2*width+ox)*4;
            for(let ch=0;ch<3;ch++){
              const upper=rgba[a+ch]+fx*(rgba[b+ch]-rgba[a+ch]);
              const lower=rgba[c+ch]+fx*(rgba[d+ch]-rgba[c+ch]);
              result[dst+ch]=upper+fy*(lower-upper)+delta;
            }
            result[dst+3]=255;
          }
        }
      }
      return outputLuma?applySharpness(result,width*2,height*2,sharpness,outputLuma,result):result;
    }
    return Object.freeze({scale});
  }
  async function createSession({width, height, model='classic', sharpness=0, workers, signal}={}) {
    signal?.throwIfAborted();
    if (model === 'live-action') {
      if (sharpness !== 0) throw new RangeError('LiveActionSR does not support sharpness');
      if (!globalThis.BrowserSR?.create) throw new Error('Load browser-sr.js for LiveActionSR');
      if (typeof WebAssembly === 'undefined') throw new Error('LiveActionSR requires WebAssembly SIMD');
      return globalThis.BrowserSR.create({width, height, workers, signal});
    }
    if (model !== 'classic') throw new TypeError('Unknown CPU 2x model');
    let scaler = create(width, height, {sharpness});
    function close() {
      scaler = null;
      signal?.removeEventListener('abort', close);
    }
    signal?.addEventListener('abort', close, {once:true});
    async function upscale(rgba, {signal:frameSignal}={}) {
      signal?.throwIfAborted();
      frameSignal?.throwIfAborted();
      if (!scaler) throw new Error('CPU 2x session is closed');
      return scaler.scale(rgba);
    }
    return Object.freeze({width:width*2, height:height*2, upscale, close});
  }
  globalThis.CpuVideo2x=Object.freeze({version:'0.4.0',create,createSession,sharpen});
  if(typeof module!=='undefined' && module.exports) module.exports={classify,classes,create};
})();
