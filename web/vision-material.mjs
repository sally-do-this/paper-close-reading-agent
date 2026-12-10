function jpeg(canvas,quality) {
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
    if(blob)resolve(blob);
    else reject(Error('无法生成阅读附件。'));
  },'image/jpeg',quality));
}

export async function pageImage(pdf,pageNumber) {
  const page=await pdf.getPage(pageNumber);
  const base=page.getViewport({scale:1});
  const viewport=page.getViewport({scale:1650/Math.max(base.width,base.height)});
  const canvas=document.createElement('canvas');
  canvas.width=Math.ceil(viewport.width);
  canvas.height=Math.ceil(viewport.height);
  await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'#ffffff'}).promise;
  const blob=await jpeg(canvas,.92);
  canvas.width=0;
  return {blob,page:pageNumber};
}

export async function materialImages(material) {
  const canvas=document.createElement('canvas');
  const context=canvas.getContext('2d');
  const font='27px monospace';
  const width=1640,lineHeight=35,margin=24,rowsPerImage=54;
  const rows=[];
  context.font=font;
  for(const line of JSON.stringify(material,null,2).split('\n')){
    let row='',used=0;
    for(const character of line){
      const size=context.measureText(character).width;
      if(used+size>width-2*margin&&row){rows.push(row);row='';used=0;}
      row+=character;
      used+=size;
    }
    rows.push(row);
  }
  if(rows.length>8*rowsPerImage)throw Error('本次附件过长，请缩小处理范围。');
  const result=[];
  for(let offset=0;offset<rows.length;offset+=rowsPerImage){
    const lines=rows.slice(offset,offset+rowsPerImage);
    canvas.width=width;
    canvas.height=2*margin+lines.length*lineHeight;
    context.fillStyle='#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.fillStyle='#000';
    context.font=font;
    context.textBaseline='top';
    for(const [index,line] of lines.entries())context.fillText(line,margin,margin+index*lineHeight);
    result.push({blob:await jpeg(canvas,.95)});
  }
  canvas.width=0;
  return result;
}
