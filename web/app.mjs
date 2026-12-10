import {validKey,signInRequired,connectionFailure} from '/api-connection.mjs';
import {pageImage,materialImages} from '/vision-material.mjs';
import {extractPDFGuide} from '/pdf-guide.mjs';
import {guideBatches,splitGuideBatch} from '/guide-batches.mjs';
import {readingOrder,sourceForGlossary,readGlossary,takeContext} from '/academic.mjs';
import * as pdfjs from '/pdf.min.mjs';
import {positionedLines,positionedBlocks,previousTranslation,translationResult} from '/layout.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

const $ = id => document.getElementById(id);
const categories = {innovation:'主要创新点',method:'核心方法',results:'实验与结论',limitations:'不足',future:'未来展望'};
const local = indexedDB.open('paper-reading-desk',1);
const db = new Promise((resolve,reject) => {
  local.onupgradeneeded = () => local.result.createObjectStore('papers',{keyPath:'id'});
  local.onsuccess = () => resolve(local.result);
  local.onerror = () => reject(local.error);
});
let showLocalGuide=false;
let docs = [], current, index = 0, anchor, editing, pdfLayout = false, apiKey = '', provider = 'siliconflow', modelLimited = false, hosted = false, busy = false, translationBusy = false, guideBusy = false;
const pdfCache = new Map();
const blockCache = new WeakMap();
let renderVersion = 0, stopTranslation = false;
let pageObserver;
const percent = (value,whole) => 100*value/whole+'%';
const readerDesk = document.querySelector('.desk');
const zoomSteps=[.75,.9,1,1.15,1.3,1.5,1.75,2,2.25,2.5,3];
const savedZoom=Number(localStorage.getItem('paper-reader-zoom'));
let zoom=zoomSteps.includes(savedZoom)?savedZoom:1;
const visiblePanes=()=>['original','translated'].map($).filter(pane=>pane.getClientRects().length);
function panPDF(position) {
  for(const pane of visiblePanes())pane.scrollLeft=position*(pane.scrollWidth-pane.clientWidth);
}
function updateZoomControls() {
  $('zoomValue').textContent=Math.round(zoom*100)+'%';
  $('zoomOut').disabled=zoom===zoomSteps[0];
  $('zoomIn').disabled=zoom===zoomSteps.at(-1);
  $('zoomReset').disabled=zoom===1;
  $('panControl').hidden=!pdfLayout||zoom<=1;
}
function resizeReader(update) {
  const before=visiblePanes()[0]?.querySelector('.pdfPage')?.getBoundingClientRect();
  const midpoint=Math.round(window.innerHeight*.46);
  const anchor=before&&before.height&&before.top<midpoint&&before.bottom>midpoint?(midpoint-before.top)/before.height:null;
  update();
  for(const side of ['original','translated']){
    const sheet=$(side).querySelector('.pdfPage');
    if(sheet)sheet.style.width=zoom*100+'%';
  }
  readerDesk.style.setProperty('--reading-scale',zoom);
  updateZoomControls();
  const after=visiblePanes()[0]?.querySelector('.pdfPage')?.getBoundingClientRect();
  if(anchor!==null&&after?.height)window.scrollBy(0,after.top+after.height*anchor-midpoint);
  panPDF(Number($('readerPan').value)/100);
}
function changeZoom(value) {
  if(!current||value===zoom||!zoomSteps.includes(value))return;
  resizeReader(()=>{zoom=value;localStorage.setItem('paper-reader-zoom',String(value));});
}
$('zoomOut').onclick=()=>changeZoom(zoomSteps[zoomSteps.indexOf(zoom)-1]);
$('zoomIn').onclick=()=>changeZoom(zoomSteps[zoomSteps.indexOf(zoom)+1]);
$('zoomReset').onclick=()=>changeZoom(1);
$('readerPan').oninput=()=>panPDF(Number($('readerPan').value)/100);
$('readerView').onchange=()=>resizeReader(()=>{readerDesk.dataset.view=$('readerView').value;});
$('focus').onclick=()=>{
  const enabled=document.body.classList.toggle('readerFocus');
  $('focus').setAttribute('aria-pressed',enabled);
  $('focus').textContent=enabled?'退出专注阅读':'专注阅读';
  readerDesk.scrollIntoView({block:'start'});
};
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && document.body.classList.contains('readerFocus') && !document.querySelector('dialog[open]'))$('focus').click();
});
function fitParagraph(node) {
  const min=Number(node.dataset.font)*.68,max=Number(node.dataset.font);
  let size=max;
  node.style.fontSize=size+'cqw';
  while(size>min && (node.scrollHeight>node.clientHeight+1 || node.scrollWidth>node.clientWidth+1)){
    size-=.085;
    node.style.fontSize=Math.max(size,min)+'cqw';
  }
  if(node.scrollHeight>node.clientHeight+1 || node.scrollWidth>node.clientWidth+1){
    node.tabIndex=0;
    node.classList.add('pdfBlockOverflow');
  }else{
    node.removeAttribute('tabindex');
    node.classList.remove('pdfBlockOverflow');
  }
}
const initial = $('status').textContent;
const quiet = (message,error=false) => { $('status').textContent = message; $('status').classList.toggle('error',error); };
const element = (name,title,cls) => { const node=document.createElement(name); node.textContent=title; if(cls) node.className=cls; return node; };
const button = (title, action) => { const node=element('button',title); node.onclick=action; return node; };

