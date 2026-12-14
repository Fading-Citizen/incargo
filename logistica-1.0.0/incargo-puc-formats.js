'use strict';
((root,factory)=>{
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.IncargoPucFormats=api;
})(typeof globalThis==='object'?globalThis:this,()=>{
 const code=/^[1-9][0-9]{0,11}$/;
 const cleanLabel=(x,max)=>typeof x==='string'&&x.trim().length>=1&&x.trim().length<=max&&!/[\u0000-\u001f\u007f]/.test(x);
 const fold=s=>s.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ');
 const cents=raw=>{
  if(typeof raw!=='string'||!/^\d{1,10}(?:[.,]\d{1,2})?$/.test(raw.trim()))return null;
  const [whole,fraction='']=raw.trim().split(/[.,]/);
  const n=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  return Number.isSafeInteger(n)&&n>0&&n<=999999999999?String(n):null;
 };
 function csvRows(input){
  if(typeof input!=='string'||input.length>450000||input.includes('\0'))throw Error('El CSV es inválido o excede el límite.');
  const s=input.replace(/^\uFEFF/,'');
  const first=s.split(/\r?\n/,1)[0], separator=first.includes(';')?';':',';
  let out=[],line=[],field='',quoted=false,closed=false;
  const add=()=>{line.push(field);field='';closed=false;if(line.length>30)throw Error('Demasiadas columnas en el CSV.');};
  const push=()=>{add();if(line.some(x=>x.trim()))out.push(line);line=[];if(out.length>2001)throw Error('El piloto admite hasta 2.000 cuentas.');};
  for(let i=0;i<s.length;i++){
   const ch=s[i];
   if(quoted){
    if(ch==='"'&&s[i+1]==='"'){field+='"';i++;}else if(ch==='"'){quoted=false;closed=true;}else field+=ch;
   }else if(ch===separator){add();}
   else if(ch==='\r'||ch==='\n'){if(ch==='\r'&&s[i+1]==='\n')i++;push();}
   else if(ch==='"'&&!field&&!closed){quoted=true;}
   else {if(closed||ch==='"')throw Error('Hay comillas sin cerrar correctamente.');field+=ch;}
  }
  if(quoted)throw Error('Hay comillas sin cerrar.');
  if(field||line.length||closed)push();
  return out;
 }
 function parsePucCsv(text){
  const [header=[],...rows]=csvRows(text);
  const hs=header.map(fold);
  const pick=(...keys)=>{const matches=hs.map((h,i)=>keys.includes(h)?i:-1).filter(i=>i>=0);return matches.length===1?matches[0]:-1;};
  const ci=pick('id','codigo'),ni=pick('nombre'),bi=pick('naturaleza');
  if([ci,ni,bi].includes(-1)||!rows.length)throw Error('Usa las columnas ID, NOMBRE y NATURALEZA de Semántica.');
  const seen=new Set();
  return rows.map((r,i)=>{
   const c=r[ci]?.trim(),name=r[ni],n=fold(r[bi]||''),nature=['d','debito'].includes(n)?'D':['c','credito'].includes(n)?'C':'';
   if(r.length!==header.length||!code.test(c||'')||!cleanLabel(name,160)||!nature)throw Error('Revisa la cuenta en la fila '+(i+2)+'.');
   if(seen.has(c))throw Error('Código repetido en la fila '+(i+2)+'.');
   seen.add(c);return {code:c,name:name.trim(),nature};
  });
 }
 function parseSupportXml(text,Parser=globalThis.DOMParser){
  if(typeof text!=='string'||text.length>500000||/<!\s*(?:doctype|entity)\b/i.test(text)||!Parser)throw Error('XML inválido o demasiado grande.');
  const parsed=new Parser().parseFromString(text,'application/xml'), invoice=parsed.documentElement;
  const base='urn:oasis:names:specification:ubl:schema:xsd:';
  const cbc=base+'CommonBasicComponents-2',cac=base+'CommonAggregateComponents-2';
  const child=(node,ns,name)=>node ? Array.from(node.children).filter(el=>el.namespaceURI===ns&&el.localName===name) : [];
  const exact=(node,ns,name)=>{const list=child(node,ns,name);return list.length===1?list[0]:null;};
  if(invoice?.localName!=='Invoice'||invoice?.namespaceURI!==base+'Invoice-2'||parsed.querySelector('parsererror'))throw Error('Usa un XML UBL tipo Invoice correspondiente a un documento soporte.');
  const currency=exact(invoice,cbc,'DocumentCurrencyCode')?.textContent?.trim();
  if(currency!=='COP')throw Error('Solo se acepta un documento en COP.');
  const lines=child(invoice,cac,'InvoiceLine');
  if(!lines.length||lines.length>30)throw Error('El documento debe tener entre 1 y 30 líneas.');
  return lines.map((row,i)=>{
   const item=exact(row,cac,'Item'),desc=exact(item,cbc,'Description')??exact(item,cbc,'Name');
   const amount=exact(row,cbc,'LineExtensionAmount');
   const concept=desc?.textContent?.trim(),minor=cents(amount?.textContent);
   if(!cleanLabel(concept,100)||!minor||amount.getAttribute('currencyID')!=='COP')throw Error('Revisa el concepto, el valor neto o la moneda en la línea '+(i+1)+'.');
   return {concept,minor,source:'xml'};
  });
 }
 const toCsv=(headers,rows)=>[headers,...rows].map(row=>row.map(v=>{
  let s=String(v??'');if(/^[\s=+\-@]/.test(s)&&!/^\d+$/.test(s))s="'"+s;
  return '"'+s.replace(/"/g,'""')+'"';
 }).join(',')).join('\r\n');
 return Object.freeze({cents,fold,parsePucCsv,parseSupportXml,toCsv});
});
