/*
  admin-new-crop-core.js: the picture maths of the scanner-style crop (no page, no network).
  - detectQuad: finds the four corners of the book or page in a small copy of the photo
  - solveHomography / warpQuad: straightens the chosen four corners into a flat rectangle
  - enhance: removes shadows and gives the four looks of the scan screen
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
// used when no corners are found: the edges of the picture
function insetQuad(){return [[0,0],[1,0],[1,1],[0,1]]}

/*
  detectQuad(img): img = {data,width,height} (RGBA, already small, about 320px on the long side).
  Returns {corners:[[x,y]x4] in 0..1 (top-left, top-right, bottom-right, bottom-left), found:boolean, confidence:0..1}.
  When nothing sensible is found, the edges of the picture are returned with found=false.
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
    // the outline found lies just outside the book: step in a little, so no table shows round the edges
    const cx=(q[0][0]+q[1][0]+q[2][0]+q[3][0])/4,cy=(q[0][1]+q[1][1]+q[2][1]+q[3][1])/4;
    const corners=q.map(p=>[(p[0]+0.5+1.5*Math.sign(cx-p[0]))/w,(p[1]+0.5+1.5*Math.sign(cy-p[1]))/h]);
    return {corners,found:true,confidence:conf};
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

/*
  The true width / height of a photographed rectangle, worked out from how its sides run together
  (the camera's centre is taken to be the middle of the photo). Seen at an angle, the plain side
  lengths squeeze a book; this gives its real proportions back. 0 = cannot be trusted.
*/
function realRatio(q,imgW,imgH){
  const long=Math.max(imgW,imgH);
  const [m1,m2,m4,m3]=q.map(p=>[p[0]-imgW/2,p[1]-imgH/2,1]); // top-left, top-right, bottom-right, bottom-left
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const d2=dot(cross(m2,m4),m3),d3=dot(cross(m3,m4),m2);
  if(!d2||!d3)return 0;
  const k2=dot(cross(m1,m4),m3)/d2,k3=dot(cross(m1,m4),m2)/d3;
  const n2=[k2*m2[0]-m1[0],k2*m2[1]-m1[1],k2-1];
  const n3=[k3*m3[0]-m1[0],k3*m3[1]-m1[1],k3-1];
  let f2=-(n2[0]*n3[0]+n2[1]*n3[1])/(n2[2]*n3[2]);
  // tilted around one axis only, the lens cannot be worked out: take a usual phone lens
  if(!(f2>Math.pow(0.4*long,2)&&f2<Math.pow(3*long,2)))f2=Math.pow(0.75*long,2);
  const len=n=>(n[0]*n[0]+n[1]*n[1])/f2+n[2]*n[2];
  const r=Math.sqrt(len(n2)/len(n3));
  const flat=(dist(q[0],q[1])+dist(q[3],q[2]))/(dist(q[0],q[3])+dist(q[1],q[2]));
  return r>flat*0.6&&r<flat*1.7?r:0;
}

// Output size in the real proportions, longest side at most maxEdge, never enlarged.
function outputSize(q,maxEdge,photo){
  let w=(dist(q[0],q[1])+dist(q[3],q[2]))/2;
  let h=(dist(q[0],q[3])+dist(q[1],q[2]))/2;
  const r=photo?realRatio(q,photo.width,photo.height):0;
  if(r){const side=Math.max(w,h);if(r>=1){w=side;h=side/r}else{h=side;w=side*r}}
  const k=Math.min(1,maxEdge/Math.max(w,h,1));
  return {width:Math.max(1,Math.round(w*k)),height:Math.max(1,Math.round(h*k))};
}