async function save(doc) {
  try {
    const database = await db;
    await new Promise((resolve,reject) => {
      const tx = database.transaction('papers','readwrite');
      tx.objectStore('papers').put(doc);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
  } catch { quiet('浏览器未能保存当前记录。请在关闭页面前导出。',true); }
}
async function pdfFor(doc) {
  if (!pdfCache.has(doc.id)) {
    const promise = pdfjs.getDocument({data:new Uint8Array(await doc.file.arrayBuffer()), isEvalSupported:false}).promise;
    pdfCache.set(doc.id,promise);
    promise.catch(() => pdfCache.delete(doc.id));
  }
  return pdfCache.get(doc.id);
}
function pdfText(content) {
  let text='', previous;
  for (const item of content.items) {
    if (!('str' in item)) continue;
    if (previous && !previous.hasEOL && Math.abs(item.transform[5]-previous.transform[5])>Math.max(4,item.height*.65)) text+='\n';
    else if (previous && !previous.hasEOL && item.str && !/\s$/.test(text)) text+=' ';
    text+=item.str;
    if(item.hasEOL) text+='\n';
    previous=item;
  }
  return text.trim();
}
async function addFile(file,name,source='') {
  if (file.size>40*1024*1024) throw Error('文件超过 40 MB。');
  const content = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256',content);
  const id = Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
  const existing = docs.find(doc=>doc.id===id);
  if(existing){ openDoc(existing); quiet('已打开此前导入的论文。'); return; }
  const signature = new TextDecoder().decode(content.slice(0,1024));
  const isPDF = signature.includes('%PDF-');
  if (!isPDF && !/\.(txt|md)$/i.test(name)) throw Error('文件不是可读取的 PDF、TXT 或 Markdown。');
  const doc = {id,name,source,file:isPDF?file:null,pages:[],translations:{},marks:[],note:'',page:0,guide:null};
  if(isPDF){
    const pdf = await pdfFor(doc);
    for(let p=1; p<=pdf.numPages; p++){
      quiet('正在提取 PDF 文字 · '+p+' / '+pdf.numPages);
      doc.pages.push(pdfText(await (await pdf.getPage(p)).getTextContent()));
    }
    const metadata = await pdf.getMetadata().catch(()=>null);
    const metadataTitle = metadata?.info?.Title?.trim();
    const firstLine = doc.pages[0]?.split('\n').find(line=>line.trim().length>12)?.trim();
    const title = metadataTitle && !/^(title|untitled|paper|document)$/i.test(metadataTitle) ? metadataTitle : firstLine;
    if (title && title.length < 220) doc.name=title;
  } else {
    const text=await file.text();
    doc.pages=text.match(/[\s\S]{1,6500}/g)||[''];
  }
  docs.unshift(doc);
  openDoc(doc);
  quiet(doc.pages.some(Boolean) ? '导入成功。选中文本即可划线或添加批注。' : '该 PDF 没有可提取的文字。可查看 PDF 版式，翻译与导读需要可选文字或经过 OCR 的文件。');
  await save(doc);
}
async function importFile(load) {
  if(busy)return;
  busy=true;
  $('upload').disabled=true;
  $('import').querySelector('button').disabled=true;
  quiet('正在导入论文…');
  try { await load(); } catch(error){ quiet(error.message || '导入失败，请重试。',true); }
  finally { busy=false; $('upload').disabled=false; $('import').querySelector('button').disabled=false; $('file').value=''; }
}
$('import').onsubmit = event => {
  event.preventDefault();
  importFile(async()=>{
    const url=new URL($('link').value.trim());
    if(url.protocol!=='https:')throw Error('请输入 HTTPS 论文链接。');
    let response=await fetch('/api/pdf?url='+encodeURIComponent(url.href));
    if(!response.ok){
      const problem=(await response.json().catch(()=>null))?.error;
      try {
        const direct=await fetch(url.href,{credentials:'omit',signal:AbortSignal.timeout(12000)});
        if(direct.ok) response=direct;
      } catch {}
      if(!response.ok)throw Error(problem||'链接读取失败，请下载 PDF 后上传。');
    }
    if(Number(response.headers.get('content-length'))>40*1024*1024)throw Error('PDF 超过 40 MB。');
    await addFile(await response.blob(),decodeURIComponent(url.pathname.split('/').pop()||'论文')+'.pdf',url.href);
    $('link').value='';
  });
};
$('upload').onclick=()=>$('file').click();
$('file').onchange=()=>{const file=$('file').files[0];if(file)importFile(()=>addFile(file,file.name));};

function openDoc(doc) {
  current=doc;
  showLocalGuide=false;
  if(!guideBusy)$('guideProgress').hidden=true;
  index=doc.page||0;
  pdfLayout=Boolean(doc.file);
  $('library').replaceChildren(...docs.map(p=>new Option(p.name,p.id)));
  $('library').value=doc.id;
  $('note').value=doc.note;
  $('note').disabled=false;
  $('export').disabled=false;
  render();
}
function clearSelection(){anchor=null;$('selection').hidden=true;window.getSelection()?.removeAllRanges();}
async function jump(page,side,quote,mark) {
  if(!Number.isInteger(page)||page<1||page>current.pages.length)return;
  index=page-1;current.page=index;
  if(quote && current.file) pdfLayout = !mark || Boolean(mark.rects);
  const rendered=render();void save(current);
  if(!quote){if(readerDesk.getBoundingClientRect().top<0)readerDesk.scrollIntoView({block:'start'});return;}
  const pane=$(side);
  pane.scrollIntoView({block:'nearest'});
  await rendered;
  if(mark?.rects?.length && pane.querySelector('.pdfPage')){
    const sheet=pane.querySelector('.pdfPage').getBoundingClientRect();
    window.scrollBy(0,sheet.top+mark.rects[0].y*sheet.height-150);
    return;
  }
  const positioned=[...pane.querySelectorAll('.pdfTextLayer span')];
  const lead=quote.trim().split(/\s+/).slice(0,3).join(' ');
  const match=positioned.find(node=>node.textContent.includes(lead));
  if(match){match.scrollIntoView({block:'nearest'});return;}
  const start=pane.textContent.indexOf(quote);
  if(start<0)return;
  const walker=document.createTreeWalker(pane,NodeFilter.SHOW_TEXT);
  let node,offset=start;
  while((node=walker.nextNode())){
    if(offset<node.length){
      const range=document.createRange();range.setStart(node,offset);range.collapse(true);
      pane.scrollTop+=range.getBoundingClientRect().top-pane.getBoundingClientRect().top-80;
      break;
    }
    offset-=node.length;
  }
}
function setPaper(side,text) {
  const pane=$(side);
  pane.replaceChildren();
  pane.scrollTop=0;
  if(!text){
    pane.append(element('p',side==='original'?'本页无可提取的文字。':'点击「翻译本页」生成对应译文。','empty'));
    return;
  }
  const marks=current.marks.filter(mark=>mark.page===index+1&&mark.side===side&&text.slice(mark.start,mark.end)===mark.quote);
  const boundaries=[...new Set([0,text.length,...marks.flatMap(mark=>[mark.start,mark.end])])].sort((a,b)=>a-b);
  for(let i=1;i<boundaries.length;i++){
    const start=boundaries[i-1],end=boundaries[i];
    const active=marks.filter(mark=>mark.start<=start&&mark.end>=end);
    const snippet=text.slice(start,end);
    if(!active.length){pane.append(document.createTextNode(snippet));continue;}
    const node=element('mark',snippet,active.some(mark=>mark.comment)?'annotated':'');
    node.title=active.map(mark=>mark.comment).filter(Boolean).join('\n')||'已划线';
    pane.append(node);
  }
}
function place(node,rect,width=1,height=1) {
  Object.assign(node.style,{left:percent(rect.x,width),top:percent(rect.y,height),width:percent(rect.width,width),height:percent(rect.height,height)});
}
function drawPDFMarks(sheet,doc,pageNumber,side) {
  const layer=element('div','','pdfMarks');
  for(const mark of doc.marks.filter(item=>item.page===pageNumber && item.side===side && item.rects)){
    for(const rect of mark.rects){
      const node=element('div','','pdfMark'+(mark.comment?' annotated':''));
      place(node,rect);
      layer.append(node);
    }
  }
  layer.setAttribute('aria-hidden','true');
  sheet.append(layer);
}
async function showPDF(doc,pageNumber,version) {
  try {
    const page=await (await pdfFor(doc)).getPage(pageNumber);
    const content=await page.getTextContent();
    if(version!==renderVersion)return;
    const base=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:2.5});
    const canvas=document.createElement('canvas');
    canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
    const duplicate=document.createElement('canvas');
    const pages={original:canvas,translated:duplicate};
    pageObserver=new ResizeObserver(entries=>{
      for(const entry of entries){
        entry.target.style.setProperty('--total-scale-factor',entry.contentRect.width/base.width);
        for(const paragraph of entry.target.querySelectorAll('.pdfBlock'))fitParagraph(paragraph);
      }
    });
    for(const [side,image] of Object.entries(pages)){
      const sheet=element('div','','pdfPage');
      sheet.style.aspectRatio=base.width+' / '+base.height;
      sheet.style.width=zoom*100+'%';
      sheet.style.setProperty('--total-scale-factor',($(side).clientWidth-24)/base.width);
      image.setAttribute('aria-label','第 '+pageNumber+' 页 PDF 原始版式');
      sheet.append(image);
      $(side).replaceChildren(sheet);
      pageObserver.observe(sheet);
      if(side==='original'){
        const layer=element('div','','pdfTextLayer');
        sheet.append(layer);
        const textLayer=new pdfjs.TextLayer({textContentSource:content,container:layer,viewport:base});
        await textLayer.render();
      }else{
        const legacy=doc.layoutTranslations?.[pageNumber-1];
        const translations=doc.blockTranslations?.[pageNumber-1];
        if(translations||legacy){
          const overlay=element('div','','pdfOverlay');
          const blocks=positionedBlocks(positionedLines(content,base),pageNumber);
          for(const block of blocks){
            const translation=translations?.[block.id] || (legacy?previousTranslation(block,legacy):'');
            if(!translation || translation===block.text)continue;
            const node=element('div',translation,'pdfBlock');
            if(block.heading||block.title)node.classList.add('pdfHeading');
            if(block.title||block.heading==='摘要')node.classList.add('pdfCentered');
            const font=block.lines[0].height*(block.heading||block.title?1:.92);
            node.dataset.font=100*font/base.width;
            const padding=Math.min(2,block.lines[0].height*.17);
            place(node,{
              x:Math.max(0,block.x-padding),y:Math.max(0,block.y-padding),
              width:block.width+padding*2,height:block.height+padding*2
            },base.width,base.height);
            overlay.append(node);
          }
          sheet.append(overlay);
          for(const paragraph of overlay.children)fitParagraph(paragraph);
        }
      }
      if(version!==renderVersion)return;
      drawPDFMarks(sheet,doc,pageNumber,side);
    }
    await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
    if(version!==renderVersion)return;
    duplicate.width=canvas.width;duplicate.height=canvas.height;
    duplicate.getContext('2d').drawImage(canvas,0,0);
    panPDF(Number($('readerPan').value)/100);
  }catch{
    if(version!==renderVersion)return;
    for(const side of ['original','translated'])$(side).replaceChildren(element('p','此页 PDF 版式渲染失败。','empty'));
  }
}
function render() {
  clearSelection();
  const version=++renderVersion;
  pageObserver?.disconnect();
  $('pages').textContent='/ '+current.pages.length;
  $('pageNumber').value=index+1;$('pageNumber').max=current.pages.length;$('pageNumber').disabled=false;
  $('prev').disabled=index===0;
  $('next').disabled=index===current.pages.length-1;
  $('layout').hidden=!current.file;
  $('layout').textContent=pdfLayout?'查看纯文本':'返回 PDF 版式';
  $('readerControls').hidden=false;
  readerDesk.style.setProperty('--reading-scale',zoom);
  updateZoomControls();
  readerDesk.classList.toggle('pdfReader',pdfLayout);
  $('translateAll').hidden=!pdfLayout;
  $('translationMode').hidden=!pdfLayout;
  const edition=current.translationEditions?.[index];
  const hasTranslation=Boolean(current.blockTranslations?.[index]||current.layoutTranslations?.[index]);
  $('generate').disabled=guideBusy||!canGenerateGuide(current);
  $('translate').disabled=translationBusy||!current.pages[index];
  $('translate').textContent=(pdfLayout?(current.blockTranslations?.[index]||current.layoutTranslations?.[index]):current.translations[index])?'重新翻译本页':'翻译本页';
  $('translationState').hidden=!pdfLayout;
  $('translationState').textContent=hasTranslation?(edition==='academic'?'学术精译 · 已逐段校对':edition==='browser'?'浏览器快译':'快速译文'):
    current.pages[index]?'本页待翻译 · 显示原版式预览':'本页没有可提取文字 · 显示原版式';
  for(const side of ['original','translated']){
    const pane=$(side);
    pane.classList.toggle('pdfPane',pdfLayout);
    if(pdfLayout){pane.replaceChildren(element('p','正在加载 PDF 版式…','empty'));pane.scrollTop=0;pane.scrollLeft=0;}
  }
  renderGuide();
  renderMarks();
  if(pdfLayout)return showPDF(current,index+1,version);
  setPaper('original',current.pages[index]);
  setPaper('translated',current.translations[index]);
}
for(const [side,other] of [['original','translated'],['translated','original']]){
  $(side).addEventListener('scroll',()=>{
    const pane=$(side), peer=$(other);
    if(!pdfLayout || !pane.querySelector('.pdfPage') || !pane.getClientRects().length)return;
    const extent=pane.scrollWidth-pane.clientWidth;
    if(extent<=0)return;
    const position=pane.scrollLeft/extent;
    $('readerPan').value=Math.round(position*100);
    if(!peer.getClientRects().length||!peer.querySelector('.pdfPage'))return;
    const next=position*(peer.scrollWidth-peer.clientWidth);
    if(Math.abs(peer.scrollLeft-next)>1)peer.scrollLeft=next;
  });
}
$('library').onchange=()=>openDoc(docs.find(doc=>doc.id===$('library').value));
$('prev').onclick=()=>jump(index);
$('next').onclick=()=>jump(index+2);
$('pageNumber').onchange=()=>{const page=Number($('pageNumber').value);if(page>=1&&page<=current.pages.length)jump(page);else $('pageNumber').value=index+1;};
$('layout').onclick=()=>{pdfLayout=!pdfLayout;render();};
$('note').oninput=()=>{current.note=$('note').value;void save(current);};
for (const tab of document.querySelectorAll('[data-tab]')) tab.onclick=()=>{
  for(const other of document.querySelectorAll('[data-tab]')){
    const active=other===tab;
    other.setAttribute('aria-pressed',active);
    $(other.dataset.tab).hidden=!active;
  }
};

