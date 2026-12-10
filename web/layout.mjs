// Group horizontal PDF text runs into lines without joining across column gutters.
export function positionedLines(content, viewport) {
  const rows = [];
  const runs = content.items.flatMap(item => {
    if (!item.str?.trim() || !item.width || !item.height) return [];
    const [a,b,c,d] = item.transform;
    const start = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const end = viewport.convertToViewportPoint(item.transform[4]+item.width*a/Math.hypot(a,b), item.transform[5]+item.width*b/Math.hypot(a,b));
    if (!Number.isFinite(end[0]) || Math.abs(end[1]-start[1])>1 || end[0]<=start[0] || Math.abs(c)>Math.abs(d)*0.15) return [];
    const height = item.height*viewport.scale;
    const ascent = content.styles[item.fontName]?.ascent || 0.8;
    return [{x:start[0],baseline:start[1],end:end[0],height,top:start[1]-height*ascent,text:item.str}];
  }).sort((a,b)=>a.baseline-b.baseline || a.x-b.x);
  for (const run of runs) {
    const row = rows.at(-1);
    if (row && Math.abs(row.baseline-run.baseline)<=Math.min(2,run.height*.2)) row.runs.push(run);
    else rows.push({baseline:run.baseline,runs:[run]});
  }
  const lines = [];
  for (const row of rows) {
    let line;
    for (const run of row.runs.sort((a,b)=>a.x-b.x)) {
      const gap = line ? run.x-line.end : Infinity;
      if (!line || gap>Math.min(12,Math.max(line.height,run.height)*1.1)) {
        line={...run};
        lines.push(line);
      } else {
        const bottom=Math.max(line.top+line.height,run.top+run.height);
        line.text+=(gap>0.9 && !/\s$/.test(line.text) && !/^\s/.test(run.text)?' ':'')+run.text;
        line.top=Math.min(line.top,run.top);
        line.height=bottom-line.top;
        line.end=Math.max(line.end,run.end);
      }
    }
  }
  return lines.map((line,id)=>({
    id,text:line.text.trim(),x:line.x,y:line.top,width:line.end-line.x,height:line.height
  }));
}

export function translatable(line) {
  return /[A-Za-z]{2,}/.test(line.text) &&
    !/^(?:https?:\/\/|www\.|\S+@\S+$)/i.test(line.text) &&
    !/[=∑∏√∫≤≥].*[=∑∏√∫≤≥]/.test(line.text);
}

export function translationResult(response, lines) {
  if (!Array.isArray(response.lines)) throw Error('没有收到有效的版式译文。');
  const result = new Map();
  const expected = new Set(lines.map(line=>line.id));
  for (const item of response.lines) {
    if (expected.has(item?.id) && typeof item.text==='string' && item.text.trim()) result.set(item.id,item.text.trim().replace(/\s+/g,' '));
  }
  if (result.size!==expected.size) throw Error('部分文本行未返回译文，请重试本页。');
  return result;
}

const headingText = new Map([
  ['abstract','摘要'],['introduction','引言'],['related work','相关工作'],
  ['background','背景'],['method','方法'],['methodology','研究方法'],
  ['experiments','实验'],['results','结果'],['discussion','讨论'],
  ['conclusion','结论'],['conclusions','结论'],['references','参考文献'],
  ['limitations','局限性'],['acknowledgments','致谢'],['appendix','附录']
]);

export function headingTranslation(text) {
  const match = text.match(/^(\d+(?:\.\d+)*\.?\s+)?([A-Za-z ]+)$/);
  const heading = match && headingText.get(match[2].trim().toLowerCase());
  return heading ? (match[1] || '')+heading : '';
}

export function positionedBlocks(lines, pageNumber) {
  const blocks=[];
  const abstract=pageNumber===1?lines.find(line=>/^abstract$/i.test(line.text)):null;
  for(const line of lines){
    if(!translatable(line))continue;
    const title=abstract && line.y<abstract.y && line.height>=abstract.height*1.45 &&
      line.y<=lines[0].y+line.height*1.5;
    if(abstract && line.y<abstract.y && !title)continue;
    const heading=headingTranslation(line.text);
    const standalone=heading || /^\s*(?:(?:\d+(?:\.\d+)*|[A-Z])\s+[A-Z]|(?:figure|table)\s+\d+[:.])/i.test(line.text) && line.text.length<48;
    const block=[...blocks].reverse().find(item=>{
      if(item.title!==Boolean(title)||standalone||item.heading||item.standalone)return false;
      const prev=item.lines.at(-1);
      const distance=line.y-prev.y;
      return distance>=prev.height*.83 && distance<=prev.height*1.55 &&
        Math.abs(line.height-prev.height)<=prev.height*.25 &&
        Math.abs(line.x-item.x)<=prev.height*1.4 &&
        Math.min(item.right,line.x+line.width)-Math.max(item.x,line.x)>Math.min(line.width,item.right-item.x)*.7;
    });
    if(block){
      block.x=Math.min(block.x,line.x);
      block.right=Math.max(block.right,line.x+line.width);
      block.bottom=Math.max(block.bottom,line.y+line.height);
      block.lines.push(line);
    }else{
      blocks.push({id:line.id,x:line.x,y:line.y,right:line.x+line.width,bottom:line.y+line.height,
        title:Boolean(title),heading,standalone:Boolean(standalone),lines:[line]});
    }
  }
  return blocks.map(block=>({
    ...block,width:block.right-block.x,height:block.bottom-block.y,
    text:block.lines.map(line=>line.text).join(' ').replace(/([A-Za-z])-\s+([a-z])/g,'$1$2')
  }));
}

export function previousTranslation(block, translations) {
  if(block.heading)return block.heading;
  if(!block.lines.every(line=>translations[line.id]))return '';
  return block.lines.map(line=>translations[line.id]).join(' ')
    .replace(/([\p{Script=Han}，。！？；：、])\s+(?=[\p{Script=Han}，。！？；：、])/gu,(_,character)=>character);
}
