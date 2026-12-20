#!/usr/bin/env node
"use strict";
const assert=require("assert");
const C=require("../admin-price-batch-core.js");
let failed=0;
function test(name,fn){try{fn();console.log("PASS",name)}catch(e){failed++;console.error("FAIL",name,e.message)}}

test("rounds to the nearest kuruş, half up",()=>{
  assert.strictEqual(C.newCents(14345,"up",1000,0),15780);   // 157.795 -> 157.80
  assert.strictEqual(C.newCents(33175,"up",1000,0),36493);   // 364.925 -> 364.93
  assert.strictEqual(C.newCents(22000,"down",1500,2000),16700);
  assert.strictEqual(C.newCents(10000,"up",0,2000),12000);
  assert.strictEqual(C.newCents(14345,"up",1250,0),16138);   // 161.380625 -> 161.38
  assert.strictEqual(C.newCents(5,"down",9900,0),0);
});
test("the example in the brief: 361,63",()=>{
  assert.strictEqual(C.newCents(32875,"up",1000,0),36163); // 328.75 + 10% = 361.625 -> 361.63
  assert.strictEqual(C.centsText(36163),"361,63 ₺");
});
test("a result below zero is negative, never silently clamped",()=>{
  assert.ok(C.newCents(1000,"down",0,5000)<0);
});
test("parses typed numbers without floats",()=>{
  assert.deepStrictEqual(C.parseDecimalUnits("12,5"),{ok:true,units:1250});
  assert.deepStrictEqual(C.parseDecimalUnits("0.07"),{ok:true,units:7});
  assert.strictEqual(C.parseDecimalUnits("12.345").ok,false);
  assert.strictEqual(C.parseDecimalUnits("-5").ok,false);
  assert.strictEqual(C.parseDecimalUnits("abc").ok,false);
  assert.strictEqual(C.parseDecimalUnits("").empty,true);
});
test("rule needs a percent or an amount",()=>{
  assert.strictEqual(C.parseRule({direction:"up",percentText:"",fixedText:""}).ok,false);
  const r=C.parseRule({direction:"down",percentText:"15",fixedText:"20"});
  assert.ok(r.ok&&r.percentBp===1500&&r.fixedCents===2000&&r.direction==="down");
  assert.strictEqual(C.ruleText(r,"A5"),"-15 % -20,00 ₺ — A5");
});
test("money text has two decimals and Turkish grouping",()=>{
  assert.strictEqual(C.centsText(24200),"242,00 ₺");
  assert.strictEqual(C.centsText(264320),"2.643,20 ₺");
  assert.strictEqual(C.centsText(null),"—");
});

const books=[
  {id:1,title:"a",price:143.45,source:"u",category:"U",cover_type:"paperback",book_size:"A5",is_color_print:true,publisher:"X نەشرىياتى",is_active:true},
  {id:2,title:"b",price:220,source:"u",category:"U",cover_type:"hardcover",book_size:"B5",is_color_print:false,publisher:"Y نەشرىياتى، X نەشرىياتى",is_active:true},
  {id:3,title:"c",price:331.75,source:"r",category:"R",cover_type:null,book_size:null,is_color_print:false,publisher:"",is_active:false},
  {id:4,title:"d",price:0.05,source:"r",category:"R",cover_type:"paperback",book_size:"A5",is_color_print:false,publisher:"Y نەشرىياتى",is_active:true}
];
const ids=f=>C.filterBooks(books,f).map(b=>b.id);
test("filters combine (all must match)",()=>{
  assert.deepStrictEqual(ids({}),[1,2,3,4]);
  assert.deepStrictEqual(ids({source:"u"}),[1,2]);
  assert.deepStrictEqual(ids({cover:"paperback",size:"A5"}),[1,4]);
  assert.deepStrictEqual(ids({cover:"paperback",size:"A5",source:"r"}),[4]);
  assert.deepStrictEqual(ids({cover:C.EMPTY}),[3]);
  assert.deepStrictEqual(ids({size:C.EMPTY}),[3]);
});
test("colour: yes is is_color_print true, no is everything else",()=>{
  assert.deepStrictEqual(ids({color:"yes"}),[1]);
  assert.deepStrictEqual(ids({color:"no"}),[2,3,4]);
});
test("visible and hidden",()=>{
  assert.deepStrictEqual(ids({visibility:"visible"}),[1,2,4]);
  assert.deepStrictEqual(ids({visibility:"hidden"}),[3]);
});
test("a book with two publishers joined by the Arabic comma matches either one",()=>{
  assert.deepStrictEqual(ids({publisher:"X نەشرىياتى"}),[1,2]);
  assert.deepStrictEqual(ids({publisher:"Y نەشرىياتى"}),[2,4]);
  assert.deepStrictEqual(ids({publisher:C.EMPTY}),[3]);
});
test("filter choices come with book counts",()=>{
  const f=C.facetCounts(books);
  assert.strictEqual(f.publisher.get("X نەشرىياتى"),2);
  assert.strictEqual(f.publisher.get(C.EMPTY),1);
  assert.strictEqual(f.cover.get("paperback"),2);
  assert.strictEqual(f.cover.get(C.EMPTY),1);
  assert.strictEqual(f.sourceLabel.get("u"),"U");
});
test("preview lists old and new price and blocks zero or negative results",()=>{
  const rule=C.parseRule({direction:"down",percentText:"99",fixedText:""});
  const p=C.buildPreview(books,rule);
  assert.strictEqual(p.count,4);
  assert.deepStrictEqual(p.blocked.map(r=>r.id),[4]);
  assert.strictEqual(p.canSave,false);
  const up=C.buildPreview(books,C.parseRule({direction:"up",percentText:"10",fixedText:""}));
  assert.strictEqual(up.canSave,true);
  assert.deepStrictEqual(up.rows.map(r=>r.newCents),[15780,24200,36493,6]);
});
test("a book without a valid price blocks the batch",()=>{
  const p=C.buildPreview([{id:9,title:"x",price:null}],C.parseRule({direction:"up",percentText:"5",fixedText:""}));
  assert.strictEqual(p.canSave,false);
  assert.strictEqual(p.blocked[0].reason,"no_price");
});
test("payload carries old and new prices with two decimals and the rule",()=>{
  const rule=C.parseRule({direction:"up",percentText:"10",fixedText:"20"});
  const p=C.buildPreview(books.slice(0,2),rule);
  assert.deepStrictEqual(C.buildItems(p),[{book_id:1,old_price:143.45,new_price:177.8},{book_id:2,old_price:220,new_price:262}]);
  assert.deepStrictEqual(C.buildRulePayload(rule,"t"),{direction:"up",percent:10,fixed:20,text:"t"});
});
test("typed count rule: above 20 books, digits in any script",()=>{
  assert.strictEqual(C.needsTypedCount(20),false);
  assert.strictEqual(C.needsTypedCount(21),true);
  assert.strictEqual(C.normalizeDigits("\u0662\u0661"),"21");
  assert.strictEqual(C.normalizeDigits("\u06f2\u06f1 "),"21");
});
if(failed){console.error(failed+" failed");process.exit(1)}
console.log("all passed");
