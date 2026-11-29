// Exact names only; do not extract city words from addresses.
export function referenceCityKey(value) {
  if (typeof value !== "string") return "";
  const key = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim()
    .replace(/\s+/g, " ").replace(/,?\s+colombia$/, "").trim();
  if (/^bogota,?\s+d\.?\s*c\.?$/.test(key)) return "bogota";
  if (key === "cartagena de indias") return "cartagena";
  if (key === "santiago de cali") return "cali";
  return key;
}
