(function(root,factory){
  "use strict";
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.KutadguReadingSplit=api;
})(typeof self!=="undefined"?self:this,function(){
  "use strict";
  // Double pages: a landscape PDF page made for printing that holds two A5 pages side by side. This is the rule of
  // tools/reading-prepare/split.py, run in the browser for the preview before upload: change both together.
  // Every landscape page (after its rotation) is cut exactly in the middle and its LEFT half is the book page. A half
  // that is not A5 gets white strips; it is never cropped or stretched.
  const LEFT_HALF=[0,0,0.5,1];   // x0, y0, x1, y1 as fractions of the page
  const A5=148/210,TOLERANCE=0.01;
  // A sheet with two book pages side by side is clearly wider than it is tall (two A5 pages: 1.41). A square page of a
  // children's book, also one scanned a little wider than tall, is one page and is never cut.
  const DOUBLE_RATIO=1.1;

  const isLandscape=(width,height)=>width>height*DOUBLE_RATIO;
  // [width,height] of the page a kept half of this size is placed on
  function a5Page(width,height){
    const ratio=width/height;
    if(Math.abs(ratio/A5-1)<=TOLERANCE)return [width,height];
    return ratio>A5?[width,width/A5]:[height*A5,height];
  }
  return {LEFT_HALF,isLandscape,a5Page};
});
