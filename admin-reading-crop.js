(function(root,factory){
  "use strict";
  const api=factory(root);
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.KutadguReadingCrop=api;
})(typeof self!=="undefined"?self:this,function(root){
  "use strict";
  // Cropping the cover of a reading book that is not in the shop: a scanned cover often has white or grey strips around
  // it. Only the cover picture is cut; the PDF and the book's pages are never touched. This file holds the frame's maths
  // (no page, so it is tested on its own) and the crop screen. A frame is {x,y,w,h} as fractions of the cover page.
  const FULL={x:0,y:0,w:1,h:1};
  const MIN_SIDE=0.2;          // the frame is never narrower or lower than this part of the picture
  const MAX_TRIM=0.35;         // more than this from one side is not a strip around a cover
  const MIN_AREA=0.4;
  const PLAIN_SHARE=0.98,PLAIN_TOL=20,NEUTRAL=34,EDGE_SHARE=0.6;
  const TXT={title:"مۇقاۋىنى كېسىش",hint:"بۇلۇڭ ياكى يان سىزىقنى سۆرەپ توغرىلاڭ. ئىچىنى سۆرىسىڭىز رامكا يۆتكىلىدۇ.",
    save:"ساقلاش",cancel:"بىكار قىلىش",reset:"ئەسلىگە قايتۇرۇش"};

  const isFull=r=>!r||(r.x<0.002&&r.y<0.002&&r.w>0.996&&r.h>0.996);
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));

  // ------------------------------------------------------------------ finding the cover inside the plain strips
  // Looks from each side inwards for lines that are one white, grey or black tone from end to end. A side is trimmed only
  // where the strip clearly ends at an edge running along that side (most of the following line differs from it), so a
  // white cover with text on it is left whole. `img` is {data,width,height} (RGBA).
  function detectFrame(img){
    const {data,width:W,height:H}=img;
    if(!data||W<40||H<40)return Object.assign({},FULL);
    const size=W*H,lum=new Float32Array(size),chroma=new Float32Array(size);
    for(let i=0,p=0;i<size;i++,p+=4){
      const r=data[p],g=data[p+1],b=data[p+2];
      lum[i]=r*0.299+g*0.587+b*0.114;chroma[i]=Math.max(r,g,b)-Math.min(r,g,b);
    }
    const bounds={left:0,top:0,right:0,bottom:0};   // lines trimmed from each side
    // the pixels of the k-th line from a side, between the other two sides, without the messy corners
    function line(side,k){
      const across=side==="left"||side==="right";
      let from=across?bounds.top:bounds.left,to=across?H-bounds.bottom:W-bounds.right;
      const skip=Math.round((to-from)*0.04);from+=skip;to-=skip;
      const out=[];
      for(let t=from;t<to;t++){
        const x=across?(side==="left"?k:W-1-k):t,y=across?t:(side==="top"?k:H-1-k);
        out.push(y*W+x);
      }
      return out;
    }
    const median=(list,of)=>{const v=list.map(i=>of[i]).sort((a,b)=>a-b);return v.length?v[v.length>>1]:0};
    function plain(list){
      const l=median(list,lum),c=median(list,chroma);
      if(!list.length||c>NEUTRAL)return null;
      let same=0;
      for(const i of list)if(Math.abs(lum[i]-l)<=PLAIN_TOL&&chroma[i]<=NEUTRAL+10)same++;
      return same/list.length>=PLAIN_SHARE?{l,c}:null;
    }
    const differs=(list,tone)=>{
      let n=0;
      for(const i of list)if(Math.abs(lum[i]-tone.l)>PLAIN_TOL||Math.abs(chroma[i]-tone.c)>24)n++;
      return list.length?n/list.length:0;
    };
    function trim(side){
      const across=side==="left"||side==="right",length=across?W:H,limit=Math.floor(length*MAX_TRIM);
      let k=0,tone=null;
      for(;k<=limit;k++){const t=plain(line(side,k));if(!t)break;tone=t}
      if(!k||k>limit)return 0;
      // an edge: within a few lines most of the line is something else, and it stays so
      const reach=Math.max(4,Math.round(length*0.04));
      let edge=false;
      for(let j=k;j<k+reach&&!edge;j++)edge=differs(line(side,j),tone)>=EDGE_SHARE;
      if(!edge||differs(line(side,k+reach),tone)<EDGE_SHARE)return 0;
      return k+1;               // one line more, past the blurred edge
    }
    // a strip on one side can hide the strip on another, so the sides are looked at again within what is left
    for(let pass=0;pass<3;pass++){
      let changed=false;
      for(const side of ["left","right","top","bottom"]){
        if(bounds[side])continue;
        const k=trim(side);
        if(k){bounds[side]=k;changed=true}
      }
      if(!changed)break;
    }
    const rect={x:bounds.left/W,y:bounds.top/H,w:(W-bounds.left-bounds.right)/W,h:(H-bounds.top-bounds.bottom)/H};
    return rect.w*rect.h<MIN_AREA?Object.assign({},FULL):rect;
  }

  // ------------------------------------------------------------------ the frame under a finger or a mouse
  // What a press at (px,py) takes hold of, for a frame given in the same pixels: a corner ("nw"…), a side anywhere along
  // it ("n"…), the inside ("move") or nothing. `reach` is how far outside a line still counts; inside it never takes more
  // than a quarter of the frame, so there is always room to move it.
  function hit(box,px,py,reach){
    const inX=Math.min(reach,box.w/4),inY=Math.min(reach,box.h/4),x1=box.x+box.w,y1=box.y+box.h;
    if(px<box.x-reach||px>x1+reach||py<box.y-reach||py>y1+reach)return null;
    const w=px<=box.x+inX,e=px>=x1-inX,n=py<=box.y+inY,s=py>=y1-inY;
    const mode=(n?"n":s?"s":"")+(w?"w":e?"e":"");
    if(mode)return mode;
    return "move";
  }
  // The frame after dragging `mode` by (dx,dy), all in fractions; it stays inside the picture and never below MIN_SIDE.
  function drag(rect,mode,dx,dy){
    let x0=rect.x,y0=rect.y,x1=rect.x+rect.w,y1=rect.y+rect.h;
    if(mode==="move"){
      const mx=clamp(dx,-x0,1-x1),my=clamp(dy,-y0,1-y1);
      return {x:x0+mx,y:y0+my,w:rect.w,h:rect.h};
    }
    if(mode.indexOf("w")>=0)x0=clamp(x0+dx,0,x1-MIN_SIDE);
    if(mode.indexOf("e")>=0)x1=clamp(x1+dx,x0+MIN_SIDE,1);
    if(mode.indexOf("n")>=0)y0=clamp(y0+dy,0,y1-MIN_SIDE);
    if(mode.indexOf("s")>=0)y1=clamp(y1+dy,y0+MIN_SIDE,1);
    return {x:x0,y:y0,w:x1-x0,h:y1-y0};
  }

  // ------------------------------------------------------------------ the crop screen
  const CURSOR={nw:"nwse-resize",se:"nwse-resize",ne:"nesw-resize",sw:"nesw-resize",n:"ns-resize",s:"ns-resize",w:"ew-resize",e:"ew-resize",move:"move"};
  /**
   * Shows the picture with the frame on it. opts: url (the cover page), rect (where the frame starts).
   * Returns {result, close}: result resolves to the saved frame, or null when the owner cancels (nothing changes).
   */
  function open(opts){
    const doc=root.document,screen=doc.createElement("div");
    screen.className="rc";screen.setAttribute("role","dialog");screen.setAttribute("aria-modal","true");screen.setAttribute("aria-label",TXT.title);screen.dir="rtl";
    screen.innerHTML='<h3>'+TXT.title+'</h3><p class="rc-hint">'+TXT.hint+'</p>'+
      '<div class="rc-stage" data-rc="stage"><div class="rc-wrap" data-rc="wrap" dir="ltr"><img alt="" data-rc="img" draggable="false">'+
      '<div class="rc-shade" aria-hidden="true"><i data-rc="shade"></i></div>'+
      '<div class="rc-frame" data-rc="frame" aria-hidden="true"><b class="nw"></b><b class="ne"></b><b class="sw"></b><b class="se"></b></div></div></div>'+
      '<div class="rc-bar"><button type="button" class="rc-btn rc-main" data-rc="save">'+TXT.save+'</button>'+
      '<button type="button" class="rc-btn" data-rc="reset">'+TXT.reset+'</button>'+
      '<button type="button" class="rc-btn" data-rc="cancel">'+TXT.cancel+'</button></div>';
    const q=name=>screen.querySelector('[data-rc="'+name+'"]');
    const stage=q("stage"),img=q("img"),wrap=q("wrap"),frame=q("frame"),shade=q("shade");
    let rect=Object.assign({},opts.rect||FULL),held=null,done=false,resolve;
    const result=new Promise(res=>{resolve=res});
    const pct=v=>(v*100)+"%";
    function paint(){
      for(const el of [frame,shade]){el.style.left=pct(rect.x);el.style.top=pct(rect.y);el.style.width=pct(rect.w);el.style.height=pct(rect.h)}
      frame.setAttribute("data-rect",[rect.x,rect.y,rect.w,rect.h].map(v=>v.toFixed(4)).join(","));
    }
    // the picture as large as the space allows, never distorted
    function fit(){
      const w=img.naturalWidth,h=img.naturalHeight,space=stage.getBoundingClientRect();
      if(!w||!h)return;
      const scale=Math.min((space.width-48)/w,(space.height-48)/h);
      wrap.style.width=Math.max(1,w*scale)+"px";wrap.style.height=Math.max(1,h*scale)+"px";
    }
    function at(ev){
      const b=wrap.getBoundingClientRect();
      return {x:ev.clientX-b.left,y:ev.clientY-b.top,w:b.width,h:b.height};
    }
    const holds=ev=>{const p=at(ev);return hit({x:rect.x*p.w,y:rect.y*p.h,w:rect.w*p.w,h:rect.h*p.h},p.x,p.y,ev.pointerType==="mouse"?14:28)};
    stage.addEventListener("pointerdown",ev=>{
      if(held||ev.button>0)return;
      const mode=holds(ev);
      if(!mode)return;
      ev.preventDefault();
      held={id:ev.pointerId,mode,x:ev.clientX,y:ev.clientY,rect};
      try{stage.setPointerCapture(ev.pointerId)}catch(e){}
    });
    stage.addEventListener("pointermove",ev=>{
      if(!held){stage.style.cursor=CURSOR[holds(ev)]||"default";return}
      if(ev.pointerId!==held.id)return;
      const p=at(ev);
      rect=drag(held.rect,held.mode,(ev.clientX-held.x)/p.w,(ev.clientY-held.y)/p.h);
      paint();
    });
    const drop=ev=>{if(held&&ev.pointerId===held.id)held=null};
    stage.addEventListener("pointerup",drop);
    stage.addEventListener("pointercancel",drop);
    function close(value){
      if(done)return;
      done=true;
      doc.removeEventListener("keydown",key,true);
      root.removeEventListener("resize",fit);
      screen.remove();
      resolve(value===undefined?null:value);
    }
    function key(ev){if(ev.key==="Escape"){ev.preventDefault();ev.stopPropagation();close(null)}}
    screen.addEventListener("click",ev=>{
      const b=ev.target.closest&&ev.target.closest("button[data-rc]");if(!b)return;
      const act=b.getAttribute("data-rc");
      if(act==="save")close(isFull(rect)?Object.assign({},FULL):rect);
      else if(act==="reset"){rect=Object.assign({},FULL);paint()}
      else if(act==="cancel")close(null);
    });
    doc.addEventListener("keydown",key,true);
    root.addEventListener("resize",fit);
    img.onload=()=>{fit();paint()};
    img.src=opts.url;
    doc.body.appendChild(screen);
    paint();
    q("cancel").focus();
    return {result,close:()=>close(null)};
  }

  return {detectFrame,hit,drag,isFull,open,FULL,MIN_SIDE,TXT};
});
