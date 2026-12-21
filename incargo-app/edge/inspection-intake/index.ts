// Deploy as incargo-inspection-intake with verify_jwt=false.
// Public gateway auth is replaced by a dedicated server-to-server relay secret.
// This endpoint grants no browsers CORS or Supabase credentials.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import { UUID, MAX_BODY, exact, validate } from "./validate.js";

const PROD_DB="https://gmjsqboyuvierfwruspv.supabase.co";
function answer(status:number,body:Record<string,unknown>){
  return new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
async function readBody(request:Request) {
  if (!request.body) throw Error("missing");
  const reader=request.body.getReader();
  const chunks:Uint8Array[]=[];
  let length=0;
  try {
    while (true) {
      const part=await reader.read();
      if (part.done) break;
      length+=part.value.length;
      if (length>MAX_BODY+160) throw Error("size");
      chunks.push(part.value);
    }
  } catch (error) {
    await reader.cancel().catch(()=>{});
    throw error;
  } finally { reader.releaseLock(); }
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks,length)));
}
export function createInspectionEdge({env=Deno.env,fetchImpl=fetch}={}) {
  return async function intake(req:Request) {
    if (!["HEAD","POST"].includes(req.method)) return answer(405,{error:"Método no permitido."});
    const relay=req.headers.get("x-incargo-relay")||"";
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(relay))
      return answer(403,{error:"No fue posible verificar el origen del envío."});
    const database=(env.get("SUPABASE_URL")||"").replace(/\/$/,"");
    const credential=env.get("SUPABASE_SERVICE_ROLE_KEY");
    const secret=env.get("INCARGO_NATIVE_INSPECTIONS_TURNSTILE_SECRET");
    if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(database) || !credential)
      return answer(503,{error:"No está disponible el guardado confirmado."});
    if (req.method==="POST" && !/^application\/json(?:\s*;.*)?$/i.test(req.headers.get("content-type")||""))
      return answer(415,{error:"Formato no válido."});
    if (req.method==="POST" && Number(req.headers.get("content-length"))>MAX_BODY+160)
      return answer(413,{error:"El formulario supera el límite de evidencias."});
    const keyHeaders={apikey:credential,Authorization:"Bearer "+credential,"Content-Type":"application/json"};
    const relayDigest=createHash("sha256").update(relay).digest("hex");
    let mode:string,domain:string,verification:string;
    try {
      const gate=await fetchImpl(database+"/rest/v1/rpc/incargo_native_inspection_gate",{
        method:"POST",headers:keyHeaders,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(1800),
        body:JSON.stringify({p_digest:relayDigest})
      });
      if (!gate.ok) throw Error("gate lookup");
      const selected=await gate.json();
      mode=selected?.mode;domain=selected?.hostname;verification=selected?.verification;
      if (!mode || !domain || !verification) return answer(403,{error:"No fue posible verificar el origen del envío."});
      if (!/^[a-z0-9.-]{1,253}$/.test(domain) ||
          !["turnstile","rate-limited"].includes(verification) || (verification==="turnstile"&&!secret) ||
          !["production","preview"].includes(mode) ||
          (mode==="production" && (database!==PROD_DB || !["www.incargo.co","incargo.co"].includes(domain))) ||
          (mode==="preview" && (database===PROD_DB || ["www.incargo.co","incargo.co"].includes(domain)))) throw Error("gate mismatch");
    } catch { return answer(503,{error:"No está disponible el guardado confirmado."}); }
    if (req.method==="HEAD") {
      if (req.headers.get("x-incargo-verification")!==verification)
        return answer(503,{error:"No está disponible el guardado confirmado."});
      return new Response(null,{status:204,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
    }
    let input;
    try { input=await readBody(req); }
    catch (error) {
      return error instanceof Error && error.message==="size"
        ? answer(413,{error:"El formulario supera el límite de evidencias."})
        : answer(400,{error:"Formato de formulario no válido."});
    }
    if (!exact(input,["requestId","challenge","payload","bucket","verification"]) || typeof input.requestId!=="string" ||
        !UUID.test(input.requestId) || input.verification!==verification ||
        !(verification==="rate-limited"?input.challenge===null:typeof input.challenge==="string"&&input.challenge.length>0&&input.challenge.length<=2048) ||
        typeof input.bucket!=="string" ||
        !/^[0-9a-f]{64}$/.test(input.bucket))
      return answer(400,{error:"Datos del intento no válidos."});
    if (!validate(input.payload))
      return answer(422,{error:"Revisa los campos obligatorios, la firma y las fotos."});
    try {
      if (verification==="turnstile") {
      const challenge=await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify",{
        method:"POST",headers:{"Content-Type":"application/json"},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(4500),
        body:JSON.stringify({secret,response:input.challenge})
      });
      const verified=await challenge.json();
      if (!challenge.ok) return answer(503,{error:"No pudimos verificar el intento. Reintenta."});
      if (verified.success!==true || verified.action!=="incargo_inspection" || verified.hostname!==domain)
        return answer(403,{error:"Completa de nuevo la verificación y reintenta."});
      }
      const result=await fetchImpl(database+"/rest/v1/rpc/incargo_native_inspection_submit",{
        method:"POST",headers:keyHeaders,
        cache:"no-store",redirect:"error",signal:AbortSignal.timeout(9000),
        body:JSON.stringify({p_request:input.requestId,p_payload:input.payload,p_bucket:input.bucket,p_verification:verification,p_relay_digest:relayDigest})
      });
      const receipt=await result.json();
      if (!result.ok) {
        if (receipt.code==="42501") return answer(503,{error:"No está disponible el guardado confirmado."});
        if (receipt.code==="P6301") return answer(429,{error:"Hay muchos envíos. Espera un momento y reintenta el mismo intento."});
        if (receipt.code==="23505") return answer(409,{error:"El intento ya tiene datos distintos. Consulta con Operaciones."});
        if (["22023","22007","22008"].includes(receipt.code)) return answer(422,{error:"Revisa el formulario y sus fechas."});
      }
      const expected=createHash("sha256").update("incargo-native-inspection-v1:"+input.requestId).digest("hex");
      if (!result.ok || receipt?.requestId!==input.requestId || receipt.id!==expected ||
          typeof receipt.receivedAt!=="string" || !Number.isFinite(Date.parse(receipt.receivedAt)) ||
          typeof receipt.replayed!=="boolean")
        throw Error("receipt unavailable");
      return answer(200,{id:receipt.id,requestId:receipt.requestId,receivedAt:receipt.receivedAt});
    } catch {
      return answer(502,{error:"No pudimos confirmar el guardado. No cierres la página; reintenta el mismo intento."});
    }
  };
}

if (import.meta.main) Deno.serve(createInspectionEdge());
