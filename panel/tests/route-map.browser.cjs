/* Operational map integration. Every network response is a local fixture. */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const root = path.resolve(__dirname, "../../logistica-1.0.0");
const host = "incargo-fixture.invalid";
const fixtureActor = { id: "operator-fixture", email: "operator@example.invalid" };
const staticTypes = {
  ".css": "text/css", ".html": "text/html", ".js": "text/javascript",
  ".png": "image/png", ".svg": "image/svg+xml",
};
function json(res, value) {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(value));
}
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if (pathname === "/api/incargo-config") {
    return json(res, { url: "https://" + host, publishableKey: "fixture-only" });
  }
  const file = path.resolve(root, "." + decodeURIComponent(pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return res.writeHead(404).end();
  }
  res.setHeader("Content-Type", staticTypes[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
});

async function verify(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 850 }, hasTouch: width < 500 });
  const trip = (id, route_label) => ({ id, route_label, vehicle_plate: "QA01", scheduled_date: "2026-11-24" });
  const trips = [trip("valid-trip", "Santiago de Cali — Cartagena de Indias"), trip("unsafe-trip", "Bogotá → Medellín")];
  const deliveries = [
    { id: "partial", trip_id: "unsafe-trip", customer_name: "Primera sin destino reconocido", status: "pending",
      remittance_reference: "QA-PARTIAL", destination_text: "Dirección privada Calle 19 Bogotá" },
    { id: "valid", trip_id: "valid-trip", customer_name: "Ruta reconocida", status: "in_transit",
      remittance_reference: "QA-VALID", invoice_reference: "FACA-03", origin_text: "   " },
    { id: "delivered", trip_id: "valid-trip", customer_name: "Finalizada fuera del mapa", status: "delivered" },
  ];
  const errors = [], external = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") return route.continue();
    if (url.hostname !== host) {
      if (!["fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname)) external.push(url.hostname);
      return route.abort();
    }
    let value = [];
    switch (url.pathname.split("/").at(-1)) {
      case "token": value = { user: fixtureActor, access_token: "only-fixture", expires_at: Math.floor(Date.now() / 1000) + 3600 }; break;
      case "user": value = fixtureActor; break;
      case "incargo_memberships": value = url.searchParams.has("user_id") ? [{ role: "operations" }] : []; break;
      case "incargo_trips": value = trips; break;
      case "incargo_deliveries": value = deliveries; break;
      case "incargo_business_capabilities": value = { commercial: false, finance: false, lifecycle: false }; break;
    }
    return route.fulfill({ status: 200, json: value });
  });
  try {
    await page.goto("http://127.0.0.1:" + server.address().port + "/operaciones.html");
    await page.locator("#login-form [name=email]").fill(fixtureActor.email);
    await page.locator("#login-form [name=password]").fill("fixture-password");
    await page.locator("#login-form button").click();
    await page.getByRole("heading", { name: "Envíos activos", exact: true }).waitFor({timeout:8000});
    if (width < 500) await page.getByRole("button", { name: "Cambiar módulo", exact: true }).click();
    await page.getByRole("button", { name: "Mapa y seguimiento", exact: true }).click();
    const map = page.getByRole("region", { name: "Referencia geográfica de Colombia" });
    const search = page.getByRole("textbox", { name: "Buscar en el mapa" });
    const valid = page.getByRole("button", { name: /QA-VALID/ });
    const partial = page.getByRole("button", { name: /QA-PARTIAL/ });
    await map.getByRole("img", { name: "Referencia entre Cali y Cartagena, no ubicación GPS" }).waitFor({timeout:8000});
    assert.equal(await valid.getAttribute("aria-pressed"), "true");
    assert.equal(await map.locator("svg path[stroke-dasharray]").count(), 1);
    await partial.click();
    await map.getByRole("img", { name: /Origen de referencia: Bogota; destino sin identificar/ }).waitFor();
    assert.equal(await map.locator("svg circle").count(), 1);
    assert.equal(await map.locator("svg path[stroke-dasharray]").count(), 0);
    assert.equal(await map.getByText(/Medellín|Calle 19/).count(), 0);
    await search.fill("  cartagena  de indias ");
    await valid.waitFor();
    assert.equal(await partial.count(), 0);
    await map.getByRole("img", { name: /Cali y Cartagena/ }).waitFor();
    await search.fill("faca-03");
    await valid.waitFor();
    assert.equal(await partial.count(), 0);
    await search.fill("finalizada");
    await page.getByText("No hay envíos activos para esta consulta.").waitFor();
    assert.equal(await map.locator("svg circle").count(), 0);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
    for (const width of [1440, 390]) {
      await verify(browser, width);
      console.log("Operational route map: " + width + " px passed");
    }
  } finally {
    await browser?.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
