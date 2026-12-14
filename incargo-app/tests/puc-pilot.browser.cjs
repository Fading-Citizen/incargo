'use strict';
// All requests intercepted; this test does not connect to production or use its data.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const cp=process.env.INCARGO_QA_CHROMIUM;
assert(cp,'Set INCARGO_QA_CHROMIUM to a local Chromium executable');
const root=path.resolve(__dirname,'../../logistica-1.0.0');
const html=readFileSync(path.join(root,'operaciones.html'),'utf8');
assert.match(html,/id="puc-open".*?hidden/);
assert.match(readFileSync(path.join(root,'incargo-app.js'),'utf8'),/FINANCE_RELEASE_ENABLED = false/);
const publicAssets=new Set([...html.matchAll(/(?:href|src)="([^"]+\.(?:js|css))(?:\?[^"]*)?"/g)].map(m=>'/'+m[1]));
const origin='https://incargo-qa.invalid', api='https://puc-fixture.supabase.co';
const id='10000000-0000-4000-8000-000000000001';
const chart=[
 {code:'740505',name:'COSTOS SINTÉTICOS',nature:'D',candidate:false},
 {code:'74050501',name:'Auxiliar de prueba 21233555311111',nature:'D',candidate:true},
 {code:'23350501',name:'Pasivo de prueba',nature:'C',candidate:true},
];
const xml=`<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
 xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
 xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2">
 <cbc:DocumentCurrencyCode>COP</cbc:DocumentCurrencyCode>
 <cac:InvoiceLine><cbc:LineExtensionAmount currencyID="COP">3950.50</cbc:LineExtensionAmount>
 <cac:Item><cbc:Description>Cargue y descargue</cbc:Description></cac:Item></cac:InvoiceLine></Invoice>`;