document.addEventListener('selectionchange',()=>{
  const s=window.getSelection();
  if(!current||!s.rangeCount||s.isCollapsed)return;
  const range=s.getRangeAt(0);
  for(const side of ['original','translated']){
    const pane=$(side);
    if(pane.querySelector('.empty')||!pane.contains(range.startContainer)||!pane.contains(range.endContainer))continue;
    const prefix=document.createRange();prefix.selectNodeContents(pane);prefix.setEnd(range.startContainer,range.startOffset);
    const start=prefix.toString().length,quote=range.toString();
    if(!quote.trim())continue;
    anchor={page:index+1,side,start,end:start+quote.length,quote};
    if(pdfLayout){
      const sheet=pane.querySelector('.pdfPage')?.getBoundingClientRect();
      if(!sheet?.width)continue;
      const rects=[...range.getClientRects()].filter(rect=>rect.width>0&&rect.height>0)
        .map(rect=>({x:(rect.left-sheet.left)/sheet.width,y:(rect.top-sheet.top)/sheet.height,width:rect.width/sheet.width,height:rect.height/sheet.height}));
      if(!rects.length)continue;
      anchor.rects=rects;
    }
    $('selected').textContent=quote;
    $('selection').hidden=false;
    return;
  }
});
function addMark(comment) {
  if(!anchor)return;
  current.marks.push({...anchor,id:crypto.randomUUID(),comment});
  void save(current);
  if(pdfLayout){
    const side=anchor.side;
    const sheet=$(side).querySelector('.pdfPage');
    sheet?.querySelector('.pdfMarks')?.remove();
    if(sheet)drawPDFMarks(sheet,current,index+1,side);
    clearSelection();renderMarks();
  }else render();
}
$('highlight').onclick=()=>addMark('');
function showAnnotation(mark) {
  editing=mark||null;
  $('annotation').returnValue='';
  $('quote').textContent=(mark||anchor).quote;
  $('comment').value=mark?.comment||'';
  $('annotation').showModal();
}
$('annotate').onclick=()=>{if(anchor)showAnnotation();};
$('annotation').onclose=()=>{
  const value=$('comment').value.trim();
  if($('annotation').returnValue==='save'&&value){
    if(editing){editing.comment=value;void save(current);render();}
    else addMark(value);
  }
  editing=null;
};
function renderMarks() {
  const root=$('markItems');root.replaceChildren();
  if(!current.marks.length)root.append(element('p','在任一栏选中文字，即可划线或添加批注。','empty'));
  for(const mark of current.marks){
    const box=element('article','','record');
    box.append(element('strong','第 '+mark.page+' 页 · '+(mark.side==='original'?'原文':'译文')),element('span',mark.quote,'evidence'));
    if(mark.comment)box.append(element('p',mark.comment));
    box.append(button('定位',()=>jump(mark.page,mark.side,mark.quote,mark)),button(mark.comment?'编辑批注':'补写批注',()=>showAnnotation(mark)),button('删除',()=>{
      current.marks=current.marks.filter(item=>item!==mark);void save(current);render();
    }));
    root.append(box);
  }
}
function isSilicon(value){return value==='siliconflow'||value==='siliconflow-35b';}
function providerHint(){
  const selected=$('provider').value;
  const help=$('providerHint');
  help.replaceChildren();
  if(selected==='openai'){help.textContent='使用有余额的 OpenAI API Key。';return;}
  if(isSilicon(selected)){
    const link=element('a','创建硅基流动 API Key');
    link.href='https://cloud.siliconflow.cn/account/ak';
    link.target='_blank';link.rel='noopener noreferrer';
    help.append(link,document.createTextNode('。费用和代金券抵扣以硅基流动账单为准。'));
    return;
  }
  if(selected==='deepseek-official'){
    const link=element('a','创建 DeepSeek API Key');
    link.href='https://platform.deepseek.com/api_keys';
    link.target='_blank';link.rel='noopener noreferrer';
    help.append(link,document.createTextNode('。导读会发送原始 PDF，按 DeepSeek API 账户计费。'));
    return;
  }
  const link=element('a','创建免费的 OpenRouter Key');
  link.href='https://openrouter.ai/keys';link.target='_blank';link.rel='noopener noreferrer';
  help.append(link,document.createTextNode('。由 OpenRouter 从当前可用的免费模型中选择，受平台限额约束。'));
}
const providerNames={siliconflow:'硅基流动 27B','siliconflow-35b':'硅基流动 35B-A3B',openai:'OpenAI',free:'OpenRouter 免费自动选择','deepseek-official':'DeepSeek'};
function connectionStatus(){
  return apiKey?(modelLimited?'Key 已验证 · 模型限流':'已连接 '+providerNames[provider]):hosted?'可使用站点 OpenAI':'AI 未连接';
}
function keyFeedback(message,error=false){
  $('keyStatus').textContent=message;
  $('keyStatus').classList.toggle('error',error);
}
$('provider').onchange=()=>{providerHint();keyFeedback(connectionStatus());};
$('settings').onclick=()=>{
  $('key').value='';
  $('provider').value=apiKey?provider:hosted?'openai':provider;
  providerHint();
  keyFeedback(apiKey?connectionStatus()+'。Key 保存在当前页面会话中。':connectionStatus());
  $('config').showModal();
};
let connectionTest;
$('configForm').onsubmit=async event=>{
  event.preventDefault();
  if(connectionTest)return;
  const selected=$('provider').value;
  const key=$('key').value.trim()||(isSilicon(selected)&&isSilicon(provider)?apiKey:'');
  if(!key){keyFeedback('请先输入所选服务的 Key。',true);$('key').focus();return;}
  if(!validKey(key)){
    keyFeedback('Key 含有空格、换行或非英文字符。请从平台重新复制完整的 API Key。',true);
    $('key').focus();
    return;
  }
  const attempt=new AbortController();
  connectionTest=attempt;
  $('saveKey').disabled=true;
  $('saveKey').textContent='正在测试…';
  keyFeedback('正在向 '+providerNames[selected]+' 发送测试请求…');
  try{
    const result=await ask('probe',['connection check'],{key,provider:selected,signal:attempt.signal});
    if(result.ok!==true)throw Error('连接测试未返回成功状态。');
    if(attempt.signal.aborted)return;
    apiKey=key;
    provider=selected;
    modelLimited=Boolean(result.rateLimited);
    $('key').value='';
    $('aiStatus').textContent=connectionStatus();
    if(current&&!guideBusy){$('generate').disabled=!canGenerateGuide(current);renderGuide();}
    keyFeedback(result.rateLimited?result.message:connectionStatus()+'。现在可以关闭设置并生成导读。',modelLimited);
  }catch(error){
    if(!attempt.signal.aborted)keyFeedback(error.message+(apiKey?'。已保留之前的连接。':''),true);
  }finally{
    if(connectionTest===attempt){
      connectionTest=null;
      $('saveKey').disabled=false;
      $('saveKey').textContent='测试并使用 Key';
    }
  }
};
$('closeSettings').onclick=()=>$('config').close();
$('config').onclose=()=>{
  connectionTest?.abort();
  connectionTest=null;
  $('saveKey').disabled=false;
  $('saveKey').textContent='测试并使用 Key';
  $('key').value='';
};
async function ask(task,pages,options={}){
  const key=options.key??apiKey;
  const selected=options.provider??(key?provider:'openai');
  const timeout=AbortSignal.timeout(task==='probe'?30000:task==='pdf-guide'?350000:task==='guide'?165000:100000);
  const form=new FormData();
  form.append('task',task);
  form.append('provider',selected);
  if(isSilicon(selected)&&task!=='probe'){
    const images=options.images||await materialImages(pages);
    for(const [index,{blob,page}] of images.entries()){
      form.append('image',blob,'material-'+(index+1)+'.jpg');
      if(page)form.append('page',String(page));
    }
  }else if(pages instanceof Blob)form.append('file',pages,'paper.pdf');
  else if(task!=='probe'){
    const document=new Blob([JSON.stringify(pages,null,2)],{type:'text/plain;charset=utf-8'});
    form.append('file',document,'reading-material.txt');
  }
  const signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout;
  try{
    const response=await fetch('/api/read',{method:'POST',signal,redirect:'manual',headers:key?{'x-paper-api-key':key}:{},body:form});
    if(signInRequired(response))throw Error('网站会话已失效。请重新打开论文精读 Agent 并登录。');
    const data=await response.json().catch(()=>null);
    if(!data&&[401,403].includes(response.status))throw Error('网站没有访问权限。请重新登录后再试。');
    if(!response.ok||!data){
      const error=new Error(data?.error||'网站未收到有效响应（HTTP '+response.status+'），请重试。');
      error.status=response.status;
      if(task!=='probe'&&isSilicon(selected)&&selected===provider&&response.status===429){
        modelLimited=true;
        $('aiStatus').textContent=connectionStatus();
      }
      throw error;
    }
    if(task!=='probe'&&modelLimited&&selected===provider){modelLimited=false;$('aiStatus').textContent=connectionStatus();}
    return data;
  }catch(error){
    if(error.name==='TimeoutError')throw Error('等待模型响应超时，请重试或切换模型服务。');
    if(error instanceof TypeError)throw Error(await connectionFailure());
    throw error;
  }
}
let translator;
async function getTranslator() {
  if(translator)return translator;
  if(!globalThis.Translator)return null;
  const options={sourceLanguage:'en',targetLanguage:'zh-Hans'};
  const availability=await Translator.availability(options).catch(()=> 'unavailable');
  if(availability==='unavailable')return null;
  translator=await Translator.create(options).catch(()=>null);
  return translator;
}
function parts(text,length) {
  const result=[];
  while(text.length>length){
    const split=text.lastIndexOf('\n',length);
    const offset=split>length/2?split:length;
    result.push(text.slice(0,offset));
    text=text.slice(offset);
  }
  if(text)result.push(text);
  return result;
}
async function pageBlocks(doc,pageIndex) {
  if(pageIndex<0||pageIndex>=doc.pages.length)return [];
  if(!blockCache.has(doc))blockCache.set(doc,new Map());
  const cached=blockCache.get(doc);
  if(cached.has(pageIndex))return cached.get(pageIndex);
  const page=await (await pdfFor(doc)).getPage(pageIndex+1);
  const viewport=page.getViewport({scale:1});
  const blocks=readingOrder(positionedBlocks(positionedLines(await page.getTextContent(),viewport),pageIndex+1),viewport.width);
  cached.set(pageIndex,blocks);
  return blocks;
}
async function translatePositioned(doc, pageIndex, edition, engine) {
  const blocks=await pageBlocks(doc,pageIndex);
  const translations=Object.fromEntries(blocks.filter(block=>block.heading).map(block=>[block.id,block.heading]));
  const pending=blocks.filter(block=>!block.heading);
  if(edition!=='browser'){
    const accurate=edition==='academic';
    const [previous,next]=accurate?await Promise.all([pageBlocks(doc,pageIndex-1),pageBlocks(doc,pageIndex+1)]):[[],[]];
    const batchSize=accurate&&(!apiKey||provider==='openai')?10:25;
    for(let offset=0;offset<pending.length;offset+=batchSize){
      if(stopTranslation)return false;
      const batch=pending.slice(offset,offset+batchSize);
      const lines=batch.map(({id,text})=>({id,text}));
      const context=accurate?{
        glossary:doc.academicGlossary,
        before:takeContext(offset?pending.slice(0,offset):previous,'end'),
        after:takeContext(pending.slice(offset+batch.length).length?pending.slice(offset+batch.length):next,'start')
      }:{};
      const payload={page:pageIndex+1,lines,...context};
      let output=translationResult(await ask(accurate?'academic':'layout',[payload]),batch);
      if(accurate){
        const reviewLines=lines.map(({id,text})=>({id,source:text,draft:output.get(id)}));
        output=translationResult(await ask('review',[{...payload,lines:reviewLines}]),batch);
      }
      for(const [id,text] of output)translations[id]=text;
    }
  }else{
    for(const line of pending){
      if(stopTranslation)return false;
      translations[line.id]=await engine.translate(line.text);
    }
  }
  doc.blockTranslations ??= {};
  doc.translationEditions ??= {};
  doc.blockTranslations[pageIndex]=translations;
  doc.translationEditions[pageIndex]=edition;
  await save(doc);
  return true;
}
async function translatePDF(all) {
  if(translationBusy){
    if(all){stopTranslation=true;$('translateAll').textContent='正在停止…';}
    return;
  }
  const doc=current,start=index;
  const academic=$('translationMode').value==='academic';
  const edition=academic?'academic':hosted||apiKey?'quick':'browser';
  if(academic&&!hosted&&!apiKey){
    $('settings').click();
    quiet('学术精译可使用免费的 OpenRouter Key。也可以切换到快速翻译。',true);
    return;
  }
  const translationPages=all?doc.pages.flatMap((text,i)=>{
    const complete=academic?doc.translationEditions?.[i]==='academic':Boolean(doc.blockTranslations?.[i]);
    return text&&!complete?[i]:[];
  }):[start];
  if(!translationPages.length){quiet('可提取文字的页面均已完成翻译。');return;}
  if(doc.marks.some(mark=>translationPages.includes(mark.page-1)&&mark.side==='translated'&&mark.rects) &&
    !window.confirm('重新翻译可能改变译文划线所指的文字。批注和摘录仍会保留。继续吗？'))return;
  translationBusy=true;stopTranslation=false;
  $('translate').disabled=true;
  $('translationMode').disabled=true;
  $('translateAll').disabled=!all;
  $('translateAll').textContent=all?'停止全文翻译':'翻译全文';
  try{
    const engine=hosted||apiKey?null:await getTranslator();
    if(!hosted&&!apiKey&&!engine){$('settings').click();throw Error('当前浏览器无法使用本机翻译。请到 AI 设置配置 OpenRouter 或 OpenAI 的 Key。');}
    if(academic&&!doc.academicGlossary){
      quiet('正在根据论文原文生成术语表…');
      const excerpts=sourceForGlossary(doc.pages);
      doc.academicGlossary=readGlossary(await ask('glossary',excerpts),excerpts);
      await save(doc);
    }
    let completed=0;
    for(const pageIndex of translationPages){
      if(stopTranslation)break;
      quiet((academic?'正在精译并校对第 ':'正在翻译第 ')+(pageIndex+1)+' 页 · '+(completed+1)+' / '+translationPages.length);
      if(!await translatePositioned(doc,pageIndex,edition,engine))break;
      completed++;
      if(current===doc&&index===pageIndex&&pdfLayout)void render();
    }
    quiet(stopTranslation?'已停止全文翻译，完成的页面已保存。':'译文已保存 · 本次完成 '+completed+' 页。');
  }catch(error){quiet(error.message,true);}
  finally{
    translationBusy=false;
    $('translateAll').disabled=false;
    $('translationMode').disabled=false;
    $('translateAll').textContent='翻译全文';
    if(current)void render();
  }
}
$('translateAll').onclick=()=>translatePDF(true);
$('translate').onclick=async()=>{
  if(pdfLayout)return translatePDF(false);
  if(!current||translationBusy)return;
  const doc=current,page=index,text=doc.pages[page];
  if(doc.marks.some(mark=>mark.page===page+1&&mark.side==='translated') && !window.confirm('本页已有译文划线或批注。重新翻译后，旧记录仍可查看和导出，但可能无法定位。继续吗？'))return;
  translationBusy=true;$('translate').disabled=true;
  quiet('正在翻译第 '+(page+1)+' 页…');
  try {
    let output=[];
    if(hosted||apiKey){
      for(const chunk of parts(text,5500)){
        const data=await ask('translate',[{page:page+1,text:chunk}]);
        if(typeof data.translation!=='string'||!data.translation.trim())throw Error('没有收到有效译文。');
        output.push(data.translation);
      }
    } else if(/[\u3400-\u9fff]/.test(text) && (text.match(/[\u3400-\u9fff]/g)?.length||0)>text.replace(/\s/g,'').length/3){
      output=[text];
    } else {
      const engine=await getTranslator();
      if(!engine){$('settings').click();throw Error('当前浏览器无法使用本机翻译。请到 AI 设置配置 OpenRouter 或 OpenAI 的 Key。');}
      for(const chunk of parts(text,1500)) output.push(await engine.translate(chunk));
    }
    doc.translations[page]=output.join('\n');
    await save(doc);
    quiet('第 '+(page+1)+' 页译文已保存。');
  }catch(error){quiet(error.message,true);}
  finally{translationBusy=false;if(current)render();}
};

