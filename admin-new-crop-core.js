/*
  admin-new-crop-core.js: the picture maths of the scanner-style crop (no page, no network).
  - detectQuad: finds the four corners of the book or page in a small copy of the photo
  - solveHomography / warpQuad: straightens the chosen four corners into a flat rectangle
  Everything works on plain RGBA arrays, so it runs the same on a phone and in the tests.
*/
(function(root){
"use strict";

function gray(img){
  const {data,width:w,height:h}=img;
  const g=new Float32Array(w*h);
  for(let i=0,p=0;i<g.length;i++,p+=4)g[i]=data[p]*0.299+data[p+1]*0.587+data[p+2]*0.114;
  return g;
}
function channel(img,c){
  const {data,width:w,height:h}=img;
  const out=new Float32Array(w*h);
  for(let i=0,p=c;i<out.length;i++,p+=4)out[i]=data[p];
  return out;
}
function boxBlur(src,w,h){
  const out=new Float32Array(src.length);
  for(let y=0;y<h;y++){
    for(let x=0;x<w;x++){
      let s=0,n=0;
      for(let dy=-1;dy<=1;dy++){
        const yy=y+dy;if(yy<0||yy>=h)continue;
        for(let dx=-1;dx<=1;dx++){
          const xx=x+dx;if(xx<0||xx>=w)continue;
          s+=src[yy*w+xx];n++;
        }
      }
      out[y*w+x]=s/n;
    }
  }
  return out;
}
function sobel(g,w,h){
  const m=new Float32Array(w*h);
  for(let y=1;y<h-1;y++){
    for(let x=1;x<w-1;x++){
      const i=y*w+x;
      const gx=-g[i-w-1]-2*g[i-1]-g[i+w-1]+g[i-w+1]+2*g[i+1]+g[i+w+1];
      const gy=-g[i-w-1]-2*g[i-w]-g[i-w+1]+g[i+w-1]+2*g[i+w]+g[i+w+1];
      m[i]=Math.abs(gx)+Math.abs(gy);
    }
  }
  return m;
}
function percentile(arr,p){
  const a=Array.from(arr).filter(v=>v>0).sort((x,y)=>x-y);
  if(!a.length)return 0;
  return a[Math.min(a.length-1,Math.floor(a.length*p))];
}
function dilate(bin,w,h,r){
  if(r<=0)return bin;
  const tmp=new Uint8Array(bin.length),out=new Uint8Array(bin.length);
  for(let y=0;y<h;y++){
    for(let x=0;x<w;x++){
      let v=0;
      for(let d=-r;d<=r&&!v;d++){const xx=x+d;if(xx>=0&&xx<w&&bin[y*w+xx])v=1}
      tmp[y*w+x]=v;
    }
  }
  for(let y=0;y<h;y++){
    for(let x=0;x<w;x++){
      let v=0;
      for(let d=-r;d<=r&&!v;d++){const yy=y+d;if(yy>=0&&yy<h&&tmp[yy*w+x])v=1}
      out[y*w+x]=v;
    }
  }
  return out;
}
function erode(bin,w,h,r){
  if(r<=0)return bin;
  const inv=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)inv[i]=bin[i]?0:1;
  const d=dilate(inv,w,h,r);
  const out=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)out[i]=d[i]?0:1;
  return out;
}

