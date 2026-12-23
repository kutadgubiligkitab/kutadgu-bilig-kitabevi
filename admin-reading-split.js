(function(root,factory){
  "use strict";
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.KutadguReadingSplit=api;
})(typeof self!=="undefined"?self:this,function(){
  "use strict";
  // Double pages: a landscape PDF page made for printing that holds two A5 pages side by side. These are the rules of
  // tools/reading-prepare/split.py, run in the browser for the preview before upload: change both together.
  // A page is cut only when there is a clean blank line near the middle AND the two halves show the same page.
  // Images are {d: Uint8Array of grey levels, w, h}.
  const LANDSCAPE_RATIO=1.2,ANALYSIS_WIDTH=1200,GUTTER_BAND=0.08,INK_DIFF=40,BLANK_COLUMN=0.002,EDGE=0.02,RING=0.02,RING_INK=0.01;
  const CELL_ROWS=12,CELL_COLS=8,MAX_UNMATCHED=0.08,MAX_CELL_UNMATCHED=0.012,MAX_GRAY=12,MAX_CELL_GRAY=40,MAX_SHIFT=4,PAD=0.02;

  const isLandscape=(width,height)=>width/height>=LANDSCAPE_RATIO;
  // the same grey as the preparation runner (ITU-R 601)
  function grayFromRGBA(data,width,height){
    const d=new Uint8Array(width*height);
    for(let i=0,j=0;i<d.length;i++,j+=4)d[i]=(data[j]*19595+data[j+1]*38470+data[j+2]*7471+32768)>>16;
    return {d,w:width,h:height};
  }
  function medianOf(hist,count){
    const at=k=>{let seen=0;for(let v=0;v<256;v++){seen+=hist[v];if(seen>k)return v}return 255};
    return (at((count-1)>>1)+at(count>>1))/2;
  }
  function background(g){
    const hist=new Float64Array(256);
    for(let i=0;i<g.d.length;i++)hist[g.d[i]]++;
    return medianOf(hist,g.d.length);
  }
  function crop(g,x0,y0,x1,y1){
    const w=x1-x0,h=y1-y0,d=new Uint8Array(w*h);
    for(let y=0;y<h;y++)d.set(g.d.subarray((y0+y)*g.w+x0,(y0+y)*g.w+x1),y*w);
    return {d,w,h};
  }
  // The column to cut at, or null when no clean blank line runs through the middle band.
  function findGutter(g){
    const bg=background(g),top=Math.floor(g.h*EDGE),rows=g.h-2*top;
    const lo=Math.floor(g.w*(0.5-GUTTER_BAND)),hi=Math.ceil(g.w*(0.5+GUTTER_BAND)),runs=[];
    const hist=new Float64Array(256);
    let start=null;
    for(let x=lo;x<=hi;x++){
      let blank=false;
      if(x<hi){
        hist.fill(0);
        for(let y=top;y<g.h-top;y++)hist[g.d[y*g.w+x]]++;
        const med=medianOf(hist,rows);
        let odd=0;
        for(let v=0;v<256;v++)if(Math.abs(v-med)>INK_DIFF)odd+=hist[v];
        blank=odd/rows<=BLANK_COLUMN&&(med>=225||Math.abs(med-bg)<=INK_DIFF);
      }
      if(blank&&start===null)start=x;
      else if(!blank&&start!==null){runs.push([start,x]);start=null}
    }
    if(!runs.length)return null;
    const mid=g.w/2;
    if(runs.some(r=>r[0]<=mid&&mid<=r[1]))return Math.round(mid);
    const near=r=>Math.abs((r[0]+r[1])/2-mid);
    const best=runs.reduce((a,r)=>near(r)<near(a)?r:a);
    return Math.floor((best[0]+best[1])/2);
  }
  function inkMask(g,level){
    const d=new Uint8Array(g.d.length);
    for(let i=0;i<d.length;i++)d[i]=Math.abs(g.d[i]-level)>INK_DIFF?1:0;
    return {d,w:g.w,h:g.h};
  }
  // [x0,y0,x1,y1] of the rows and columns holding at least two content pixels, or null
  function boundingBox(m){
    const rows=new Uint32Array(m.h),cols=new Uint32Array(m.w);
    for(let y=0,i=0;y<m.h;y++)for(let x=0;x<m.w;x++,i++)if(m.d[i]){rows[y]++;cols[x]++}
    let x0=-1,y0=-1,x1=0,y1=0;
    for(let y=0;y<m.h;y++)if(rows[y]>=2){if(y0<0)y0=y;y1=y+1}
    for(let x=0;x<m.w;x++)if(cols[x]>=2){if(x0<0)x0=x;x1=x+1}
    return x0<0||y0<0?null:[x0,y0,x1,y1];
  }
  function dilate(m,r){
    let out=m.d;
    for(const step of [m.w,1]){
      const grown=out.slice(),line=step===1?m.w:m.h;
      for(let i=0;i<out.length;i++){
        if(!out[i])continue;
        const at=step===1?i%m.w:Math.floor(i/m.w);
        for(let d=1;d<=r;d++){
          if(at+d<line)grown[i+d*step]=1;
          if(at-d>=0)grown[i-d*step]=1;
        }
      }
      out=grown;
    }
    return {d:out,w:m.w,h:m.h};
  }
  // The h x w window of `a` starting at (y,x); what lies outside `a` is `fill`.
  function windowOf(a,y,x,h,w,fill){
    const d=new Uint8Array(w*h);
    if(fill)d.fill(fill);
    const ys=Math.max(0,y),xs=Math.max(0,x),ye=Math.min(a.h,y+h),xe=Math.min(a.w,x+w);
    if(ye>ys&&xe>xs)for(let r=ys;r<ye;r++)d.set(a.d.subarray(r*a.w+xs,r*a.w+xe),(r-y)*w+(xs-x));
    return {d,w,h};
  }
  function blur(g){
    const d=new Float32Array(g.w*g.h);
    for(let y=0;y<g.h;y++)for(let x=0;x<g.w;x++){
      let sum=0;
      for(let dy=-1;dy<=1;dy++){
        const yy=Math.min(g.h-1,Math.max(0,y+dy))*g.w;
        sum+=g.d[yy+Math.max(0,x-1)]+g.d[yy+x]+g.d[yy+Math.min(g.w-1,x+1)];
      }
      d[y*g.w+x]=sum/9;
    }
    return d;
  }
  // n cells over `length`, the first ones one longer when it does not divide evenly
  function cells(length,n){
    const base=Math.floor(length/n),extra=length%n,out=[];
    for(let i=0,at=0;i<n;i++){const size=base+(i<extra?1:0);out.push([at,at+size]);at+=size}
    return out;
  }
  // Do the two halves show the same page?
  function sameHalves(leftHalf,rightHalf,bg){
    const inner=g=>crop(g,Math.floor(g.w*EDGE),Math.floor(g.h*EDGE),g.w-Math.floor(g.w*EDGE),g.h-Math.floor(g.h*EDGE));
    const left=inner(leftHalf),right=inner(rightHalf),level=Math.floor(bg);
    const lm=inkMask(left,level),rm=inkMask(right,level),lb=boundingBox(lm),rb=boundingBox(rm);
    if(!lb||!rb)return !lb&&!rb;
    const halfW=Math.max(left.w,right.w),halfH=Math.max(left.h,right.h);
    if(Math.abs((lb[2]-lb[0])-(rb[2]-rb[0]))>0.03*halfW||Math.abs((lb[3]-lb[1])-(rb[3]-rb[1]))>0.03*halfH)return false;
    // the common size of the two content boxes, less a rim of MAX_SHIFT pixels
    const commonW=Math.min(lb[2]-lb[0],rb[2]-rb[0]),commonH=Math.min(lb[3]-lb[1],rb[3]-rb[1]);
    let r=MAX_SHIFT,h=commonH-2*r,w=commonW-2*r;
    if(h<1||w<1){r=0;h=commonH;w=commonW}
    const top=rb[1]+r,side=rb[0]+r;
    const b=windowOf(rm,top,side,h,w,0).d,bd=windowOf(dilate(rm,2),top,side,h,w,0).d,ld=dilate(lm,2);
    let best=null;
    for(let dy=-MAX_SHIFT;dy<=MAX_SHIFT;dy++)for(let dx=-MAX_SHIFT;dx<=MAX_SHIFT;dx++){
      const y=lb[1]+r+dy,x=lb[0]+r+dx;
      let unmatched=0,exact=0;
      for(let row=0;row<h;row++){
        const ay=y+row,inside=ay>=0&&ay<lm.h;
        for(let col=0,i=row*w;col<w;col++,i++){
          const ax=x+col,ok=inside&&ax>=0&&ax<lm.w,a=ok?lm.d[ay*lm.w+ax]:0;
          if((a&&!bd[i])||(b[i]&&!(ok&&ld.d[ay*lm.w+ax])))unmatched++;
          if(a!==b[i])exact++;
        }
      }
      // many shifts can match within the dilation: the exact pixels decide between them
      if(!best||unmatched<best.n||(unmatched===best.n&&exact<best.exact))best={n:unmatched,exact,y,x};
    }
    const a=windowOf(lm,best.y,best.x,h,w,0).d,near=windowOf(ld,best.y,best.x,h,w,0).d;
    let ink=0;
    const unmatched=new Uint8Array(w*h);
    for(let i=0;i<w*h;i++){if(a[i]||b[i])ink++;unmatched[i]=(a[i]&&!bd[i])||(b[i]&&!near[i])?1:0}
    if(best.n/Math.max(1,ink)>MAX_UNMATCHED)return false;
    const paper=Math.min(255,Math.max(0,Math.round(bg)));
    const la=blur(windowOf(left,best.y,best.x,h,w,paper)),ra=blur(windowOf(right,top,side,h,w,paper));
    const diff=new Float32Array(w*h);
    let total=0;
    for(let i=0;i<w*h;i++){diff[i]=Math.abs(la[i]-ra[i]);total+=diff[i]}
    if(total/(w*h)>MAX_GRAY)return false;
    const cellArea=left.w*left.h/(CELL_ROWS*CELL_COLS);
    const rows=cells(h,Math.max(1,Math.round(CELL_ROWS*h/left.h))),cols=cells(w,Math.max(1,Math.round(CELL_COLS*w/left.w)));
    for(const [y0,y1] of rows)for(const [x0,x1] of cols){
      let miss=0,sum=0;
      for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){miss+=unmatched[y*w+x];sum+=diff[y*w+x]}
      if(miss/cellArea>MAX_CELL_UNMATCHED||sum/((y1-y0)*(x1-x0))>MAX_CELL_GRAY)return false;
    }
    return true;
  }
  // [x0,y0,x1,y1] of the content as fractions of the half; null when the art runs to the edges (not to be trimmed)
  function contentBox(half,bg){
    const m=inkMask(half,Math.floor(bg)),ry=Math.max(1,Math.floor(m.h*RING)),rx=Math.max(1,Math.floor(m.w*RING));
    let ink=0,total=0;
    for(let y=0;y<m.h;y++){
      const edgeRow=y<ry||y>=m.h-ry;
      for(let x=0;x<m.w;x++){
        if(!edgeRow&&x>=rx&&x<m.w-rx)continue;
        ink+=m.d[y*m.w+x];total++;
      }
    }
    if(ink/total>RING_INK)return null;
    const box=boundingBox(m);
    if(!box)return [0.5,0.5,0.5,0.5];
    return [box[0]/m.w,box[1]/m.h,box[2]/m.w,box[3]/m.h];
  }
  // What to do with one landscape page: {cut:true,at,box} or {cut:false,why}.
  function analyze(g){
    const at=findGutter(g);
    if(at===null)return {cut:false,why:"no_gutter"};
    const left=crop(g,0,0,at,g.h),right=crop(g,at,0,g.w,g.h),bg=background(g);
    if(!sameHalves(left,right,bg))return {cut:false,why:"different"};
    return {cut:true,at:at/g.w,box:contentBox(right,bg)};
  }
  // {width,y0,y1} of the part kept of every half: one size for the whole book. `aspect` is half width / half height.
  function bookWindow(boxes,aspect){
    const a=aspect||1,real=boxes.filter(b=>b&&b[2]>b[0]&&b[3]>b[1]);
    if(!real.length)return {width:1,y0:0,y1:1};
    const width=Math.min(1,Math.max(...real.map(b=>b[2]-b[0]))+2*PAD);
    const y0=Math.max(0,Math.min(...real.map(b=>b[1]))-PAD*a),y1=Math.min(1,Math.max(...real.map(b=>b[3]))+PAD*a);
    if(width>0.97&&y1-y0>0.97)return {width:1,y0:0,y1:1};
    return {width,y0,y1};
  }
  // The part of the landscape page that becomes the book page, as fractions [x0,y0,x1,y1] of the whole page.
  function region(result,win){
    const at=result.at,box=result.box;
    if(!box)return [at,0,1,1];
    const x0=Math.min(Math.max(0,(box[0]+box[2])/2-win.width/2),1-win.width);
    return [at+x0*(1-at),win.y0,at+(x0+win.width)*(1-at),win.y1];
  }
  return {LANDSCAPE_RATIO,ANALYSIS_WIDTH,isLandscape,grayFromRGBA,findGutter,analyze,bookWindow,region};
});