async function exercise(browser,width,allow){
 const ctx=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'});
 try{
  const page=await ctx.newPage();page.setDefaultTimeout(7000);
  const calls=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let saved=null, rev=1, rules=[];
  await ctx.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.origin===origin){
    if(u.pathname==='/operaciones')return route.fulfill({contentType:'text/html',body:html});
    if(publicAssets.has(u.pathname))return route.fulfill({contentType:u.pathname.endsWith('.js')?'text/javascript':'text/css',body:readFileSync(path.join(root,u.pathname.slice(1)))});
    if(u.pathname==='/api/incargo-config')return route.fulfill({json:{url:api,publishableKey:'fixture-only'}});
    if(u.pathname.startsWith('/img/')||u.pathname==='/favicon.ico')return route.fulfill({status:204});
   }
   if(u.origin===api){
    const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'authorization,apikey,content-type','access-control-allow-methods':'GET,POST,OPTIONS'};
    const json=d=>route.fulfill({json:d,headers});
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    if(u.pathname==='/auth/v1/token')return json({access_token:'fixture-operations',expires_at:Math.floor(Date.now()/1000)+3600,user:{id}});
    if(u.pathname==='/auth/v1/user')return json({id,email:'pilot@example.test'});
    if(u.pathname==='/auth/v1/logout')return route.fulfill({headers,status:204});
    if(u.pathname==='/rest/v1/incargo_memberships')return json(u.search.includes('role=eq.driver')?[]:[{role:'operations'}]);
    if(['/rest/v1/incargo_trips','/rest/v1/incargo_deliveries'].includes(u.pathname))return json([]);
    const name=u.pathname.split('/').at(-1);
    if(name==='incargo_business_capabilities')return json({commercial:false,finance:false});
    if(u.pathname.startsWith('/rest/v1/rpc/')&&!name.startsWith('incargo_puc_pilot_'))return json([]);
    if(name.startsWith('incargo_puc_pilot_')){
     assert.equal(req.headers().authorization,'Bearer fixture-operations');calls.push(name);
     if(name.endsWith('_available'))return json(allow);
     assert.ok(allow);
     const p=req.postDataJSON();
     if(name.endsWith('_snapshot'))return json({mode:'draft_only',revision:rev,plan:1,source:'Semántica de prueba',accounts:chart,rules,
      drafts:saved?[{request_id:saved.id,reference:saved.reference,total_minor:saved.total_minor,plan_id:1}]:[]});
     if(name.endsWith('_save_rule')){
      assert.deepEqual(p,{p_expected_rev:1,p_label:'Cargue y descargue',p_debit:'74050501',p_credit:'23350501'});
      rules=[{concept:'cargue y descargue',label:p.p_label,debit:p.p_debit,credit:p.p_credit}];rev++;
      return json({status:'saved',rev});
     }
     if(name.endsWith('_make_draft')){
      assert.equal(p.p_expected_rev,2);assert.equal(p.p_reference,'DS-QA-01');assert.deepEqual(p.p_lines,[{concept:'Cargue y descargue',minor:'395050',source:'xml'}]);
      const response={status:p.p_save?'saved':'preview',revision:rev,id:p.p_request,plan:1,reference:p.p_reference,total_minor:395050,entries:[
       {concept:'Cargue y descargue',code:'74050501',debit_minor:395050,credit_minor:0},
       {concept:'Cargue y descargue',code:'23350501',debit_minor:0,credit_minor:395050},
      ]};
      if(p.p_save)saved=response;else assert.equal(p.p_request,null);
      return json(response);
     }
     if(name.endsWith('_draft')){assert.equal(p.p_request,saved.id);return json(saved);}
    }
   }
   return route.abort();
  });
  await page.goto(origin+'/operaciones#contabilidad-piloto');
  const btn=n=>page.getByRole('button',{name:n,exact:true});
  await page.locator('#login-form input[name=email]').fill('pilot@example.test');
  await page.locator('#login-form input[name=password]').fill('fixture-only');
  const probe=page.waitForResponse(r=>r.url().endsWith('/incargo_puc_pilot_available')&&r.request().method()==='POST'); await btn('Ingresar').click(); await probe;
  try{await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('activa'));}catch(err){throw Error(JSON.stringify({notice:await page.locator('#notice').textContent(),aviso:await page.locator('#aviso').textContent(),errors,calls}),{cause:err});}
  if(!allow){assert.equal(await page.locator('#puc-open').isVisible(),false);assert.deepEqual(calls,['incargo_puc_pilot_available']);assert.deepEqual(errors,[]);return;}
  try{await page.locator('#puc-plan-summary').waitFor();}catch(err){throw Error(JSON.stringify({errors,calls,dom:await page.locator('#puc-plan-summary').evaluate(n=>[...((function*(x){while(x){yield [x.id,x.hidden,getComputedStyle(x).display];x=x.parentElement}})(n))])}),{cause:err});} assert.match(await page.locator('#puc-plan-summary').textContent(),/3 cuentas/);
  assert.equal(await page.locator('#puc-accounts').getByText(/21233555311111/).count(),0);
  assert.equal(await page.locator('#ops-puc-panel').evaluate(n=>n.scrollWidth<=n.clientWidth+1),true);
  await btn('Reglas por concepto').click();
  await btn('Cargue y descargue').click();
  await page.getByLabel('Cuenta débito',{exact:true}).fill('74050501');
  await page.getByLabel('Cuenta crédito',{exact:true}).fill('23350501');
  await btn('Guardar regla de borrador').click();
  await page.locator('#puc-rules').getByText('Cargue y descargue · Débito 74050501 / Crédito 23350501').waitFor();
  await btn('Documento soporte').click();
  await page.getByLabel('Cargar XML local, opcional',{exact:true}).setInputFiles({name:'synthetic.xml',mimeType:'application/xml',buffer:Buffer.from(xml)});
  // The XML insertion populates the row; it must keep XML provenance without manual editing.
  await page.locator('#puc-lines').getByText('Origen: XML local',{exact:true}).waitFor();
  await page.getByLabel('Referencia de prueba',{exact:true}).fill('DS-QA-01');
  await btn('Previsualizar asientos').click();
  await page.locator('#puc-preview').getByText('Vista previa',{exact:true}).waitFor();
  assert.equal(saved,null);
  assert.equal(await page.locator('#puc-preview tbody tr').count(),2);
  await btn('Guardar solo como borrador').click();
  await page.locator('#puc-preview').getByText('Borrador guardado',{exact:true}).waitFor();
  await btn('Borradores guardados').click();
  await btn('Abrir borrador').click();
  await page.locator('#puc-draft-detail').getByText('Borrador guardado',{exact:true}).waitFor();
  assert.ok(saved?.id);
  await btn('Volver a operaciones').click(); assert.equal(await page.locator('#ops-puc-panel').isVisible(),false); assert.equal(await page.locator('#ops-dashboard-panel').isVisible(),true);
  await btn('Salir').click();
  assert.equal(await page.locator('#ops-puc-panel').isVisible(),false);
  assert.equal(await page.locator('#puc-draft-detail').innerText(),'');
  assert.deepEqual(errors,[]);
 }finally{await ctx.close();}
}
(async()=>{const browser=await chromium.launch({executablePath:cp,headless:true});
 try{await exercise(browser,1440,true);await exercise(browser,390,true);await exercise(browser,390,false);
  console.log('Browser: signed-in Operations pilot desktop/mobile, role denial, no unsigned data and full draft journey verified in fixtures.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
