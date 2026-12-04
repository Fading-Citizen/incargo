'use strict';
(()=>{
 const $=id=>document.getElementById(id);
 let config, token, generation=0, request=0, page=0, filters={}, expiry;
 const status=msg=>{$('aviso').textContent=msg};
 const el=(tag,txt)=>{const node=document.createElement(tag);node.textContent=String(txt??'');return node};
 const labels={fecha:'Fecha',ciudad:'Ciudad',empresa:'Empresa',conductor:'Conductor',placa:'Placa',
  claseVehiculo:'Clase de vehículo',tipoCarroceria:'Carrocería',placasemirremolque:'Placa semirremolque',
  modelo:'Modelo',gps:'GPS documental',fechaSoat:'SOAT',fechaTecno:'Tecnomecánica',tipoTransporte:'Tipo de transporte'};
 function clear(msg=''){
  generation++;token=null;clearTimeout(expiry);page=0;filters={};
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
  const r=await fetch(config.url+'/rest/v1/rpc/incargo_accounting_inspections',{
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
  const gen=generation,id=++request;status('Consultando…');$('detalle').hidden=true;$('detalle').replaceChildren();
  try {
    const data=await rpc({...filters,p_page:next});
    if(gen!==generation||id!==request)return;
    page=next;updateFreshness(data);const rows=data.records;
    if(!Array.isArray(rows))throw Error('Consulta no disponible.');
    const list=el('ul','');
    for(const row of rows){
      const item=el('li',[row.fecha,row.placa,row.conductor,row.ciudad].filter(Boolean).join(' · ')+' ');
      const b=el('button','Ver expediente');b.type='button';b.addEventListener('click',()=>detail(row.id));item.append(b);list.append(item);
    }
    $('resultados').replaceChildren(rows.length?list:el('p','No se encontraron inspecciones.'));
    $('atras').hidden=page===0;$('siguiente').hidden=!data.hasMore;status('');
  }catch(e){if(gen===generation&&id===request){if(e.message==='AUTH')clear('La cuenta no tiene acceso o la sesión venció.');else status('No pudimos consultar las inspecciones. Intenta nuevamente.');}}
 }
 async function detail(id){
  const gen=generation,seq=++request;status('Abriendo expediente…');$('detalle').hidden=true;$('detalle').replaceChildren();
  try {
    const data=await rpc({p_id:id});if(gen!==generation||seq!==request)return;
    updateFreshness(data);$('detalle').hidden=false;
    if(!data.record){$('detalle').replaceChildren(el('p','No se encontró la inspección.'));status('');return;}
    const fields=el('dl','');
    for(const [key,label] of Object.entries(labels)){const value=data.record.fields?.[key];if(value)fields.append(el('dt',label),el('dd',value))}
    const checks=el('ul','');let items=data.record.items;
    if(typeof items==='string'){try{items=JSON.parse(items)}catch{items=null}}
    if(Array.isArray(items)){
      for(const x of items.slice(0,200))if(x&&typeof x.label==='string'&&typeof x.value==='string')
        checks.append(el('li',[x.label,x.value,typeof x.obs==='string'?x.obs:''].filter(Boolean).join(' · ')));
    }
    $('detalle').replaceChildren(el('h2','Detalle de la inspección'),fields,el('h3','Ítems de inspección'),checks.childElementCount?checks:el('p','No hay ítems legibles en este formulario.'));
    $('detalle').scrollIntoView({block:'nearest'});status('');
  }catch(e){if(gen===generation&&seq===request){if(e.message==='AUTH')clear('La cuenta no tiene acceso o la sesión venció.');else status('No pudimos abrir el expediente.');}}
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
    await load();if(gen!==generation||!token)return;
    if(!$('resultados').childElementCount){clear('No pudimos confirmar el acceso. Intenta nuevamente.');return;}
    f.reset();$('login').hidden=true;$('consulta').hidden=false;
  }catch{if(gen===generation)clear('No pudimos confirmar tu cuenta. Revisa el correo y la contraseña.');}finally{b.disabled=false;}
 },{capture:true});
 $('abrir-inspecciones').addEventListener('click',()=>$('portal-inspecciones').scrollIntoView({block:'nearest'}));
 $('busqueda').addEventListener('submit',e=>{
  e.preventDefault();const form=new FormData(e.currentTarget);
  filters={p_query:String(form.get('query')??'').trim(),p_date:String(form.get('fecha')??'')};void load();
 });
 $('atras').addEventListener('click',()=>void load(Math.max(0,page-1)));
 $('siguiente').addEventListener('click',()=>void load(page+1));
 $('salir').addEventListener('click',()=>clear('Sesión cerrada en esta pestaña.'));
 window.addEventListener('pagehide',()=>{if(token)clear();});
})();