// Pixels reachable from the picture border without crossing an edge.
function outsideMask(edge,w,h){
  const out=new Uint8Array(w*h);
  const stack=[];
  const push=(x,y)=>{
    const i=y*w+x;
    if(!out[i]&&!edge[i]){out[i]=1;stack.push(i)}
  };
  for(let x=0;x<w;x++){push(x,0);push(x,h-1)}
  for(let y=0;y<h;y++){push(0,y);push(w-1,y)}
  while(stack.length){
    const i=stack.pop();
    const x=i%w,y=(i/w)|0;
    if(x>0)push(x-1,y);
    if(x<w-1)push(x+1,y);
    if(y>0)push(x,y-1);
    if(y<h-1)push(x,y+1);
  }
  return out;
}
// Largest, most central group of pixels that are not outside.
function bestRegion(inside,w,h){
  const label=new Int32Array(w*h).fill(-1);
  let best=null;
  const stack=[];
  let id=0;
  for(let s=0;s<inside.length;s++){
    if(!inside[s]||label[s]>=0)continue;
    let area=0,sx=0,sy=0;
    stack.push(s);label[s]=id;
    while(stack.length){
      const i=stack.pop();
      const x=i%w,y=(i/w)|0;
      area++;sx+=x;sy+=y;
      if(x>0&&inside[i-1]&&label[i-1]<0){label[i-1]=id;stack.push(i-1)}
      if(x<w-1&&inside[i+1]&&label[i+1]<0){label[i+1]=id;stack.push(i+1)}
      if(y>0&&inside[i-w]&&label[i-w]<0){label[i-w]=id;stack.push(i-w)}
      if(y<h-1&&inside[i+w]&&label[i+w]<0){label[i+w]=id;stack.push(i+w)}
    }
    const cx=sx/area/w-0.5,cy=sy/area/h-0.5;
    const central=1-Math.min(1,Math.hypot(cx,cy)*1.2);
    const frac=area/(w*h);
    const mine=id++;
    if(frac<0.1||frac>0.97)continue;
    const score=frac*(0.4+central);
    if(!best||score>best.score)best={id:mine,area,frac,score};
  }
  if(!best)return null;
  const mask=new Uint8Array(w*h);
  for(let i=0;i<mask.length;i++)if(label[i]===best.id)mask[i]=1;
  return {mask,frac:best.frac};
}
function extremeCorners(mask,w,h){
  let tl=null,tr=null,br=null,bl=null;
  let a=1e9,b=-1e9,c=-1e9,d=1e9;
  for(let y=0;y<h;y++){
    for(let x=0;x<w;x++){
      if(!mask[y*w+x])continue;
      const s=x+y,t=x-y;
      if(s<a){a=s;tl=[x,y]}
      if(s>c){c=s;br=[x,y]}
      if(t>b){b=t;tr=[x,y]}
      if(t<d){d=t;bl=[x,y]}
    }
  }
  if(!tl||!tr||!br||!bl)return null;
  return [tl,tr,br,bl];
}
function quadArea(q){
  let s=0;
  for(let i=0;i<4;i++){const a=q[i],b=q[(i+1)%4];s+=a[0]*b[1]-b[0]*a[1]}
  return Math.abs(s)/2;
}
const THR_MIN=40,THR_K=0.5;
function insetQuad(){return [[0.08,0.08],[0.92,0.08],[0.92,0.92],[0.08,0.92]]}

/*
  detectQuad(img): img = {data,width,height} (RGBA, already small, about 320px on the long side).
  Returns {corners:[[x,y]x4] in 0..1 (top-left, top-right, bottom-right, bottom-left), found:boolean, confidence:0..1}.
  When nothing sensible is found, a quad slightly inside the picture is returned with found=false.
*/
function detectQuad(img){
  const w=img.width,h=img.height;
  // edges are measured in every colour channel, so a book that differs from the table only in colour is still seen
  const mag=new Float32Array(w*h);
  for(const c of [0,1,2]){
    const m=sobel(boxBlur(boxBlur(channel(img,c),w,h),w,h),w,h);
    for(let i=0;i<mag.length;i++)if(m[i]>mag[i])mag[i]=m[i];
  }
  const thr=Math.max(THR_MIN,percentile(mag,0.95)*THR_K);
  const base=new Uint8Array(w*h);
  for(let i=0;i<base.length;i++)base[i]=mag[i]>=thr?1:0;
  for(const r of [1,2,3,5]){
    const edge=dilate(base,w,h,r);
    const outside=outsideMask(edge,w,h);
    const inside=new Uint8Array(w*h);
    for(let i=0;i<inside.length;i++)inside[i]=outside[i]?0:1;
    const region=bestRegion(inside,w,h);
    if(!region)continue;
    const core=erode(region.mask,w,h,Math.max(0,r-1));
    const q=extremeCorners(core,w,h);
    if(!q)continue;
    const area=quadArea(q);
    let count=0;for(let i=0;i<core.length;i++)count+=core[i];
    const fill=count?count/area:0;
    if(area<0.1*w*h||fill<0.78||fill>1.25)continue;
    const conf=Math.max(0,Math.min(1,1-Math.abs(1-fill)*2))*Math.min(1,region.frac*3);
    return {corners:q.map(p=>[(p[0]+0.5)/w,(p[1]+0.5)/h]),found:true,confidence:conf};
  }
  return {corners:insetQuad(),found:false,confidence:0};
}

/* ---------- straightening ---------- */

