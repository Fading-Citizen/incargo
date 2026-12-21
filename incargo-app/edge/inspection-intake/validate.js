import { Buffer } from "node:buffer";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_BODY = 530000, MAX_IMAGE = 60000, MAX_PHOTOS = 6;
const ITEMS = {
  "Nivel aceite motor": "BMN",
  "Nivel de agua radiador": "ORM",
  "Nivel aceite dirección": "ORM",
  "Nivel aceite transmisión": "ORM",
  "Nivel de refrigerante": "ORM",
  "Nivel agua parabrisas": "ORM",
  "Filtro aire motor": "BMN",
  "Batería y niveles de electrolito": "BMN",
  "Estado y tensión de correas y bandas": "BMN",
  "Presión de las llantas": "ORM",
  "Estado de los rines": "ORM",
  "Tuercas completas y apretadas": "BMN",
  "Revisión por cortaduras, golpes": "BMN",
  "Llanta de repuesto": "BMN",
  "Estado interno del vehículo": "BMN",
  "Indicadores de tableros / instrumentos": "BMN",
  "Bocina": "SN",
  "Monitor de velocidad": "SN",
  "Vidrios y puertas en buen estado": "BMN",
  "Alarma de reversa": "SN",
  "Cinturones de seguridad": "BMN",
  "Estado exterior del vehículo": "BMN",
  "Placas completas y en buen estado": "BMN",
  "Luces delanteras (altas y bajas)": "BMN",
  "Luces exploradoras": "BMN",
  "Luces direccionales": "BMN",
  "Luces de parqueo": "BMN",
  "Piso del furgón o carrocería": "BMN",
  "Carpa o furgo": "BMN",
  "Luces de frenos": "BMN",
  "Freno de motor": "BMN",
  "Freno de emergencia": "BMN",
  "Vidrio panorámico y espejos laterales": "BMN",
  "Extintor de incendios y soporte": "BMN",
  "Chaleco reflectivo": "BMN",
  "Linterna": "BMN",
  "Guantes": "BMN",
  "Gato y cruceta": "SN",
  "2 conos o triángulos": "SN",
  "Juego de llaves fijas": "BMN",
  "Alicate": "BMN",
  "Llave expansiva": "BMN",
  "Calibrador": "BMN",
  "2 tacos para el bloqueo del vehículo": "SNA",
  "Paleta PARE y SIGA": "SNA",
  "Botiquín de primeros auxilios": "SNA"
};
const TEXT = Object.freeze({fecha:10, ciudad:120, empresa:160, conductor:160, licencia:80, placa:24,
  claseVehiculo:40, tipoCarroceria:40, placaSemirremolque:24, modelo:80, fechaSoat:10, fechaTecno:10, gps:120, tarjetaProp:120});
const REQUIRED = ["fecha","ciudad","empresa","conductor","licencia","placa","claseVehiculo"];
const VEHICLES = new Set(["Camioneta","Camión NH","Turbo","Sencillo","Dobletroque","Patineta","Poderosa","Tractomula","Furgón","Volqueta","Motocicleta"]);
const VALUES = {BMN:["BUENO","MALO","NO APLICA"], ORM:["BUENO","REGULAR","MALO"], AMB:["ALTO","MEDIO","BAJO","N/A"], SN:["SI","NO"], SNA:["SI","NO","AMBOS"]};
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
function goodDate(date) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) return false;
  const parsed = new Date(date+"T00:00:00Z");
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0,10) === date;
}
function imageIs(value, kind) {
  if (typeof value !== "string" || value.length > MAX_IMAGE) return false;
  const prefix = "data:image/"+kind+";base64,";
  if (!value.startsWith(prefix)) return false;
  const raw = value.slice(prefix.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length%4 !== 0) return false;
  const bytes = Buffer.from(raw,"base64");
  if (bytes.toString("base64") !== raw) return false;
  if (kind === "png") {
    if (bytes.length < 45 || !bytes.subarray(0,16).equals(Buffer.from("89504e470d0a1a0a0000000d49484452","hex"))) return false;
    const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
    return w>0 && w<=1200 && h>0 && h<=1200 && bytes.subarray(-12).equals(Buffer.from("0000000049454e44ae426082","hex"));
  }
  if (bytes.length < 17 || bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2)!==255 || bytes.at(-1)!==217) return false;
  // A canvas JPEG has a supported SOF marker and bounded dimensions.
  for (let i=2;i+9<bytes.length;) {
    if (bytes[i++]!==255) return false;
    while (bytes[i]===255) i++;
    const marker=bytes[i++];
    if (marker===218 || marker===217 || i+2>bytes.length) return false;
    const length=bytes.readUInt16BE(i);
    if (length<2 || i+length>bytes.length) return false;
    if ([192,193,194].includes(marker)) {
      if (length<8) return false;
      const h=bytes.readUInt16BE(i+3), w=bytes.readUInt16BE(i+5);
      return w>0 && w<=1200 && h>0 && h<=1200;
    }
    i+=length;
  }
  return false;
}
function validate(payload) {
  if (!exact(payload,[...Object.keys(TEXT),"items","firma","fotos","tipoTransporte"])) return false;
  for(const [key,length] of Object.entries(TEXT)) {
    if (typeof payload[key] !== "string" || payload[key].length > length || payload[key].includes("\0")) return false;
  }
  if (REQUIRED.some(key => !payload[key].trim()) || !VEHICLES.has(payload.claseVehiculo) ||
      (["Patineta","Tractomula"].includes(payload.claseVehiculo) && !payload.placaSemirremolque.trim()) ||
      !goodDate(payload.fecha) || [payload.fechaSoat,payload.fechaTecno].some(value=>value&&!goodDate(value))) return false;
  if (!Array.isArray(payload.tipoTransporte) || payload.tipoTransporte.length>2 ||
      new Set(payload.tipoTransporte).size!==payload.tipoTransporte.length ||
      payload.tipoTransporte.some(value=>!["Sustancias Químicas","Alimentos"].includes(value))) return false;
  if (!Array.isArray(payload.items) || payload.items.length>Object.keys(ITEMS).length) return false;
  const seen = new Set();
  for (const item of payload.items) {
    if (!exact(item,["label","scale","value","obs"]) || !Object.hasOwn(ITEMS,item.label) ||
        seen.has(item.label) || ITEMS[item.label]!==item.scale || typeof item.obs!=="string" ||
        item.obs.length>600 || item.obs.includes("\0") ||
        !(VALUES[item.scale].includes(item.value) || (item.value==="" && item.obs.trim()!==""))) return false;
    seen.add(item.label);
  }
  return imageIs(payload.firma,"png") && Array.isArray(payload.fotos) &&
    payload.fotos.length <= MAX_PHOTOS && payload.fotos.every(value=>imageIs(value,"jpeg"));
}


export {UUID, MAX_BODY, exact, validate};
