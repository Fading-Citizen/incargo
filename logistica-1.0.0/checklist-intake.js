"use strict";
(() => {
  const endpoint="/api/incargo-inspection-intake";
  const form=document.getElementById("checklistForm");
  const widget=document.getElementById("inspection-challenge");
  const message=document.getElementById("inspection-save-status");
  const again=document.getElementById("inspection-start-next");
  const check=document.getElementById("inspection-reload-challenge");
  const submit=form.querySelector("[type=submit]");
  const spinner=document.getElementById("spinner");
  submit.textContent="Enviar inspección";
  let token="", verification=null, widgetId, pending=null, sending=false, loading=false, scriptPromise;
  const explain=text=>{message.textContent=text;};
  const ready=()=>verification==='rate-limited' || (verification==='turnstile' && Boolean(token));
  const enable=()=>{submit.disabled=sending || !again.hidden || !ready();};
  async function fetchBounded(url, options, ms) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      const response = await fetch(url, {...options, signal:controller.signal});
      return {response, body:await response.json()};
    } finally {
      clearTimeout(timer);
    }
  }
  function script() {
    if (globalThis.turnstile?.render) return Promise.resolve();
    if (scriptPromise) return scriptPromise;
    scriptPromise=new Promise((resolve,reject)=>{
      const element=document.createElement("script");
      element.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      element.async=true;
      element.referrerPolicy="no-referrer";
      const timer=setTimeout(()=>{element.remove();reject(Error("challenge load"));},9000);
      element.addEventListener("load",()=>{clearTimeout(timer);resolve();},{once:true});
      element.addEventListener("error",()=>{clearTimeout(timer);element.remove();reject(Error("challenge load"));},{once:true});
      document.head.append(element);
    }).catch(error=>{scriptPromise=null;throw error;});
    return scriptPromise;
  }
  async function setup() {
    if (loading||sending) return;
    loading=true;check.hidden=true;
    try {
      const {response,body:config}=await fetchBounded(endpoint,{cache:"no-store",credentials:"omit"},7000);
      if (!response.ok||!["rate-limited","turnstile"].includes(config.verification)) throw Error("config");
      if (config.verification==="rate-limited") {
        verification="rate-limited";widget.hidden=true;enable();
        if (!pending) explain("El envío solo termina cuando recibas un comprobante.");
        return;
      }
      if (typeof config.siteKey!=="string"||!config.siteKey) throw Error("config");
      verification="turnstile";widget.hidden=false;
      await script();
      if (widgetId!==undefined) globalThis.turnstile.remove(widgetId);
      widgetId=globalThis.turnstile.render(widget,{
        sitekey:config.siteKey,action:"incargo_inspection",
        callback(value){token=value;check.hidden=true;enable();},
        "expired-callback"(){token="";check.hidden=false;enable();},
        "error-callback"(){token="";check.hidden=false;enable();}
      });
      if (!pending) explain("Completa la verificación antes de enviar.");
    } catch {
      explain("No está disponible el guardado confirmado. Conserva el formulario abierto y reintenta la verificación.");
      check.hidden=false;
    } finally { loading=false; }
  }
  check.addEventListener("click",()=>void setup());
  again.addEventListener("click",()=>location.reload());
  window.addEventListener("beforeunload",event=>{
    if (!pending) return;
    event.preventDefault();event.returnValue="";
  });
  let fieldState=[];
  function lockInputs() {
    fieldState=Array.from(form.querySelectorAll("input, select, textarea, button"))
      .filter(node=>node!==submit&&node!==check&&node!==again&&!widget.contains(node))
      .map(node=>[node,node.disabled]);
    for (const [node] of fieldState) node.disabled=true;
    document.getElementById("signaturePad").inert=true;
  }
  function unlockInputs() {
    for (const [node,disabled] of fieldState) node.disabled=disabled;
    fieldState=[];
    document.getElementById("signaturePad").inert=false;
  }
  async function send(makePayload) {
    if (sending || !ready() || !again.hidden) return;
    if (!pending) {
      const payload=makePayload();
      if (!payload) return;
      pending={requestId:crypto.randomUUID(),payload};
      lockInputs();
    }
    sending=true;enable();check.hidden=true;spinner.style.display="flex";
    const attempt=pending;
    try {
      const {response,body:result}=await fetchBounded(endpoint,{
        method:"POST",headers:{"Content-Type":"application/json"},
        credentials:"omit",cache:"no-store",redirect:"error",
        body:JSON.stringify({requestId:attempt.requestId,payload:attempt.payload,challenge:verification==="rate-limited"?null:token})
      },22000);
      if (!response.ok) {
        if ([400,413,415,422].includes(response.status) && !attempt.uncertain) {
          pending=null;unlockInputs();submit.textContent="Enviar inspección";
        }
        if (response.status>=500) attempt.uncertain=true;
        explain(typeof result.error==="string"?result.error:"No pudimos confirmar el guardado.");
      } else if (result?.requestId===attempt.requestId && /^[0-9a-f]{64}$/.test(result.id)
          && typeof result.receivedAt==="string" && Number.isFinite(Date.parse(result.receivedAt))) {
        pending=null;token="";again.hidden=false;
        submit.textContent="Inspección registrada";
        const date=new Intl.DateTimeFormat("es-CO",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Bogota"});
        explain("Guardado confirmado · "+date.format(new Date(result.receivedAt))+" (Colombia). Comprobante: "+result.requestId);
        again.focus();
      } else {
        attempt.uncertain=true;
        explain("No pudimos confirmar el guardado. Conserva esta página abierta y reintenta.");
      }
    } catch {
      attempt.uncertain=true;
      explain("No pudimos confirmar el guardado. Conserva esta página abierta y reintenta.");
    } finally {
      spinner.style.display="none";
      sending=false;token="";enable();
      if (again.hidden) {
        if (pending) submit.textContent="Reintentar el mismo envío";
        if (verification==="turnstile") {
          try { globalThis.turnstile.reset(widgetId); } catch { check.hidden=false; }
        }
      } else {
        widget.hidden=true;check.hidden=true;
      }
    }
  }
  globalThis.IncargoInspectionIntake=Object.freeze({send});
  enable();void setup();
})();