// Solve for the 3x3 matrix that maps four source points to four target points.
function solveHomography(src,dst){
  const A=[],b=[];
  for(let i=0;i<4;i++){
    const [x,y]=src[i],[u,v]=dst[i];
    A.push([x,y,1,0,0,0,-u*x,-u*y]);b.push(u);
    A.push([0,0,0,x,y,1,-v*x,-v*y]);b.push(v);
  }
  const n=8;
  for(let c=0;c<n;c++){
    let p=c;
    for(let r=c+1;r<n;r++)if(Math.abs(A[r][c])>Math.abs(A[p][c]))p=r;
    if(Math.abs(A[p][c])<1e-12)return null;
    [A[c],A[p]]=[A[p],A[c]];[b[c],b[p]]=[b[p],b[c]];
    for(let r=c+1;r<n;r++){
      const f=A[r][c]/A[c][c];
      for(let k=c;k<n;k++)A[r][k]-=f*A[c][k];
      b[r]-=f*b[c];
    }
  }
  const x=new Array(n).fill(0);
  for(let r=n-1;r>=0;r--){
    let s=b[r];
    for(let k=r+1;k<n;k++)s-=A[r][k]*x[k];
    x[r]=s/A[r][r];
  }
  return [x[0],x[1],x[2],x[3],x[4],x[5],x[6],x[7],1];
}
function dist(a,b){return Math.hypot(a[0]-b[0],a[1]-b[1])}

// Output size from the real side lengths, longest side at most maxEdge, never enlarged.
function outputSize(q,maxEdge){
  const w=(dist(q[0],q[1])+dist(q[3],q[2]))/2;
  const h=(dist(q[0],q[3])+dist(q[1],q[2]))/2;
  const k=Math.min(1,maxEdge/Math.max(w,h,1));
  return {width:Math.max(1,Math.round(w*k)),height:Math.max(1,Math.round(h*k))};
}

/*
  warpQuad(img, quad, maxEdge): img RGBA of the full-size photo, quad = 4 corners in pixels
  (top-left, top-right, bottom-right, bottom-left). Returns {data,width,height}.
*/
function warpQuad(img,quad,maxEdge){
  const size=outputSize(quad,maxEdge||1600);
  const W=size.width,H=size.height;
  const Hm=solveHomography([[0,0],[W,0],[W,H],[0,H]],quad);
  if(!Hm)return null;
  const out=new Uint8ClampedArray(W*H*4);
  const sw=img.width,sh=img.height,sd=img.data;
  for(let y=0;y<H;y++){
    for(let x=0;x<W;x++){
      const px=x+0.5,py=y+0.5;
      const d=Hm[6]*px+Hm[7]*py+1;
      let sx=(Hm[0]*px+Hm[1]*py+Hm[2])/d-0.5;
      let sy=(Hm[3]*px+Hm[4]*py+Hm[5])/d-0.5;
      if(sx<0)sx=0;else if(sx>sw-1)sx=sw-1;
      if(sy<0)sy=0;else if(sy>sh-1)sy=sh-1;
      const x0=sx|0,y0=sy|0;
      const x1=x0+1<sw?x0+1:x0,y1=y0+1<sh?y0+1:y0;
      const fx=sx-x0,fy=sy-y0;
      const i00=(y0*sw+x0)*4,i10=(y0*sw+x1)*4,i01=(y1*sw+x0)*4,i11=(y1*sw+x1)*4;
      const o=(y*W+x)*4;
      for(let c=0;c<4;c++){
        const top=sd[i00+c]*(1-fx)+sd[i10+c]*fx;
        const bot=sd[i01+c]*(1-fx)+sd[i11+c]*fx;
        out[o+c]=top*(1-fy)+bot*fy;
      }
    }
  }
  return {data:out,width:W,height:H};
}

// Four corners in clockwise order starting at the top-left, whatever order they come in.
function orderCorners(pts){
  const p=pts.map(a=>[a[0],a[1]]);
  const s=p.map(a=>a[0]+a[1]),t=p.map(a=>a[0]-a[1]);
  const idx=arr=>arr.indexOf(Math.max(...arr)),idn=arr=>arr.indexOf(Math.min(...arr));
  const tl=p[idn(s)],br=p[idx(s)],tr=p[idx(t)],bl=p[idn(t)];
  return [tl,tr,br,bl];
}
// A quad is usable if it is convex, not tiny and not folded over itself.
function quadIsValid(q,minArea){
  if(!q||q.length!==4)return false;
  let sign=0;
  for(let i=0;i<4;i++){
    const a=q[i],b=q[(i+1)%4],c=q[(i+2)%4];
    const cr=(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]);
    if(Math.abs(cr)<1e-9)return false;
    const sg=cr>0?1:-1;
    if(sign&&sg!==sign)return false;
    sign=sg;
  }
  return quadArea(q)>=(minArea||1);
}

const api={detectQuad,solveHomography,warpQuad,outputSize,orderCorners,quadIsValid,quadArea,insetQuad};
if(typeof module!=="undefined"&&module.exports)module.exports=api;
root.KutadguCropCore=api;
})(typeof window!=="undefined"?window:typeof globalThis!=="undefined"?globalThis:{});
