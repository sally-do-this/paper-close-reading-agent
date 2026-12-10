// OpenRouter accepts PDFs. Represent a text attachment as a searchable Unicode PDF.
function textPDF(text) {
  const lines=text.replace(/\r\n?/g,'\n').split('\n').flatMap(line=>{
    const characters=Array.from(line);
    const rows=[];
    for(let start=0;start<characters.length;start+=76)rows.push(characters.slice(start,start+76).join(''));
    return rows.length?rows:[''];
  });
  const hex16=character=>Array.from({length:character.length},(_,i)=>character.charCodeAt(i).toString(16).padStart(4,'0')).join('');
  const characters=[...new Set(lines.join(''))];
  // Use UTF-16 code units as character codes and synthetic codes for supplementary characters.
  const codes=new Map();
  let surrogate=0xd800;
  for(const character of characters){
    if(character.length===1)codes.set(character,hex16(character));
    else codes.set(character,(surrogate++).toString(16));
  }
  const mappings=Array.from(codes,([character,code])=>'<'+code+'> <'+hex16(character)+'>');
  let cmap='/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /PaperText def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n';
  for(let i=0;i<mappings.length;i+=100){
    const group=mappings.slice(i,i+100);
    cmap+=group.length+' beginbfchar\n'+group.join('\n')+'\nendbfchar\n';
  }
  cmap+='endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
  const stream=value=>'<< /Length '+value.length+' >>\nstream\n'+value+'\nendstream';
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [4 0 R] /ToUnicode 5 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor 6 0 R /DW 1000 >>',
    stream(cmap),
    '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-250 -250 1100 1000] /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>'
  ];
  const pages=[];
  for(let i=0;i<lines.length;i+=52){
    const pageId=objects.length+1;
    pages.push(pageId+' 0 R');
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 850 842] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(pageId+1)+' 0 R >>');
    const rows=lines.slice(i,i+52).map(line=>{
      const glyphs=Array.from(line,character=>codes.get(character)).join('');
      const actual=Array.from(line,hex16).join('');
      return '/Span << /ActualText <FEFF'+actual+'> >> BDC <'+glyphs+'> Tj EMC T*';
    });
    objects.push(stream('BT /F1 10 Tf 14 TL 24 806 Td\n'+rows.join('\n')+'\nET'));
  }
  objects[1]='<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.join(' ')+'] >>';
  let pdf='%PDF-1.5\n';
  const offsets=['0000000000 65535 f \n'];
  for(const [index,object] of objects.entries()){
    offsets.push(String(pdf.length).padStart(10,'0')+' 00000 n \n');
    pdf+=(index+1)+' 0 obj\n'+object+'\nendobj\n';
  }
  const xref=pdf.length;
  pdf+='xref\n0 '+offsets.length+'\n'+offsets.join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  return new Blob([pdf],{type:'application/pdf'});
}
