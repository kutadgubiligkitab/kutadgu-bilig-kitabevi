const C=require("../admin-new-crop-core.js");
const assert=require("assert");
// synthetic photo: wooden background with stripes + clutter, a skewed book, optional low contrast
function photo(W,H,quad,opts){
  const o=opts||{};
  const data=new Uint8ClampedArray(W*H*4);
  const inQuad=(x,y,q)=>{let s=0;for(let i=0;i<4;i++){const a=q[i],b=q[(i+1)%4];const c=(b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0]);const sg=c>=0?1:-1;if(s&&sg!==s)return false;s=sg}return true};
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const i=(y*W+x)*4;
    let r=120+((x/6|0)%2?6:-6)+y*0.03,g=88+((x/6|0)%2?4:-4),b=60;
    if(o.clutter&&inQuad(x,y,o.clutter)){r=210;g=205;b=195}
    if(inQuad(x,y,quad)){r=o.low?150:40;g=o.low?112:95;b=o.low?80:100;
      // cover art stripes inside
      if(((x+y)/9|0)%7===0){r+=50;g+=40;b+=20}}
    data[i]=r;data[i+1]=g;data[i+2]=b;data[i+3]=255;
  }
  return {data,width:W,height:H};
}
let fails=0;
function test(n,f){try{f();console.log("PASS",n)}catch(e){fails++;console.error("FAIL",n,e.message)}}
const W=240,H=320;
const Q=[[62,52],[188,40],[205,262],[48,285]];
function err(res,Q){
  const px=res.corners.map(c=>[c[0]*W,c[1]*H]);
  return Math.max(...px.map((p,i)=>Math.hypot(p[0]-Q[i][0],p[1]-Q[i][1])));
}
test("finds a skewed book on a striped table",()=>{
  const r=C.detectQuad(photo(W,H,Q));
  assert.ok(r.found,"not found");
  assert.ok(err(r,Q)<8,"corner error "+err(r,Q));
});
test("ignores a bright object lying near the book",()=>{
  const r=C.detectQuad(photo(W,H,Q,{clutter:[[8,8],[40,6],[42,34],[10,36]],low:false}));
  assert.ok(r.found);assert.ok(err(r,Q)<10,"error "+err(r,Q));
});
test("low contrast still gives corners or a safe fallback",()=>{
  const r=C.detectQuad(photo(W,H,Q,{low:true}));
  assert.ok(r.corners.length===4);
  if(!r.found)assert.deepStrictEqual(r.corners,C.insetQuad());
});
test("empty table gives the edges of the picture, not nonsense",()=>{
  const flat={data:new Uint8ClampedArray(W*H*4).fill(128),width:W,height:H};
  const r=C.detectQuad(flat);
  assert.strictEqual(r.found,false);
  assert.deepStrictEqual(r.corners,[[0,0],[1,0],[1,1],[0,1]]);
});
test("homography maps the corners exactly",()=>{
  const H8=C.solveHomography([[0,0],[100,0],[100,150],[0,150]],Q);
  const map=(x,y)=>{const d=H8[6]*x+H8[7]*y+1;return [(H8[0]*x+H8[1]*y+H8[2])/d,(H8[3]*x+H8[4]*y+H8[5])/d]};
  [[0,0],[100,0],[100,150],[0,150]].forEach((p,i)=>{const m=map(...p);assert.ok(Math.hypot(m[0]-Q[i][0],m[1]-Q[i][1])<1e-6)});
});
test("warp straightens the book into a flat rectangle",()=>{
  const img=photo(W,H,Q);
  const out=C.warpQuad(img,Q,1600);
  // every sampled pixel inside the straightened result must be book colour (dark), none of the table
  let table=0;
  for(let y=2;y<out.height-2;y++)for(let x=2;x<out.width-2;x++){const i=(y*out.width+x)*4;if(out.data[i]>100&&out.data[i+2]<75)table++}
  assert.ok(table<out.width*out.height*0.01,"table pixels "+table);
  const exp=C.outputSize(Q,1600,img);assert.strictEqual(out.width,exp.width);assert.strictEqual(out.height,exp.height);
});
test("output never exceeds 1600 on the long side and is never enlarged",()=>{
  const big=[[0,0],[4000,0],[4000,5000],[0,5000]];
  const s=C.outputSize(big,1600);assert.strictEqual(Math.max(s.width,s.height),1600);
  const small=C.outputSize([[0,0],[300,0],[300,400],[0,400]],1600);assert.deepStrictEqual(small,{width:300,height:400});
});
test("corner order and validity",()=>{
  const o=C.orderCorners([Q[2],Q[0],Q[3],Q[1]]);
  assert.deepStrictEqual(o,Q);
  assert.ok(C.quadIsValid(Q,100));
  assert.ok(!C.quadIsValid([Q[0],Q[2],Q[1],Q[3]],100),"bow-tie accepted");
  assert.ok(!C.quadIsValid([[0,0],[1,0],[1,1],[0,1]],100),"tiny accepted");
});
test("speed: detect on 320px and warp to 1600px",()=>{
  const t0=Date.now();C.detectQuad(photo(240,320,Q));const d=Date.now()-t0;
  const big=photo(1200,1600,Q.map(p=>[p[0]*5,p[1]*5]));
  const t1=Date.now();C.warpQuad(big,Q.map(p=>[p[0]*5,p[1]*5]),1600);const w=Date.now()-t1;
  console.log("  detect ms",d,"warp ms",w);
  assert.ok(d<600&&w<3000);
});
// a book 1 wide and 1.5 high, turned away from the camera, seen through a lens of focal length f
function shot(W,H,tx,ty,f){
  return [[-0.5,-0.75],[0.5,-0.75],[0.5,0.75],[-0.5,0.75]].map(([x,y])=>{
    const y1=y*Math.cos(tx),z1=y*Math.sin(tx);
    const x2=x*Math.cos(ty)+z1*Math.sin(ty),z2=-x*Math.sin(ty)+z1*Math.cos(ty)+2.6;
    return [W/2+f*x2/z2,H/2+f*y1/z2];
  });
}
test("a book seen at an angle keeps its real proportions",()=>{
  for(const [tx,ty,f] of [[0.6,0,3000],[0,0.6,3000],[0.55,0.4,2400],[0.5,-0.35,3000],[0.5,0.45,4200],[0,0,3000]]){
    const s=C.outputSize(shot(3000,4000,tx,ty,f),2400,{width:3000,height:4000});
    const r=s.height/s.width;
    assert.ok(Math.abs(r-1.5)<0.08,"tilt "+tx+"/"+ty+" gave "+r.toFixed(3));
    assert.ok(Math.max(s.width,s.height)<=2400);
  }
});
// a page of paper with lines of "text", lit unevenly and crossed by a shadow
function page(W,H){
  const data=new Uint8ClampedArray(W*H*4);
  const ink=(x,y)=>y%24<6&&x>W*0.1&&x<W*0.9&&y>H*0.1&&y<H*0.9&&(x/9|0)%5!==0;
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const shade=(1-0.3*x/W)*(x+y>W*0.9?0.6:1);
    const base=ink(x,y)?[55,50,48]:[222,214,200];
    const i=(y*W+x)*4;
    data[i]=base[0]*shade;data[i+1]=base[1]*shade;data[i+2]=base[2]*shade;data[i+3]=255;
  }
  return {data,width:W,height:H,ink};
}
function spread(out,ink){
  let paperLo=255,paperHi=0,inkHi=0;
  for(let y=4;y<out.height-4;y+=3)for(let x=4;x<out.width-4;x+=3){
    // leave out the letter edges and the thin band along the shadow's border
    if(ink(x,y-2)!==ink(x,y+2)||ink(x-2,y)!==ink(x+2,y))continue;
    if(Math.abs(x+y-out.width*0.9)<24)continue;
    const v=out.data[(y*out.width+x)*4+1];
    if(ink(x,y))inkHi=Math.max(inkHi,v);else{paperLo=Math.min(paperLo,v);paperHi=Math.max(paperHi,v)}
  }
  return {paperLo,paperHi,inkHi};
}
test("shadows on a text page are removed in every look",()=>{
  const img=page(600,800),before=img.data.slice();
  assert.ok(C.analyse(img).paper,"a text page was not seen as paper");
  for(const mode of ["color","gray","bw"]){
    const s=spread(C.enhance(img,mode),img.ink);
    assert.ok(s.paperLo>=200,mode+" paper still dark "+s.paperLo);
    assert.ok(s.inkHi<=110,mode+" ink too pale "+s.inkHi);
  }
  assert.deepStrictEqual(img.data,before,"the input picture was changed");
});
test("black and white leaves only black and white, gray leaves no colour",()=>{
  const img=page(600,800);
  const bw=C.enhance(img,"bw").data,g=C.enhance(img,"gray").data;
  let middle=0;
  for(let i=0;i<bw.length;i+=4){if(bw[i]>30&&bw[i]<225)middle++;assert.ok(g[i]===g[i+1]&&g[i+1]===g[i+2])}
  assert.ok(middle<bw.length/4*0.03,"grey pixels "+middle);
});
test("the original look changes nothing",()=>{
  const img=page(120,160);
  assert.strictEqual(C.enhance(img,"original"),img);
});
test("a coloured cover keeps its colours",()=>{
  const W=400,H=600,data=new Uint8ClampedArray(W*H*4);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const i=(y*W+x)*4;
    const c=y<H*0.45?[20,70,60]:y<H*0.55?[225,200,130]:[130,30,35];
    data[i]=c[0];data[i+1]=c[1];data[i+2]=c[2];data[i+3]=255;
  }
  const img={data,width:W,height:H};
  assert.ok(!C.analyse(img).paper,"a cover was taken for paper");
  const out=C.enhance(img,"color").data;
  for(const [x,y] of [[200,100],[200,300],[200,500]]){
    const i=(y*W+x)*4,was=[data[i],data[i+1],data[i+2]],now=[out[i],out[i+1],out[i+2]];
    const mw=Math.max(...was),mn=Math.max(...now);
    // never washed out: the same hue, and no more than 1.7 times as bright
    was.forEach((v,c)=>assert.ok(Math.abs(v/mw-now[c]/mn)<0.05,"hue moved "+was+" -> "+now));
    assert.ok(mn<=mw*1.7+2,"washed out "+was+" -> "+now);
  }
});
test("a soft shadow on a coloured cover is lifted without flattening the design",()=>{
  const W=600,H=900,data=new Uint8ClampedArray(W*H*4);
  const base=(x,y)=>y<H*0.45?[30,105,90]:y<H*0.55?[225,200,130]:[150,40,45];
  // the shadow of a hand coming in from the left, with a soft edge
  const shade=x=>0.62+0.38*Math.max(0,Math.min(1,(x-W*0.3)/(W*0.25)));
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const i=(y*W+x)*4,c=base(x,y),k=shade(x);
    data[i]=c[0]*k;data[i+1]=c[1]*k;data[i+2]=c[2]*k;data[i+3]=255;
  }
  const out=C.enhance({data,width:W,height:H},"color").data;
  const lum=(d,x,y)=>{const i=(y*W+x)*4;return d[i]*0.299+d[i+1]*0.587+d[i+2]*0.114};
  for(const y of [200,700]){
    const before=lum(data,60,y)/lum(data,540,y),after=lum(out,60,y)/lum(out,540,y);
    assert.ok(after>0.82,"shadow stays at row "+y+": "+before.toFixed(2)+" -> "+after.toFixed(2));
  }
  // the gold band stays clearly brighter than the two dark panels
  assert.ok(lum(out,540,450)>lum(out,540,200)*1.7&&lum(out,540,450)>lum(out,540,700)*2);
});
test("speed: every look on a 2400px page",()=>{
  const img=page(1800,2400);
  for(const mode of ["color","gray","bw"]){
    const t=Date.now();C.enhance(img,mode);const ms=Date.now()-t;
    console.log("  ",mode,"ms",ms);
    assert.ok(ms<4000);
  }
});
if(fails){process.exit(1)}console.log("all passed");
