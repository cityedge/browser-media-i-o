const fs=require('node:fs'),path=require('node:path');
const api={exports:{}};
require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'cpu-2x.js'),'utf8'),{module:api,Math,Number});
const {classify,classes}=api.exports;

function createBanks(){
  return Array.from({length:classes},()=>({n:0,gram:new Float64Array(256),cross:new Float64Array(64)}));
}
// Accumulate the four subpixel targets from a registered pair of 2:1 luminance images.
function observe(banks,p,lr,hr,width,x,y){
  for(let i=0;i<16;i++) p[i]=lr[(y+(i>>2)-1)*width+x+(i&3)-1];
  const bank=banks[classify(p)],anchor=p[5],right=p[6],bottom=p[9],corner=p[10];
  for(let i=0;i<16;i++) p[i]-=anchor;
  bank.n++;
  for(let i=0;i<16;i++) for(let j=0;j<=i;j++) bank.gram[i*16+j]+=p[i]*p[j];
  for(let phase=0;phase<4;phase++){
    const fx=.25+.5*(phase&1),fy=.25+.5*(phase>>1);
    const base=(1-fy)*(anchor*(1-fx)+right*fx)+fy*(bottom*(1-fx)+corner*fx);
    const error=hr[(2*y+1+(phase>>1))*2*width+2*x+1+(phase&1)]-base;
    for(let i=0;i<16;i++) bank.cross[phase*16+i]+=error*p[i];
  }
}
function fit(banks){
  const table=[];
  for(const bank of banks){
    const lower=new Float64Array(256);
    for(let i=0;i<16;i++) for(let j=0;j<=i;j++){
      let sum=bank.gram[i*16+j]+(i===j?bank.n*.6:0);
      for(let k=0;k<j;k++) sum-=lower[i*16+k]*lower[j*16+k];
      lower[i*16+j]=i===j?Math.sqrt(sum):sum/lower[j*16+j];
    }
    for(let phase=0;phase<4;phase++){
      const v=bank.cross.slice(phase*16,(phase+1)*16);
      for(let i=0;i<16;i++){
        for(let j=0;j<i;j++) v[i]-=lower[i*16+j]*v[j];
        v[i]/=lower[i*16+i];
      }
      for(let i=15;i>=0;i--){
        for(let j=i+1;j<16;j++) v[i]-=lower[j*16+i]*v[j];
        v[i]/=lower[i*16+i];
      }
      table.push(...Array.from(v,n=>Number(n.toFixed(7))));
    }
  }
  if(!table.every(Number.isFinite)) throw Error('Invalid training result');
  return table;
}
module.exports={createBanks,observe,fit};
