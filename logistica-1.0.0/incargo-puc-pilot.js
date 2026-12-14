'use strict';
(()=>{
 const f=globalThis.IncargoPucFormats;
 const idLike=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
 const code=s=>typeof s==='string'&&/^[1-9][0-9]{0,11}$/.test(s);
 const minor=n=>Number.isSafeInteger(n)&&n>=0;
 const cop=n=>new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',minimumFractionDigits:2}).format(n/100);
 const seedConcepts=['Cargue y descargue','Complementario de transporte'];
 const boundedFile=async(file,limit)=>{if(!file||!file.size||file.size>limit)throw Error('Selecciona un archivo válido de tamaño permitido.');return file.text();};
 function create({root,button,rpc}){
  if(!root||!button||!f||typeof rpc!=='function')return null;
  const q=s=>root.querySelector(s), $=id=>q('#puc-'+id);
  const e=(tag,label)=>{const n=root.ownerDocument.createElement(tag);if(label!==undefined)n.textContent=String(label);return n;};
  const input=(name,value,options={})=>{const n=e('input');Object.assign(n,{name,value,...options});return n;};
  const label=(text,child)=>{const n=e('label',text);n.append(child);return n;};
  const makeButton=(text,fn)=>{const n=e('button',text);n.type='button';n.className='secondary';n.addEventListener('click',fn);return n;};
  const cell=(row,txt)=>row.append(e('td',txt));
  const get=(form,n)=>form.elements.namedItem(n);
  const notice=(message,error=false)=>{const n=$('notice');n.textContent=message;n.dataset.error=String(error);};
  let state=null,preview=null,epoch=0,enabled=false,busy=false,page=0,view='plan';
  const entry=button.parentElement;
  function show(name,focus=true){
   view=name;
   root.querySelectorAll('[data-puc-view]').forEach(n=>n.dataset.pucView===name?n.setAttribute('aria-current','page'):n.removeAttribute('aria-current'));
   root.querySelectorAll('[data-puc-section]').forEach(n=>{n.hidden=n.dataset.pucSection!==name;if(!n.hidden&&focus)n.querySelector('h3')?.focus();});
  }
  function clear(){
   epoch++;enabled=false;busy=false;state=null;preview=null;page=0;button.hidden=true;entry.hidden=true;
   if(!root.hidden)root.hidden=true;
   for(const k of ['accounts','rules','candidates','suggested','lines','preview','draft-list','draft-detail'])$(k).replaceChildren();
   for(const k of ['import','rule','doc'])$(k).reset();
   for(const k of ['hit-count','plan-summary'])$(k).textContent='';
   $('xml').value='';$('account-search').value='';notice('');show('plan',false);
  }
  function checked(data){
   if(!data||data.mode!=='draft_only'||!Number.isSafeInteger(data.revision)||data.revision<0||
      !Array.isArray(data.accounts)||data.accounts.length>2000||
      !data.accounts.every(a=>a&&code(a.code)&&typeof a.name==='string'&&['C','D'].includes(a.nature)&&typeof a.candidate==='boolean')||
      !Array.isArray(data.rules)||data.rules.length>150||!Array.isArray(data.drafts)||data.drafts.length>30)
    throw Error('La respuesta del piloto no es válida.');
   return data;
  }
  function drawAccounts(){
   if(!state)return;
   const term=f.fold($('account-search').value), data=state.accounts.filter(a=>!term||f.fold(a.code+' '+a.name).includes(term));
   const count=40,last=Math.max(0,Math.ceil(data.length/count)-1);page=Math.min(page,last);
   $('accounts').replaceChildren();
   for(const a of data.slice(page*count,(page+1)*count)){
    const row=e('tr');cell(row,a.code);
    // Avoid putting embedded bank account numbers into an on-screen directory.
    cell(row,a.name.replace(/\b\d{7,}\b/g,'••••'));
    cell(row,a.nature==='D'?'Débito':'Crédito');cell(row,a.candidate?'Candidata':'Título / no seleccionable');$('accounts').append(row);
   }
   $('hit-count').textContent=data.length? (page*count+1)+' a '+Math.min((page+1)*count,data.length)+' de '+data.length:'Sin cuentas para mostrar.';
   $('prev').disabled=page===0;$('next').disabled=page===last;
  }
  function draw(){
   const plan=state.plan?'Versión '+state.plan+' · '+state.source+' · '+state.accounts.length+' cuentas':'No hay un plan cargado para el piloto.';
   $('plan-summary').textContent=plan;
   drawAccounts();
   $('candidates').replaceChildren(...state.accounts.filter(x=>x.candidate).map(a=>{const o=e('option',a.name.replace(/\b\d{7,}\b/g,'••••'));o.value=a.code;return o;}));
   $('suggested').replaceChildren(...seedConcepts.map(c=>makeButton(c,()=>{get($('rule'),'label').value=c;get($('rule'),'label').focus();})));
   $('rules').replaceChildren(...state.rules.filter(r=>r&&typeof r.label==='string'&&code(r.debit)&&code(r.credit)).map(r=>{
    const row=e('div');row.className='puc-row';row.append(e('span',r.label+' · Débito '+r.debit+' / Crédito '+r.credit),makeButton('Editar',()=>{
     get($('rule'),'label').value=r.label;get($('rule'),'debit').value=r.debit;get($('rule'),'credit').value=r.credit;get($('rule'),'label').focus();
    }));return row;
   }));
   if(!$('rules').children.length)$('rules').append(e('p','No hay reglas configuradas para este plan.'));
   $('draft-list').replaceChildren(...state.drafts.filter(d=>d&&idLike(d.request_id)&&minor(d.total_minor)).map(d=>{
    const row=e('div');row.className='puc-row';row.append(e('span',d.reference+' · '+cop(d.total_minor)+' · Plan '+d.plan_id),
      makeButton('Abrir borrador',()=>work(async active=>{
       const result=await rpc('incargo_puc_pilot_draft',{p_request:d.request_id});
       if(active())drawEntries($('draft-detail'),result);
      })));return row;
   }));
   if(!$('draft-list').children.length)$('draft-list').append(e('p','Todavía no hay documentos guardados en borrador.'));
   if(!$('lines').children.length)addLine();
  }
  async function pull(active){
   const next=checked(await rpc('incargo_puc_pilot_snapshot',{}));
   if(!active())return;
   if(state&&state.revision!==next.revision)invalidate();
   state=next;draw();
  }
  async function work(fn){
   if(!enabled||busy)return;
   const started=epoch, active=()=>enabled&&started===epoch;
   busy=true;
   try{await fn(active);}
   catch(err){if(active()&&!err?.stale)notice(err?.message||'No se pudo completar el paso. Reintenta.',true);}
   finally{if(active())busy=false;}
  }
  async function ready(){
   clear();const started=epoch;
   try{
    if(await rpc('incargo_puc_pilot_available',{})!==true||started!==epoch)return;
    enabled=true;button.hidden=false;entry.hidden=false;
    if(globalThis.location?.hash==='#contabilidad-piloto')button.click();
   }catch{/* Do not interrupt Operations when the separate pilot is unavailable. */}
  }
  function invalidate(){preview=null;$('preview').replaceChildren();}
  function addLine(line={}){
   if($('lines').children.length>=30)return;
   const box=e('div');box.className='puc-line';box.dataset.source=line.source==='xml'?'xml':'manual';
   const c=input('concept',line.concept||'',{required:true,maxLength:100,placeholder:'Concepto exacto'});
   const v=input('amount',line.minor?(Number(line.minor)/100).toFixed(2):'',{required:true,inputMode:'decimal',maxLength:14,placeholder:'25000,00'});
   for(const el of [c,v])el.addEventListener('input',()=>{box.dataset.source='manual';source.textContent='Ingreso manual';invalidate();});
   const source=e('span',line.source==='xml'?'Origen: XML local':'Ingreso manual');source.className='puc-muted';
   const remove=makeButton('Quitar línea',()=>{box.remove();if(!$('lines').children.length)addLine();invalidate();});
   box.append(label('Concepto',c),label('Valor neto en COP',v),source,remove);$('lines').append(box);
  }
  function payload(){
   const reference=get($('doc'),'reference').value.trim();
   if(reference.length<2)throw Error('Escribe una referencia de prueba.');
   const lines=[...$('lines').children].map(box=>{
    const concept=box.querySelector('[name=concept]').value.trim(),m=f.cents(box.querySelector('[name=amount]').value);
    if(concept.length<3||!m)throw Error('Revisa los conceptos y valores de las líneas.');
    return {concept,minor:m,source:box.dataset.source};
   });
   return {reference,lines};
  }
  function drawEntries(where,result,save){
   if(!result||!['preview','saved'].includes(result.status)||!minor(result.total_minor)||result.total_minor===0||
      !Array.isArray(result.entries)||result.entries.length<2||result.entries.length>60||
      !result.entries.every(r=>r&&code(r.code)&&minor(r.debit_minor)&&minor(r.credit_minor))||
      result.entries.reduce((n,r)=>n+r.debit_minor,0)!==result.total_minor||
      result.entries.reduce((n,r)=>n+r.credit_minor,0)!==result.total_minor)throw Error('No se pudo verificar el cuadre de los asientos.');
   const table=e('table'),wrap=e('div');wrap.className='puc-table-scroll';wrap.append(table);
   const cap=e('caption','Borrador sin efectos contables');table.append(cap);
   const head=e('thead'),tr=e('tr'),body=e('tbody');
   for(const h of ['Concepto','Cuenta','Débito','Crédito']){const th=e('th',h);th.scope='col';tr.append(th);}
   head.append(tr);table.append(head,body);
   for(const line of result.entries){const r=e('tr');cell(r,line.concept);cell(r,line.code);cell(r,cop(line.debit_minor));cell(r,cop(line.credit_minor));body.append(r);}
   where.replaceChildren(e('h4',result.status==='saved'?'Borrador guardado':'Vista previa'),e('p','Referencia: '+result.reference+' · Total por lado '+cop(result.total_minor)),wrap);
   if(save)where.append(makeButton('Guardar solo como borrador',save));
   if(result.status==='saved')where.append(makeButton('Descargar CSV del borrador',()=>{
    const data=f.toCsv(['BORRADOR - NO CONTABILIZA','Cuenta','Debe COP','Haber COP'],result.entries.map(r=>[
      r.concept,r.code,(r.debit_minor/100).toFixed(2),(r.credit_minor/100).toFixed(2)]));
    const url=URL.createObjectURL(new Blob(['\ufeff',data],{type:'text/csv;charset=utf-8'}));
    const a=e('a');a.href=url;a.download='incargo-borrador.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
   }));
  }
  root.querySelectorAll('[data-puc-view]').forEach(n=>n.addEventListener('click',()=>show(n.dataset.pucView)));
  button.addEventListener('click',()=>work(async active=>{notice('Cargando configuración contable…');await pull(active);if(active())notice('');}));
  $('refresh').addEventListener('click',()=>work(async active=>{await pull(active);if(active())notice('Información actualizada.');}));
  $('account-search').addEventListener('input',()=>{page=0;drawAccounts();});
  $('prev').addEventListener('click',()=>{if(page>0)page--;drawAccounts();});
  $('next').addEventListener('click',()=>{page++;drawAccounts();});
  $('add-line').addEventListener('click',()=>{addLine();invalidate();});
  $('doc').addEventListener('input',invalidate);
  $('xml').addEventListener('change',()=>work(async active=>{
   const rows=f.parseSupportXml(await boundedFile($('xml').files[0],500000));
   if(!active())return;
   $('lines').replaceChildren();for(const row of rows)addLine(row);
   invalidate();notice(rows.length+' líneas leídas localmente. No se transmitió el documento.');
  }));
  $('import').addEventListener('submit',event=>{
   event.preventDefault();const form=event.currentTarget;
   return work(async active=>{
    if(!state||!get(form,'confirm').checked)return;
    const items=f.parsePucCsv(await boundedFile(get(form,'file').files[0],450000));
    if(!active())return;
    await rpc('incargo_puc_pilot_import',{p_accounts:items,p_source:'CSV de Semántica',p_expected_rev:state.revision});
    if(!active())return;
    form.reset();await pull(active);if(active())notice('Plan guardado para borradores. No se contabilizó nada.');
   });
  });
  $('rule').addEventListener('submit',event=>{
   event.preventDefault();const form=event.currentTarget;
   return work(async active=>{
    if(!state)return;
    await rpc('incargo_puc_pilot_save_rule',{p_expected_rev:state.revision,p_label:get(form,'label').value,
     p_debit:get(form,'debit').value.trim(),p_credit:get(form,'credit').value.trim()});
    if(!active())return;
    form.reset();await pull(active);if(active())notice('Regla guardada para nuevos borradores.');
   });
  });
  $('doc').addEventListener('submit',event=>{
   event.preventDefault();
   return work(async active=>{
    if(!state)return;
    const values=payload(),signature=JSON.stringify(values),revision=state.revision;
    const result=await rpc('incargo_puc_pilot_make_draft',{p_request:null,p_expected_rev:revision,p_reference:values.reference,p_lines:values.lines,p_save:false});
    if(!active()||JSON.stringify(payload())!==signature||state.revision!==revision)return;
    preview={request:crypto.randomUUID(),signature,revision,values};
    const pending=preview;
    drawEntries($('preview'),result,()=>work(async still=>{
     if(preview!==pending||JSON.stringify(payload())!==pending.signature||state.revision!==pending.revision)throw Error('Los datos cambiaron. Genera una nueva vista previa.');
     const saved=await rpc('incargo_puc_pilot_make_draft',{p_request:pending.request,p_expected_rev:pending.revision,p_reference:pending.values.reference,p_lines:pending.values.lines,p_save:true});
     if(!still())return;
     if(!idLike(saved.id)||saved.id!==pending.request)throw Error('Guardado no confirmado. Reintenta sin modificar la vista previa.');
     preview=null;drawEntries($('preview'),saved);await pull(still);if(still())notice('Borrador guardado. No se envió ni contabilizó.');
    }));
   });
  });
  $('back').addEventListener('click',()=>{root.ownerDocument.querySelector('[data-panel="ops-dashboard-panel"]')?.click();button.focus();});
  return Object.freeze({ready,clear});
 }
 globalThis.IncargoPucPilot=Object.freeze({create});
})();
