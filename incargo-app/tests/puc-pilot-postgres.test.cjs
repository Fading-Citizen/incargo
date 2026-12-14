'use strict';
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Client}=require('pg');
const port=Number(process.env.INCARGO_PUC_QA_PORT);
const directory=process.env.INCARGO_PUC_QA_DIRECTORY;
assert(port>=49152&&port<=65535&&directory?.match(/puc-qa-[a-f0-9]+/i)&&process.env.INCARGO_PUC_QA_PASSWORD?.length>20);
const connect=async()=>{
 const c=new Client({host:'127.0.0.1',port,database:'postgres',user:'postgres',password:process.env.INCARGO_PUC_QA_PASSWORD,ssl:false,statement_timeout:10000});
 await c.connect();
 const norm=x=>x.replaceAll('\\','/').toLowerCase();
 assert.equal(norm((await c.query('show data_directory')).rows[0].data_directory),norm(directory));
 return c;
};
const who='10000000-0000-4000-8000-000000000001', other='10000000-0000-4000-8000-000000000002', driver='10000000-0000-4000-8000-000000000003';
const approved=async(c,sql,p=[],user=who,role='authenticated')=>{
 await c.query('begin');
 try{await c.query("select set_config('request.jwt.claim.sub',$1,true)",[user]);
  await c.query('set local role '+role);
  const out=await c.query(sql,p);await c.query('commit');return out.rows[0]?.x;
 }finally{await c.query('rollback');}
};
(async()=>{
 const db=await connect(), c=await connect(), second=await connect();
 const use=(s,p,u,role)=>approved(c,s,p,u,role);
 try{
  await db.query(`
   create role anon;create role authenticated;create role service_role bypassrls;
   create schema auth;
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   create table auth.users(id uuid primary key,email_confirmed_at timestamptz,is_anonymous boolean not null default false);
   create table public.incargo_memberships(user_id uuid primary key,role text not null);
  `);
  await db.query('insert into auth.users(id,email_confirmed_at) values($1,now()),($2,now()),($3,now())',[who,other,driver]);
  await db.query("insert into public.incargo_memberships values($1,'operations'),($2,'operations'),($3,'driver')",[who,other,driver]);
  await db.query(readFileSync(path.resolve(__dirname,'../../panel/database/migrations/20261214221100_incargo_puc_pilot_drafts.sql'),'utf8'));
  const available='select public.incargo_puc_pilot_available() x', snapshot='select public.incargo_puc_pilot_snapshot() x';
  assert.equal(await use(available),false);
  await db.query('insert into incargo_puc_pilot.access(actor) values($1)',[who]);
  assert.equal(await use(available),true);
  for(const u of [other,driver]){ assert.equal(await use(available,[],u),false);await assert.rejects(use(snapshot,[],u),e=>e.code==='42501'); }
  await assert.rejects(use(snapshot,[],who,'anon'),e=>e.code==='42501');
  await assert.rejects(use('select * from incargo_puc_pilot.plans',[],who,'service_role'),e=>e.code==='42501');
  assert.deepEqual((await use(snapshot)).accounts,[]);
  const imp='select public.incargo_puc_pilot_import($1,$2,$3) x';
  const rule='select public.incargo_puc_pilot_save_rule($1,$2,$3,$4) x';
  const draft='select public.incargo_puc_pilot_make_draft($1,$2,$3,$4,$5) x';
  const chart=[
   {code:'740505',name:'Cuenta título',nature:'D'}, {code:'74050501',name:'Gasto sintético',nature:'D'},
   {code:'23350501',name:'Pasivo sintético',nature:'C'},{code:'41450501',name:'Ingreso sintético',nature:'C'},
  ];
  await assert.rejects(use(imp,[JSON.stringify([chart[0],chart[0]]),'Fixture',0]),/repetidos/);
  if(process.env.INCARGO_PUC_QA_REAL_PLAN){
   const real=JSON.parse(readFileSync(process.env.INCARGO_PUC_QA_REAL_PLAN,'utf8'));
   assert.equal(real.length,512);
   const named=await use(imp,[JSON.stringify(real),'Plan privado de Semántica',0]);
   assert.equal(named.rev,1);
   const current=await use(snapshot);
   assert.equal(current.accounts.length,512);
   assert.ok(current.accounts.some(a=>a.candidate));
   assert.equal((await use(imp,[JSON.stringify(real),'retry',0])).status,'unchanged');
  }
  const first=(await use(snapshot)).revision;
  const plan=await use(imp,[JSON.stringify(chart),'Synthetic',first]);
  let rev=plan.rev;
  const lines=JSON.stringify([{concept:'CARGUE Y DESCÁRGUE',minor:'1000050',source:'xml'}]);
  await assert.rejects(use(draft,[null,rev,'DS-QA',lines,false]),/sin regla/);
  await assert.rejects(use(rule,[rev,'Cargue y descargue','740505','23350501']),/candidatas/);
  await assert.rejects(use(rule,[rev,'Cargue y descargue','74050501','74050501']),/distintas/);
  rev=(await use(rule,[rev,'Cargue y descargue','74050501','23350501'])).rev;
  assert.equal((await use(rule,[rev,'Cargue y descargue','74050501','23350501'])).status,'unchanged');
  assert.equal((await use(snapshot)).drafts.length,0);
  const pv=await use(draft,[null,rev,'DS-QA',lines,false]);
  assert.equal(pv.total_minor,1000050);
  assert.deepEqual(pv.entries.map(x=>[x.code,x.debit_minor,x.credit_minor]),[['74050501',1000050,0],['23350501',0,1000050]]);
  assert.equal((await use(snapshot)).drafts.length,0);
  await assert.rejects(use(draft,[null,rev,'DS-QA',JSON.stringify([{concept:'Cargue y descargue',minor:'100',source:'manual',account:'000'}]),false]),/no permitidos/);
  const id=randomUUID(),args=[id,rev,'DS-QA',lines,true];
  const [one,two]=await Promise.all([use(draft,args),approved(second,draft,args)]);
  assert.deepEqual(one,two);
  assert.equal((await use(snapshot)).drafts.length,1);
  assert.equal((await db.query("select count(*)::int n from incargo_puc_pilot.audit where action='store_draft'")).rows[0].n,1);
  await assert.rejects(use(draft,[id,rev,'DS-CAMBIADO',lines,true]),/otro contenido/);
  const newRev=(await use(rule,[rev,'Cargue y descargue','74050501','41450501'])).rev;
  assert.ok(newRev>rev);
  await assert.rejects(use(draft,[null,rev,'DS-QA',lines,false]),/cambiaron/);
  assert.deepEqual(await use(draft,args),one);
  const old=await use('select public.incargo_puc_pilot_draft($1) x',[id]);
  assert.deepEqual(old,one);
  await db.query('update incargo_puc_pilot.access set enabled=false where actor=$1',[who]);
  assert.equal(await use(available),false);
  await assert.rejects(use(draft,args),e=>e.code==='42501');
  console.log('Native PUC: permissions, actual source validation, candidates, mapping, preview, immutable revision, concurrent replay and revocation passed.');
 }finally{await Promise.all([db.end(),c.end(),second.end()]);}
})().catch(err=>{console.error(err);process.exitCode=1});
