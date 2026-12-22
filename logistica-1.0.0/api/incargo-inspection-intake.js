"use strict";
const { createHmac, createHash }=require("node:crypto");
const { isIP }=require("node:net");
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX=530000;
const PRODUCTION_DB="https://gmjsqboyuvierfwruspv.supabase.co";
function settings(env) {
  try {
    const release=env.VERCEL_ENV==="production", preview=env.VERCEL_ENV==="preview";
    const url=String(env.SUPABASE_URL||"").replace(/\/$/,"");
    const target=new URL(env.INCARGO_NATIVE_INSPECTIONS_ORIGIN||"");
    const verification=env.INCARGO_NATIVE_INSPECTIONS_VERIFICATION;
    if (env.INCARGO_NATIVE_INSPECTIONS_ENABLED!=="true" || !(release||preview) ||
        !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url) || url!==env.INCARGO_NATIVE_INSPECTIONS_DB_ORIGIN ||
        target.protocol!=="https:" || target.origin!==env.INCARGO_NATIVE_INSPECTIONS_ORIGIN ||
        (release && (url!==PRODUCTION_DB || !["www.incargo.co","incargo.co"].includes(target.hostname))) ||
        (preview && (url===PRODUCTION_DB || ["www.incargo.co","incargo.co"].includes(target.hostname))) ||
        !['turnstile','rate-limited'].includes(verification) ||
        (verification==='turnstile' && !env.INCARGO_NATIVE_INSPECTIONS_TURNSTILE_SITEKEY) ||
        !/^[A-Za-z0-9_-]{43,128}$/.test(env.INCARGO_NATIVE_INSPECTIONS_RELAY_SECRET||"")) return null;
    return {url,target,verification};
  } catch { return null; }
}
function createHandler({fetchImpl=fetch,env=process.env}={}) {
  return async(req,res)=>{
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    const answer=(status,body)=>res.status(status).json(body);
    if (!["GET","HEAD","POST"].includes(req.method)) {
      res.setHeader("Allow","GET, HEAD, POST");return answer(405,{error:"Método no permitido."});
    }
    const cfg=settings(env);
    if (!cfg || req.headers.host!==cfg.target.host)
      return answer(503,{error:"No está disponible el guardado confirmado."});
    if (req.method==="GET"||req.method==="HEAD") {
      if (req.headers["sec-fetch-site"] && !["same-origin","none"].includes(req.headers["sec-fetch-site"]))
        return answer(403,{error:"Abre el formulario oficial para continuar."});
      try {
        const ping=await fetchImpl(cfg.url+"/functions/v1/incargo-inspection-intake",{
          method:"HEAD",headers:{"x-incargo-relay":env.INCARGO_NATIVE_INSPECTIONS_RELAY_SECRET,
            "x-incargo-verification":cfg.verification},
          cache:"no-store",redirect:"error",signal:AbortSignal.timeout(4500)
        });
        if (ping.status!==204) throw Error("unavailable");
        if (req.method==="HEAD") return res.status(204).end();
        return answer(200,{verification:cfg.verification,...(cfg.verification==="turnstile"?{siteKey:env.INCARGO_NATIVE_INSPECTIONS_TURNSTILE_SITEKEY}:{})});
      } catch {return answer(503,{error:"No está disponible el guardado confirmado."});}
    }
    if (req.method==="POST") return answer(503,{error:"Guardado directo aún no habilitado."});
    const ip=req.headers["x-vercel-forwarded-for"];
    if (req.headers.origin!==cfg.target.origin ||
        (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"]!=="same-origin") ||
        typeof ip!=="string" || !isIP(ip))
      return answer(403,{error:"Abre el formulario oficial para continuar."});
    if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers["content-type"]||""))
      return answer(415,{error:"Formato no válido."});
    if (Number(req.headers["content-length"])>MAX)
      return answer(413,{error:"El formulario supera el límite de evidencias."});
    let input=req.body;
    try {
      if (typeof input==="string") {
        if (Buffer.byteLength(input)>MAX) return answer(413,{error:"El formulario supera el límite de evidencias."});
        input=JSON.parse(input);
      }
      if (!input || typeof input!=="object" || Array.isArray(input) ||
          Object.keys(input).some(key=>!["requestId","challenge","payload"].includes(key)) ||
          typeof input.requestId!=="string" || !UUID.test(input.requestId) ||
          !(cfg.verification==="rate-limited"?input.challenge===null:typeof input.challenge==="string"&&input.challenge.length>0&&input.challenge.length<=2048) ||
          !input.payload || typeof input.payload!=="object" || Array.isArray(input.payload))
        return answer(400,{error:"Datos del intento no válidos."});
      if (Buffer.byteLength(JSON.stringify(input))>MAX)
        return answer(413,{error:"El formulario supera el límite de evidencias."});
      const secret=env.INCARGO_NATIVE_INSPECTIONS_RELAY_SECRET;
      const bucket=createHmac("sha256",secret).update("incargo-native-inspection-rate-v1:").update(ip).digest("hex");
      const upstream=await fetchImpl(cfg.url+"/functions/v1/incargo-inspection-intake",{
        method:"POST",headers:{"Content-Type":"application/json","x-incargo-relay":secret},
        cache:"no-store",redirect:"error",signal:AbortSignal.timeout(17500),
        body:JSON.stringify({requestId:input.requestId,challenge:input.challenge,payload:input.payload,bucket,verification:cfg.verification})
      });
      const result=await upstream.json();
      if (!upstream.ok && [400,403,409,413,415,422,429,503].includes(upstream.status) &&
          typeof result?.error==="string" && result.error.length<=180) {
        if (upstream.status===429) res.setHeader("Retry-After","60");
        return answer(upstream.status,{error:result.error});
      }
      const expectedId=createHash("sha256").update("incargo-native-inspection-v1:"+input.requestId).digest("hex");
      if (!upstream.ok || result?.requestId!==input.requestId || result?.id!==expectedId ||
          typeof result.receivedAt!=="string" || !Number.isFinite(Date.parse(result.receivedAt))) throw Error("receipt");
      return answer(200,{id:result.id,requestId:result.requestId,receivedAt:result.receivedAt});
    } catch {
      return answer(502,{error:"No pudimos confirmar el guardado. No cierres la página; reintenta el mismo intento."});
    }
  };
}
module.exports=createHandler();
module.exports.createHandler=createHandler;
