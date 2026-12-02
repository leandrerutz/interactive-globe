(() => {
  'use strict';

  const canvas = document.querySelector('.map-area canvas');
  const context = canvas.getContext('2d');
  const places = [...document.querySelectorAll('.place')];
  const status = document.querySelector('#selection');
  const reset = document.querySelector('.reset');
  if (!context) {
    document.querySelector('#controls').textContent = 'Canvas support is required to rotate this globe.';
    [...places, reset].forEach(button => { button.disabled = true; });
    return;
  }

  const degrees = Math.PI / 180;
  const tau = Math.PI * 2;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const overview = { lat: 17 * degrees, lon: 8 * degrees };
  let latitude = overview.lat, longitude = overview.lon;
  let targetLat = latitude, targetLon = longitude;
  let drag = null, frame = 0, lastTime = 0;
  let width = 0, height = 0, radius = 0, centerX = 0, centerY = 0;
  let quality = new Map();

  function decodeArcs(data) {
    const [sx, sy] = data.transform.scale;
    const [tx, ty] = data.transform.translate;
    return data.arcs.map(arc => {
      let x = 0, y = 0;
      return arc.map(([dx, dy]) => {
        x += dx; y += dy;
        return [x * sx + tx, y * sy + ty];
      });
    });
  }

  function joinRing(indices, arcs) {
    const result = [];
    for (const index of indices) {
      const arc = index < 0 ? [...arcs[~index]].reverse() : arcs[index];
      result.push(...(result.length ? arc.slice(1) : arc));
    }
    return result;
  }

  // Unwrap each ring before repeating it across the dateline. Polar rings
  // close at the pole for filling, but their artificial closing edge is not inked.
  function traceRing(ctx, ring, w, h, outline) {
    let previous = ring[0][0], left = Infinity, right = -Infinity, latitudeSum = 0;
    const points = ring.map(([longitude, latitude]) => {
      let lon = longitude;
      while (lon - previous > 180) lon -= 360;
      while (lon - previous < -180) lon += 360;
      previous = lon;
      const x = (lon + 180) * w / 360;
      left = Math.min(left, x); right = Math.max(right, x);
      latitudeSum += latitude;
      return [x, (90 - latitude) * h / 180];
    });
    const polar = Math.abs(points.at(-1)[0] - points[0][0]) > w / 2;
    const pole = latitudeSum < 0 ? h : 0;
    for (let wrap = Math.ceil(-right / w); wrap <= Math.floor((w - left) / w); wrap++) {
      const offset = wrap * w;
      ctx.moveTo(points[0][0] + offset, points[0][1]);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0] + offset, points[i][1]);
      if (polar) {
        if (outline) continue;
        ctx.lineTo(points.at(-1)[0] + offset, pole);
        ctx.lineTo(points[0][0] + offset, pole);
      }
      ctx.closePath();
    }
  }

  function makeMap(data) {
    const map = document.createElement('canvas');
    map.width = 2048; map.height = 1024;
    const ctx = map.getContext('2d', { willReadFrequently: true });
    const arcs = decodeArcs(data);
    const countries = data.countries.map(country => country.map(polygon => {
      const rings = polygon.map(indices => joinRing(indices, arcs));
      return rings.length > 1 && rings[0].every(([, lat]) => Math.abs(lat) > 89.99) ? rings.slice(1) : rings;
    }));
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, map.width, map.height);
    ctx.strokeStyle = '#191919'; ctx.lineWidth = .8;
    ctx.beginPath();
    for (let longitude = -150; longitude < 180; longitude += 30) {
      const x = (longitude + 180) / 360 * map.width;
      ctx.moveTo(x, 0); ctx.lineTo(x, map.height);
    }
    for (let latitude = -60; latitude <= 60; latitude += 30) {
      const y = (90 - latitude) / 180 * map.height;
      ctx.moveTo(0, y); ctx.lineTo(map.width, y);
    }
    ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#929292'; ctx.lineJoin = 'round'; ctx.lineWidth = .95;
    for (const outline of [false, true]) {
      for (const country of countries) {
        ctx.beginPath();
        for (const polygon of country) {
          for (const ring of polygon) traceRing(ctx, ring, map.width, map.height, outline);
        }
        if (outline) ctx.stroke(); else ctx.fill('evenodd');
      }
    }
    const pixels = ctx.getImageData(0, 0, map.width, map.height).data;
    const mask = new Uint8Array(map.width * map.height);
    for (let i = 0; i < mask.length; i++) mask[i] = pixels[i * 4];
    return { mask, width: map.width, height: map.height };
  }

  const geography = makeMap(JSON.parse(document.querySelector('#geography').textContent));
  // Cache the sphere normals and studio lighting. Rotation only changes which
  // point on the map the viewer sees through each pixel.
  function makeSurface(size) {
    const surface = document.createElement('canvas');
    surface.width = surface.height = size;
    const ctx = surface.getContext('2d');
    const image = ctx.createImageData(size, size);
    const values = new Float32Array(size * size * 6);
    const spans = [];
    for (let row = 0; row < size; row++) {
      const ny = 1 - (row + .5) * 2 / size;
      const edge = Math.sqrt(Math.max(0, 1 - ny * ny));
      const first = Math.max(0, Math.ceil((1 - edge) * size / 2 - .5));
      const last = Math.min(size - 1, Math.floor((1 + edge) * size / 2 - .5));
      spans.push([row * size + first, row * size + last]);
      for (let col = first; col <= last; col++) {
        const nx = (col + .5) * 2 / size - 1;
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
        const i = row * size + col, k = i * 6;
        values[k] = nx; values[k + 1] = ny; values[k + 2] = nz;
        const lit = Math.max(0, -.48 * nx + .61 * ny + .63 * nz);
        values[k + 3] = .27 + .80 * lit;
        const half = Math.max(0, -.305 * nx + .365 * ny + .879 * nz);
        values[k + 4] = 92 * half ** 52 + 46 * half ** 10;
        values[k + 5] = (1 - nz) ** 3.8 * (.50 + .50 * lit);
        image.data[i * 4 + 3] = Math.round(255 * clamp((1 - Math.hypot(nx, ny)) * size / 2, 0, 1));
      }
    }
    return { surface, ctx, image, values, spans };
  }

  function paintSphere(size) {
    if (!quality.has(size)) quality.set(size, makeSurface(size));
    const { surface, ctx, image, values, spans } = quality.get(size);
    const { mask, width: mw, height: mh } = geography;
    const sl = Math.sin(latitude), cl = Math.cos(latitude);
    const data = image.data;
    for (const [first, last] of spans) {
      for (let i = first; i <= last; i++) {
        const k = i * 6, nx = values[k], ny = values[k + 1], nz = values[k + 2];
        const lon = Math.atan2(nx, nz * cl - ny * sl) + longitude;
        const lat = Math.asin(clamp(ny * cl + nz * sl, -1, 1));
        const u = (lon / tau + .5) * mw - .5;
        const v = clamp((.5 - lat / Math.PI) * mh - .5, 0, mh - 1.001);
        const ux = Math.floor(u), vy = Math.floor(v), fu = u - ux, fv = v - vy;
        const x0 = ux & (mw - 1), x1 = (ux + 1) & (mw - 1), y0 = vy * mw;
        const upper = mask[y0 + x0] * (1 - fu) + mask[y0 + x1] * fu;
        const lower = mask[y0 + mw + x0] * (1 - fu) + mask[y0 + mw + x1] * fu;
        const land = (upper * (1 - fv) + lower * fv) / 255;
        const light = values[k + 3], shine = values[k + 4] * (1 - .82 * land), rim = values[k + 5];
        const p = i * 4;
        data[p] = (18 + 154 * land) * light + shine * .87 + rim * 65;
        data[p + 1] = (81 + 112 * land) * light + shine * .98 + rim * 122;
        data[p + 2] = (92 + 80 * land) * light + shine + rim * 126;
      }
    }
    ctx.putImageData(image, 0, 0);
    return surface;
  }

  function draw(moving = false) {
    if (!width || !height) return;
    context.clearRect(0, 0, width, height);
    const halo = context.createRadialGradient(centerX, centerY, radius * .97, centerX, centerY, radius * 1.16);
    halo.addColorStop(0, 'rgba(134,218,210,.18)');
    halo.addColorStop(.22, 'rgba(99,188,187,.055)');
    halo.addColorStop(1, 'rgba(67,148,156,0)');
    context.fillStyle = halo;
    context.fillRect(0, 0, width, height);
    const size = Math.max(64, Math.min(moving ? 320 : 760, Math.round(radius * 2 * (moving ? 1 : Math.min(devicePixelRatio || 1, 1.4)))));
    context.drawImage(paintSphere(size), centerX - radius, centerY - radius, 2 * radius, 2 * radius);
    const rim = context.createLinearGradient(centerX - radius, centerY - radius, centerX + radius, centerY + radius);
    rim.addColorStop(0, '#d0eee5'); rim.addColorStop(.52, '#76beb98a'); rim.addColorStop(1, '#26464d40');
    context.strokeStyle = rim; context.lineWidth = 1.25;
    context.beginPath(); context.arc(centerX, centerY, radius, 0, tau); context.stroke();
  }

  function render(time) {
    frame = 0;
    if (document.hidden) return;
    const step = lastTime ? Math.min((time - lastTime) / 1000, .06) : .016;
    lastTime = time;
    const easing = reduced.matches || drag ? 1 : 1 - Math.exp(-step * 8);
    latitude += (targetLat - latitude) * easing;
    longitude += (targetLon - longitude) * easing;
    const moving = Math.abs(targetLat - latitude) + Math.abs(targetLon - longitude) > .0008;
    if (!moving) { latitude = targetLat; longitude = targetLon; }
    draw(moving || !!drag);
    if (moving) schedule(); else lastTime = 0;
  }
  function schedule() { if (!frame && !document.hidden) frame = requestAnimationFrame(render); }

  function resize() {
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width === width && bounds.height === height) return;
    width = bounds.width; height = bounds.height;
    const dpr = Math.min(devicePixelRatio || 1, 1.6);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    centerX = width / 2; centerY = height / 2;
    radius = Math.min(width, height) * .453;
    quality = new Map();
    schedule();
  }
  function select(active) {
    for (const button of places) button.setAttribute('aria-pressed', String(button === active));
  }
  function focus(lat, lon) {
    targetLat = clamp(lat, -Math.PI / 2, Math.PI / 2);
    const difference = lon - longitude;
    targetLon = longitude + Math.atan2(Math.sin(difference), Math.cos(difference));
    schedule();
  }
  function resetView() {
    select(null); status.textContent = 'World view restored.';
    focus(overview.lat, overview.lon);
  }
  for (const button of places) button.addEventListener('click', () => {
    select(button); status.textContent = button.textContent.trim() + ' centered.';
    focus(Number(button.dataset.lat) * degrees, Number(button.dataset.lon) * degrees);
  });
  reset.addEventListener('click', resetView);
  canvas.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, lat: latitude, lon: longitude };
    canvas.setPointerCapture(event.pointerId);
    targetLat = latitude; targetLon = longitude;
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) < 2) return;
    select(null); status.textContent = '';
    targetLat = clamp(drag.lat + dy / radius, -Math.PI / 2, Math.PI / 2);
    targetLon = drag.lon - dx / radius;
    schedule();
  });
  function endDrag(event) {
    if (!drag || drag.id !== event.pointerId) return;
    drag = null;
    canvas.classList.remove('dragging');
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    schedule();
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, endDrag);
  const keys = new Map([['ArrowLeft', [0, -12]], ['ArrowRight', [0, 12]], ['ArrowUp', [10, 0]], ['ArrowDown', [-10, 0]]]);
  canvas.addEventListener('keydown', event => {
    if (event.key === 'Home') { event.preventDefault(); resetView(); return; }
    const delta = keys.get(event.key);
    if (!delta) return;
    event.preventDefault(); select(null); status.textContent = '';
    focus(targetLat + delta[0] * degrees, targetLon + delta[1] * degrees);
  });
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(frame); frame = lastTime = 0;
    if (!document.hidden) schedule();
  });
  reduced.addEventListener('change', schedule);
  new ResizeObserver(resize).observe(canvas);
  resize();
})();
