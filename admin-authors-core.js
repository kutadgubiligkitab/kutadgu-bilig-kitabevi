/*
  Finding author names that look like two spellings of one person. It only suggests: nothing is merged
  until the owner picks the names and confirms.
*/
(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;else root.KutadguAuthorsCore=api;
})(typeof self!=="undefined"?self:this,function(){
  "use strict";
  // letters often typed one for another are folded together
  function fold(name){
    return String(name||"").normalize("NFC").toLowerCase()
      .replace(/[\u064A\u0649\u06D0\u06CC]/g,"\u0649")
      .replace(/[\u0643\u06A9]/g,"\u0643")
      .replace(/[\u0647\u06BE\u06C1]/g,"\u06BE")
      .replace(/[\u06C7\u06C6\u06C8\u06CB]/g,"\u0648")
      .replace(/[\u0626\u0654\u0640\u00AD\u200B-\u200F]/g,"");
  }
  // a country in brackets, or a title in front, is not part of the name
  const bare=name=>String(name||"").replace(/\([^)]*\)|\[[^\]]*\]|\s[\u2014\u2013]\s.*$/g," ").replace(/^\s*(دوكتور|دوكتۇر|شەيخ)\s+/,"").trim();
  const words=name=>fold(bare(name)).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const key=name=>words(name).join("");

  function distance(a,b,max){
    if(Math.abs(a.length-b.length)>max)return max+1;
    let prev=Array.from({length:b.length+1},(_,i)=>i);
    for(let i=1;i<=a.length;i++){
      const row=[i];let best=i;
      for(let j=1;j<=b.length;j++){
        const v=Math.min(prev[j]+1,row[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));
        row.push(v);if(v<best)best=v;
      }
      if(best>max)return max+1;
      prev=row;
    }
    return prev[b.length];
  }
  // «ئا. ئۆتكۈر» and «ئابدۇرېھىم ئۆتكۈر»: the same family name, the other part cut short
  function initials(a,b){
    a=bare(a);b=bare(b);
    const x=words(a),y=words(b);
    if(x.length<2||y.length<2||x[x.length-1]!==y[y.length-1])return false;
    const short=(raw,w,other)=>/\.$|\.\S/.test(raw[0])&&w[0].length<=3&&other[0].startsWith(w[0])&&other[0].length>w[0].length;
    const dotted=n=>String(n).trim().split(/(?<=\.)\s*|\s+/);
    return short(dotted(a),x,y)||short(dotted(b),y,x);
  }
  function alike(a,b){
    const x=key(a),y=key(b);
    if(!x||!y)return false;
    if(x===y)return true;
    const first=words(a),second=words(b);
    if(first.slice().sort().join(" ")===second.slice().sort().join(" "))return true;
    // the same two or more names with a pen name added at the end
    const [less,more]=first.length<second.length?[first,second]:[second,first];
    if(less.length>=2&&more.length===less.length+1&&less.every((w,i)=>w===more[i]))return true;
    const size=Math.min(x.length,y.length);
    if(size>=6&&distance(x,y,1)<=1)return true;
    if(size>=12&&distance(x,y,2)<=2)return true;
    return initials(a,b);
  }
  // groups of authors ({id,name,books}) that look alike, the one with the most books first
  function suspected(authors){
    const list=(authors||[]).filter(a=>a&&key(a.name));
    const parent=list.map((_,i)=>i);
    const find=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i]}return i};
    for(let i=0;i<list.length;i++){
      for(let j=i+1;j<list.length;j++){
        if(find(i)!==find(j)&&alike(list[i].name,list[j].name))parent[find(j)]=find(i);
      }
    }
    const groups=new Map();
    list.forEach((a,i)=>{const r=find(i);if(!groups.has(r))groups.set(r,[]);groups.get(r).push(a)});
    return Array.from(groups.values()).filter(g=>g.length>1)
      .map(g=>g.slice().sort((a,b)=>(b.books||0)-(a.books||0)||String(a.name).localeCompare(String(b.name))));
  }
  return{fold,key,alike,suspected,distance};
});