const normalize=text=>text.replace(/\s+/g,' ').trim();
const emptyGuide=()=>Object.fromEntries(Object.keys(categories).map(key=>[key,[]]));
function verifiedGuide(data,pages) {
  const result=emptyGuide();
  for(const key of Object.keys(result)){
    if(!Array.isArray(data[key]))continue;
    for(const item of data[key]){
      if(typeof item?.text!=='string'||typeof item.quote!=='string')continue;
      const page=Number(item.page),quote=normalize(item.quote);
      const source=pages.find(entry=>entry.page===page&&normalize(entry.text).includes(quote));
      if(!source||quote.length<24||!item.text.trim())continue;
      const start=normalize(source.text).indexOf(quote);
      const units=[...source.text.matchAll(/\S+|\s+/g)];
      let pos=0,first,finish;
      for(const match of units){
        const size=/^\s+$/.test(match[0])?1:match[0].length;
        if(pos===0&&/^\s+$/.test(match[0]))continue;
        if(first===undefined&&pos+size>start)first=match.index+start-pos;
        if(pos+size>=start+quote.length){finish=match.index+start+quote.length-pos;break;}
        pos+=size;
      }
      result[key].push({text:item.text.trim(),page,quote:source.text.slice(first,finish)||item.quote.trim()});
    }
  }
  return result;
}
function extractGuide(pages) {
  const guide=emptyGuide();
  const cues={
    innovation:/\b(our contributions? (are|include)|we (introduce|propose|present) (a|an|the|our|three|two)|our main contribution)\b/i,
    method:/\b(our (method|approach|framework|model) (uses|consists|combines|operates|is based)|we (train|optimize|implement|design) (the|our|a))\b/i,
    results:/\b(our (results|experiments) (show|demonstrate|indicate)|we outperform|achieves? [0-9]|findings (show|indicate)|results suggest)\b/i,
    limitations:/\b(our (work|study|method|approach|model) (is limited|has (a |several )?limitations?)|a limitation of our|one limitation of our|our limitations?)\b/i,
    future:/\b(in future work,? we|we (leave|plan|intend) .{0,150}(future|explore|investigate|extend)|we will (explore|investigate|extend))\b/i
  };
  for(const {page,text} of pages){
    for(const match of text.matchAll(/[^.!?]+(?:[.!?](?=\s|$)|$)/g)){
      const quote=match[0].trim();
      if(quote.length<36||quote.length>550)continue;
      for(const [key,re] of Object.entries(cues)){
        if(re.test(normalize(quote))&&guide[key].length<3)guide[key].push({page,quote,text:''});
      }
    }
  }
  return guide;
}
$('localGuide').onclick=async()=>{
  if(!current)return;
  const doc=current;
  showLocalGuide=!showLocalGuide;
  if(showLocalGuide&&!doc.localGuide){
    doc.localGuide=extractGuide(doc.pages.map((text,index)=>({page:index+1,text})));
    void save(doc);
  }
  renderGuide();
  if(!guideBusy&&showLocalGuide)guideFeedback('已在本机提取原文。每条摘录都能按页回看，无需等待模型。');
  else if(!guideBusy)$('guideProgress').hidden=true;
};
function guideFeedback(message,error=false){
  const panel=$('guideProgress');
  panel.hidden=false;
  panel.textContent=message;
  panel.classList.toggle('error',error);
}
function canGenerateGuide(doc){
  return Boolean(doc.pages.some(Boolean) || (doc.file&&(hosted||apiKey)));
}
async function readOriginalPDF(doc,model){
  if(!isSilicon(model.provider))return extractPDFGuide(await ask('pdf-guide',doc.file,model),doc.pages,verifiedGuide);
  const pdf=await pdfFor(doc);
  const checkpoint=doc.siliconGuideCheckpoint??{next:1,result:emptyGuide()};
  doc.siliconGuideCheckpoint=checkpoint;
  while(checkpoint.next<=pdf.numPages){
    const images=[];
    const last=Math.min(checkpoint.next+2,pdf.numPages);
    for(let page=checkpoint.next;page<=last;page++)images.push(await pageImage(pdf,page));
    const output=await ask('pdf-guide',null,{...model,images});
    const visiblePages=doc.pages.map((text,index)=>index+1>=checkpoint.next&&index+1<=last?text:'');
    const result=extractPDFGuide(output,visiblePages,verifiedGuide);
    for(const key of Object.keys(result)){
      for(const item of result[key]){
        if(item.page>=checkpoint.next&&item.page<=last)checkpoint.result[key].push(item);
      }
    }
    checkpoint.next=last+1;
    if(Object.values(checkpoint.result).some(items=>items.length)){
      doc.guide={data:checkpoint.result,mode:'partial'};
      if(current===doc)renderGuide();
    }
    await save(doc);
  }
  delete doc.siliconGuideCheckpoint;
  return checkpoint.result;
}
$('generate').onclick=async()=>{
  if(!current||guideBusy)return;
  const doc=current;
  const usingAI=Boolean(hosted||apiKey);
  if((doc.guideCheckpoint||doc.siliconGuideCheckpoint)&&!usingAI){
    guideFeedback('请先重新连接 AI 服务，再继续之前的导读。');
    $('settings').click();
    return;
  }
  const model={key:apiKey,provider:apiKey?provider:'openai'};
  const originalPDF=Boolean(doc.file&&usingAI);
  const limit=(model.provider==='free'||isSilicon(model.provider))?6500:10000;
  const pages=doc.pages.flatMap((text,p)=>parts(text,limit).map(chunk=>({page:p+1,text:chunk})));
  guideBusy=true;
  $('generate').disabled=true;
  $('generate').textContent='正在生成…';
  const began=Date.now();
  let stage=usingAI?'正在准备论文原文…':'正在查找原文摘录…';
  guideFeedback(stage);
  let retries=0;
  const timer=setInterval(()=>guideFeedback(stage+' · 已等待 '+Math.floor((Date.now()-began)/1000)+' 秒'),1000);
  try {
    if(originalPDF){
      stage='正在阅读原始 PDF 并生成导读…';
      guideFeedback(stage);
      const result=await readOriginalPDF(doc,model);
      const count=Object.values(result).reduce((total,items)=>total+items.length,0);
      if(!count)throw Error('没有找到可定位的证据，已保留之前的导读。');
      doc.guide={data:result,mode:'pdf'};
      delete doc.guideCheckpoint;
      delete doc.siliconGuideCheckpoint;
      showLocalGuide=false;
      await save(doc);
      guideFeedback('导读已保存 · '+count+' 条可定位的论文依据。');
    }else if(!usingAI){
      doc.guide={data:extractGuide(pages),mode:'extract'};
      await save(doc);
      guideFeedback('原文摘录已生成。连接 AI 服务后可生成中文导读。');
    }else{
      const checkpoint=doc.guideCheckpoint??{result:emptyGuide(),pending:guideBatches(pages,limit),done:0};
      doc.guideCheckpoint=checkpoint;
      const {result,pending}=checkpoint;
      while(pending.length){
        const batchPages=pending[0];
        stage='正在生成论文导读…';
        guideFeedback(stage);
        let data;
        try{data=await ask('guide',batchPages,model);}
        catch(error){
          const smaller=[413,504].includes(error.status)||error.message.includes('等待模型响应超时')?splitGuideBatch(batchPages):null;
          if(smaller)pending.splice(0,1,...smaller);
          if(!smaller||retries>=1)throw error;
          retries++;
          stage='响应较慢，正在重试…';
          guideFeedback(stage);
          await save(doc);
          continue;
        }
        if(!Object.keys(result).every(key=>Array.isArray(data[key])))throw Error('模型未返回完整的导读分类，请重试或切换模型。');
        const evidence=verifiedGuide(data,batchPages);
        for(const key of Object.keys(result)){
          for(const item of evidence[key])if(!result[key].some(old=>old.page===item.page&&normalize(old.quote)===normalize(item.quote)))result[key].push(item);
        }
        retries=0;
        pending.shift();
        checkpoint.done++;
        if(pending.length)doc.guide={data:result,mode:'partial'};
        await save(doc);
        if(current===doc)renderGuide();
      }
      doc.guide={data:result,mode:'ai'};
      delete doc.guideCheckpoint;
      await save(doc);
      const count=Object.values(result).reduce((total,items)=>total+items.length,0);
      guideFeedback(count?'导读已生成并保存 · '+count+' 条可定位的原文依据。':'生成已结束。本次没有找到可核验的原文依据。');
    }
  }catch(error){
    await save(doc);
    const done=doc.guideCheckpoint?.done||(doc.siliconGuideCheckpoint?.next||1)-1;
    const message=error.name==='TimeoutError'?'读取论文并生成导读超时，请重试。':error.message;
    guideFeedback('导读暂未完成。'+message+(done?' 已保存已完成的导读。':'')+' 可以先看「原文速览」。',true);
  }
  finally{
    clearInterval(timer);
    guideBusy=false;
    if(current){
      $('generate').disabled=!canGenerateGuide(current);
      renderGuide();
    }
  }
};
function renderGuide() {
  const container=$('guideItems');container.replaceChildren();
  const partial=Boolean(current.guideCheckpoint||current.siliconGuideCheckpoint);
  if(!guideBusy)$('generate').textContent=partial?'继续生成导读':'生成论文导读';
  $('localGuide').disabled=!current.pages.some(Boolean);
  $('localGuide').textContent=showLocalGuide?'返回 AI 导读':'原文速览';
  $('localGuide').setAttribute('aria-pressed',showLocalGuide);
  $('guideState').textContent=showLocalGuide?'按论文措辞提取的原文摘录，可能漏掉相关段落。':partial?'导读尚未完成，以下只显示已核验的结果。':current.guide?.mode==='extract'?'原文摘录模式按措辞查找证据，可能漏掉相关段落。请配置 AI 后重新生成中文导读。':'每条导读附可定位的论文原文。缺少可核验依据的条目会留空。';
  for(const [key,title] of Object.entries(categories)){
    const box=element('section','','record');
    box.append(element('h2',title));
    const items=showLocalGuide?current.localGuide?.[key]:current.guide?.data[key];
    if(!items?.length){
      box.append(element('p',showLocalGuide?'速览未提取到相关原文。':partial?'目前暂无已核验的原文依据。':current.guide?'未找到可核验的原文依据。':'等待生成。','empty'));
    }else{
      for(const item of items){
        if(item.text)box.append(element('p',item.text));
        box.append(element('span',item.quote||'图表或公式依据 · '+item.label+' · 请对照原页核实','evidence'));
        box.append(button('定位第 '+item.page+' 页',()=>{
          if(item.label&&current.file){
            pdfLayout=true;
            if($('readerView').value==='translated'){
              $('readerView').value='original';
              readerDesk.dataset.view='original';
            }
          }
          jump(item.page,'original',item.quote||item.label);
        }));
      }
    }
    container.append(box);
  }
}
$('export').onclick=()=>{
  const doc=current;
  const displayedGuide=showLocalGuide?{mode:'extract',data:doc.localGuide}:doc.guide;
  const lines=['# '+doc.name,'',...(doc.source?['来源 '+doc.source,'']:[]),'## 论文导读',''];
  if(displayedGuide?.mode==='extract')lines.push('原文摘录模式','');
  if((doc.guideCheckpoint||doc.siliconGuideCheckpoint)&&!showLocalGuide)lines.push('导读尚未完成，以下为已生成内容。','');
  for(const [key,title] of Object.entries(categories)){
    lines.push('### '+title,'');
    const items=displayedGuide?.data?.[key]||[];
    if(!items.length)lines.push(displayedGuide?'未找到可核验的原文依据。':'尚未生成。','');
    for(const item of items){
      if(item.text)lines.push(item.text,'');
      lines.push('第 '+item.page+' 页',...(item.quote?item.quote.split('\n').map(line=>'> '+line):['图表或公式依据 · '+item.label]),'');
    }
  }
  lines.push('## 划线与批注','');
  for(const mark of doc.marks){
    lines.push('### 第 '+mark.page+' 页 · '+(mark.side==='original'?'原文':'译文')+' · '+(mark.comment?'批注':'划线'),'',...mark.quote.split('\n').map(line=>'> '+line),'');
    if(mark.comment)lines.push(mark.comment,'');
  }
  if(!doc.marks.length)lines.push('暂无记录。','');
  lines.push('## 阅读笔记','',doc.note||'暂无记录。','');
  const href=URL.createObjectURL(new Blob([lines.join('\n')],{type:'text/markdown;charset=utf-8'}));
  const a=document.createElement('a');a.href=href;a.download=doc.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,120)+'-精读记录.md';
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),2000);
};
fetch('/api/config').then(r=>r.json()).then(data=>{
  hosted=data.configured;
  $('aiStatus').textContent=connectionStatus();
  if(hosted)$('configHint').textContent='本站已配置模型服务。也可以连接自己的账户。';
}).catch(()=>{});
try {
  const database=await db;
  const all=database.transaction('papers').objectStore('papers').getAll();
  all.onsuccess=()=>{
    docs=all.result;
    for(const doc of docs){
      if(!/^(title|untitled|paper|document)$/i.test(doc.name))continue;
      const title=doc.pages[0]?.split('\n').find(line=>line.trim().length>12)?.trim();
      if(title && title.length<220){doc.name=title;void save(doc);}
    }
    if(docs.length)openDoc(docs.at(-1));
    else quiet(initial);
  };
}catch{quiet('当前浏览器无法使用本地存储，请及时导出记录。',true);}
