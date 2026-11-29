(function(root){
"use strict";

/*
  New cover and gallery uploads only.
  Longest edge 1600px: the lightbox never draws wider than 760 CSS pixels
  (shop.css .cover-zoom-overlay img), so 1600 covers a 2x retina zoom with
  a little room and stays near 3x the 560px mobile detail image. Card size
  is not the cap. Images already smaller than 1600 are not enlarged.
  WebP quality 0.92 keeps Uyghur, Chinese, and Latin print and fine line art
  readable. GIF is left untouched so animation is not flattened.
  When the picture is already within 1600px, the WebP is used only if it
  is smaller than the original file. Oversized pictures keep the resized
  encoded image because the dimension cap is required.
  Safari on iOS cannot encode WebP from a canvas: toBlob("image/webp") hands
  back a PNG instead. When that happens the resized picture is encoded as
  JPEG (opaque) or PNG (transparent) so the cap still applies. The R2 upload
  Worker accepts WebP, JPEG and PNG and checks that the key extension matches
  the Content-Type, so bytes, MIME type and extension are always kept in step.
*/
const R2_UPLOAD_PATH="/api/r2-cover-upload";
const CANONICAL_COVER_ORIGIN="https://www.kutadgubilik.com";
const R2_IMAGE_TYPES={"image/webp":true,"image/jpeg":true,"image/png":true};
const MAX_EDGE=1600;
const WEBP_QUALITY=0.92;
const JPEG_QUALITY=0.92;
const MIME_EXT={"image/webp":"webp","image/jpeg":"jpg","image/png":"png"};
const CACHE_CONTROL="public, max-age=31536000, immutable";
const CONVERTIBLE={"image/jpeg":true,"image/png":true,"image/webp":true};
/*
  50 MiB. Same ceiling as admin-save-guard.js MAX_COVER_BYTES.
  Normal phone photos and cover scans stay under it. Larger files stall
  decode, and the stored image is still capped at 1600px.
*/
const MAX_COVER_BYTES=50*1024*1024;
const ENCODE_TIMEOUT_MS=45000;
const COVER_TOO_LARGE="مۇقاۋا رەسىمى بەك چوڭ (ئەڭ چوڭ 50MB). تېلېفون رەسىمى ياكى ئادەتتىكى سىكان قوبۇل قىلىنىدۇ؛ بۇ ھۆججەتنى كىچىكلىتىپ قايتا تاللاڭ.";

function fitDimensions(width,height,maxEdge){
  const w=Math.max(0,Math.round(Number(width)||0));
  const h=Math.max(0,Math.round(Number(height)||0));
  const cap=Math.max(1,Math.round(Number(maxEdge)||MAX_EDGE));
  if(w<1||h<1)return {width:w,height:h,scale:1,capped:false};
  const scale=Math.min(1,cap/Math.max(w,h));
  return {
    width:Math.max(1,Math.round(w*scale)),
    height:Math.max(1,Math.round(h*scale)),
    scale:scale,
    capped:scale<1
  };
}

function uniqueStorageStamp(){
  return Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,10);
}

function outputName(file,mime){
  const raw=String(file&&file.name||"cover");
  const base=raw.replace(/\.[^.\\/]+$/,"")||"cover";
  const clean=base.replace(/[^a-zA-Z0-9._-]+/g,"-").replace(/^-+|-+$/g,"")||"cover";
  return clean+"."+(MIME_EXT[mime]||"webp");
}

/* Keeps the File name extension in step with its MIME type (callers read the extension). */
function withMatchingName(file,mime){
  const ext=MIME_EXT[mime];
  const name=String(file&&file.name||"");
  const have=(name.match(/\.([^.\\/]+)$/)||[])[1];
  const ok=have&&(have.toLowerCase()===ext||(ext==="jpg"&&have.toLowerCase()==="jpeg"));
  if(ok||typeof File!=="function")return file;
  return new File([file],outputName(file,mime),{type:mime});
}

function canvasToBlob(canvas,type,quality){
  return new Promise(function(resolve,reject){
    let settled=false;
    const timer=setTimeout(function(){
      if(settled)return;
      settled=true;
      const err=new Error("رەسىم ئايلاندۇرۇش ۋاقتى ئېشىپ كەتتى.");
      err.code="encode-timeout";
      reject(err);
    },ENCODE_TIMEOUT_MS);
    try{
      canvas.toBlob(function(blob){
        if(settled)return;
        settled=true;
        clearTimeout(timer);
        resolve(blob||null);
      },type,quality);
    }catch(error){
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      reject(error);
    }
  });
}

function canvasHasTransparency(ctx,width,height){
  const data=ctx.getImageData(0,0,width,height).data;
  for(let i=3;i<data.length;i+=4){
    if(data[i]<250)return true;
  }
  return false;
}

/* True only when the blob reports `mime` AND its leading bytes match that format. */
async function isUsableImageBlob(blob,mime){
  if(!blob||blob.size<12)return false;
  if(blob.type!==mime)return false;
  const b=new Uint8Array(await blob.slice(0,12).arrayBuffer());
  if(mime==="image/webp")return b[0]===0x52&&b[1]===0x49&&b[2]===0x46&&b[3]===0x46&&b[8]===0x57&&b[9]===0x45&&b[10]===0x42&&b[11]===0x50;
  if(mime==="image/jpeg")return b[0]===0xFF&&b[1]===0xD8&&b[2]===0xFF;
  if(mime==="image/png")return b[0]===0x89&&b[1]===0x50&&b[2]===0x4E&&b[3]===0x47;
  return false;
}
function isUsableWebpBlob(blob){return isUsableImageBlob(blob,"image/webp");}

/* Safari ignores "image/webp" in toBlob and returns PNG, so a JPEG/PNG encode is the supported fallback. */
async function encodeFallback(canvas,fit,transparent){
  if(transparent){
    const png=await canvasToBlob(canvas,"image/png");
    return (await isUsableImageBlob(png,"image/png"))?png:null;
  }
  const flat=document.createElement("canvas");
  flat.width=fit.width;
  flat.height=fit.height;
  const fctx=flat.getContext("2d",{alpha:false});
  if(!fctx)return null;
  fctx.fillStyle="#fff";
  fctx.fillRect(0,0,fit.width,fit.height);
  fctx.drawImage(canvas,0,0);
  const jpeg=await canvasToBlob(flat,"image/jpeg",JPEG_QUALITY);
  return (await isUsableImageBlob(jpeg,"image/jpeg"))?jpeg:null;
}

async function webpKeepsTransparency(blob){
  const decoded=await createImageBitmap(blob);
  try{
    const canvas=document.createElement("canvas");
    canvas.width=decoded.width;
    canvas.height=decoded.height;
    const ctx=canvas.getContext("2d",{alpha:true});
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(decoded,0,0);
    return canvasHasTransparency(ctx,canvas.width,canvas.height);
  }finally{
    decoded.close&&decoded.close();
  }
}

function fallbackOriginal(file,mime,fit,transparent){
  if(fit.capped){
    throw new Error(transparent?"سۈزۈك رەسىمنى سۈزۈكلۈكىنى يوقاتماي كىچىكلىتەلمىدى. يوللانمىدى.":"رەسىمنى كىچىكلىتىپ ئايلاندۇرغىلى بولمىدى (WebP، JPEG ۋە PNG ھەممىسى مەغلۇپ بولدى). باشقا رەسىم تاللاپ قايتا سىناڭ. كىرگۈزگەن ئۇچۇرلار ساقلانغان.");
  }
  if(transparent&&mime!=="image/png"&&mime!=="image/webp"){
    throw new Error("سۈزۈك رەسىمنى سۈزۈكلۈكىنى يوقاتماي ساقلىغىلى بولمىدى.");
  }
  return withMatchingName(file,mime);
}

async function optimizeUploadImage(file,opts){
  if(!file)return file;
  if(Number(file.size)>MAX_COVER_BYTES)throw new Error(COVER_TOO_LARGE);
  const mime=String(file.type||"").toLowerCase();
  if(!mime.startsWith("image/"))return file;
  if(mime==="image/gif")return file;
  if(mime==="image/svg+xml")throw new Error("SVG رەسىم يوللانمايدۇ.");
  if(!CONVERTIBLE[mime])throw new Error("بۇ رەسىم شەكلى قوللانمايدۇ. JPEG، PNG ياكى WebP يوللاڭ.");
  if(typeof createImageBitmap!=="function"||typeof document==="undefined"){
    throw new Error("بۇ browser رەسىمنى ئايلاندۇرالمايدۇ.");
  }
  const externalBitmap=opts&&opts.bitmap;
  let bitmap=externalBitmap||null;
  if(!bitmap){
    try{
      bitmap=await createImageBitmap(file);
    }catch(error){
      throw new Error("رەسىم ئوقۇلمىدى. بۇزۇلغان ھۆججەت يوللانمايدۇ.");
    }
  }
  try{
    if(!bitmap.width||!bitmap.height)throw new Error("رەسىم ئوقۇلمىدى. بۇزۇلغان ھۆججەت يوللانمايدۇ.");
    const fit=fitDimensions(bitmap.width,bitmap.height,MAX_EDGE);
    const canvas=document.createElement("canvas");
    canvas.width=fit.width;
    canvas.height=fit.height;
    const wantsAlpha=mime!=="image/jpeg";
    const ctx=canvas.getContext("2d",{alpha:wantsAlpha});
    if(!ctx)throw new Error("رەسىم ئايلاندۇرۇلمىدى.");
    if(wantsAlpha)ctx.clearRect(0,0,fit.width,fit.height);
    ctx.drawImage(bitmap,0,0,fit.width,fit.height);
    const transparent=wantsAlpha&&canvasHasTransparency(ctx,fit.width,fit.height);
    let blob=null;
    try{blob=await canvasToBlob(canvas,"image/webp",WEBP_QUALITY);}catch(error){
      if(error&&error.code==="encode-timeout")throw error;
      blob=null;
    }
    let outMime="image/webp";
    if(!(await isUsableWebpBlob(blob))){
      /* WebP encoding unsupported (e.g. iOS Safari returns image/png). */
      blob=null;
      try{blob=await encodeFallback(canvas,fit,transparent);}catch(error){
        if(error&&error.code==="encode-timeout")throw error;
        blob=null;
      }
      if(!blob)return fallbackOriginal(file,mime,fit,transparent);
      outMime=blob.type;
    }else if(transparent){
      let kept=false;
      try{kept=await webpKeepsTransparency(blob);}catch(error){kept=false;}
      if(!kept)return fallbackOriginal(file,mime,fit,true);
    }
    const originalSize=Number(file&&file.size);
    if(!fit.capped&&Number.isFinite(originalSize)&&blob.size>=originalSize)return withMatchingName(file,mime);
    return new File([blob],outputName(file,outMime),{type:outMime});
  }finally{
    if(!externalBitmap&&bitmap&&bitmap.close)bitmap.close();
  }
}

async function prepareStorageUpload(file){
  if(!file||typeof file.arrayBuffer!=="function")throw new Error("رەسىم ھۆججىتى تەييار ئەمەس.");
  const body=await file.arrayBuffer();
  if(!body||typeof body.byteLength!=="number"||body.byteLength<1)throw new Error("بوش رەسىم يوللانمايدۇ.");
  if(typeof Blob!=="undefined"&&body instanceof Blob)throw new Error("رەسىم يوللاش شەكلى توغرا ئەمەس.");
  const options={
    upsert:false,
    contentType:String(file.type||"application/octet-stream"),
    cacheControl:"31536000",
    headers:{"cache-control":CACHE_CONTROL}
  };
  if(cacheControlStoredBySupabase(body,options)!==CACHE_CONTROL){
    throw new Error("رەسىم غەملەك باشلىقى توغرا يوللانمايدۇ.");
  }
  return {body:body,options:options};
}

function canonicalPrivateCoverUrl(objectKey){
  const key=String(objectKey||"").replace(/^\/+/,"");
  if(!key||key.length>512||key.indexOf("..")!==-1||key.indexOf("\\")!==-1)return "";
  if(!/^book-covers\/[A-Za-z0-9._/-]+$/.test(key))return "";
  return CANONICAL_COVER_ORIGIN+"/__r2/"+key.split("/").map(function(part){return encodeURIComponent(part);}).join("/");
}
function r2UploadError(code){
  if(code==="aal2_required")return "2-باسقۇچلۇق دەلىللەش كېرەك.";
  if(code==="admin_required")return "بۇ ھېساباتنىڭ رەسىم يوللاش ھوقۇقى يوق.";
  if(code==="auth_required")return "كىرىش ۋاقتى توشتى. قايتا كىرىڭ.";
  if(code==="exists")return "بۇ رەسىم ئاللىقاچان بار. يېڭى رەسىم تاللاڭ.";
  if(code==="too_large")return COVER_TOO_LARGE;
  if(code==="invalid_object")return "بۇ رەسىم شەكلى قوللانمايدۇ. JPEG، PNG ياكى WebP يوللاڭ.";
  return "رەسىم يوللانمىدى.";
}
async function postR2CoverUpload(opts){
  const options=opts&&typeof opts==="object"?opts:{};
  const token=String(options.token||"");
  const objectKey=String(options.objectKey||"");
  const contentType=String(options.contentType||"").split(";")[0].trim().toLowerCase();
  const body=options.body;
  if(!token)throw new Error("كىرىش ۋاقتى توشتى. قايتا كىرىڭ.");
  if(!R2_IMAGE_TYPES[contentType])throw new Error("بۇ رەسىم شەكلى قوللانمايدۇ. JPEG، PNG ياكى WebP يوللاڭ.");
  const expected=canonicalPrivateCoverUrl(objectKey);
  if(!expected)throw new Error("رەسىم يولى توغرا ئەمەس.");
  if(!body||typeof body.byteLength!=="number"||body.byteLength<1)throw new Error("بوش رەسىم يوللانمايدۇ.");
  const globalFetch=typeof fetch==="function"?fetch:null;
  const windowFetch=typeof window!=="undefined"&&window&&typeof window.fetch==="function"?window.fetch:null;
  const fetchImpl=options.fetchImpl||globalFetch||windowFetch;
  if(typeof fetchImpl!=="function")throw new Error("رەسىم يوللاش تەييار ئەمەس.");
  const response=await fetchImpl(options.url||R2_UPLOAD_PATH,{
    method:"POST",
    headers:{
      Authorization:"Bearer "+token,
      "Content-Type":contentType,
      "x-kutadgu-object-key":objectKey
    },
    body:body
  });
  let payload=null;
  try{payload=response&&typeof response.json==="function"?await response.json():null;}catch(error){payload=null;}
  if(!response||!response.ok||!payload||payload.ok!==true||payload.url!==expected||payload.key!==objectKey){
    throw new Error(r2UploadError(payload&&payload.error));
  }
  const budget=Number(options.variantBudgetMs);
  const limit=Number.isFinite(budget)&&budget>=0?budget:8000;
  const controller=typeof AbortController!=="undefined"?new AbortController():null;
  let timer=0;
  const timeout=new Promise(function(resolve){
    timer=setTimeout(function(){
      if(controller)controller.abort();
      resolve("timeout");
    },limit);
  });
  const work=uploadDeliveryVariants(options,fetchImpl,controller).then(function(){return "done";},function(){return "error";});
  try{await Promise.race([work,timeout]);}
  finally{clearTimeout(timer);}
  return expected;
}
async function uploadDeliveryVariants(options,fetchImpl,controller){
  const variantsApi=root.KutadguCoverVariants;
  if(!variantsApi||typeof variantsApi.deliverySourceKey!=="function"||!variantsApi.deliverySourceKey(options.objectKey))return;
  const encode=typeof options.encodeVariants==="function"?options.encodeVariants:variantsApi.encodeDeliveryVariants;
  if(encode===variantsApi.encodeDeliveryVariants&&(typeof document==="undefined"||typeof createImageBitmap!=="function"||typeof Blob==="undefined"))return;
  if(controller&&controller.signal&&controller.signal.aborted)return;
  const encoded=await encode(new Blob([options.body],{type:String(options.contentType||"")}));
  for(let i=0;i<(encoded||[]).length;i++){
    if(controller&&controller.signal&&controller.signal.aborted)return;
    const item=encoded[i];
    const variantKey=variantsApi.variantObjectKey(options.objectKey,item&&item.width);
    if(!variantKey||!item||!item.body)continue;
    let response=null;
    try{
      response=await fetchImpl(options.url||R2_UPLOAD_PATH,{
        method:"POST",
        signal:controller?controller.signal:undefined,
        headers:{
          Authorization:"Bearer "+String(options.token||""),
          "Content-Type":"image/webp",
          "x-kutadgu-object-key":variantKey,
          "x-kutadgu-source-key":String(options.objectKey||""),
          "x-kutadgu-source-width":String(item.sourceWidth||""),
          "x-kutadgu-source-height":String(item.sourceHeight||"")
        },
        body:item.body
      });
    }catch(error){continue;}
    let payload=null;
    try{payload=response&&typeof response.json==="function"?await response.json():null;}catch(error){payload=null;}
    const expectedUrl=variantsApi.publicUrlForKey(variantKey);
    if(!response||!response.ok||!payload||payload.ok!==true||payload.key!==variantKey||payload.url!==expectedUrl||payload.availability!=="published")continue;
    if(typeof variantsApi.recordAvailable==="function"){
      variantsApi.recordAvailable(options.objectKey,item.sourceWidth,item.sourceHeight,{width:item.width,height:item.height,bytes:item.bytes,key:variantKey});
    }
  }
}
function cacheControlStoredBySupabase(body,options){
  const opts=options||{};
  const isBlob=typeof Blob!=="undefined"&&body instanceof Blob;
  if(isBlob){
    const field=opts.cacheControl==null?"":String(opts.cacheControl);
    return field?"max-age="+field:"no-cache";
  }
  const headers=Object.assign({
    "cache-control":"max-age="+String(opts.cacheControl==null?"":opts.cacheControl)
  },opts.headers||{});
  return String(headers["cache-control"]||"");
}

const api={
  MAX_EDGE:MAX_EDGE,
  WEBP_QUALITY:WEBP_QUALITY,
  JPEG_QUALITY:JPEG_QUALITY,
  MAX_COVER_BYTES:MAX_COVER_BYTES,
  ENCODE_TIMEOUT_MS:ENCODE_TIMEOUT_MS,
  COVER_TOO_LARGE:COVER_TOO_LARGE,
  CACHE_CONTROL:CACHE_CONTROL,
  R2_UPLOAD_PATH:R2_UPLOAD_PATH,
  CANONICAL_COVER_ORIGIN:CANONICAL_COVER_ORIGIN,
  canonicalPrivateCoverUrl:canonicalPrivateCoverUrl,
  postR2CoverUpload:postR2CoverUpload,
  fitDimensions:fitDimensions,
  uniqueStorageStamp:uniqueStorageStamp,
  optimizeUploadImage:optimizeUploadImage,
  prepareStorageUpload:prepareStorageUpload,
  cacheControlStoredBySupabase:cacheControlStoredBySupabase
};

if(typeof module!=="undefined"&&module.exports)module.exports=api;
root.KutadguCoverImage=api;
})(typeof window!=="undefined"?window:typeof globalThis!=="undefined"?globalThis:{});
