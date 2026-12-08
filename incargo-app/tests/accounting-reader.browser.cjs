/* Run with Playwright available (panel/node_modules or NODE_PATH).
 * Synthetic only: every browser request is intercepted before it can leave the fixture.
 */
'use strict';
const {chromium}=require(require.resolve('playwright',{paths:[__dirname,require('node:path').resolve(__dirname,'../../panel')]}));
const {readFileSync}=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../logistica-1.0.0');
const origin='https://incargo-test.invalid', api='https://fixture.supabase.co';
const html=readFileSync(path.join(root,'operaciones.html'),'utf8');
const assets=new Set([...html.matchAll(/(?:href|src)="([^"]+\.(?:js|css))(?:\?[^"]*)?"/g)].map(m=>'/'+m[1]));
const id={first:'a'.repeat(64),filtered:'b'.repeat(64),last:'c'.repeat(64),aff:'d'.repeat(64)};
const row=(key,label)=>({id:id[key],placa:label,nombreCompleto:label});
const list=(records,hasMore=false)=>({records,hasMore,lastSync:'2026-12-01T05:00:00Z',stale:false});
const detail=(key,fields)=>({record:{id:id[key],fields}});
const gate=()=>{let done;const promise=new Promise(r=>{done=r;});return {promise,done};};
async function exercise(browser,width){
 const context=await browser.newContext({viewport:{width,height:800},serviceWorkers:'block'});
 try{
  const page=await context.newPage();page.setDefaultTimeout(4500);
  const errors=[],requests=[],queue=[];page.on('pageerror',e=>errors.push(e.message));
  const next=(kind,params,response,{status=200,hold=null}={})=>{
    const seen=gate();queue.push({kind,params,response,status,hold,seen});return seen.promise;
  };
  await context.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===origin){
      if(u.pathname==='/operaciones')return route.fulfill({contentType:'text/html',body:html});
      if(assets.has(u.pathname))return route.fulfill({contentType:u.pathname.endsWith('.js')?'text/javascript':'text/css',body:readFileSync(path.join(root,u.pathname.slice(1)))});
      if(u.pathname==='/api/incargo-config')return route.fulfill({json:{url:api,publishableKey:'fixture-only'}});
      if(u.pathname==='/favicon.ico'||u.pathname.startsWith('/img/'))return route.fulfill({status:204});
    }
    if(u.origin===api){
      const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'POST,OPTIONS'};
      if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
      if(req.method()==='POST'&&u.pathname==='/auth/v1/token')return route.fulfill({json:{access_token:'fixture-accounting',expires_in:3600},headers});
      const rpc=u.pathname.match(/^\/rest\/v1\/rpc\/incargo_accounting_(inspections|affiliations)$/);
      if(rpc&&req.method()==='POST'&&req.headers().authorization==='Bearer fixture-accounting'){
        const q=queue.shift();
        try{
          assert.ok(q,'Unexpected read');assert.equal(rpc[1],q.kind);assert.deepEqual(req.postDataJSON(),q.params);
          requests.push(rpc[1]);q.seen.done();if(q.hold)await q.hold;
          return await route.fulfill({headers,status:q.status,json:q.response});
        }catch(e){errors.push(e.message);q?.seen.done();return route.fulfill({status:500,headers});}
      }
    }
    errors.push('Unexpected request: '+u.pathname);return route.abort();
  });
  await page.goto(origin+'/operaciones');const btn=(name)=>page.getByRole('button',{name,exact:true});
  const search=page.getByRole('textbox',{name:'Placa, conductor o ciudad'}),notice=page.locator('#aviso');
  async function login(){await page.getByLabel('Correo',{exact:true}).fill('contabilidad@incargo.co');await page.getByLabel('Contraseña',{exact:true}).fill('synthetic-only');await btn('Ingresar').click();}
  next('inspections',{p_page:0},null,{status:503});await login();
  await notice.getByText('No pudimos confirmar el acceso. Intenta nuevamente.').waitFor();
  assert.equal(await page.locator('#consulta').isVisible(),false);
  next('inspections',{p_page:0},list([row('first','INICIAL')],true));
  await login();await page.getByText('INICIAL',{exact:false}).waitFor();
  assert.equal(await btn('Siguiente').isVisible(),true);

  const params={p_query:'Filtro',p_date:'2026-12-01',p_page:0};
  const pause=gate();const sent=next('inspections',params,null,{status:503,hold:pause.promise});
  await search.fill('Filtro');await page.locator('#busqueda [name="fecha"]').fill(params.p_date);
  await btn('Buscar').click();await sent;
  const stale=await page.locator('#resultados').innerText();pause.done();
  assert.ok(!stale.includes('INICIAL'),'old results remained actionable during a different search');
  await btn('Reintentar consulta').waitFor();assert.equal(await btn('Siguiente').isVisible(),false);
  next('inspections',params,list([row('filtered','FILTRADA')],true));
  await btn('Reintentar consulta').click();await page.getByText('FILTRADA',{exact:false}).waitFor();
  next('inspections',{...params,p_page:1},null,{status:502});await btn('Siguiente').click();await btn('Reintentar consulta').waitFor();
  next('inspections',{...params,p_page:1},list([row('last','ULTIMA')]));
  await btn('Reintentar consulta').click();await page.getByText('ULTIMA',{exact:false}).waitFor();
  assert.match(await notice.innerText(),/Página 2/);
  next('inspections',{p_id:id.last},detail('first',{placa:'INCORRECTA'}));
  await btn('Ver expediente').click();await btn('Reintentar expediente').waitFor();
  assert.equal(await page.getByText('INCORRECTA').count(),0);assert.equal(await btn('Imprimir copia / guardar PDF').count(),0);
  next('inspections',{p_id:id.last},detail('last',{placa:'CORRECTA'}));await btn('Reintentar expediente').click();
  await page.getByText('CORRECTA',{exact:true}).waitFor();
  const popupPromise=page.waitForEvent('popup');await btn('Imprimir copia / guardar PDF').click();const popup=await popupPromise;
  await popup.getByText('CORRECTA',{exact:true}).waitFor();assert.equal(await popup.locator('img').count(),0);

  const lag=gate(),actuallySent=next('inspections',params,list([row('first','RESPUESTA TARDÍA')]),{hold:lag.promise});
  await btn('Buscar').click();await actuallySent;
  next('affiliations',{p_page:0},list([row('aff','VINCULACIÓN')]));
  await btn('Vinculaciones temporales').click();await page.getByText('VINCULACIÓN',{exact:false}).waitFor();
  const oldResponse=page.waitForResponse(r=>r.url().endsWith('_inspections'));lag.done();await oldResponse;
  next('affiliations',{p_id:id.aff},detail('aff',{nombreCompleto:'COPIA VINCULACIÓN',numeroIdentificacion:'FICCIÓN'}));
  await btn('Ver expediente').click();await page.getByText('FICCIÓN',{exact:true}).waitFor();
  assert.equal(await page.getByText('RESPUESTA TARDÍA').count(),0);
  const secondPopup=page.waitForEvent('popup');await btn('Imprimir copia / guardar PDF').click();const copy=await secondPopup;
  await copy.getByText(/No reemplaza el contrato original/).waitFor();await copy.getByText('FICCIÓN',{exact:true}).waitFor();assert.equal(popup.isClosed(),true);

  const late=gate(),waitLogout=next('affiliations',{p_id:id.aff},detail('aff',{nombreCompleto:'NO MOSTRAR'}),{hold:late.promise});
  await btn('Ver expediente').click();await waitLogout;const closed=copy.waitForEvent('close');await btn('Cerrar sesión').click();await closed;
  const delayed=page.waitForResponse(r=>r.url().endsWith('_affiliations'));late.done();await delayed;
  await btn('Ingresar').waitFor();assert.equal(await page.getByText('NO MOSTRAR').count(),0);
  assert.equal(await page.locator('#consulta').isVisible(),false);assert.equal(queue.length,0);
  assert.deepEqual(errors,[]);assert.equal(requests.length,12);
  console.log('PASS '+width+'px: accounting login, fresh results, filter and page retries, ID-bound detail/print, tabs, logout and delayed responses');
 }finally{await context.close();}
}
(async()=>{const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.CHROMIUM_EXECUTABLE_PATH}:{})});
 try{for(const width of [390,1280])await exercise(browser,width);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
