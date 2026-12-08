'use strict';
(()=>{
 const $=id=>document.getElementById(id);
 let config, token, generation=0, request=0, page=0, filters={}, expiry, kind="inspections", printWindow=null;
 const status=msg=>{$('aviso').textContent=msg};
 const el=(tag,txt)=>{const node=document.createElement(tag);node.textContent=String(txt??'');return node};
 const inspectionLabels={fecha:'Fecha',ciudad:'Ciudad',empresa:'Empresa',conductor:'Conductor',placa:'Placa',
  claseVehiculo:'Clase de vehículo',tipoCarroceria:'Carrocería',placasemirremolque:'Placa semirremolque',
  modelo:'Modelo',gps:'GPS documental',fechaSoat:'SOAT',fechaTecno:'Tecnomecánica',tipoTransporte:'Tipo de transporte'};
 const affiliationLabels={ts:'Marca de tiempo original',nombreCompleto:'Nombre completo',tipoVinculacion:'Tipo de vinculación',
  tipoVinculacionOtro:'Otro tipo',tipoIdentificacion:'Tipo de identificación',numeroIdentificacion:'Número de identificación',
  aceptaContrato:'Aceptación registrada',versionContrato:'Versión registrada'};
 // The RPC computes this once from the stored timestamp. Do not infer a calendar day from the user's timezone.
 const bogotaLabel=day=>typeof day==='string'&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day)
  ?day.slice(8,10)+'/'+day.slice(5,7)+'/'+day.slice(0,4)+' (Colombia)':'Fecha sin confirmar';
 const views={
  inspections:{title:'Consultar inspecciones',search:'Placa, conductor o ciudad',plural:'inspecciones',detail:'Detalle de la inspección',
   labels:inspectionLabels,summary:row=>[row.fecha,row.placa,row.conductor,row.ciudad]},
  affiliations:{title:'Consultar vinculaciones temporales',search:'Nombre, identificación o tipo',plural:'vinculaciones',
   detail:'Detalle de la vinculación',labels:affiliationLabels,summary:row=>[bogotaLabel(row.registrationDay),row.nombreCompleto,row.tipoVinculacion]}
 };
 function setKind(next){
  kind=next;page=0;filters={};
  const dateLabel=$('etiqueta-fecha-contable');if(dateLabel)dateLabel.textContent=kind==='affiliations'?'Fecha de registro en Colombia':'Fecha';
  const cfg=views[kind];
  $('abrir-inspecciones').setAttribute('aria-pressed',String(kind==='inspections'));
  $('abrir-vinculaciones').setAttribute('aria-pressed',String(kind==='affiliations'));
  $('titulo-consulta').textContent=cfg.title;$('criterio-consulta').textContent=cfg.search;
  $('resultados').setAttribute('aria-label',cfg.title);$('resultados').replaceChildren();
  $('atras').hidden=true;$('siguiente').hidden=true;$('estado-sync').textContent='';$('busqueda').reset();
 }
 // Use a single recoverable action, scoped to the active request. Never re-use
 // results or a print action from a filter, page or document that failed to load.
 function retryButton(label, action) {
  const button=el('button',label);button.type='button';button.className='secondary';
  button.addEventListener('click',action,{once:true});return button;
 }
 function printRecord(container){
  if(!token||!container.isConnected)return;
  if(printWindow&&!printWindow.closed)printWindow.close();
  const w=window.open('','_blank');if(!w){status('Permite las ventanas emergentes para guardar el PDF.');return;}
  printWindow=w;w.opener=null;
  const d=w.document;
  d.documentElement.lang='es';d.title='Incargo - '+views[kind].detail;
  const meta=d.createElement('meta');meta.httpEquiv='Content-Security-Policy';meta.content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";d.head.append(meta);
  const style=d.createElement('style');style.textContent='body{font:14px system-ui,sans-serif;margin:2rem;color:#17232c}dt{font-weight:bold;margin-top:.6rem}dd{margin-left:0;overflow-wrap:anywhere}li{margin-bottom:.3rem}@media print{button{display:none}}';d.head.append(style);
  const copy=el('p',kind==='affiliations'?'Copia informativa. No reemplaza el contrato original ni acredita la autenticidad de una firma.':'Copia informativa. Contiene los datos visibles en la consulta de Contabilidad.');
  const again=d.importNode(el('button','Imprimir / guardar PDF'),true);again.type='button';again.addEventListener('click',()=>w.print());
  d.body.replaceChildren(again,d.importNode(el('h1','Incargo'),true),d.importNode(copy,true),d.importNode(container,true));
  w.focus();w.print();
 }
 function clear(msg=''){
  generation++;token=null;clearTimeout(expiry);if(printWindow&&!printWindow.closed)printWindow.close();printWindow=null;setKind('inspections');
  $('consulta').hidden=true;$('login').hidden=false;$('detalle').replaceChildren();
  $('resultados').replaceChildren();$('estado-sync').textContent='';$('login-form').reset();$('busqueda').reset();
  status(msg);
 }
 async function loadConfig(){
  const r=await fetch('/api/incargo-config',{cache:'no-store'});if(!r.ok) throw Error('Configuración no disponible.');
  const c=await r.json(),origin=new URL(c.url);
  if(origin.protocol!=='https:'||!origin.hostname.endsWith('.supabase.co')||origin.origin!==c.url.replace(/\/$/,'')||!c.publishableKey)
    throw Error('Configuración no disponible.');
  return {url:origin.origin,key:c.publishableKey};
 }
 async function rpc(params){
  const r=await fetch(config.url+'/rest/v1/rpc/incargo_accounting_'+kind,{
    method:'POST',headers:{apikey:config.key,Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify(params),cache:'no-store'});
  if([401,403].includes(r.status))throw Error('AUTH');
  if(!r.ok)throw Error('Consulta no disponible. Intenta nuevamente.');
  return r.json();
 }
 function updateFreshness(data){
  const last=data.lastSync?new Intl.DateTimeFormat('es-CO',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Bogota'}).format(new Date(data.lastSync)):null;
  $('estado-sync').textContent=last?(data.stale?'Puede que falten formularios recientes. ':'')+'Última sincronización: '+last+' (Colombia).':'Aún no hay una sincronización confirmada.';
 }
 async function load(next=0){
  const gen=generation,id=++request,cfg=views[kind];
  status('Consultando…');$('detalle').hidden=true;$('detalle').replaceChildren();
  $('resultados').replaceChildren();$('estado-sync').textContent='';
  $('atras').hidden=true;$('siguiente').hidden=true;
  try {
    const data=await rpc({...filters,p_page:next});
    if(gen!==generation||id!==request)return;
    const rows=data.records;
    if(!Array.isArray(rows)||typeof data.hasMore!=='boolean'||!rows.every(row=>row&&typeof row.id==='string'&&/^[0-9a-f]{64}$/.test(row.id)))throw Error('Consulta no disponible.');
    page=next;updateFreshness(data);
    const list=el('ul','');
    for(const row of rows){
      const item=el('li',cfg.summary(row).filter(Boolean).join(' · ')+' ');
      const b=el('button','Ver expediente');b.type='button';b.addEventListener('click',()=>detail(row.id));item.append(b);list.append(item);
    }
    $('resultados').replaceChildren(rows.length?list:el('p','No se encontraron '+cfg.plural+'.'));
    $('atras').hidden=page===0;$('siguiente').hidden=!data.hasMore;
    status('Página '+(page+1)+' · '+rows.length+(rows.length===1?' expediente':' expedientes')+' en esta página.');
    return true;
  }catch(e){
    if(gen!==generation||id!==request)return false;
    if(e.message==='AUTH')clear('La cuenta no tiene acceso o la sesión venció.');
    else {
      status('No pudimos consultar '+cfg.plural+'. No se muestran resultados anteriores.');
      $('resultados').replaceChildren(retryButton('Reintentar consulta',()=>void load(next)));
    }
    return false;
  }
 }
 async function detail(id){
  const gen=generation,seq=++request,cfg=views[kind];status('Abriendo expediente…');$('detalle').hidden=true;$('detalle').replaceChildren();
  try {
    const data=await rpc({p_id:id});if(gen!==generation||seq!==request)return;
    updateFreshness(data);$('detalle').hidden=false;$('detalle').setAttribute('aria-label',cfg.detail);
    if(data.record===null){$('detalle').replaceChildren(el('p','No se encontró el expediente.'));status('');return;}
    if(data.record?.id!==id||!data.record.fields||typeof data.record.fields!=='object'||Array.isArray(data.record.fields))throw Error('Registro no confirmado.');
    const fields=el('dl','');
    if(kind==='affiliations')fields.append(el('dt','Fecha de registro en Colombia'),el('dd',bogotaLabel(data.record.registrationDay)));
    for(const [key,label] of Object.entries(cfg.labels)){const value=data.record.fields?.[key];if(value)fields.append(el('dt',label),el('dd',value))}
    const checks=el('ul','');let items=data.record.items;
    if(typeof items==='string'){try{items=JSON.parse(items)}catch{items=null}}
    if(Array.isArray(items)){
      for(const x of items.slice(0,200))if(x&&typeof x.label==='string'&&typeof x.value==='string')
        checks.append(el('li',[x.label,x.value,typeof x.obs==='string'?x.obs:''].filter(Boolean).join(' · ')));
    }
    const content=el('div','');content.append(el('h2',cfg.detail),fields);
    if(kind==='inspections')content.append(el('h3','Ítems de inspección'),checks.childElementCount?checks:el('p','No hay ítems legibles en este formulario.'));
    const download=el('button','Imprimir copia / guardar PDF');download.type='button';
    download.addEventListener('click',()=>printRecord(content));
    $('detalle').replaceChildren(content,download);
    $('detalle').scrollIntoView({block:'nearest'});status('');
  }catch(e){
    if(gen!==generation||seq!==request)return;
    if(e.message==='AUTH')clear('La cuenta no tiene acceso o la sesión venció.');
    else {
      status('No pudimos confirmar el expediente seleccionado.');
      $('detalle').hidden=false;
      $('detalle').replaceChildren(retryButton('Reintentar expediente',()=>void detail(id)));
    }
  }
 }
 $('login-form').addEventListener('submit',async e=>{
  const f=e.currentTarget;
  if(f.elements.email.value.trim().toLowerCase()!=='contabilidad@incargo.co')return;
  e.preventDefault();e.stopImmediatePropagation();
  const b=f.querySelector('button'),gen=++generation;b.disabled=true;status('Ingresando…');
  try {
    config??=await loadConfig();if(gen!==generation)return;
    const body={email:f.elements.email.value.trim(),password:f.elements.password.value};f.elements.password.value='';
    const r=await fetch(config.url+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:config.key,'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
    if(gen!==generation)return;
    if(!r.ok)throw Error('AUTH');
    const login=await r.json();if(gen!==generation)return;
    if(typeof login.access_token!=='string'||!(Number(login.expires_in)>0))throw Error('AUTH');
    token=login.access_token;clearTimeout(expiry);expiry=setTimeout(()=>clear('Sesión vencida. Ingresa nuevamente.'),Math.min(Number(login.expires_in),3600)*1000);
    const confirmed=await load();if(gen!==generation||!token)return;
    if(!confirmed){clear('No pudimos confirmar el acceso. Intenta nuevamente.');return;}
    f.reset();$('login').hidden=true;$('consulta').hidden=false;
  }catch{if(gen===generation)clear('No pudimos confirmar tu cuenta. Revisa el correo y la contraseña.');}finally{b.disabled=false;}
 },{capture:true});
 for(const [id,next] of [['abrir-inspecciones','inspections'],['abrir-vinculaciones','affiliations']]){
  $(id).addEventListener('click',()=>{if(!token)return;if(kind!==next){setKind(next);void load();}$('portal-inspecciones').scrollIntoView({block:'nearest'});});
 }
 $('busqueda').addEventListener('submit',e=>{
  e.preventDefault();const form=new FormData(e.currentTarget);
  filters={p_query:String(form.get('query')??'').trim(),p_date:String(form.get('fecha')??'')};void load();
 });
 $('atras').addEventListener('click',()=>void load(Math.max(0,page-1)));
 $('siguiente').addEventListener('click',()=>void load(page+1));
 $('salir').addEventListener('click',()=>clear('Sesión cerrada en esta pestaña.'));
 window.addEventListener('pagehide',()=>{if(token)clear();});
})();
