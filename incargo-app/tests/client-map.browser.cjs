const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../../logistica-1.0.0');
const ids = ['a', 'b', 'c'].map((_, i) => '00000000-0000-4000-8000-00000000000' + (i + 1));
const detailRows = ids.map((delivery_id, i) => ({
  delivery_id, reference: 'SIMULADO-' + (i + 1), status: 'in_transit',
  created_at: '2026-10-15T12:00:00Z', last_event_at: null,
}));
const gate = () => {
  let resolve;
  const promise = new Promise(res => { resolve = res; });
  return { promise, resolve };
};
const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body),
});
const files = new Set(['cliente.html', 'incargo-cargo.js', 'incargo-session.js', 'incargo-access-requests.js',
  'incargo-map-reference.js', 'incargo-client-map.js', 'incargo-client.js', 'incargo-app.css']);

(async () => {
  const browser = await chromium.launch({
    headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    for (const width of [390, 1200]) for (const missing of [null, 'incargo-map-reference.js', 'incargo-client-map.js']) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      const pageErrors = [], external = [];
      let delayed, delivered, wrongOrigin = false, emptyOrigin = false, revoked = false;
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        const name = url.pathname.slice(1);
        if (url.host === 'incargo.invalid') {
          if (name === 'api/incargo-config') return json(route, { url: 'https://fixture.invalid', publishableKey: 'synthetic' });
          if (!files.has(name) || name === missing) return route.fulfill({ status: 404 });
          return route.fulfill({
            contentType: name.endsWith('.html') ? 'text/html; charset=utf-8' : name.endsWith('.js') ? 'application/javascript' : 'text/css',
            body: fs.readFileSync(path.join(root, name)),
          });
        }
        if (url.host !== 'fixture.invalid') { external.push(url.hostname); return route.abort(); }
        if (url.pathname === '/auth/v1/token') return json(route, {
          user: { id: 'synthetic', email: 'pilot@example.invalid' }, access_token: 'synthetic',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        });
        if (url.pathname === '/auth/v1/user') return json(route, { id: 'synthetic', email: 'pilot@example.invalid' });
        const rpc = url.pathname.split('/').at(-1);
        const { p_delivery: id } = route.request().postDataJSON?.() || {};
        if (rpc === 'incargo_client_identity') return json(route, revoked ? [] : [{ account_id: 'fixture', display_name: 'Cuenta sintética' }]);
        if (rpc === 'incargo_client_my_deliveries') return json(route, detailRows);
        if (rpc === 'incargo_client_delivery_milestones') return json(route, missing
          ? [{delivery_id:id,event_type:'dispatch',occurred_at:'2026-10-16T12:00:00Z'}] : []);
        if (rpc === 'incargo_client_delivery_logistics') return json(route, [{
          delivery_id: id, destination_text: id === ids[0] ? 'Santiago de Cali' : 'Medellín, Colombia',
          route_label: 'Bogotá → Medellín',
        }]);
        if (rpc === 'incargo_client_delivery_cargo') {
          if (id === ids[0] && delayed) { const request = delayed; request.started.resolve(); await request.release.promise; }
          const result = await json(route, (emptyOrigin && id === ids[2]) ? [] : [{
            delivery_id: wrongOrigin && id === ids[2] ? ids[0] : id,
            origin_text: id === ids[1] ? 'Calle privada 5, Bogotá' : 'Bogotá D.C.',
          }]);
          if (id === ids[0]) delivered?.resolve();
          return result;
        }
        throw new Error('Unexpected endpoint ' + rpc);
      });
      await page.goto('http://incargo.invalid/cliente.html');
      async function login(){
        await page.locator('#client-email').fill('pilot@example.invalid');
        await page.locator('#client-password').fill('fixture-only');
        await page.locator('#login-form button[type=submit]').click();
        await page.getByText('SIMULADO-1', { exact: true }).waitFor({ state: 'visible' });
      }
      const pick = i => page.locator('#deliveries article').nth(i).getByRole('button', { name: 'Ver hitos' }).click();
      const figure = page.locator('#client-map');
      const legend = page.locator('#client-map-legend');
      const segment = figure.locator('svg line');

      await login();
      await pick(0);
      if (missing) {
        await page.getByText(/Historial consultado:/).waitFor({state:'visible'});
        assert.match(await page.locator('#detail-status').textContent(), /1 hito registrado/);
        assert.equal(await page.locator('#milestones li').count(),1);
        assert.match(await page.locator('#client-map-status').textContent(),/No pudimos cargar el mapa/);
        assert.equal(await figure.isHidden(),true);
        assert.deepEqual(pageErrors,[]);
        assert.deepEqual(external,[]);
        await page.close();
        continue;
      }
      await legend.getByText(/Origen: Bogotá/).waitFor({ state: 'visible' });
      await legend.getByText(/Destino: Cali/).waitFor({ state: 'visible' });
      assert.equal(await segment.count(), 1);
      assert.match(await page.locator('.shipment-availability').textContent(), /ni seguimiento GPS/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

      // Delay A's origin until after B is rendered. B's raw address and trip label never become a mapped origin.
      let stale = { started: gate(), release: gate() }; delayed = stale; delivered = gate();
      await pick(0);
      await stale.started.promise;
      await pick(1);
      await legend.getByText(/Destino: Medellín/).waitFor({ state: 'visible' });
      stale.release.resolve(); await delivered.promise; delayed = null;
      await page.getByText(/Historial consultado:/).waitFor({ state: 'visible' });
      assert.equal(await segment.count(), 0);
      assert.doesNotMatch(await figure.textContent(), /Bogotá|Cali|Calle privada/);
      assert.match(await page.locator('#client-map-status').textContent(), /Vista parcial/);

      for (const bad of ['wrongOrigin','emptyOrigin']) {
        wrongOrigin = bad === 'wrongOrigin'; emptyOrigin = bad === 'emptyOrigin';
        await pick(2);
        await page.getByText(/Historial consultado:/).waitFor({ state: 'visible' });
        assert.equal(await figure.isHidden(), true);
        assert.equal(await legend.textContent(), '');
      }
      wrongOrigin = emptyOrigin = false;
      stale = { started: gate(), release: gate() }; delayed = stale; delivered = gate();
      await pick(0); await stale.started.promise;
      await page.locator('#logout').click();
      stale.release.resolve(); await delivered.promise; delayed = null;
      assert.equal(await figure.isHidden(), true);
      assert.equal(await legend.textContent(), '');
      await login();
      revoked = true;
      await pick(0);
      await page.getByText(/acceso de cliente cambió/).waitFor({ state: 'visible' });
      assert.equal(await figure.isHidden(), true);
      assert.equal(await legend.textContent(), '');
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(external, []);
      await page.close();
    }
  } finally { await browser.close(); }
  console.log('Client map browser: two cities, partial, no address inference, stale/mismatched/empty data, logout and revocation, mobile and desktop.');
})().catch(error => { console.error(error); process.exitCode = 1; });
