const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../../logistica-1.0.0');
const flush = () => new Promise(resolve => setImmediate(resolve));
const gate = () => {
  let resolve;
  const promise = new Promise(res => { resolve = res; });
  return { promise, resolve };
};
function harness({ withoutAtlas = false } = {}) {
  const nodes = new Map(), requests = [];
  const options = { cargo: {}, logistics: {}, revoked: false };
  class Node {
    constructor(tag) {
      this.tag = tag; this.attrs = {}; this.children = []; this.text = ''; this.hidden = false;
      this.value = ''; this.classList = { toggle(){} }; this.elements = {}; this.dataset = {};
    }
    setAttribute(key, value) { this.attrs[key] = String(value); }
    removeAttribute(key) { delete this.attrs[key]; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    set textContent(text) { this.text = text; this.children = []; }
    get textContent() { return this.text + this.children.map(x => x.textContent).join(' '); }
    descendants(tag) { return this.children.flatMap(child => [ ...(child.tag === tag ? [child] : []), ...child.descendants(tag) ]); }
  }
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, new Node(id));
    return nodes.get(id);
  };
  get('client-map').hidden = true;
  const deliveryIds = ['synthetic-a', 'synthetic-b'];
  const response = (value, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => value });
  const sandbox = {
    document: {
      getElementById: get, querySelectorAll: () => [],
      createElement: name => new Node(name), createElementNS: (ns, name) => new Node(name),
    },
    IncargoSession: { create: () => ({
      restore: async () => ({ expires_at: Math.floor(Date.now()/1000) + 3600, access_token: 'synthetic',
        scope: { account_id: 'account', display_name: 'Synthetic account' } }),
      clear() {},
    }) },
    IncargoCargo: { enabled: true, fields: () => [] }, setTimeout: () => 1, clearTimeout() {},
    async fetch(url, request) {
      requests.push(url);
      if (url === '/api/incargo-config') return response({ url: 'https://fixture.invalid', publishableKey: 'synthetic' });
      const { hostname, pathname } = new URL(url);
      assert.equal(hostname, 'fixture.invalid');
      assert.match(pathname, /^\/rest\/v1\/rpc\/incargo_client_/);
      const { p_delivery: id } = JSON.parse(request.body);
      switch (pathname.split('/').at(-1)) {
      case 'incargo_client_identity':
        return response(options.revoked ? [] : [{ account_id: 'account' }]);
      case 'incargo_client_my_deliveries':
        return response(deliveryIds.map((delivery_id, i) => ({
          delivery_id, reference: 'Synthetic-' + i, created_at: '2026-11-20T00:00:00Z', status: 'pending',
        })));
      case 'incargo_client_delivery_milestones': return response([]);
      case 'incargo_client_delivery_cargo':
        return options.cargo[id]?.() ?? response([{ delivery_id: id, origin_text: 'Bogotá D.C.' }]);
      case 'incargo_client_delivery_logistics':
        return options.logistics[id]?.() ?? response([{ delivery_id: id, destination_text: 'Medellín, Colombia',
          route_label: 'Cali → Manizales' }]);
      default: throw Error('Unexpected synthetic request ' + url);
      }
    },
  };
  const scripts = ['incargo-map-reference.js', 'incargo-client-map.js', 'incargo-client.js'];
  for (const file of scripts.slice(withoutAtlas ? 1 : 0)) {
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });
  }
  return {
    get, response, requests, options, map: sandbox.IncargoClientMap,
    select: index => get('deliveries').children[index].descendants('button')[0].onclick(),
    legend: () => get('client-map-legend').textContent, segment: () => get('client-map-svg').descendants('line'),
  };
}
test('same-origin atlas maps only explicit whole known city names and labels the two valid endpoints', async () => {
  const h = harness();
  await flush();
  await h.select(0);
  assert.match(h.legend(), /Origen: Bogotá/);
  assert.match(h.legend(), /Destino: Medellín/);
  assert.equal(h.segment().length, 1);
  assert.equal(h.get('client-map').hidden, false);
  assert.equal(h.map.city('Santiago de Cali').name, 'Cali');
  assert.equal(h.map.city('Cartagena de Indias, Colombia').name, 'Cartagena');
  assert.equal(h.requests.length, 7); // Existing config, identities, list, cargo, logistics and milestones.
  assert.equal(h.map.city('Calle 5 Bogotá'), null);
  assert.equal(h.map.city('Bogotá → Medellín'), null);
  assert.equal(h.map.city('Medellín D.C.'), null);
});
test('partial maps do not infer location from addresses, route text, the other shipment, or an unavailable origin', async () => {
  const h = harness();
  await flush();
  h.options.cargo['synthetic-a'] = () => h.response([{ delivery_id: 'synthetic-a', origin_text: 'Calle privada Bogotá' }]);
  await h.select(0);
  assert.match(h.legend(), /Destino: Medellín/);
  assert.doesNotMatch(h.legend(), /Calle|Cali|Bogotá/);
  assert.equal(h.segment().length, 0);
  assert.match(h.get('client-map-status').textContent, /Vista parcial/);
  h.options.cargo['synthetic-b'] = () => h.response({}, 500);
  await h.select(1);
  assert.match(h.legend(), /Destino: Medellín/);
  assert.equal(h.segment().length, 0);
  h.options.logistics['synthetic-b'] = () => h.response([{ delivery_id: 'synthetic-b', destination_text: null, route_label: 'Bogotá → Medellín' }]);
  await h.select(1);
  assert.equal(h.get('client-map').hidden, true);
  assert.equal(h.legend(), '');
});
test('late origin from a superseded detail or logged out session cannot appear on the current map', async () => {
  const h = harness();
  await flush();
  const stale = gate();
  h.options.cargo['synthetic-a'] = () => stale.promise;
  const first = h.select(0);
  await flush();
  await h.select(1);
  const current = h.legend();
  stale.resolve(h.response([{ delivery_id: 'synthetic-a', origin_text: 'Cali' }]));
  await first;
  assert.equal(h.legend(), current);
  assert.doesNotMatch(h.legend(), /Cali/);
  const staleAgain = gate();
  h.options.cargo['synthetic-a'] = () => staleAgain.promise;
  const pending = h.select(0);
  await flush();
  h.get('logout').onclick();
  staleAgain.resolve(h.response([{ delivery_id: 'synthetic-a', origin_text: 'Cali' }]));
  await pending;
  assert.equal(h.legend(), '');
  assert.equal(h.get('client-map').hidden, true);
});
test('wrong or unavailable delivery suppresses both endpoints; revoked account clears the visual and details', async () => {
  const h = harness();
  await flush();
  for (const rows of [[{ delivery_id: 'synthetic-b', origin_text: 'Cali' }], []]) {
    h.options.cargo['synthetic-a'] = () => h.response(rows);
    await h.select(0);
    assert.equal(h.legend(), '');
    assert.equal(h.get('client-map').hidden, true);
  }
  await h.select(1);
  assert.notEqual(h.legend(), '');
  h.options.revoked = true;
  await h.select(1);
  assert.equal(h.legend(), '');
  assert.equal(h.get('client-workspace').hidden, true);
});
test('atlas unavailability preserves the normal logistics and history detail as text', async () => {
  const h = harness({ withoutAtlas: true });
  await flush();
  assert.equal(h.map, undefined);
  await h.select(0);
  assert.match(h.get('client-map-status').textContent,/No pudimos cargar el mapa/);
  assert.match(h.get('logistics-fields').textContent, /Medellín/);
  assert.match(h.get('detail-status').textContent, /Todavía no hay hitos/);
});
