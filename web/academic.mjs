// A wide block separates reading bands. Within each band, read each column top to bottom.
export function readingOrder(blocks, width) {
  const middle=width/2, gutter=width*.025;
  const ordered=[...blocks].sort((a,b)=>a.y-b.y||a.x-b.x);
  const hasLeft=ordered.some(block=>block.width>width*.19&&block.x+block.width<=middle+gutter);
  const hasRight=ordered.some(block=>block.width>width*.19&&block.x>=middle-gutter);
  if(!hasLeft||!hasRight)return ordered;
  const result=[], band=[];
  const flush=()=>result.push(...band.splice(0).sort((a,b)=>
    Number(a.x+a.width/2>=middle)-Number(b.x+b.width/2>=middle)||a.y-b.y||a.x-b.x));
  for(const block of ordered){
    if(block.x<middle-gutter&&block.x+block.width>middle+gutter){
      flush();
      result.push(block);
    }else band.push(block);
  }
  flush();
  return result;
}

export function sourceForGlossary(pages) {
  const chosen=new Set([0,1]);
  const span=Math.min(pages.length,24);
  for(let part=1;part<=5;part++)chosen.add(Math.floor((span-1)*part/5));
  return [...chosen].filter(index=>pages[index]).map(index=>({page:index+1,text:pages[index].slice(0,index===0?5200:1800)}));
}

export function readGlossary(value, excerpts) {
  if(!Array.isArray(value.terms))throw Error('论文术语表生成失败，请重试。');
  const result=new Map();
  const source=excerpts.map(entry=>entry.text).join(' ').toLowerCase().replace(/\s+/g,' ');
  for(const term of value.terms.slice(0,50)){
    const english=typeof term?.source==='string'?term.source.trim().replace(/\s+/g,' '):'';
    const chinese=typeof term?.target==='string'?term.target.trim():'';
    if(english.length>1&&english.length<100&&chinese.length>0&&chinese.length<100&&source.includes(english.toLowerCase())){
      result.set(english.toLowerCase(),{source:english,target:chinese});
    }
  }
  return [...result.values()];
}

export function takeContext(blocks, edge) {
  if(edge==='start')return blocks.slice(0,3).map(block=>block.text).join('\n').slice(0,1800);
  return blocks.slice(-3).map(block=>block.text).join('\n').slice(-1800);
}