/*
  warpQuad(img, quad, maxEdge): img RGBA of the full-size photo, quad = 4 corners in pixels
  (top-left, top-right, bottom-right, bottom-left). Returns {data,width,height}.
*/
function warpQuad(img,quad,maxEdge){
  const size=outputSize(quad,maxEdge||1600,img);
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

/* ---------- shadows and the four looks ---------- */

const MODES=["color","gray","bw","original"];
const MAP_EDGE=200; // the light on the page is judged on a small copy, so preview and final agree

function smallRgb(img){
  const {data,width:w,height:h}=img;
  const k=Math.min(1,MAP_EDGE/Math.max(w,h));
  const sw=Math.max(1,Math.round(w*k)),sh=Math.max(1,Math.round(h*k));
  const sum=new Float64Array(sw*sh*3),n=new Uint32Array(sw*sh);
  for(let y=0;y<h;y++){
    const row=Math.min(sh-1,(y*sh/h)|0)*sw;
    for(let x=0;x<w;x++){
      const c=row+Math.min(sw-1,(x*sw/w)|0),p=(y*w+x)*4;
      sum[c*3]+=data[p];sum[c*3+1]+=data[p+1];sum[c*3+2]+=data[p+2];n[c]++;
    }
  }
  for(let i=0;i<sw*sh;i++){const m=n[i]||1;sum[i*3]/=m;sum[i*3+1]/=m;sum[i*3+2]/=m}
  return {rgb:sum,width:sw,height:sh};
}
// one direction, then the other: the largest, smallest or mean value within r steps
function sweep(src,w,h,r,kind){
  const pass=(input,len,lines,step,lineStep)=>{
    const out=new Float32Array(input.length);
    for(let l=0;l<lines;l++){
      for(let i=0;i<len;i++){
        let v=kind==="max"?-Infinity:kind==="min"?Infinity:0,n=0;
        for(let j=Math.max(0,i-r);j<=Math.min(len-1,i+r);j++){
          const s=input[l*lineStep+j*step];
          if(kind==="max"){if(s>v)v=s}else if(kind==="min"){if(s<v)v=s}else v+=s;
          n++;
        }
        out[l*lineStep+i*step]=kind==="mean"?v/n:v;
      }
    }
    return out;
  };
  return pass(pass(src,w,h,1,w),h,w,w,1);
}
function rank(values,p){
  const a=Float32Array.from(values).sort();
  return a.length?a[Math.min(a.length-1,Math.floor(a.length*p))]:0;
}
/*
  The light on a book cover. A shadow darkens a colour without changing it, so only places of the
  same colour are compared with each other: a dark panel of the design is its own colour and is
  left alone, while the shaded part of one colour is lifted to its lit part.
*/
function coverLight(rgb,lum,w,h){
  const n=w*h,log=new Float32Array(n),kind=new Uint8Array(n),weight=new Float32Array(n);
  for(let i=0;i<n;i++){
    const sum=rgb[i*3]+rgb[i*3+1]+rgb[i*3+2]+1;
    kind[i]=Math.min(7,(rgb[i*3]/sum*12)|0)*8+Math.min(7,(rgb[i*3+1]/sum*12)|0);
    log[i]=Math.log(lum[i]+4);
    weight[i]=lum[i]>10?1:0;
  }
  const r=Math.max(1,Math.round(Math.max(w,h)*0.06));
  let shade=new Float32Array(n);
  const own=new Float64Array(64),count=new Float64Array(64),part=new Float32Array(n),used=new Float32Array(n);
  for(let turn=0;turn<8;turn++){
    own.fill(0);count.fill(0);
    for(let i=0;i<n;i++){own[kind[i]]+=(log[i]-shade[i])*weight[i];count[kind[i]]+=weight[i]}
    for(let k=0;k<64;k++)own[k]=count[k]?own[k]/count[k]:0;
    for(let i=0;i<n;i++){
      const rest=log[i]-own[kind[i]];
      // far off the others of its colour: print, not light
      used[i]=weight[i]&&(turn<2||Math.abs(rest-shade[i])<0.6)?1:0;
      part[i]=rest*used[i];
    }
    const top=sweep(sweep(part,w,h,r,"mean"),w,h,r,"mean");
    const under=sweep(sweep(used,w,h,r,"mean"),w,h,r,"mean");
    for(let i=0;i<n;i++)shade[i]=under[i]>1e-3?top[i]/under[i]:0;
  }
  return shade;
}
/*
  How the light falls on the picture. A text page is mostly pale, colourless paper, so it can be
  made evenly white. A cover has its own colours, so it is corrected more gently (coverLight).
*/
function analyse(img,asPaper){
  const m=smallRgb(img),w=m.width,h=m.height,n=w*h,long=Math.max(w,h);
  const lum=new Float32Array(n);
  for(let i=0;i<n;i++)lum[i]=m.rgb[i*3]*0.299+m.rgb[i*3+1]*0.587+m.rgb[i*3+2]*0.114;
  let paper=!!asPaper;
  if(!paper){
    const near=sweep(lum,w,h,Math.max(1,Math.round(long*0.04)),"max");
    let pale=0;
    for(let i=0;i<n;i++){
      const hi=Math.max(m.rgb[i*3],m.rgb[i*3+1],m.rgb[i*3+2]),lo=Math.min(m.rgb[i*3],m.rgb[i*3+1],m.rgb[i*3+2]);
      if(near[i]>80&&lum[i]>0.72*near[i]&&hi-lo<0.25*hi)pale++;
    }
    paper=pale>n*0.5;
  }
  if(!paper)return {width:w,height:h,lum,shade:coverLight(m.rgb,lum,w,h),paper};
  // the paper's brightness: print is filled in by the paper around it
  const r=Math.max(1,Math.round(long*0.035));
  let light=sweep(sweep(lum,w,h,r,"max"),w,h,r,"min");
  light=sweep(sweep(light,w,h,2,"mean"),w,h,2,"mean");
  return {width:w,height:h,light,lum,ref:Math.max(1,rank(light,0.9)),paper};
}
// the small map read at a place of the big picture, smoothly
function reader(map,mw,mh,w,h){
  const x0=new Int32Array(w),x1=new Int32Array(w),fx=new Float32Array(w);
  for(let x=0;x<w;x++){
    const s=Math.max(0,Math.min(mw-1,(x+0.5)*mw/w-0.5));
    x0[x]=s|0;x1[x]=Math.min(mw-1,x0[x]+1);fx[x]=s-x0[x];
  }
  return y=>{
    const s=Math.max(0,Math.min(mh-1,(y+0.5)*mh/h-0.5));
    const a=(s|0)*mw,b=Math.min(mh-1,(s|0)+1)*mw,fy=s-(s|0);
    return x=>{
      const top=map[a+x0[x]]*(1-fx[x])+map[a+x1[x]]*fx[x];
      const bot=map[b+x0[x]]*(1-fx[x])+map[b+x1[x]]*fx[x];
      return top*(1-fy)+bot*fy;
    };
  };
}
// how much each place has to be brightened, and the darkest ink to pull back to black
function correction(info,target){
  const {width:w,height:h,lum,paper}=info;
  const gain=new Float32Array(w*h),after=new Float32Array(w*h);
  if(paper){
    const {light,ref}=info;
    for(let i=0;i<w*h;i++){
      gain[i]=Math.max(0.9,Math.min(2.8,target/Math.max(light[i],ref*0.4,1)));
      after[i]=lum[i]*gain[i];
    }
    return {gain,black:Math.max(0,Math.min(50,rank(after,0.02)*0.8))};
  }
  const lit=rank(info.shade,0.9);
  for(let i=0;i<w*h;i++){
    gain[i]=Math.max(1,Math.min(1.8,Math.exp(lit-info.shade[i])));
    after[i]=lum[i]*gain[i];
  }
  // brighten a dim photo a little
  const top=rank(after,0.98);
  const lift=top>0&&top<235?Math.min(1.15,240/top):1;
  for(let i=0;i<w*h;i++)gain[i]*=lift;
  return {gain,black:0};
}
function sharpen(data,w,h,amount){
  const lum=new Float32Array(w*h),row=new Float32Array(w*h);
  for(let i=0,p=0;i<lum.length;i++,p+=4)lum[i]=data[p]*0.299+data[p+1]*0.587+data[p+2]*0.114;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x;
    row[i]=(lum[x?i-1:i]+lum[i]+lum[x<w-1?i+1:i])/3;
  }
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x,p=i*4;
    const d=(lum[i]-(row[y?i-w:i]+row[i]+row[y<h-1?i+w:i])/3)*amount;
    data[p]+=d;data[p+1]+=d;data[p+2]+=d;
  }
}
// black text on white: every place is compared with its own neighbourhood (Sauvola)
function threshold(g,w,h){
  const step=Math.max(1,Math.round(Math.max(w,h)/600));
  const cw=Math.ceil(w/step),ch=Math.ceil(h/step),W=cw+1;
  const sum=new Float64Array(W*(ch+1)),sq=new Float64Array(W*(ch+1)),num=new Float64Array(W*(ch+1));
  const cs=new Float64Array(cw*ch),cq=new Float64Array(cw*ch),cn=new Float64Array(cw*ch);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const c=((y/step)|0)*cw+((x/step)|0),v=g[y*w+x];
    cs[c]+=v;cq[c]+=v*v;cn[c]++;
  }
  for(let y=0;y<ch;y++)for(let x=0;x<cw;x++){
    const i=(y+1)*W+x+1,c=y*cw+x;
    sum[i]=cs[c]+sum[i-1]+sum[i-W]-sum[i-W-1];
    sq[i]=cq[c]+sq[i-1]+sq[i-W]-sq[i-W-1];
    num[i]=cn[c]+num[i-1]+num[i-W]-num[i-W-1];
  }
  const r=Math.max(2,Math.round(Math.max(cw,ch)/48));
  const t=new Float32Array(cw*ch);
  for(let y=0;y<ch;y++)for(let x=0;x<cw;x++){
    const x0=Math.max(0,x-r),x1=Math.min(cw,x+r+1),y0=Math.max(0,y-r),y1=Math.min(ch,y+r+1);
    const box=a=>a[y1*W+x1]-a[y0*W+x1]-a[y1*W+x0]+a[y0*W+x0];
    const n=box(num),mean=box(sum)/n,dev=Math.sqrt(Math.max(0,box(sq)/n-mean*mean));
    t[y*cw+x]=mean*(1+0.2*(dev/128-1));
  }
  const at=reader(t,cw,ch,w,h);
  const out=new Uint8ClampedArray(w*h);
  for(let y=0;y<h;y++){
    const line=at(y);
    for(let x=0;x<w;x++){
      const v=g[y*w+x];
      // solid ink stays black and bare paper stays white, whatever surrounds them
      out[y*w+x]=v<95?0:v>215?255:128+(v-line(x))*5;
    }
  }
  return out;
}
/*
  enhance(img, mode): mode is "color", "gray", "bw" or "original". The picture given is not changed;
  "original" hands it back exactly as it is.
*/
function enhance(img,mode){
  if(mode==="original"||MODES.indexOf(mode)<0)return img;
  const {data,width:w,height:h}=img;
  const target=mode==="gray"?240:244;
  const info=analyse(img,mode==="bw");
  const fix=correction(info,target);
  const at=reader(fix.gain,info.width,info.height,w,h);
  const black=fix.black,stretch=target/(target-black);
  const out=new Uint8ClampedArray(w*h*4);
  const plain=mode==="color"?null:new Float32Array(w*h);
  for(let y=0;y<h;y++){
    const line=at(y);
    for(let x=0;x<w;x++){
      const i=y*w+x,p=i*4,r=data[p],g=data[p+1],b=data[p+2];
      let k=line(x);
      if(plain){
        const v=((r*0.299+g*0.587+b*0.114)*k-black)*stretch;
        plain[i]=v<0?0:v>255?255:v;
        continue;
      }
      // the three colours grow together, so the hue of a cover is kept
      if(k>1){const hi=r>g?(r>b?r:b):(g>b?g:b);if(hi*k>255)k=Math.max(1,255/hi)}
      out[p]=(r*k-black)*stretch;out[p+1]=(g*k-black)*stretch;out[p+2]=(b*k-black)*stretch;out[p+3]=255;
    }
  }
  if(plain){
    const v=mode==="bw"?threshold(plain,w,h):plain;
    for(let i=0,p=0;i<v.length;i++,p+=4){out[p]=out[p+1]=out[p+2]=v[i];out[p+3]=255}
  }
  if(mode!=="bw")sharpen(out,w,h,mode==="color"?0.6:0.25);
  return {data:out,width:w,height:h};
}

const api={detectQuad,solveHomography,warpQuad,outputSize,realRatio,orderCorners,quadIsValid,quadArea,insetQuad,enhance,analyse,MODES};
if(typeof module!=="undefined"&&module.exports)module.exports=api;
root.KutadguCropCore=api;
})(typeof window!=="undefined"?window:typeof globalThis!=="undefined"?globalThis:{});
