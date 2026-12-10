function splitText(text) {
  const middle=Math.floor(text.length/2);
  const start=Math.floor(text.length*.3);
  const end=Math.ceil(text.length*.7);
  const boundary=text.slice(start,end).search(/\n\s*\n|[.!?。！？]\s/);
  const cut=boundary<0?middle:start+boundary+1;
  return [text.slice(0,cut),text.slice(cut)];
}
export function splitGuideBatch(batch) {
  if(batch.length>1){
    const mid=Math.ceil(batch.length/2);
    return [batch.slice(0,mid),batch.slice(mid)];
  }
  const [page]=batch;
  if(!page||page.text.length<1800)return null;
  return splitText(page.text).map(text=>[{page:page.page,text}]);
}
export function guideBatches(pages,limit) {
  const batches=[];
  let batch=[],size=0;
  for(const page of pages){
    if(size+page.text.length>limit&&batch.length){batches.push(batch);batch=[];size=0;}
    batch.push(page);
    size+=page.text.length;
  }
  if(batch.length)batches.push(batch);
  return batches;
}
