(() => {
  'use strict';
  const atlas = globalThis.IncargoMapReference;
  if (!atlas?.outline || !Array.isArray(atlas.cities) || typeof atlas.key !== "function") return;
  const ns = 'http://www.w3.org/2000/svg';
  const cities = atlas.cities;
  function city(value) {
    const key = atlas.key(value);
    if (!key) return null;
    const matches = cities.filter(entry => atlas.key(entry.name) === key);
    return matches.length === 1 ? matches[0] : null;
  }
  function shape(tag, attrs, text) {
    const element = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([key, value]) => element.setAttribute(key, value));
    if (text) element.textContent = text;
    return element;
  }
  function render(target, legend, origin, destination) {
    target.replaceChildren();
    legend.replaceChildren();
    if (!origin && !destination) return false;
    const same = origin && destination && origin.name === destination.name;
    const labels = same ? [['A', 'Origen y destino', origin, '#142927']]
      : [['A', 'Origen', origin, '#142927'], ['B', 'Destino', destination, '#9c6900']];
    const map = shape('svg', { viewBox: '0 0 600 720', width: '100%', 'aria-hidden': 'true', focusable: 'false' });
    map.append(shape('rect', { width: 600, height: 720, rx: 20, fill: '#eaf0ee' }),
      shape('path', { d: atlas.outline, fill: '#fffdf3', stroke: '#a2b5a7', 'stroke-width': 3 }),
      shape('text', { x: 38, y: 48, fill: '#38554b', 'font-size': 27, 'letter-spacing': 3 }, 'COLOMBIA'));
    if (origin && destination && !same) map.append(shape('line', {
      x1: origin.x, y1: origin.y, x2: destination.x, y2: destination.y,
      stroke: '#9c6900', 'stroke-width': 7, 'stroke-dasharray': '10 7',
    }));
    for (const [letter, label, point, color] of labels) {
      if (!point) continue;
      map.append(shape('circle', { cx: point.x, cy: point.y, r: 16, fill: color, stroke: '#fff', 'stroke-width': 4 }),
        shape('text', { x: point.x, y: point.y, dy: '.35em', 'text-anchor': 'middle', 'font-size': 18, 'font-weight': 700, fill: '#fff' }, letter));
      const item = document.createElement('li');
      const name = point.name === 'Bogota' ? 'Bogotá' : point.name;
      item.textContent = letter + ' · ' + label + ': ' + name;
      legend.append(item);
    }
    target.append(map);
    return true;
  }
  globalThis.IncargoClientMap = Object.freeze({ city, render });
})();
