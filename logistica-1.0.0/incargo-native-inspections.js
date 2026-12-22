"use strict";
(() => {
  const $=id=>document.getElementById(id);
  const trigger=$("ops-native-inspection-open"), panel=$("ops-native-inspection-panel");
  if (!trigger || !panel) return;
  const list=$("ops-native-inspection-list"), detail=$("ops-native-inspection-detail");
  const notice=$("ops-native-inspection-status"), previous=$("ops-native-inspection-prev"), next=$("ops-native-inspection-next");
  const filters=$("ops-native-inspection-filter");
  let page=0, generation=0;
  const idOk=id=>typeof id==="string"&&/^[0-9a-f]{64}$/.test(id);
  const stamp=new Intl.DateTimeFormat("es-CO",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Bogota"});
  const labels={fecha:"Fecha",ciudad:"Ciudad",empresa:"Empresa",conductor:"Conductor",licencia:"Licencia",
    placa:"Placa",claseVehiculo:"Clase de vehículo",tipoCarroceria:"Tipo de carrocería",
    placaSemirremolque:"Placa semirremolque",modelo:"Modelo",fechaSoat:"SOAT",fechaTecno:"Tecnomecánica",
    gps:"GPS documental",tarjetaProp:"Tarjeta de propiedad",tipoTransporte:"Tipo de transporte"};
  function node(tag,value) {
    const element=document.createElement(tag);
    if (value!==undefined) element.textContent=String(value);
    return element;
  }
  function image(value,kind,label) {
    if (typeof value!=="string" || value.length>60000 ||
        !new RegExp("^data:image/"+kind+";base64,[a-zA-Z0-9+/]+={0,2}$").test(value)) return;
    const figure=node("figure"),heading=node("figcaption",label),img=node("img");
    img.src=value;img.alt=label;img.width=400;img.style.maxWidth="100%";img.style.height="auto";
    figure.append(img,heading);
    return figure;
  }
  function clear() {
    generation++;list.replaceChildren();detail.replaceChildren();detail.hidden=true;
    previous.hidden=true;next.hidden=true;notice.textContent="";
  }
  async function load(targetPage) {
    clear();const attempt=generation;
    notice.textContent="Consultando inspecciones registradas…";
    try {
      const data=await globalThis.IncargoOperations.nativeInspections({
        p_query:filters.elements.query.value.trim(), p_date:filters.elements.fecha.value, p_page:targetPage
      });
      if (attempt!==generation || panel.hidden) return;
      if (!Array.isArray(data?.records) || typeof data.hasMore!=="boolean" ||
          !data.records.every(record=>idOk(record?.id))) throw Error("response");
      const rows=node("ul");
      for (const record of data.records) {
        const item=node("li",[record.fecha,record.placa,record.conductor,record.ciudad].filter(Boolean).join(" · ")+" ");
        const button=node("button","Ver expediente");button.type="button";
        button.addEventListener("click",()=>void open(record.id));
        item.append(button);rows.append(item);
      }
      list.replaceChildren(rows.childElementCount?rows:node("p","No hay inspecciones nuevas para esta consulta."));
      page=targetPage;previous.hidden=page===0;next.hidden=!data.hasMore;
      notice.textContent="Página "+(page+1)+" · "+data.records.length+" expediente(s)";
    } catch {
      if(attempt===generation&&!panel.hidden) notice.textContent="No se pudieron consultar. Usa Buscar para reintentar.";
    }
  }
  async function open(id, byReceipt=false) {
    const attempt=++generation;
    detail.replaceChildren();detail.hidden=true;
    notice.textContent="Abriendo expediente…";
    try {
      const {record}=await globalThis.IncargoOperations.nativeInspections({p_id:id});
      if (attempt!==generation || panel.hidden) return;
      if (byReceipt && record===null) { notice.textContent="No encontramos una inspección con ese comprobante."; return; }
      if (!record||record.id!==id||!record.data||typeof record.data!=="object"||!Number.isFinite(Date.parse(record.receivedAt)))
        throw Error("response");
      const original=record.data;
      const fields=node("dl");
      for (const [key,label] of Object.entries(labels)) {
        const value=original[key];
        if (typeof value==="string"&&value) fields.append(node("dt",label),node("dd",value));
        else if (Array.isArray(value)&&value.length) fields.append(node("dt",label),node("dd",value.join(", ")));
      }
      const checks=node("ol");
      for (const item of original.items||[]) {
        if(typeof item?.label==="string") checks.append(node("li",
          [item.label,item.value||"Sin respuesta",item.obs].filter(Boolean).join(" · ")));
      }
      const signature=image(original.firma,"png","Firma del conductor");
      const photos=(original.fotos||[]).map((value,i)=>image(value,"jpeg","Foto "+(i+1))).filter(Boolean);
      detail.append(node("h3","Original de inspección"),node("p","Recibido: "+stamp.format(new Date(record.receivedAt))+" (Colombia)"),node("p","Firma capturada; la identidad del remitente no se verifica en línea."),fields,
        node("h4","Ítems de inspección"),checks.childElementCount?checks:node("p","Sin respuestas registradas."),
        node("h4","Evidencias"));
      detail.append(...(signature?[signature]:[]),...photos);
      detail.hidden=false;detail.focus();notice.textContent="";
    } catch {
      if(attempt===generation&&!panel.hidden) notice.textContent="No se pudo abrir este expediente. Reintenta desde la lista.";
    }
  }
  trigger.addEventListener("click",()=>void load(0));
  $("ops-native-inspection-from-history")?.addEventListener("click",()=>trigger.click());
  filters.addEventListener("submit",event=>{
    event.preventDefault();
    const typed=filters.elements.query.value.trim().toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(typed)) { void load(0);return; }
    clear();const attempt=generation;
    notice.textContent="Buscando comprobante…";
    void (async()=>{
      try {
        const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("incargo-native-inspection-v1:"+typed));
        if(attempt!==generation||panel.hidden)return;
        await open(Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,"0")).join(""),true);
      } catch {
        if(attempt===generation&&!panel.hidden) notice.textContent="No se pudo buscar el comprobante. Reintenta.";
      }
    })();
  });
  previous.addEventListener("click",()=>void load(Math.max(0,page-1)));
  next.addEventListener("click",()=>void load(page+1));
  $("logout").addEventListener("click",clear);
  window.addEventListener("pagehide",clear);
  const state=new MutationObserver(()=>{
    if (panel.hidden || $("workspace").hidden || $("ops").hidden) clear();
  });
  for (const element of [panel,$("workspace"),$("ops")])
    state.observe(element,{attributes:true,attributeFilter:["hidden"]});
})();
