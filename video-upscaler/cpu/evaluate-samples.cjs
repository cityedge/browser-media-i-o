const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
require('./cpu-2x.js');
require('./filter-table.js');
const original=globalThis.Cpu2xFilterTable;
const folder=path.resolve('output/video-upscaler/cpu-samples'),tmp=path.resolve('tests/tmp/cpu-new-material');
const files=process.argv.slice(2);
if(files.length!==6)throw Error('Pass three training samples, then three independent MV clips');
fs.mkdirSync(tmp,{recursive:true});
function ff(args){execFileSync('ffmpeg',['-y','-v','error',...args],{stdio:['ignore','ignore','inherit']});}
function scaler(w,h,table){globalThis.Cpu2xFilterTable=table;return CpuVideo2x.create(w,h);}
function luma(bytes,i){return (54*bytes[i]+183*bytes[i+1]+19*bytes[i+2])/256;}
function metrics(){return {sq:0,n:0,t:0,pairs:0,quiet:0,stable:0};}
function summary(m){return {psnr:10*Math.log10(255**2*m.n/m.sq),temporal:m.t/m.pairs,quiet:m.quiet/m.stable};}
function read(fd,buffer){if(fs.readSync(fd,buffer)!==buffer.length)throw Error('Truncated frame');}
function evaluate(file,index){
  const sample=index<3;
  const [stream]=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height,duration,avg_frame_rate','-of','json',file])).streams;
  const {width:w,height:h,avg_frame_rate:fps}=stream;
  const model=sample?'holdout-'+(index+1)+'.js':'filter-table.js';
  const context={};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(folder,model),'utf8'),context);
  const candidate=Float32Array.from(context.Cpu2xFilterTable);
  if(!candidate.some((value,i)=>value!==original[i]))throw Error('Both models have identical coefficients');
  const models=[scaler(w/2,h/2,original),scaler(w/2,h/2,candidate)];
  const stats=[metrics(),metrics()];
  const starts=sample?[.12,.65].map(f=>f*Number(stream.duration)):[.5];
  const montage=path.join(tmp,'crop.rgba'),crop=384,strip=Buffer.alloc(crop*crop*3*4);
  if(sample)fs.writeFileSync(montage,'');
  for(const start of starts){
    const handles=[],buffers=[Buffer.alloc(w*h*4),Buffer.alloc(w*h)];
    const lastY=new Float32Array(w*h),lastError=models.map(()=>new Float32Array(w*h));
    try{
      for(const [j,filter] of ['format=rgb24,format=rgba','format=rgb24,scale=iw/2:ih/2:flags=bicubic,format=rgb24,format=rgba'].entries()){
        const raw=path.join(tmp,'segment-'+j+'.rgba');
        ff(['-ss',String(start),'-i',file,'-frames:v','24','-vf',filter,'-pix_fmt','rgba','-f','rawvideo',raw]);
        handles.push(fs.openSync(raw,'r'));
      }
      for(let frame=0;frame<24;frame++){
        buffers.forEach((b,j)=>read(handles[j],b));
        const out=models.map(s=>s.scale(buffers[1])),ref=buffers[0];
        for(let y=4;y<h-4;y++)for(let x=4;x<w-4;x++){
          const i=y*w+x,c=i*4,target=luma(ref,c),quiet=Math.abs(target-lastY[i])<=1;
          for(let j=0;j<2;j++){
            const e=luma(out[j],c)-target,m=stats[j];m.n++;m.sq+=e*e;
            if(frame){
              const d=Math.abs(e-lastError[j][i]);m.t+=d;m.pairs++;
              if(quiet){m.quiet+=d;m.stable++;}
            }
            lastError[j][i]=e;
          }
          lastY[i]=target;
        }
        if(sample){
          const centers=[[.50,.43],[.56,.42],[.38,.46]];
          const left=Math.floor(w*centers[index][0]-crop/2),top=Math.floor(h*centers[index][1]-crop/2);
          for(const [j,bytes] of [...out,ref].entries())for(let y=0;y<crop;y++){
            const i=((top+y)*w+left)*4;
            strip.set(bytes.subarray(i,i+crop*4),(3*y+j)*crop*4);
          }
          fs.appendFileSync(montage,strip);
        }
      }
    }finally{for(const fd of handles)fs.closeSync(fd);}
  }
  if(sample){
    const args=['-f','rawvideo','-pixel_format','rgba','-video_size','1152x384','-framerate',fps,'-i',montage];
    const labels=['Synthetic only','Trained on other two','Original'];
    const vf=['pad=iw:ih+36:0:36:color=0x15191d',...labels.map((v,i)=>
      "drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='"+v+"':fontcolor=white:fontsize=18:x="+(i*crop+10)+":y=8")].join(',');
    ff([...args,'-vf',vf,'-frames:v','1',path.join(folder,'comparison-'+(index+1)+'.png')]);
    ff([...args,'-vf',vf,'-c:v','libx264','-crf','10','-pix_fmt','yuv420p','-movflags','faststart',path.join(folder,'comparison-'+(index+1)+'.mp4')]);
  }
  const row={file:path.basename(file),model,w,h,fps,starts,frames:starts.length*24,old:summary(stats[0]),new:summary(stats[1])};
  console.log(JSON.stringify(row));return row;
}
const results=files.map(evaluate);
fs.writeFileSync(path.join(folder,'quality.json'),JSON.stringify(results,null,2));
