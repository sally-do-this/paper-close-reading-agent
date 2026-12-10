const categories=['innovation','method','results','limitations','future'];
const labelPatterns={
  figure:/^(?:Figure|Fig\.|图)\s*[A-Z]?\.?\d+[\w.()–-]*$/i,
  table:/^(?:Table|Tab\.|表)\s*[A-Z]?\.?\d+[\w.()–-]*$/i,
  equation:/^(?:(?:Equation|Eq\.|公式|式)\s*)?\(?[A-Z]?\.?\d+[\w.–-]*\)?$/i
};

export function extractPDFGuide(data,pages,verifiedGuide) {
  if(!data||!categories.every(key=>Array.isArray(data[key])))throw Error('未收到完整的论文导读。');
  const source=pages.map((text,index)=>({page:index+1,text}));
  const verified=verifiedGuide(data,source);
  for(const key of categories){
    for(const entry of data[key]){
      const {page,kind,label,text}=entry??{};
      if(!Number.isSafeInteger(page)||page<1||page>pages.length||typeof text!=='string'||!text.trim())continue;
      if(!Object.hasOwn(labelPatterns,kind)||typeof label!=='string'||!labelPatterns[kind].test(label.trim()))continue;
      if(verified[key].some(item=>item.page===page&&item.text===text.trim()))continue;
      verified[key].push({page,text:text.trim(),label:label.trim(),kind});
    }
  }
  return verified;
}
