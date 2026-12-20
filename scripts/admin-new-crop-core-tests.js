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
test("empty table gives the safe inset quad, not nonsense",()=>{
  const flat={data:new Uint8ClampedArray(W*H*4).fill(128),width:W,height:H};
  const r=C.detectQuad(flat);
  assert.strictEqual(r.found,false);
  assert.deepStrictEqual(r.corners,C.insetQuad());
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
  const exp=C.outputSize(Q,1600);assert.strictEqual(out.width,exp.width);assert.strictEqual(out.height,exp.height);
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
if(fails){process.exit(1)}console.log("all passed");
