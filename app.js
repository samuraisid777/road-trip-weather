'use strict';
{
  // ================= helpers =================
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rad = Math.PI / 180;
  const pad = (n) => String(n).padStart(2, '0');
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  const API = {
    photon: 'https://photon.komoot.io/api/',
    meteoGeo: 'https://geocoding-api.open-meteo.com/v1/search',
    nominatim: 'https://nominatim.openstreetmap.org/search',
    valhalla: 'https://valhalla1.openstreetmap.de/route',
    osrm: 'https://router.project-osrm.org/route/v1/driving/',
    meteo: 'https://api.open-meteo.com/v1/forecast',
    archive: 'https://archive-api.open-meteo.com/v1/archive',
    reverse: 'https://api.bigdatacloud.net/data/reverse-geocode-client',
  };
  const FORECAST_DAYS = 16; // today + 15 days
  const HISTORY_YEARS = 10;
  const MODELS = [
    { id: 'ecmwf_ifs025', name: 'ECMWF', long: 'European model (ECMWF)' },
    { id: 'gfs_seamless', name: 'GFS', long: 'US model (NOAA GFS)' },
    { id: 'icon_seamless', name: 'ICON', long: 'German model (DWD ICON, about 7 days)' },
  ];

  // WMO weather codes -> [label, icon, severity 0..3]
  const WMO = {
    0: ['Clear', '☀️', 0], 1: ['Mostly clear', '🌤️', 0], 2: ['Partly cloudy', '⛅', 0], 3: ['Overcast', '☁️', 0],
    45: ['Fog', '🌫️', 2], 48: ['Freezing fog', '🌫️', 3],
    51: ['Light drizzle', '🌦️', 1], 53: ['Drizzle', '🌦️', 1], 55: ['Heavy drizzle', '🌧️', 1],
    56: ['Freezing drizzle', '🌧️', 3], 57: ['Freezing drizzle', '🌧️', 3],
    61: ['Light rain', '🌦️', 1], 63: ['Rain', '🌧️', 2], 65: ['Heavy rain', '🌧️', 3],
    66: ['Freezing rain', '🌧️', 3], 67: ['Freezing rain', '🌧️', 3],
    71: ['Light snow', '🌨️', 2], 73: ['Snow', '🌨️', 3], 75: ['Heavy snow', '❄️', 3], 77: ['Snow grains', '🌨️', 2],
    80: ['Light showers', '🌦️', 1], 81: ['Showers', '🌧️', 2], 82: ['Violent showers', '⛈️', 3],
    85: ['Snow showers', '🌨️', 3], 86: ['Heavy snow showers', '❄️', 3],
    95: ['Thunderstorm', '⛈️', 3], 96: ['Thunderstorm with hail', '⛈️', 3], 99: ['Severe thunderstorm', '⛈️', 3],
  };
  const SEV = ['Good', 'Fair', 'Caution', 'Poor'];
  const SEV_VAR = ['--s0', '--s1', '--s2', '--s3'];
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  const state = {
    stops: [], routes: [], ri: 0, plan: 0,
    viaSel: [], dwellSnap: [], googleSec: 0,
    baseDepart: 0, shift: 0, startOff: 0, startAbbr: '',
    winStart: 0, winEnd: 0, best: [], scenario: 'likely',
    map: null, layers: null, legend: null, metric: true, second: null,
  };
  const cur = () => state.routes[state.ri];

  async function getJSON(url, ms = 20000, signal, tries = 2) {
    try {
      return await getOnce(url, ms, signal);
    } catch (e) {
      // the free services limit requests per minute: wait and try again
      if (e.busy && tries > 0 && !signal?.aborted) {
        await new Promise((ok) => setTimeout(ok, (3 - tries) * 4000 + 2000));
        return getJSON(url, ms, signal, tries - 1);
      }
      throw e;
    }
  }
  async function getOnce(url, ms, signal) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    signal?.addEventListener('abort', () => ctl.abort());
    try {
      const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
      if (r.status === 429) throw Object.assign(new Error(`${new URL(url).host} is busy (too many requests in the last minute). Wait a minute and try again.`), { busy: true });
      if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}. Try again in a moment.`);
      return await r.json();
    } catch (e) {
      if (e.name === 'AbortError') throw new Error(signal?.aborted ? 'cancelled' : `${new URL(url).host} took too long to answer. Try again.`);
      if (e instanceof TypeError) throw new Error(`Couldn't reach ${new URL(url).host}. Check your connection.`);
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  const setStatus = (msg, err = false) => {
    const s = $('status');
    s.textContent = msg;
    s.classList.toggle('err', err);
  };

  // ================= units & formatting =================
  const dist = (m) => state.metric ? `${Math.round(m / 1000)} km` : `${Math.round(m / 1609.344)} mi`;
  const tval = (c) => state.metric ? c : c * 9 / 5 + 32;
  const temp = (c) => c == null ? '–' : `${Math.round(tval(c))}°${state.metric ? 'C' : 'F'}`;
  const tdiff = (c) => `${Math.round(state.metric ? c : c * 9 / 5)}°${state.metric ? 'C' : 'F'}`;
  const speed = (k) => k == null ? '–' : state.metric ? `${Math.round(k)} km/h` : `${Math.round(k / 1.609)} mph`;
  const vis = (m) => m == null ? '–' : m >= 10000 ? (state.metric ? '10+ km' : '6+ mi') : state.metric ? `${(m / 1000).toFixed(1)} km` : `${(m / 1609.344).toFixed(1)} mi`;
  const snowRate = (cm) => state.metric ? `${cm.toFixed(1)} cm/h` : `${(cm / 2.54).toFixed(2)} in/h`;
  const snowAmt = (cm) => state.metric ? `${Math.round(cm)} cm` : `${(cm / 2.54).toFixed(1)} in`;
  const rainAmt = (mm) => state.metric ? `${Math.round(mm)} mm` : `${(mm / 25.4).toFixed(2)} in`;
  const visWord = (m) => m == null ? '' : m >= 10000 ? 'Clear' : m >= 5000 ? 'Good' : m >= 2000 ? 'Hazy' : m >= 1000 ? 'Poor' : 'Very poor';
  const dur = (s) => {
    s = Math.max(0, Math.round(s / 60)) * 60;
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return h ? (m ? `${h} h ${pad(m)} min` : `${h} h`) : `${m} min`;
  };
  const shifted = (unix, off) => new Date((unix + off) * 1000);
  const fmtClock = (unix, off) => shifted(unix, off).toLocaleTimeString(undefined, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
  const fmtHour = (unix, off) => shifted(unix, off).toLocaleTimeString(undefined, { timeZone: 'UTC', hour: 'numeric' });
  const fmtDay = (unix, off) => shifted(unix, off).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  const fmtTime = (unix, off) => `${fmtDay(unix, off)}, ${fmtClock(unix, off)}`;
  const fmtShortDay = (unix, off) => { const d = shifted(unix, off); return `${d.toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short' })} ${d.getUTCDate()}`; };
  const fmtDate = (unix, off) => shifted(unix, off).toLocaleDateString(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });

  // ================= geometry & sun =================
  function hav([lo1, la1], [lo2, la2]) {
    const a = Math.sin((la2 - la1) * rad / 2) ** 2 + Math.cos(la1 * rad) * Math.cos(la2 * rad) * Math.sin((lo2 - lo1) * rad / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(a));
  }
  function bearing(a, b) {
    const [la1, lo1, la2, lo2] = [a[0] * rad, a[1] * rad, b[0] * rad, b[1] * rad];
    const y = Math.sin(lo2 - lo1) * Math.cos(la2);
    const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(lo2 - lo1);
    return (Math.atan2(y, x) / rad + 360) % 360;
  }
  const compass = (deg) => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(deg / 45) % 8];
  // Solar position (accurate to well under a degree), t = unix seconds.
  function sun(t, lat, lon) {
    const d = t / 86400 + 2440587.5 - 2451545;
    const g = (357.529 + 0.98560028 * d) * rad, q = 280.459 + 0.98564736 * d;
    const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad, e = (23.439 - 3.6e-7 * d) * rad;
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
    const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
    const H = (gmst * 15 + lon) * rad - ra, p = lat * rad;
    const alt = Math.asin(Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(H));
    const az = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(p) - Math.sin(p) * Math.cos(H));
    return { alt: alt / rad, az: (az / rad + 360) % 360 };
  }
  const HORIZON = -0.833;
  function lightOf(alt) {
    if (alt >= 6) return { key: 'day', label: 'Daylight' };
    if (alt >= HORIZON) return { key: 'low', label: 'Low sun' };
    if (alt >= -6) return { key: 'dusk', label: 'Twilight' };
    return { key: 'night', label: 'Dark' };
  }
  const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

  // ================= place search =================
  function photonItem(f) {
    const p = f.properties || {};
    const name = p.name || [p.street, p.housenumber].filter(Boolean).join(' ');
    if (!name) return null;
    const detail = [p.city !== name ? p.city : '', p.state, p.country].filter(Boolean).join(', ');
    return { name, detail, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] };
  }
  async function suggest(q, signal, bias) {
    const b = bias ? `&lat=${bias.lat.toFixed(3)}&lon=${bias.lon.toFixed(3)}` : '';
    const photonUrl = `${API.photon}?limit=7&lang=en&q=${encodeURIComponent(q)}${b}`;
    const [cities, places] = await Promise.allSettled([
      getJSON(`${API.meteoGeo}?count=4&language=en&name=${encodeURIComponent(q.split(',')[0].trim())}`, 8000, signal),
      getJSON(photonUrl, 8000, signal).catch((e) => signal?.aborted ? Promise.reject(e)
        : new Promise((ok) => setTimeout(ok, 400)).then(() => getJSON(photonUrl, 8000, signal))),
    ]);
    const out = [];
    const near = (a, c) => Math.abs(a.lat - c.lat) < 0.05 && Math.abs(a.lon - c.lon) < 0.05;
    const add = (it) => { if (it && !out.some((o) => near(o, it) && o.name === it.name)) out.push(it); };
    if (cities.status === 'fulfilled') {
      for (const g of cities.value.results || []) {
        if (!g.name.toLowerCase().startsWith(q.split(',')[0].trim().toLowerCase().slice(0, 3))) continue;
        add({ name: g.name, detail: [g.admin1, g.country].filter(Boolean).join(', '), lat: g.latitude, lon: g.longitude });
      }
    }
    // drop fuzzy matches that share nothing with what was typed (e.g. a translated name)
    const norm = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const words = norm(q).split(/[\s,]+/).filter((w) => w.length >= 3).map((w) => w.slice(0, 3));
    const fits = (it) => !words.length || words.some((w) => norm(`${it.name} ${it.detail}`).includes(w));
    if (places.status === 'fulfilled') for (const f of places.value.features || []) { const it = photonItem(f); if (it && fits(it)) add(it); }
    if (!out.length && cities.status === 'rejected' && places.status === 'rejected') throw cities.reason;
    return out.slice(0, 7);
  }

  async function geocode(input) {
    if (input._place) return input._place;
    const q = input.value.trim();
    if (!q) throw new Error('Fill in every place first.');
    const m = q.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (m) return { lat: +m[1], lon: +m[2], name: q };
    try {
      const list = await suggest(q);
      if (list.length) return { ...list[0], name: [list[0].name, list[0].detail.split(',')[0]].filter(Boolean).join(', ') };
    } catch { /* try Nominatim */ }
    const r = await getJSON(`${API.nominatim}?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`);
    if (!r.length) throw new Error(`Couldn't find "${q}". Pick a place from the suggestions.`);
    return { lat: +r[0].lat, lon: +r[0].lon, name: r[0].display_name.split(',').slice(0, 2).join(',') };
  }

  // ---------- dropdown (combobox) ----------
  function combo(input) {
    const menu = document.getElementById(input.getAttribute('aria-controls'));
    let items = [], active = -1, timer = 0, ctl = null;
    const close = () => { menu.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; };
    const open = () => { menu.hidden = false; input.setAttribute('aria-expanded', 'true'); };
    const paint = () => {
      menu.innerHTML = items.length
        ? items.map((it, i) => `<li role="option" id="${menu.id}-${i}" data-i="${i}" aria-selected="${i === active}">${esc(it.name)}<small>${esc(it.detail)}</small></li>`).join('')
        : '<li class="hint" role="presentation">No matches. Try a nearby town.</li>';
      input.setAttribute('aria-activedescendant', active >= 0 ? `${menu.id}-${active}` : '');
      menu.children[active]?.scrollIntoView({ block: 'nearest' });
    };
    const choose = (i) => {
      const it = items[i];
      if (!it) return;
      input.value = [it.name, it.detail.split(',')[0]].filter(Boolean).join(', ');
      input._place = { lat: it.lat, lon: it.lon, name: input.value };
      close();
    };
    input.addEventListener('input', () => {
      input._place = null;
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2 || /^-?\d+(\.\d+)?\s*,/.test(q)) { close(); return; }
      timer = setTimeout(async () => {
        ctl?.abort();
        ctl = new AbortController();
        const mine = ctl;
        menu.innerHTML = '<li class="hint" role="presentation">Searching…</li>';
        open();
        try {
          const bias = allInputs().map((i) => i._place).find(Boolean);
          items = await suggest(q, mine.signal, bias);
          if (mine !== ctl || document.activeElement !== input) return;
          active = -1;
          paint();
        } catch (e) {
          if (e.message !== 'cancelled') menu.innerHTML = `<li class="hint" role="presentation">${esc(e.message)}</li>`;
        }
      }, 250);
    });
    input.addEventListener('keydown', (e) => {
      if (menu.hidden || !items.length) return;
      if (e.key === 'ArrowDown') { active = (active + 1) % items.length; paint(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; paint(); e.preventDefault(); }
      else if (e.key === 'Enter') { choose(active < 0 ? 0 : active); e.preventDefault(); }
      else if (e.key === 'Escape') close();
    });
    menu.addEventListener('pointerdown', (e) => {
      const li = e.target.closest('li[data-i]');
      if (!li) return;
      e.preventDefault();
      choose(+li.dataset.i);
    });
    input.addEventListener('blur', () => setTimeout(close, 120));
  }

  // ---------- stops ----------
  const STAY = [[0, 'No stop, pass through'], [15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '1 h'], [90, '1 h 30 min'], [120, '2 h'], [180, '3 h'], [240, '4 h'], [360, '6 h'], [480, '8 h'], [600, '10 h (overnight)'], [720, '12 h (overnight)']];
  let viaSeq = 0;
  function addVia(place) {
    if ($('vias').children.length >= 3) return null;
    const n = ++viaSeq;
    const wrap = document.createElement('div');
    wrap.className = 'field via';
    wrap.innerHTML = `<div class="label-row"><label for="via${n}">Stop</label><button type="button" class="link" data-remove>Remove</button></div>
      <div class="via-row">
        <div class="combo"><input id="via${n}" type="text" placeholder="A town to stop at or pass through" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="via${n}-menu">
        <ul id="via${n}-menu" class="menu" role="listbox" hidden></ul></div>
        <label class="stay">Stay
          <select id="via${n}-stay">${STAY.map(([v, l]) => `<option value="${v}"${v === 30 ? ' selected' : ''}>${l}</option>`).join('')}</select>
        </label>
      </div>`;
    $('vias').append(wrap);
    const input = wrap.querySelector('input');
    input._stay = wrap.querySelector('select');
    combo(input);
    if (place) {
      setPlace(input, place);
      if (place.stay != null && STAY.some(([v]) => v === +place.stay)) input._stay.value = String(place.stay);
    }
    wrap.querySelector('[data-remove]').addEventListener('click', () => {
      wrap.remove();
      $('addStop').hidden = false;
      if (state.routes.length) setStatus('Stop removed. Press "Check the route" to update the trip.');
    });
    $('addStop').hidden = $('vias').children.length >= 3;
    return input;
  }
  const allInputs = () => [$('from'), ...$('vias').querySelectorAll('input'), $('to')];
  function setPlace(input, p) {
    input.value = p?.name ?? '';
    input._place = p && p.lat != null ? { name: p.name, lat: p.lat, lon: p.lon } : null;
  }

  // ================= routing =================
  function decode6(str) {
    const out = [];
    let i = 0, lat = 0, lon = 0;
    while (i < str.length) {
      for (const k of [0, 1]) {
        let b, shift = 0, res = 0;
        do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
        const v = res & 1 ? ~(res >> 1) : res >> 1;
        if (k === 0) lat += v; else lon += v;
      }
      out.push([lon / 1e6, lat / 1e6]);
    }
    return out;
  }
  const isRef = (n) => /^[A-Z]{1,4}[ -]?\d+[A-Z]?\b/.test(n || '');
  const pickName = (names) => (names || []).find(isRef) || (names || [])[0] || '';

  function finishRoute(r) {
    const { coords, segD, segT } = r;
    const cumD = [0], cumT = [0];
    for (let i = 0; i < coords.length - 1; i++) { cumD.push(cumD[i] + segD[i]); cumT.push(cumT[i] + segT[i]); }
    const top = Object.entries(r.roadLen).filter(([n]) => isRef(n)).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
    return {
      engine: r.engine, coords, cumD, cumT,
      roads: r.roads.map((x) => ({ at: cumD[x.idx], name: x.name })),
      stopsAt: r.stopIdx.map((i) => ({ d: cumD[i], t: cumT[i] })),
      totalD: cumD.at(-1), totalT: cumT.at(-1),
      label: top.length ? `via ${top.join(', ')}` : '',
    };
  }

  function parseValhalla(trip) {
    const coords = [], roads = [], stopIdx = [], roadLen = {};
    let segT = [];
    trip.legs.forEach((leg, li) => {
      const shape = decode6(leg.shape);
      const base = coords.length ? coords.length - 1 : 0;
      if (coords.length) shape.shift();
      coords.push(...shape);
      segT.length = coords.length - 1;
      for (const m of leg.maneuvers) {
        const a = base + m.begin_shape_index, b = base + m.end_shape_index;
        const name = pickName(m.street_names);
        roads.push({ idx: a, name });
        if (name) roadLen[name] = (roadLen[name] || 0) + m.length;
        if (b <= a) continue;
        let tot = 0;
        for (let i = a; i < b; i++) tot += hav(coords[i], coords[i + 1]);
        for (let i = a; i < b; i++) segT[i] = (segT[i] || 0) + (tot ? m.time * hav(coords[i], coords[i + 1]) / tot : m.time / (b - a));
      }
      if (li < trip.legs.length - 1) stopIdx.push(coords.length - 1);
    });
    segT = Array.from({ length: coords.length - 1 }, (_, i) => segT[i] || 0);
    const segD = coords.slice(1).map((c, i) => hav(coords[i], c));
    return finishRoute({ engine: 'Valhalla', coords, segD, segT, roads, stopIdx, roadLen });
  }

  function parseOsrm(rt) {
    const coords = rt.geometry.coordinates;
    let segD = rt.legs.flatMap((l) => l.annotation.distance);
    let segT = rt.legs.flatMap((l) => l.annotation.duration);
    if (segD.length !== coords.length - 1) {
      segD = coords.slice(1).map((c, i) => hav(coords[i], c));
      const k = rt.duration / segD.reduce((a, b) => a + b, 0);
      segT = segD.map((d) => d * k);
    }
    // map step distances onto coordinate indices
    const cum = [0];
    for (let i = 0; i < segD.length; i++) cum.push(cum[i] + segD[i]);
    const idxAt = (d) => { let i = 0; while (i < cum.length - 1 && cum[i + 1] <= d) i++; return i; };
    const roads = [], stopIdx = [], roadLen = {};
    let acc = 0;
    const scale = cum.at(-1) / (rt.distance || cum.at(-1) || 1);
    rt.legs.forEach((leg, li) => {
      for (const s of leg.steps) {
        const name = s.ref?.split(';')[0] || s.name || '';
        roads.push({ idx: idxAt(acc * scale), name });
        if (name) roadLen[name] = (roadLen[name] || 0) + s.distance;
        acc += s.distance;
      }
      if (li < rt.legs.length - 1) stopIdx.push(idxAt(acc * scale));
    });
    return finishRoute({ engine: 'OSRM', coords, segD, segT, roads, stopIdx, roadLen });
  }

  async function routes(places) {
    const body = {
      locations: places.map((p) => ({ lat: p.lat, lon: p.lon, type: 'break' })),
      costing: 'auto', units: 'kilometers', directions_options: { units: 'kilometers', language: 'en-US' },
      ...(places.length === 2 ? { alternates: 2 } : {}),
    };
    const osrmUrl = (full) => `${API.osrm}${places.map((p) => `${p.lon},${p.lat}`).join(';')}?` +
      (full ? `overview=full&geometries=geojson&annotations=distance,duration&steps=true${places.length === 2 ? '&alternatives=true' : ''}` : 'overview=false');
    const [v, o] = await Promise.allSettled([
      getJSON(`${API.valhalla}?json=${encodeURIComponent(JSON.stringify(body))}`, 45000),
      getJSON(osrmUrl(false), 30000),
    ]);
    if (v.status === 'fulfilled' && v.value.trip) {
      const list = [v.value.trip, ...(v.value.alternates || []).map((a) => a.trip)].map(parseValhalla);
      const second = o.status === 'fulfilled' && o.value.code === 'Ok' ? { engine: 'OSRM', totalT: o.value.routes[0].duration, totalD: o.value.routes[0].distance } : null;
      return { list, second };
    }
    // Valhalla unavailable: fall back to OSRM
    const r = await getJSON(osrmUrl(true), 30000);
    if (r.code !== 'Ok' || !r.routes?.length) throw new Error('No driving route found between these places.');
    return { list: r.routes.map(parseOsrm), second: null };
  }

  function pickInterval(totalKm, choice) {
    if (choice !== 'auto') return +choice;
    const nice = [5, 10, 20, 25, 50, 75, 100, 150, 200, 250];
    return nice.find((n) => totalKm / n <= 30) ?? 300;
  }

  function atDist(R, d) {
    let i = 0, lo = 0, hi = R.cumD.length - 2;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (R.cumD[mid] <= d) { i = mid; lo = mid + 1; } else hi = mid - 1; }
    const seg = R.cumD[i + 1] - R.cumD[i] || 1;
    const f = clamp((d - R.cumD[i]) / seg, 0, 1);
    const [lo1, la1] = R.coords[i], [lo2, la2] = R.coords[i + 1] ?? R.coords[i];
    return { lat: la1 + f * (la2 - la1), lon: lo1 + f * (lo2 - lo1), t: R.cumT[i] + f * (R.cumT[i + 1] - R.cumT[i]) };
  }
  function distAtT(R, t) {
    let i = 0, lo = 0, hi = R.cumT.length - 2;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (R.cumT[mid] <= t) { i = mid; lo = mid + 1; } else hi = mid - 1; }
    const seg = R.cumT[i + 1] - R.cumT[i] || 1;
    return R.cumD[i] + clamp((t - R.cumT[i]) / seg, 0, 1) * (R.cumD[i + 1] - R.cumD[i]);
  }

  function checkpoints(R, intervalKm, stops) {
    const step = intervalKm * 1000;
    const marks = R.stopsAt.map((s, i) => ({ d: s.d, stop: i }));
    const targets = [];
    for (let d = 0; d < R.totalD - step * 0.35; d += step) {
      if (!marks.some((m) => Math.abs(m.d - d) < step * 0.35)) targets.push({ d });
    }
    targets.push(...marks, { d: R.totalD });
    targets.sort((a, b) => a.d - b.d);
    return targets.map(({ d, stop }) => {
      const p = atDist(R, d);
      const a = atDist(R, Math.max(0, d - 2000)), b = atDist(R, Math.min(R.totalD, d + 2000));
      let road = '';
      for (const s of R.roads) { if (s.at <= d + 1) road = s.name || road; else break; }
      return {
        d, t: stop != null ? R.stopsAt[stop].t : p.t, lat: p.lat, lon: p.lon,
        heading: bearing([a.lat, a.lon], [b.lat, b.lon]), road, place: '',
        stop: stop != null ? { i: stop, name: stops[stop + 1].name } : null,
      };
    });
  }

  // ================= weather =================
  const HOURLY = 'temperature_2m,apparent_temperature,precipitation_probability,precipitation,snowfall,weather_code,wind_speed_10m,wind_gusts_10m,visibility';
  const MODEL_VARS = 'temperature_2m,precipitation,snowfall,weather_code,wind_gusts_10m';
  const coordsQ = (pts) => `latitude=${pts.map((p) => p.lat.toFixed(4)).join(',')}&longitude=${pts.map((p) => p.lon.toFixed(4)).join(',')}`;
  async function chunked(points, size, make, label) {
    const out = [];
    for (let i = 0; i < points.length; i += size) {
      const r = await getJSON(make(points.slice(i, i + size)), 45000);
      out.push(...(Array.isArray(r) ? r : [r]));
      if (label) setStatus(`${label}… ${Math.min(points.length, i + size)} of ${points.length} checkpoints`);
    }
    return out;
  }
  const weatherFor = (pts, quiet) => chunked(pts, 40, (c) => `${API.meteo}?${coordsQ(c)}&hourly=${HOURLY}&timezone=auto&timeformat=unixtime&forecast_days=${FORECAST_DAYS}`, quiet ? '' : 'Getting the forecast');
  const modelsFor = (pts) => chunked(pts, 20, (c) => `${API.meteo}?${coordsQ(c)}&hourly=${MODEL_VARS}&models=${MODELS.map((m) => m.id).join(',')}&timezone=auto&timeformat=unixtime&forecast_days=${FORECAST_DAYS}`);
  // Only the weeks around the trip in each past year: much lighter than whole years.
  async function historyFor(pts) {
    const now = new Date(), y = now.getFullYear();
    const iso = (d) => d.toISOString().slice(0, 10);
    const urls = [];
    for (let k = 1; k <= HISTORY_YEARS; k++) {
      const a = new Date(Date.UTC(y - k, now.getMonth(), now.getDate() - 5));
      const b = new Date(Date.UTC(y - k, now.getMonth(), now.getDate() + FORECAST_DAYS + 5));
      urls.push(`${API.archive}?${coordsQ(pts)}&start_date=${iso(a)}&end_date=${iso(b)}` +
        '&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum,wind_gusts_10m_max,weather_code&timezone=auto&timeformat=unixtime');
    }
    const parts = [];
    for (let i = 0; i < urls.length; i += 2) {
      const got = await Promise.all(urls.slice(i, i + 2).map((u) => getJSON(u, 45000)));
      parts.push(...got.map((r) => (Array.isArray(r) ? r : [r])));
    }
    // merge the years for each place
    return pts.map((_, p) => {
      const first = parts[0][p];
      const daily = {};
      for (const key of Object.keys(first.daily)) daily[key] = parts.flatMap((yr) => yr[p].daily[key]);
      return { ...first, daily };
    });
  }

  function hourIndex(T, t) {
    if (!T?.length) return null;
    const f = (t - T[0]) / 3600;
    if (f < -0.5 || f > T.length - 1) return null;
    const i = Math.max(0, Math.floor(f)), j = Math.min(i + 1, T.length - 1);
    return { i, j, r: Math.max(0, f - i), n: f - i < 0.5 ? i : j };
  }
  function sample(wx, t) {
    const h = wx?.hourly, x = hourIndex(h?.time, t);
    if (!x) return null;
    const { i, j, r, n } = x;
    const lerp = (k) => { const a = h[k]?.[i], b = h[k]?.[j]; return a == null ? b ?? null : b == null ? a : a + (b - a) * r; };
    const hi = (k) => { const a = h[k]?.[i], b = h[k]?.[j]; return a == null && b == null ? null : Math.max(a ?? -Infinity, b ?? -Infinity); };
    const s = {
      temp: lerp('temperature_2m'), feels: lerp('apparent_temperature'),
      pop: hi('precipitation_probability'), rain: h.precipitation?.[n] ?? null, snow: h.snowfall?.[n] ?? null,
      code: h.weather_code?.[n] ?? null, wind: lerp('wind_speed_10m'), gust: hi('wind_gusts_10m'),
      vis: h.visibility?.[n] ?? null, src: 'Best estimate',
    };
    return s.temp == null && s.code == null ? null : s;
  }
  function sampleModel(mx, t, model, main) {
    const h = mx?.hourly, x = hourIndex(h?.time, t);
    if (!x || !main) return null;
    const { i, j, r, n } = x;
    const k = (v) => `${v}_${model.id}`;
    const a = h[k('temperature_2m')]?.[i], b = h[k('temperature_2m')]?.[j];
    if (a == null && b == null) return null;
    const tt = a == null ? b : b == null ? a : a + (b - a) * r;
    const g1 = h[k('wind_gusts_10m')]?.[i], g2 = h[k('wind_gusts_10m')]?.[j];
    return {
      ...main, temp: tt, feels: main.feels != null && main.temp != null ? main.feels + (tt - main.temp) : null,
      rain: h[k('precipitation')]?.[n] ?? main.rain, snow: h[k('snowfall')]?.[n] ?? main.snow,
      code: h[k('weather_code')]?.[n] ?? main.code,
      gust: g1 == null && g2 == null ? main.gust : Math.max(g1 ?? -Infinity, g2 ?? -Infinity),
      src: model.name,
    };
  }

  function lightAt(p, eta, s) {
    const pos = sun(eta, p.lat, p.lon);
    const l = lightOf(pos.alt);
    const clearish = !s || s.code == null || s.code <= 2;
    const glare = pos.alt > 0 && pos.alt < 20 && angDiff(pos.az, p.heading) < 30 && clearish;
    return { ...l, alt: pos.alt, az: pos.az, glare };
  }

  function severity(s, light) {
    if (!s) return { level: -1, why: 'No forecast for this time' };
    const why = [];
    let lv = 0;
    const bump = (n, reason) => { if (n > lv) lv = n; if (n >= 1 && reason) why.push(reason); };
    const w = WMO[s.code];
    // a snow code with almost no snow falling is just flurries
    const flurries = [71, 73, 75, 77, 85, 86].includes(s.code) && s.snow != null && s.snow < 0.1;
    if (w) bump(flurries ? 1 : w[2], flurries ? 'flurries' : w[2] >= 2 ? w[0] : '');
    if (s.snow != null && s.snow >= 0.1) bump(s.snow >= 1 ? 3 : 2, `snow ${snowRate(s.snow)}`);
    if (s.gust != null) bump(s.gust >= 90 ? 3 : s.gust >= 65 ? 2 : s.gust >= 50 ? 1 : 0, `gusts ${speed(s.gust)}`);
    if (s.vis != null) bump(s.vis < 200 ? 3 : s.vis < 1000 ? 2 : s.vis < 3000 ? 1 : 0, `visibility ${vis(s.vis)}`);
    // freezing rain or drizzle: rain or drizzle falling at about 0 °C
    const liquid = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(s.code);
    if (s.temp != null && s.temp <= 1 && liquid && (s.rain ?? 0) > 0.05) bump(3, 'risk of ice');
    if (s.pop != null && s.pop >= 70 && lv < 1) bump(1, `${Math.round(s.pop)}% chance of rain`);
    if (light?.glare) bump(1, 'low sun ahead');
    return { level: lv, why: [...new Set(why)].join(', ') };
  }
  const wetness = (s) => (s?.rain ?? 0) + (s?.snow ?? 0) * 3;

  // Weather at checkpoint k for the chosen scenario: the most likely forecast,
  // or the worst / best of the three models and the best estimate.
  function pick(R, k, p, eta, scenario) {
    const main = sample(R.weather[k], eta);
    const cand = [main];
    if (scenario !== 'likely' && R.models && main) for (const m of MODELS) cand.push(sampleModel(R.models[k], eta, m, main));
    let best = null;
    for (const s of cand) {
      if (!s) continue;
      const light = lightAt(p, eta, s);
      const sev = severity(s, light);
      const c = { s, light, sev };
      if (!best) { best = c; continue; }
      const better = scenario === 'worst'
        ? sev.level > best.sev.level || (sev.level === best.sev.level && wetness(s) > wetness(best.s))
        : sev.level < best.sev.level || (sev.level === best.sev.level && wetness(s) < wetness(best.s));
      if (better) best = c;
    }
    if (!best) { const light = lightAt(p, eta, null); return { s: null, light, sev: severity(null, light) }; }
    return best;
  }

  // ================= timing =================
  const dwellOf = (i) => { const sel = state.viaSel[i]; return sel?.isConnected ? +sel.value : state.dwellSnap[i] ?? 0; };
  function parseDuration(txt) {
    const s = (txt || '').trim().toLowerCase();
    if (!s) return 0;
    let m = s.match(/^(\d+)\s*:\s*(\d{1,2})$/);
    if (m) return (+m[1] * 60 + +m[2]) * 60;
    m = s.match(/^(?:(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours))?\s*(?:(\d+)\s*(?:m|min|mins|minutes?))?$/);
    if (m && (m[1] || m[2])) return ((+m[1] || 0) * 60 + (+m[2] || 0)) * 60;
    m = s.match(/^(\d+(?:\.\d+)?)$/);
    if (m) return +m[1] * 3600;
    return NaN;
  }
  function tripSettings(R = cur()) {
    const traffic = 1 + (+$('traffic').value) / 100;
    const factor = state.googleSec ? state.googleSec / state.routes[0].totalT : traffic;
    const every = +$('breakEvery').value || 0, mins = +$('breakLen').value || 0;
    const stops = R.stopsAt.map((s, i) => ({ t: s.t, dwell: dwellOf(i) * 60 }));
    // a stop of 15 minutes or more counts as a rest, so the break clock restarts
    const stints = [];
    let a = 0;
    for (const s of stops) if (s.dwell >= 900) { stints.push([a, s.t]); a = s.t; }
    stints.push([a, R.totalT]);
    return { factor, every, mins, stops, stints };
  }
  function elapsed(ds, cfg) {
    let t = ds * cfg.factor;
    for (const s of cfg.stops) if (ds > s.t + 0.5) t += s.dwell;
    if (cfg.every) {
      const P = cfg.every * 3600;
      for (const [a, b] of cfg.stints) {
        const part = Math.min(Math.max(ds - a, 0), b - a);
        if (part <= 0) continue;
        const maxN = Math.max(0, Math.floor(((b - a) * cfg.factor - 1800) / P)); // no break in the last 30 min
        t += Math.min(maxN, Math.max(0, Math.floor((part * cfg.factor) / P - 1e-9))) * cfg.mins * 60;
      }
    }
    return t;
  }
  // Moments (in route drive-seconds) where you pause: breaks and stops.
  function pauses(cfg) {
    const out = cfg.stops.filter((s) => s.dwell > 0).map((s, i) => ({ ds: s.t, kind: 'stop', i, len: s.dwell }));
    if (cfg.every) {
      const P = cfg.every * 3600;
      for (const [a, b] of cfg.stints) {
        const maxN = Math.max(0, Math.floor(((b - a) * cfg.factor - 1800) / P));
        for (let k = 1; k <= maxN; k++) out.push({ ds: a + (k * P) / cfg.factor, kind: 'break', len: cfg.mins * 60 });
      }
    }
    return out.sort((x, y) => x.ds - y.ds);
  }

  function evaluate(depart, daylight = false, R = cur(), scenario = state.scenario) {
    const cfg = tripSettings(R);
    let score = 0, worst = -1, missing = 0, dark = 0;
    const rows = R.pts.map((p, k) => {
      const eta = depart + elapsed(p.t, cfg);
      const { s, light, sev } = pick(R, k, p, eta, scenario);
      if (sev.level < 0) missing++;
      else {
        score += [0, 1, 4, 10][sev.level];
        worst = Math.max(worst, sev.level);
      }
      if (light.key === 'night') dark++;
      return { k, p, eta, s, sev, light, off: R.weather[k]?.utc_offset_seconds ?? 0, abbr: R.weather[k]?.timezone_abbreviation ?? '' };
    });
    if (daylight) score += (dark / rows.length) * 6;
    return { rows, score, worst, missing, dark, depart, cfg };
  }

  // Sun events and darkness along the drive, sampled every 5 minutes of clock time.
  function progressAt(ev, t) {
    // position (distance) along the route at clock time t
    const pr = ev.progress || (ev.progress = progressLine(ev));
    let k = 0;
    while (k < pr.length - 2 && pr[k + 1].t < t) k++;
    const a = pr[k], b = pr[k + 1] ?? a;
    const f = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
    return a.d + f * (b.d - a.d);
  }
  function progressLine(ev) {
    const R = cur(), cfg = ev.cfg;
    const ds = new Set();
    const n = 300;
    for (let i = 0; i <= n; i++) ds.add((R.totalT * i) / n);
    for (const pz of pauses(cfg)) { ds.add(Math.max(0, pz.ds - 1)); ds.add(Math.min(R.totalT, pz.ds + 1)); }
    return [...ds].sort((a, b) => a - b).map((x) => ({ t: ev.depart + elapsed(x, cfg), d: distAtT(R, x) }));
  }
  function lightStory(ev) {
    const R = cur(), rows = ev.rows;
    const t0 = rows[0].eta, t1 = rows.at(-1).eta;
    const nearest = (d) => rows.reduce((a, r) => (Math.abs(r.p.d - d) < Math.abs(a.p.d - d) ? r : a), rows[0]);
    const events = [], spans = [];
    let prev = null, cur2 = null;
    const step = 300;
    for (let t = t0; ; t += step) {
      const tt = Math.min(t, t1);
      const d = progressAt(ev, tt);
      const pos = atDist(R, d);
      const alt = sun(tt, pos.lat, pos.lon).alt;
      const isDark = alt < HORIZON;
      if (isDark && !cur2) cur2 = { from: tt, d };
      if (cur2 && !isDark) { cur2.to = tt; spans.push(cur2); cur2 = null; }
      if (prev && (prev.alt < HORIZON) !== isDark) {
        const f = (HORIZON - prev.alt) / (alt - prev.alt);
        const te = prev.t + f * (tt - prev.t);
        const de = progressAt(ev, te);
        events.push({ type: isDark ? 'Sunset' : 'Sunrise', t: te, d: de, row: nearest(de) });
      }
      prev = { t: tt, alt };
      if (tt >= t1) break;
    }
    if (cur2) { cur2.to = t1; spans.push(cur2); }
    const real = spans.filter((sp) => sp.to - sp.from >= 600).map((sp) => ({ ...sp, row: nearest(sp.d) }));
    const darkSec = real.reduce((a, sp) => a + (sp.to - sp.from), 0);
    return { events, darkSec, total: t1 - t0, spans: real, t0, t1 };
  }

  // ================= history =================
  const doy = (m, d) => Math.round((Date.UTC(2001, m, d) - Date.UTC(2001, 0, 1)) / 86400000);
  function prepHistory(h) {
    const d = h.daily, off = h.utc_offset_seconds || 0;
    d._doy = d.time.map((t) => { const x = shifted(t, off); return doy(x.getUTCMonth(), x.getUTCDate()); });
    d._year = d.time.map((t) => shifted(t, off).getUTCFullYear());
    return h;
  }
  function daySeverity(d, i) {
    // judged by amounts, because the daily weather code is the worst hour of the day
    const code = d.weather_code[i], sn = d.snowfall_sum[i] ?? 0, pr = d.precipitation_sum[i] ?? 0, g = d.wind_gusts_10m_max[i] ?? 0;
    let lv = [56, 57, 66, 67].includes(code) ? 3 : code >= 95 ? 2 : [45, 48].includes(code) ? 1 : 0;
    if (sn >= 5) lv = Math.max(lv, 3); else if (sn >= 1) lv = Math.max(lv, 2); else if (sn >= 0.3) lv = Math.max(lv, 1);
    if (pr >= 30) lv = Math.max(lv, 3); else if (pr >= 15) lv = Math.max(lv, 2); else if (pr >= 5) lv = Math.max(lv, 1);
    if (g >= 90) lv = Math.max(lv, 3); else if (g >= 70) lv = Math.max(lv, 2); else if (g >= 55) lv = Math.max(lv, 1);
    return lv;
  }
  // Same dates (±3 days) in each of the last 10 years at one place.
  function climate(h, t, off) {
    if (!h?.daily) return null;
    const d = h.daily, x = shifted(t, off), target = doy(x.getUTCMonth(), x.getUTCDate());
    const idx = [];
    for (let i = 0; i < d._doy.length; i++) {
      const diff = Math.abs(d._doy[i] - target);
      if (Math.min(diff, 365 - diff) <= 3 && d.temperature_2m_max[i] != null) idx.push(i);
    }
    if (!idx.length) return null;
    const avg = (k) => idx.reduce((a, i) => a + d[k][i], 0) / idx.length;
    const ext = (k, dir) => idx.reduce((a, i) => (a == null || (dir > 0 ? d[k][i] > d[k][a] : d[k][i] < d[k][a]) ? i : a), null);
    const pct = (f) => Math.round((idx.filter(f).length / idx.length) * 100);
    const sev = idx.map((i) => daySeverity(d, i));
    return {
      n: idx.length, idx, hi: avg('temperature_2m_max'), lo: avg('temperature_2m_min'),
      wet: pct((i) => (d.precipitation_sum[i] ?? 0) >= 1), snowy: pct((i) => (d.snowfall_sum[i] ?? 0) >= 1),
      rough: Math.round((sev.filter((v) => v >= 2).length / idx.length) * 100),
      cold: ext('temperature_2m_min', -1), warm: ext('temperature_2m_max', 1),
      wettest: ext('precipitation_sum', 1), snowiest: ext('snowfall_sum', 1), windiest: ext('wind_gusts_10m_max', 1),
      d, sev,
    };
  }

  // ================= rendering =================
  function render() {
    const R = cur();
    const depart = state.baseDepart + state.shift * 3600;
    const ev = evaluate(depart, $('daylight').checked);
    const last = ev.rows.at(-1);
    const sh = state.shift;
    $('departLabel').textContent = `${fmtTime(depart, state.startOff)} ${state.startAbbr}`;
    const rel = Math.abs(sh) < 0.01 ? 'your chosen time' : `${dur(Math.abs(sh) * 3600)} ${sh > 0 ? 'later than' : 'earlier than'} your time`;
    $('arriveLabel').textContent = `Arrive ${fmtTime(last.eta, last.off)} ${last.abbr} · ${rel}`;
    $('scenarioNote').textContent = state.scenario === 'likely' ? ''
      : !R.models ? 'Still loading the other weather models…'
        : state.scenario === 'worst' ? 'Worst case: at each checkpoint, the most severe of the European, US and German models and the best estimate.'
          : 'Best case: at each checkpoint, the mildest of the European, US and German models and the best estimate.';
    const story = lightStory(ev);
    renderSummary(ev, story);
    renderLight(ev, story);
    renderTable(ev);
    renderMap(ev);
    renderRoutes();
    renderModels(ev);
    renderHistory(ev);
    lastEv = ev;
    drawChart(ev);
    drawTimeline(ev, story);
    markStrip();
    for (const b of $('bestList').children) b.classList.toggle('on', Math.abs(+b.dataset.h - sh) < 0.01);
  }

  const placeName = (p) => p.stop ? p.stop.name.split(',')[0] : p.place || p.road || dist(p.d);

  function renderSummary(ev, story) {
    const R = cur(), cfg = ev.cfg;
    const total = elapsed(R.totalT, cfg);
    const driving = R.totalT * cfg.factor;
    const stopT = cfg.stops.reduce((a, s) => a + s.dwell, 0);
    const known = ev.rows.filter((r) => r.s);
    const temps = known.map((r) => r.s.temp).filter((t) => t != null);
    const wet = known.filter((r) => (r.s.pop ?? 0) >= 50 || (r.s.rain ?? 0) >= 0.5 || (r.s.snow ?? 0) > 0).length;
    const worstRow = known.reduce((a, r) => (!a || r.sev.level > a.sev.level ? r : a), null);
    const names = state.stops.map((s) => s.name.split(',')[0]);
    const parts = [`${dur(driving)} driving`];
    if (total - driving - stopT > 60) parts.push(`${dur(total - driving - stopT)} breaks`);
    if (stopT) parts.push(`${dur(stopT)} at stops`);
    const stats = [
      [dist(R.totalD), esc(names.join(' → '))],
      [dur(total), `door to door: ${parts.join(' + ')}`],
      [worstRow ? `<span class="pill s${worstRow.sev.level}">${SEV[worstRow.sev.level]}</span>` : '–',
        worstRow && worstRow.sev.level >= 1 ? `worst${state.scenario !== 'likely' ? ` (${state.scenario} case)` : ''}: ${esc(worstRow.sev.why)} near ${esc(placeName(worstRow.p))}` : `worst conditions on the way${state.scenario !== 'likely' ? ` (${state.scenario} case)` : ''}`],
      [temps.length ? `${temp(Math.min(...temps))} – ${temp(Math.max(...temps))}` : '–', 'temperature range'],
      [`${wet} of ${ev.rows.length}`, 'checkpoints with rain or snow likely'],
      [story.darkSec > 0 ? dur(story.darkSec) : 'None', 'driving with the sun down'],
    ];
    if (ev.missing) stats.push([`${ev.missing}`, 'checkpoints are past the end of the forecast']);
    $('summary').innerHTML = stats.map(([b, s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`).join('');
  }

  function renderLight(ev, story) {
    const rows = ev.rows;
    const first = rows[0], last = rows.at(-1);
    const startSun = sunTimes(first), endSun = sunTimes(last);
    const glare = rows.filter((r) => r.light.glare);
    const known = rows.filter((r) => r.s?.vis != null);
    const minVis = known.reduce((a, r) => (!a || r.s.vis < a.s.vis ? r : a), null);
    const goodVis = known.filter((r) => r.s.vis >= 5000).length;
    const lowVis = known.filter((r) => r.s.vis < 2000);
    const evs = story.events.map((e) => `<li>${e.type} at <b>${esc(fmtClock(e.t, e.row.off))}</b> near ${esc(placeName(e.row.p))} (${dist(e.d)} in)</li>`);
    const spanText = (sp) => {
      const a = sp.from <= story.t0 + 60 ? 'from the start' : `from ${esc(fmtClock(sp.from, sp.row.off))} near ${esc(placeName(sp.row.p))} (${dist(sp.d)} in)`;
      const b = sp.to >= story.t1 - 60 ? 'to arrival' : `until ${esc(fmtClock(sp.to, last.off))}`;
      return `${a} ${b}`;
    };
    const blocks = [];
    blocks.push(`<div><b>${story.darkSec > 0 ? `${dur(story.darkSec)} with the sun down` : 'All in daylight'}</b><span>${
      story.darkSec <= 0 ? 'The whole drive is between sunrise and sunset.'
        : `${Math.round((story.darkSec / story.total) * 100)}% of the trip, ${story.spans.map(spanText).join('; and ')}. Headlights on, and watch for wildlife.`}</span>
      ${evs.length ? `<ul>${evs.join('')}</ul>` : ''}</div>`);
    blocks.push(`<div><b>Sunrise ${startSun.rise} · sunset ${startSun.set}</b><span>at the start, ${esc(state.stops[0].name.split(',')[0])}</span>
      <b class="mt">Sunrise ${endSun.rise} · sunset ${endSun.set}</b><span>at the destination, ${esc(state.stops.at(-1).name.split(',')[0])}</span></div>`);
    blocks.push(`<div><b>${glare.length ? `Low sun ahead at ${glare.length} checkpoint${glare.length > 1 ? 's' : ''}` : 'No low sun in your eyes'}</b><span>${
      glare.length
        ? `Sun low and straight ahead while heading ${compass(glare[0].p.heading)} near ${esc(placeName(glare[0].p))} around ${esc(fmtClock(glare[0].eta, glare[0].off))}. Have sunglasses and a clean windscreen.`
        : 'The sun is never low and straight ahead of you on this drive (in clear weather).'}</span></div>`);
    const allClear = minVis && minVis.s.vis >= 10000;
    blocks.push(`<div><b>${!minVis ? 'Visibility unknown' : allClear ? 'Clear visibility all the way' : `Lowest visibility ${vis(minVis.s.vis)}`}</b><span>${
      allClear ? `${vis(10000)} at every checkpoint. No fog or haze expected.` : minVis ? `${visWord(minVis.s.vis)} near ${esc(placeName(minVis.p))} around ${esc(fmtClock(minVis.eta, minVis.off))}. ` +
        `Visibility is good (5 km / 3 mi or more) at ${goodVis} of ${known.length} checkpoints${lowVis.length ? `; under 2 km / 1.2 mi at ${lowVis.length}` : ''}.` : ''}</span></div>`);
    $('light').innerHTML = blocks.join('');
  }

  function sunTimes(row) {
    const p = row.p, off = row.off;
    const day0 = Math.floor((row.eta + off) / 86400) * 86400 - off;
    let rise = null, set = null, prev = sun(day0, p.lat, p.lon).alt;
    for (let s = day0 + 120; s <= day0 + 86400; s += 120) {
      const a = sun(s, p.lat, p.lon).alt;
      if (prev < HORIZON && a >= HORIZON && rise == null) rise = s;
      if (prev >= HORIZON && a < HORIZON && set == null) set = s;
      prev = a;
    }
    return { rise: rise ? fmtClock(rise, off) : '–', set: set ? fmtClock(set, off) : '–' };
  }

  // spread of the models at one checkpoint and time
  function spread(R, k, p, eta) {
    const main = sample(R.weather[k], eta);
    if (!main || !R.models) return null;
    const list = [{ s: main, name: 'Best estimate' }, ...MODELS.map((m) => ({ s: sampleModel(R.models[k], eta, m, main), name: m.name }))].filter((c) => c.s);
    for (const c of list) c.sev = severity(c.s, lightAt(p, eta, c.s));
    const levels = list.map((c) => c.sev.level), temps = list.map((c) => c.s.temp).filter((t) => t != null);
    const wetSet = list.map((c) => (c.s.rain ?? 0) + (c.s.snow ?? 0) > 0.3);
    const lo = Math.min(...levels), hi = Math.max(...levels);
    const tspread = temps.length ? Math.max(...temps) - Math.min(...temps) : 0;
    const disagreeWet = wetSet.some(Boolean) && !wetSet.every(Boolean);
    const conf = hi - lo >= 2 || tspread >= 7 ? 'low' : hi - lo === 1 || tspread >= 4 || disagreeWet ? 'medium' : 'high';
    return { list, lo, hi, tmin: Math.min(...temps), tmax: Math.max(...temps), conf, n: list.length };
  }

  function nearestHist(R, d) {
    if (!R.hist) return null;
    return R.hist.reduce((a, h) => (!a || Math.abs(h.p.d - d) < Math.abs(a.p.d - d) ? h : a), null);
  }

  function renderTable(ev) {
    const R = cur();
    $('table').tBodies[0].innerHTML = ev.rows.map((r) => {
      const s = r.s, w = s ? WMO[s.code] : null, lv = r.sev.level, L = r.light;
      const sp = spread(R, r.k, r.p, r.eta);
      const h = nearestHist(R, r.p.d);
      const c = h ? climate(h.data, r.eta, r.off) : null;
      const stay = r.p.stop ? dwellOf(r.p.stop.i) * 60 : 0;
      const leave = r.p.stop && stay ? `<small>leave ${esc(fmtClock(r.eta + stay, r.off))} (${dur(stay)} stop)</small>` : '';
      return `<tr${r.p.stop ? ' class="stoprow"' : ''}>
        <td data-l="Where and when"><b>${dist(r.p.d)} · ${esc(fmtClock(r.eta, r.off))}</b><small>${esc(fmtDay(r.eta, r.off))} · ${esc(r.abbr)}</small>${leave}</td>
        <td data-l="Place">${r.p.stop ? `<b>Stop: ${esc(r.p.stop.name)}</b>` : esc(r.p.place || r.p.road || '–')}${!r.p.stop && r.p.place && r.p.road ? `<small>${esc(r.p.road)}</small>` : ''}</td>
        <td data-l="Weather">${w ? `<span class="wx" aria-hidden="true">${w[1]}</span>${esc(w[0])}` : '–'}${s && state.scenario !== 'likely' ? `<small>${esc(s.src)}</small>` : ''}</td>
        <td data-l="Temp">${temp(s?.temp)}${s?.feels != null ? `<small>feels ${temp(s.feels)}</small>` : ''}${sp && sp.n > 1 ? `<small>models ${temp(sp.tmin)} to ${temp(sp.tmax)}</small>` : ''}</td>
        <td data-l="Rain / snow">${s?.pop != null ? `${Math.round(s.pop)}%` : '–'}${s?.snow >= 0.05 ? `<small>snow ${snowRate(s.snow)}</small>` : s?.rain ? `<small>${s.rain.toFixed(1)} mm/h</small>` : ''}</td>
        <td data-l="Wind">${speed(s?.wind)}${s?.gust != null ? `<small>gusts ${speed(s.gust)}</small>` : ''}</td>
        <td data-l="Visibility">${vis(s?.vis)}${s?.vis != null ? `<small>${visWord(s.vis)}</small>` : ''}</td>
        <td data-l="Light"><span class="tag t-${L.key}">${L.label}</span>${L.glare ? ` <span class="tag t-glare">Sun ahead</span>` : ''}</td>
        <td data-l="Conditions"><span class="pill ${lv < 0 ? 'sn' : 's' + lv}">${lv < 0 ? 'No data' : SEV[lv]}</span>${r.sev.why && lv >= 1 ? `<small>${esc(r.sev.why)}</small>` : ''}${
          sp && sp.n > 1 ? `<small>models: ${sp.lo === sp.hi ? `all ${SEV[sp.lo]}` : `${SEV[sp.lo]} to ${SEV[sp.hi]}`} · ${sp.conf} confidence</small>` : ''}</td>
        <td data-l="Normal for the date">${c ? `${temp(c.hi)} / ${temp(c.lo)}<small>wet ${c.wet}% of days${c.snowy ? ` · snow ${c.snowy}%` : ''}</small>${s?.temp != null ? `<small>${normalNote(s.temp, c)}</small>` : ''}` : R.hist === undefined ? '<small>loading…</small>' : '–'}</td>
      </tr>`;
    }).join('');
  }
  function normalNote(t, c) {
    if (t > c.hi + 3) return `${tdiff(t - c.hi)} warmer than a normal high`;
    if (t < c.lo - 3) return `${tdiff(c.lo - t)} colder than a normal low`;
    return 'within the normal range';
  }

  function renderMap(ev) {
    if (!window.L) { $('map').textContent = 'Map unavailable (the map library did not load).'; return; }
    const R = cur();
    if (!state.map) {
      state.map = L.map('map', { scrollWheelZoom: false });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap contributors' }).addTo(state.map);
      const legend = L.control({ position: 'bottomleft' });
      legend.onAdd = () => {
        const d = L.DomUtil.create('div', 'map-legend');
        d.innerHTML = ['Good', 'Fair', 'Caution', 'Poor'].map((n, i) => `<span><i class="dot s${i}"></i>${n}</span>`).join('') +
          '<span><i class="dot" style="background:var(--accent)"></i>Start, stop, end</span><span><i class="dot ring"></i>After dark</span><span><i class="sw" style="background:#7d8a86;height:4px"></i>Other routes</span>';
        return d;
      };
      legend.addTo(state.map);
    }
    const fresh = !state.layers || state.layers._route !== R;
    if (state.layers) state.layers.remove();
    state.layers = L.layerGroup().addTo(state.map);
    state.layers._route = R;
    state.routes.forEach((o, i) => {
      if (i === state.ri) return;
      L.polyline(o.coords.map(([lo, la]) => [la, lo]), { color: '#7d8a86', weight: 4, opacity: 0.55, dashArray: '6 6' })
        .on('click', () => selectRoute(i)).bindTooltip(`Route ${i + 1}: ${dur(elapsed(o.totalT, tripSettings(o)))}`).addTo(state.layers);
    });
    const line = L.polyline(R.coords.map(([lo, la]) => [la, lo]), { color: css('--brand') || '#0b5d4b', weight: 5, opacity: 0.85 }).addTo(state.layers);
    ev.rows.forEach((r) => {
      if (r.p.stop) return;
      const lv = r.sev.level;
      const w = r.s ? WMO[r.s.code] : null;
      L.circleMarker([r.p.lat, r.p.lon], {
        radius: 7, color: r.light.key === 'night' ? '#243046' : '#fff', weight: 2,
        fillColor: lv < 0 ? '#9aa5a0' : css(SEV_VAR[lv]), fillOpacity: 1,
      }).bindPopup(
        `<b>${dist(r.p.d)}</b> · ${esc(placeName(r.p))}<br>${esc(fmtTime(r.eta, r.off))} ${esc(r.abbr)} · ${r.light.label}<br>` +
        (r.s ? `${w ? w[1] + ' ' + esc(w[0]) : ''}, ${temp(r.s.temp)}, rain ${r.s.pop ?? '–'}%, visibility ${vis(r.s.vis)}<br>${SEV[lv]}${r.sev.why ? ': ' + esc(r.sev.why) : ''}` : 'No forecast for this time'),
      ).addTo(state.layers);
    });
    state.stops.forEach((s, i) => {
      const label = i === 0 ? `Start: ${s.name}` : i === state.stops.length - 1 ? `End: ${s.name}` : `Stop: ${s.name} (${dur(dwellOf(i - 1) * 60) || 'pass through'})`;
      L.circleMarker([s.lat, s.lon], { radius: 10, color: '#fff', weight: 3, fillColor: css('--accent'), fillOpacity: 1 }).bindTooltip(esc(label)).addTo(state.layers);
    });
    if (fresh) state.map.fitBounds(line.getBounds(), { padding: [20, 20] });
    setTimeout(() => state.map.invalidateSize(), 0);
  }

  function renderRoutes() {
    const depart = state.baseDepart + state.shift * 3600;
    $('routes').innerHTML = state.routes.map((R, i) => {
      const cfg = tripSettings(R);
      const ev = R.weather ? evaluate(depart, false, R) : null;
      const w = ev && !ev.missing ? `<span class="pill s${Math.max(0, ev.worst)}">${SEV[Math.max(0, ev.worst)]}</span>` : ev ? '<span class="pill sn">Partly beyond forecast</span>' : '<span class="muted">checking weather…</span>';
      const diff = i ? R.totalT * cfg.factor - state.routes[0].totalT * cfg.factor : 0;
      return `<button type="button" data-r="${i}" class="${i === state.ri ? 'on' : ''}" aria-pressed="${i === state.ri}">
        <b>${i === 0 ? 'Fastest' : `Alternative ${i}`}${R.label ? ` · ${esc(R.label)}` : ''}</b>
        <span>${dist(R.totalD)} · ${dur(R.totalT * cfg.factor)} driving${i ? ` (${diff >= 0 ? '+' : '−'}${dur(Math.abs(diff))})` : ''} · weather ${w}</span></button>`;
    }).join('');
    const R0 = state.routes[0], g = googleLink();
    const notes = [];
    if (state.googleSec) notes.push(`Times are scaled to your Google Maps drive time of ${dur(state.googleSec)} (the routing service estimated ${dur(R0.totalT)}).`);
    else if (state.second) {
      const diff = state.second.totalT / R0.totalT - 1;
      const pctTxt = `${Math.abs(Math.round(diff * 100))}% ${diff > 0 ? 'longer' : 'shorter'}`;
      notes.push(Math.abs(diff) <= 0.1
        ? `Cross-checked: ${state.second.engine} estimates ${dur(state.second.totalT)}, close to ${R0.engine}'s ${dur(R0.totalT)}.`
        : Math.abs(diff) <= 0.25
          ? `Cross-check: ${state.second.engine} estimates ${dur(state.second.totalT)} (${pctTxt}). ${R0.engine} is usually the closer of the two to Google Maps, but it's worth comparing.`
          : `<b>Check this drive time.</b> The routing services disagree a lot: ${R0.engine} says ${dur(R0.totalT)} and ${state.second.engine} says ${dur(state.second.totalT)} (${pctTxt}). Compare with Google Maps and type its time under "Match Google Maps drive time".`);
    }
    notes.push(`Routes from ${R0.engine} without live traffic. <a href="${esc(g)}" target="_blank" rel="noopener">Open this trip in Google Maps ↗</a> to see live traffic.`);
    $('routeNote').innerHTML = notes.join(' ');
  }
  function googleLink() {
    const s = state.stops, c = (p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
    const q = new URLSearchParams({ api: '1', origin: c(s[0]), destination: c(s.at(-1)), travelmode: 'driving' });
    if (s.length > 2) q.set('waypoints', s.slice(1, -1).map(c).join('|'));
    return `https://www.google.com/maps/dir/?${q}`;
  }

  function renderModels(ev) {
    const R = cur();
    if (R.models === undefined) { $('models').innerHTML = '<p class="muted">Comparing the European, US and German weather models…</p>'; return; }
    if (!R.models) { $('models').innerHTML = '<p class="muted">The model comparison could not be loaded. The best estimate above still applies.</p>'; return; }
    const sps = ev.rows.map((r) => ({ r, sp: spread(R, r.k, r.p, r.eta) })).filter((x) => x.sp);
    if (!sps.length) { $('models').innerHTML = '<p class="muted">This departure is beyond what the models cover.</p>'; return; }
    const lows = sps.filter((x) => x.sp.conf === 'low').length, meds = sps.filter((x) => x.sp.conf === 'medium').length;
    const overall = lows >= Math.max(2, sps.length * 0.15) ? 'Low' : lows || meds >= sps.length * 0.4 ? 'Medium' : 'High';
    const outlook = (src) => {
      let worst = null;
      for (const x of sps) {
        const c = x.sp.list.find((l) => l.name === src);
        if (c && (!worst || c.sev.level > worst.c.sev.level)) worst = { c, r: x.r };
      }
      return worst;
    };
    const cards = [{ name: 'Best estimate', long: 'Best estimate (blend used above)' }, ...MODELS].map((m) => {
      const w = outlook(m.name);
      if (!w) return `<div class="mcard"><b>${esc(m.long)}</b><span class="muted">Does not reach this date.</span></div>`;
      return `<div class="mcard"><b>${esc(m.long)}</b><span><span class="pill s${w.c.sev.level}">${SEV[w.c.sev.level]}</span> ${w.c.sev.level ? `${esc(w.c.sev.why)} near ${esc(placeName(w.r.p))}` : 'all the way'}</span></div>`;
    }).join('');
    const worstAll = sps.reduce((a, x) => (!a || x.sp.hi > a.sp.hi ? x : a), null);
    const bestAll = Math.max(...sps.map((x) => x.sp.lo));
    $('models').innerHTML = `
      <div class="conf"><b>${overall} confidence</b><span>${
        overall === 'High' ? 'The models broadly agree for this departure.' : overall === 'Medium' ? 'The models differ in places. Check again a day or two before you go.' : 'The models disagree a lot. Plan for the worst case and check again closer to the day.'}
        ${lows || meds ? ` They disagree at ${lows + meds} of ${sps.length} checkpoints.` : ''}</span></div>
      <div class="cases">
        <div><b>Worst case</b><span><span class="pill s${worstAll.sp.hi}">${SEV[worstAll.sp.hi]}</span> near ${esc(placeName(worstAll.r.p))}${worstAll.sp.hi ? `: ${esc(worstAll.sp.list.find((l) => l.sev.level === worstAll.sp.hi).sev.why)} (${esc(worstAll.sp.list.find((l) => l.sev.level === worstAll.sp.hi).name)})` : ''}</span></div>
        <div><b>Best case</b><span><span class="pill s${bestAll}">${SEV[bestAll]}</span> ${bestAll ? 'even in the mildest model' : 'all the way in at least one model'}</span></div>
      </div>
      <div class="mgrid">${cards}</div>
      <p class="muted small">Use the Most likely / Worst case / Best case buttons at the top to plan with each one. The bars and best times update too.</p>`;
  }

  function renderHistory(ev) {
    const R = cur();
    if (R.hist === undefined) { $('history').innerHTML = `<p class="muted">Loading ${HISTORY_YEARS} years of history…</p>`; return; }
    if (!R.hist) { $('history').innerHTML = '<p class="muted">The history could not be loaded.</p>'; return; }
    const y = new Date().getFullYear();
    const rows = R.hist.map((h) => {
      const r = ev.rows.reduce((a, x) => (Math.abs(x.p.d - h.p.d) < Math.abs(a.p.d - h.p.d) ? x : a), ev.rows[0]);
      return { h, r, c: climate(h.data, r.eta, r.off) };
    }).filter((x) => x.c);
    if (!rows.length) { $('history').innerHTML = '<p class="muted">No history for these places.</p>'; return; }
    // worst and best day across the route, same calendar days
    const byDay = new Map();
    for (const { h, c } of rows) {
      c.idx.forEach((i, j) => {
        const key = `${c.d._year[i]}-${c.d._doy[i]}`;
        const e = byDay.get(key) || { t: c.d.time[i], off: h.data.utc_offset_seconds || 0, score: 0, worst: null, n: 0 };
        e.score += [0, 1, 4, 10][c.sev[j]]; e.n++;
        if (!e.worst || c.sev[j] > e.worst.lv) e.worst = { lv: c.sev[j], i, d: c.d, h };
        byDay.set(key, e);
      });
    }
    const days = [...byDay.values()].filter((e) => e.n === rows.length);
    const worstDay = days.reduce((a, e) => (!a || e.score > a.score ? e : a), null);
    const calm = days.filter((e) => e.score === 0).length;
    const rough = days.filter((e) => e.worst?.lv >= 2).length;
    const dayWords = (w) => {
      const d = w.d, i = w.i, bits = [];
      if ((d.snowfall_sum[i] ?? 0) >= 1) bits.push(`${snowAmt(d.snowfall_sum[i])} of snow`);
      if ((d.precipitation_sum[i] ?? 0) >= 1 && !((d.snowfall_sum[i] ?? 0) >= 1)) bits.push(`${rainAmt(d.precipitation_sum[i])} of rain`);
      if ((d.wind_gusts_10m_max[i] ?? 0) >= 50) bits.push(`gusts to ${speed(d.wind_gusts_10m_max[i])}`);
      bits.push(`low ${temp(d.temperature_2m_min[i])}`);
      return bits.join(', ');
    };
    const ext = (c, k, f) => c[k] == null ? '–' : `${f(c.d[{ cold: 'temperature_2m_min', warm: 'temperature_2m_max', wettest: 'precipitation_sum', snowiest: 'snowfall_sum', windiest: 'wind_gusts_10m_max' }[k]][c[k]])} (${c.d._year[c[k]]})`;
    $('history').innerHTML = `
      <p>Weather on the same dates (±3 days) in ${y - HISTORY_YEARS}–${y - 1}, at ${rows.length} places along the route, timed to when you pass them.</p>
      <div class="cases">
        <div><b>Best case</b><span>${calm ? `Fine weather the whole way on ${Math.round((calm / days.length) * 100)}% of past days.` : 'No past day was fine the whole way.'}</span></div>
        <div><b>Typical</b><span>Rough weather (Caution or worse) somewhere on the route on ${Math.round((rough / Math.max(1, days.length)) * 100)}% of past days.</span></div>
        <div><b>Worst case</b><span>${worstDay?.worst ? `${esc(fmtDate(worstDay.t, worstDay.off))}: ${dayWords(worstDay.worst)} near ${esc(placeName(worstDay.worst.h.p))}.` : '–'}</span></div>
      </div>
      <div class="scroll"><table class="stack hist">
        <thead><tr><th>Place</th><th>Normal high / low</th><th>Wet days</th><th>Snow days</th><th>Coldest</th><th>Wettest day</th><th>Most snow</th><th>Strongest gust</th><th>Forecast vs normal</th></tr></thead>
        <tbody>${rows.map(({ h, r, c }) => `<tr>
          <td data-l="Place"><b>${esc(placeName(h.p))}</b><small>${dist(h.p.d)} · ${esc(fmtDay(r.eta, r.off))}</small></td>
          <td data-l="Normal high / low">${temp(c.hi)} / ${temp(c.lo)}</td>
          <td data-l="Wet days">${c.wet}%</td>
          <td data-l="Snow days">${c.snowy}%</td>
          <td data-l="Coldest">${ext(c, 'cold', temp)}</td>
          <td data-l="Wettest day">${ext(c, 'wettest', rainAmt)}</td>
          <td data-l="Most snow">${c.d.snowfall_sum[c.snowiest] ? ext(c, 'snowiest', snowAmt) : 'none'}</td>
          <td data-l="Strongest gust">${ext(c, 'windiest', speed)}</td>
          <td data-l="Forecast vs normal">${r.s?.temp != null ? `${temp(r.s.temp)}: ${normalNote(r.s.temp, c)}` : '–'}</td>
        </tr>`).join('')}</tbody></table></div>`;
  }

  // ---------- charts ----------
  let lastEv = null, lastStory = null;
  function etaAtDist(rows, d) {
    let k = 0;
    while (k < rows.length - 2 && rows[k + 1].p.d < d) k++;
    const a = rows[k], b = rows[k + 1] ?? a;
    const f = b.p.d > a.p.d ? clamp((d - a.p.d) / (b.p.d - a.p.d), 0, 1) : 0;
    return { t: a.eta + f * (b.eta - a.eta), off: a.off };
  }
  function drawChart(ev = lastEv) {
    const svg = $('chart');
    if (!ev || $('results').hidden) return;
    const R = cur();
    const W = svg.clientWidth || 600, H = svg.clientHeight || 380;
    const m = { l: 52, r: 46, t: 14, b: 124 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const x = (d) => m.l + (d / R.totalD) * iw;
    // normal range from history, if loaded
    const norms = ev.rows.map((r) => { const h = nearestHist(R, r.p.d); return h ? climate(h.data, r.eta, r.off) : null; });
    const vals = [...ev.rows.map((r) => r.s?.temp), ...norms.flatMap((c) => c ? [c.hi, c.lo] : [])].filter((t) => t != null).map(tval);
    const lo = vals.length ? Math.floor(Math.min(...vals) - 2) : 0, hi = vals.length ? Math.ceil(Math.max(...vals) + 2) : 30;
    const y = (v) => m.t + ih - ((v - lo) / (hi - lo || 1)) * ih;
    const yp = (p) => m.t + ih - (p / 100) * ih;
    const bw = Math.max(2, (iw / ev.rows.length) * 0.6);
    let out = '';
    for (let k = 0; k <= 4; k++) {
      const v = lo + ((hi - lo) * k) / 4, yy = y(v);
      out += `<line x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}" stroke="currentColor" opacity=".08"/>`;
      out += `<text x="${m.l - 6}" y="${yy + 4}" text-anchor="end">${Math.round(v)}°</text>`;
      out += `<text x="${W - m.r + 6}" y="${yp(k * 25) + 4}">${k * 25}%</text>`;
    }
    out += `<text class="axt" transform="translate(12 ${m.t + ih / 2}) rotate(-90)" text-anchor="middle">Temperature °${state.metric ? 'C' : 'F'}</text>`;
    out += `<text class="axt" transform="translate(${W - 8} ${m.t + ih / 2}) rotate(90)" text-anchor="middle">Chance of rain or snow</text>`;
    // normal band
    const nb = ev.rows.map((r, k) => norms[k] ? [x(r.p.d), y(tval(norms[k].hi)), y(tval(norms[k].lo))] : null).filter(Boolean);
    if (nb.length > 1) out += `<polygon points="${nb.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')} ${nb.slice().reverse().map((p) => `${p[0].toFixed(1)},${p[2].toFixed(1)}`).join(' ')}" fill="#9aa5b1" opacity=".18"><title>Normal temperature range for the date</title></polygon>`;
    ev.rows.forEach((r) => {
      if (r.s?.pop == null) return;
      out += `<rect x="${x(r.p.d) - bw / 2}" y="${yp(r.s.pop)}" width="${bw}" height="${m.t + ih - yp(r.s.pop)}" fill="#3d8bfd" opacity=".45"><title>${dist(r.p.d)}: ${Math.round(r.s.pop)}% chance of rain or snow</title></rect>`;
    });
    const pts = ev.rows.filter((r) => r.s?.temp != null).map((r) => `${x(r.p.d).toFixed(1)},${y(tval(r.s.temp)).toFixed(1)}`);
    if (pts.length) out += `<polyline points="${pts.join(' ')}" fill="none" stroke="${css('--accent')}" stroke-width="3" stroke-linejoin="round"/>`;
    // stop markers
    ev.rows.filter((r) => r.p.stop).forEach((r) => {
      out += `<line x1="${x(r.p.d)}" x2="${x(r.p.d)}" y1="${m.t}" y2="${m.t + ih}" stroke="currentColor" stroke-dasharray="3 3" opacity=".5"/>`;
      out += `<text x="${x(r.p.d) + 4}" y="${m.t + 12}">${esc(placeName(r.p))}</text>`;
    });
    const visColor = (v) => v == null ? css('--none') : v >= 10000 ? '#cfe8ff' : v >= 5000 ? '#9cc7ef' : v >= 2000 ? '#8d99a6' : v >= 1000 ? '#5f6b78' : '#353d47';
    const bands = [
      ['Road', (r) => r.sev.level < 0 ? css('--none') : css(SEV_VAR[r.sev.level]), (r) => r.sev.level < 0 ? 'no data' : SEV[r.sev.level] + (r.sev.why ? `: ${r.sev.why}` : '')],
      ['Light', (r) => css(`--${r.light.key}`), (r) => r.light.label + (r.light.glare ? ', sun ahead' : '')],
      ['Visib.', (r) => visColor(r.s?.vis), (r) => `visibility ${vis(r.s?.vis)}`],
    ];
    bands.forEach(([name, color, tip], bi) => {
      const by = m.t + ih + 10 + bi * 18;
      out += `<text x="${m.l - 6}" y="${by + 10}" text-anchor="end">${name}</text>`;
      ev.rows.forEach((r, k) => {
        const prev = ev.rows[k - 1], next = ev.rows[k + 1];
        const x1 = prev ? (x(r.p.d) + x(prev.p.d)) / 2 : x(0);
        const x2 = next ? (x(r.p.d) + x(next.p.d)) / 2 : x(R.totalD);
        out += `<rect x="${x1}" y="${by}" width="${Math.max(1, x2 - x1)}" height="13" fill="${color(r)}"><title>${esc(dist(r.p.d) + ': ' + tip(r))}</title></rect>`;
        if (bi === 1 && r.light.glare) out += `<circle cx="${x(r.p.d)}" cy="${by + 6.5}" r="3.5" fill="#d6336c"><title>Low sun ahead</title></circle>`;
      });
    });
    // distance + time axis
    const ticks = W < 500 ? 3 : 5;
    const ay = m.t + ih + 10 + 3 * 18 + 16;
    for (let k = 0; k <= ticks; k++) {
      const d = (R.totalD * k) / ticks;
      const e = etaAtDist(ev.rows, d);
      const anchor = k === 0 ? 'start' : k === ticks ? 'end' : 'middle';
      out += `<text x="${x(d)}" y="${ay}" text-anchor="${anchor}" class="strong">${dist(d)}</text>`;
      out += `<text x="${x(d)}" y="${ay + 15}" text-anchor="${anchor}">${esc(fmtClock(e.t, e.off))}</text>`;
    }
    out += `<text class="axt" x="${m.l + iw / 2}" y="${H - 4}" text-anchor="middle">Distance (top) and the time you get there (below)</text>`;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = out;
  }

  function drawTimeline(ev = lastEv, story = lastStory) {
    const svg = $('timeline');
    if (!ev || $('results').hidden) return;
    lastStory = story;
    const R = cur();
    const W = svg.clientWidth || 600, H = svg.clientHeight || 320;
    const m = { l: 56, r: 14, t: 12, b: 54 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const t0 = ev.depart, t1 = ev.rows.at(-1).eta;
    const x = (t) => m.l + ((t - t0) / (t1 - t0 || 1)) * iw;
    const y = (d) => m.t + ih - (d / R.totalD) * ih;
    let out = '';
    // light background, every 5 minutes
    const step = Math.max(300, (t1 - t0) / 200);
    let segStart = t0, segKey = null;
    const flush = (end) => {
      if (segKey && segKey !== 'day') out += `<rect x="${x(segStart)}" y="${m.t}" width="${Math.max(0.5, x(end) - x(segStart))}" height="${ih}" fill="var(--${segKey === 'low' ? 'dusk' : segKey})" opacity="${segKey === 'night' ? 0.28 : 0.16}"/>`;
      if (segKey === 'day') out += `<rect x="${x(segStart)}" y="${m.t}" width="${Math.max(0.5, x(end) - x(segStart))}" height="${ih}" fill="var(--day)" opacity=".16"/>`;
    };
    for (let t = t0; t <= t1 + step; t += step) {
      const tt = Math.min(t, t1);
      const pos = atDist(R, progressAt(ev, tt));
      const key = lightOf(sun(tt, pos.lat, pos.lon).alt).key;
      const k2 = key === 'low' ? 'day' : key;
      if (k2 !== segKey) { flush(tt); segStart = tt; segKey = k2; }
      if (tt >= t1) break;
    }
    flush(t1);
    // grid & axes
    for (let k = 0; k <= 4; k++) {
      const d = (R.totalD * k) / 4;
      out += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(d)}" y2="${y(d)}" stroke="currentColor" opacity=".08"/>`;
      out += `<text x="${m.l - 6}" y="${y(d) + 4}" text-anchor="end">${dist(d)}</text>`;
    }
    const off = state.startOff, span = t1 - t0;
    const hStep = [1, 2, 3, 4, 6, 12, 24].find((h) => span / (h * 3600) <= (W < 500 ? 4 : 7)) || 24;
    let tick = Math.ceil((t0 + off) / (hStep * 3600)) * hStep * 3600 - off;
    let lastDay = fmtShortDay(t0, off);
    for (; tick <= t1; tick += hStep * 3600) {
      const day = fmtShortDay(tick, off);
      out += `<line x1="${x(tick)}" x2="${x(tick)}" y1="${m.t}" y2="${m.t + ih}" stroke="currentColor" opacity=".08"/>`;
      out += `<text x="${x(tick)}" y="${m.t + ih + 16}" text-anchor="middle">${esc(fmtHour(tick, off))}</text>`;
      if (day !== lastDay) { out += `<text x="${x(tick)}" y="${m.t + ih + 30}" text-anchor="middle" class="strong">${esc(day)}</text>`; lastDay = day; }
    }
    out += `<text class="axt" transform="translate(12 ${m.t + ih / 2}) rotate(-90)" text-anchor="middle">Distance travelled</text>`;
    out += `<text class="axt" x="${m.l + iw / 2}" y="${H - 4}" text-anchor="middle">Clock time at the start (${esc(state.startAbbr)})</text>`;
    // sunrise / sunset
    for (const e of story.events) {
      out += `<line x1="${x(e.t)}" x2="${x(e.t)}" y1="${m.t}" y2="${m.t + ih}" stroke="#e08a00" stroke-dasharray="4 3"/>`;
      const right = x(e.t) > W - 120;
      out += `<text x="${x(e.t) + (right ? -4 : 4)}" y="${m.t + ih - 6}" text-anchor="${right ? 'end' : 'start'}" fill="#b36b00">${e.type} ${esc(fmtClock(e.t, e.row.off))}</text>`;
    }
    // progress line
    const pr = ev.progress || (ev.progress = progressLine(ev));
    out += `<polyline points="${pr.map((p) => `${x(p.t).toFixed(1)},${y(p.d).toFixed(1)}`).join(' ')}" fill="none" stroke="${css('--accent')}" stroke-width="3" stroke-linejoin="round"/>`;
    // stops & breaks
    for (const pz of pauses(ev.cfg)) {
      const ta = ev.depart + elapsed(Math.max(0, pz.ds - 1), ev.cfg), d = distAtT(R, pz.ds);
      if (pz.kind === 'stop') {
        out += `<text x="${x(ta + pz.len / 2)}" y="${y(d) - 12}" text-anchor="middle" class="strong">${esc(state.stops[pz.i + 1].name.split(',')[0])} · ${dur(pz.len)}</text>`;
      } else {
        out += `<circle cx="${x(ta + pz.len / 2)}" cy="${y(d)}" r="3" fill="var(--ink)"><title>Break ${dur(pz.len)} at ${esc(fmtClock(ta, off))}</title></circle>`;
      }
    }
    // checkpoints
    for (const r of ev.rows) {
      const c = r.sev.level < 0 ? css('--none') : css(SEV_VAR[r.sev.level]);
      out += `<circle cx="${x(r.eta)}" cy="${y(r.p.d)}" r="5" fill="${c}" stroke="#fff" stroke-width="1.5"><title>${esc(`${dist(r.p.d)} at ${fmtClock(r.eta, r.off)}: ${r.sev.level < 0 ? 'no data' : SEV[r.sev.level]}${r.sev.why ? ` (${r.sev.why})` : ''}`)}</title></circle>`;
    }
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = out;
  }
  const chartObserver = new ResizeObserver(() => { drawChart(); drawTimeline(); });
  chartObserver.observe($('chart'));
  chartObserver.observe($('timeline'));

  // ================= departure window =================
  function computeWindow() {
    const R = cur(), cfg = tripSettings(R);
    const now = Math.ceil(Date.now() / 1000 / 1800) * 1800;
    const ends = R.weather.map((w) => w.hourly?.time?.at(-1)).filter(Boolean);
    const lastHour = ends.length ? Math.min(...ends) : now;
    state.winStart = now;
    state.winEnd = Math.max(now, lastHour - elapsed(R.totalT, cfg));
  }
  function setupSlider() {
    computeWindow();
    const s = $('shift');
    const min = Math.floor((state.winStart - state.baseDepart) / 1800) / 2;
    const max = Math.ceil((state.winEnd - state.baseDepart) / 1800) / 2;
    s.min = Math.min(min, 0);
    s.max = Math.max(max, 0);
    s.value = state.shift;
  }

  function buildStrip() {
    computeWindow();
    const daylight = $('daylight').checked;
    const evs = [];
    const first = Math.ceil(state.winStart / 3600) * 3600;
    for (let t = first; t <= state.winEnd; t += 3600) evs.push({ h: (t - state.baseDepart) / 3600, ev: evaluate(t, daylight) });
    const max = Math.max(1, ...evs.map((e) => e.ev.score));
    $('strip').innerHTML = evs.map(({ h, ev }) => {
      const c = ev.missing ? css('--none') : css(SEV_VAR[Math.max(0, ev.worst)]);
      const pct = ev.missing ? 8 : 10 + (ev.score / max) * 90;
      const label = `${fmtTime(ev.depart, state.startOff)}: ${ev.missing ? 'forecast does not cover the whole trip' : `worst ${SEV[Math.max(0, ev.worst)]}`}`;
      return `<button type="button" role="listitem" data-h="${h}" style="height:${pct}%;background:${c}" title="${esc(label)}" aria-label="${esc(label)}"></button>`;
    }).join('');
    state.axis = { first, last: evs.at(-1)?.ev.depart ?? first };
    paintAxis();
    pickBest(evs);
    markStrip();
  }

  // day labels at local midnights of the start, spaced to fit the width
  function paintAxis() {
    if (!state.axis) return;
    const { first } = state.axis;
    const span = Math.max(1, state.axis.last - first);
    let labels = '';
    const off = state.startOff;
    let midnight = Math.ceil((first + off) / 86400) * 86400 - off;
    const pxPerDay = ($('strip').clientWidth || 600) * 86400 / span;
    const every = Math.max(1, Math.ceil(62 / pxPerDay));
    let n = 0;
    if (midnight - first > 6 * 3600 && every === 1) labels += `<span style="left:0">${esc(fmtShortDay(first, off))}</span>`;
    for (; midnight < first + span; midnight += 86400) {
      const left = ((midnight - first) / span) * 100;
      if (left > 94) break;
      if (n++ % every) continue;
      labels += `<span style="left:${left}%">${esc(fmtShortDay(midnight, off))}</span>`;
    }
    $('stripAxis').innerHTML = labels;
  }
  const stripObserver = new ResizeObserver(() => paintAxis());
  stripObserver.observe($('strip'));

  function pickBest(evs) {
    const ok = evs.filter((e) => !e.ev.missing).sort((a, b) => a.ev.score - b.ev.score || a.ev.dark - b.ev.dark || Math.abs(a.h) - Math.abs(b.h));
    const picked = [];
    for (const e of ok) {
      if (picked.every((p) => Math.abs(p.h - e.h) >= 10)) picked.push(e);
      if (picked.length === 3) break;
    }
    picked.sort((a, b) => a.h - b.h);
    state.best = picked;
    $('bestList').innerHTML = picked.length ? picked.map(({ h, ev }) => {
      const last = ev.rows.at(-1);
      const story = lightStory(ev);
      const what = ev.worst <= 0 ? 'Good all the way' : `Worst: ${SEV[ev.worst]}`;
      return `<button type="button" data-h="${h}"><b>${esc(fmtTime(ev.depart, state.startOff))}</b>
        <span>${what} · arrive ${esc(fmtClock(last.eta, last.off))}${story.darkSec > 0 ? ` · ${dur(story.darkSec)} with the sun down` : ' · all in daylight'}</span></button>`;
    }).join('') : '<p class="muted">The forecast is too short to cover this trip from any start time. Try a shorter trip.</p>';
  }

  function markStrip() {
    let closest = null, gap = Infinity;
    for (const b of $('strip').children) {
      b.classList.remove('cur');
      const g = Math.abs(+b.dataset.h - state.shift);
      if (g < gap) { gap = g; closest = b; }
    }
    if (gap <= 1) closest?.classList.add('cur');
  }

  function setShift(h) {
    state.shift = h;
    $('shift').value = h;
    render();
  }
  function refreshAll() {
    if (!state.routes.length) return;
    setupSlider();
    buildStrip();
    render();
  }

  // ================= main flow =================
  function departUnix(val, off) {
    const [d, tm] = val.split('T');
    const [Y, M, D] = d.split('-').map(Number);
    const [hh, mm] = tm.split(':').map(Number);
    return Date.UTC(Y, M - 1, D, hh, mm) / 1000 - off;
  }

  async function plan(e) {
    e?.preventDefault();
    const go = $('go');
    if (!$('depart').value) { setStatus('Choose when you are leaving.', true); return; }
    const g = parseDuration($('gtime').value);
    if (Number.isNaN(g)) { setStatus('Type the Google Maps time like "8 h 15 min" or "8:15".', true); $('gbox').open = true; return; }
    go.disabled = true;
    const planId = ++state.plan;
    try {
      state.metric = $('units').value === 'metric';
      state.googleSec = g;
      setStatus('Finding the places…');
      const inputs = allInputs().filter((i, k, a) => i.value.trim() || k === 0 || k === a.length - 1);
      const stops = [];
      for (const i of inputs) {
        const p = await geocode(i);
        i._place = p;
        stops.push(p);
      }
      const viaInputs = inputs.slice(1, -1);
      setStatus(`Finding the best route from ${stops[0].name} to ${stops.at(-1).name}…`);
      const { list, second } = await routes(stops);
      const interval = pickInterval(list[0].totalD / 1000, $('interval').value);
      for (const R of list) R.pts = checkpoints(R, interval, stops);
      const R0 = list[0];
      setStatus(`Getting the forecast for ${R0.pts.length} checkpoints…`);
      R0.weather = await weatherFor(R0.pts);
      if (planId !== state.plan) return;
      Object.assign(state, {
        stops, routes: list, ri: 0, second,
        viaSel: viaInputs.map((i) => i._stay), dwellSnap: viaInputs.map((i) => +i._stay.value),
        startOff: R0.weather[0]?.utc_offset_seconds ?? 0, startAbbr: R0.weather[0]?.timezone_abbreviation ?? '',
        shift: 0,
      });
      state.baseDepart = departUnix($('depart').value, state.startOff);
      computeWindow();
      let note = '';
      if (state.baseDepart < state.winStart - 1800) {
        state.baseDepart = state.winStart;
        note = ' That time has passed, so this starts from now.';
      } else if (state.baseDepart > state.winEnd + 1800) {
        note = ' The forecast ends before you would arrive, so the last part shows no data. Pick an earlier time on the slider.';
      }
      if (state.layers) { state.layers.remove(); state.layers = null; }
      $('results').hidden = false;
      $('share').hidden = false;
      setupSlider();
      buildStrip();
      render();
      saveInputs();
      rememberTrip();
      setStatus(`Done: ${R0.pts.length} checkpoints along ${dist(R0.totalD)}${list.length > 1 ? `, plus ${list.length - 1} other route${list.length > 2 ? 's' : ''} to compare` : ''}.${note} Cross-checking models and history…`, note.includes('ends'));
      extras(planId, R0, note);
    } catch (err) {
      console.error(err);
      setStatus(err.message || 'Something went wrong. Check your connection and try again.', true);
    } finally {
      go.disabled = false;
    }
  }

  // Background work after the first result: models, history, names, other routes.
  async function extras(planId, R0, note) {
    const live = () => planId === state.plan;
    const jobs = [
      loadDetails(R0, live).then(() => live() && setStatus(`Done: ${R0.pts.length} checkpoints along ${dist(R0.totalD)}, cross-checked with 3 weather models and ${HISTORY_YEARS} years of history.${note}`)),
      (async () => {
        for (const R of state.routes.slice(1)) {
          try { R.weather = await weatherFor(R.pts, true); } catch { R.weather = null; }
          if (live()) renderRoutes();
        }
      })(),
    ];
    await Promise.allSettled(jobs);
  }
  async function loadDetails(R, live) {
    const tasks = [];
    if (R.models === undefined) tasks.push(modelsFor(R.pts).then((m) => { R.models = m; }, () => { R.models = null; }).then(() => {
      if (!live()) return;
      if (state.scenario !== 'likely' && cur() === R) buildStrip();
      if (cur() === R) render();
    }));
    if (R.hist === undefined) {
      // history at the start, the stops, the end and a few points between
      const want = new Set([0, R.pts.length - 1, ...R.pts.map((p, i) => (p.stop ? i : -1)).filter((i) => i >= 0)]);
      for (let k = 1; want.size < 7 && k < 6; k++) want.add(Math.round((R.pts.length - 1) * k / 6));
      const idx = [...want].sort((a, b) => a - b);
      tasks.push(historyFor(idx.map((i) => R.pts[i])).then((h) => { R.hist = h.map((x, j) => ({ p: R.pts[idx[j]], data: prepHistory(x) })); }, () => { R.hist = null; })
        .then(() => { if (live() && cur() === R) render(); }));
    }
    if (!R.named) { R.named = true; tasks.push(names(R).then(() => { if (live() && cur() === R) render(); })); }
    await Promise.allSettled(tasks);
  }

  async function selectRoute(i) {
    if (i === state.ri || !state.routes[i]) return;
    const R = state.routes[i];
    if (!R.weather) {
      setStatus('Getting the forecast for this route…');
      try { R.weather = await weatherFor(R.pts, true); } catch (e) { setStatus(e.message, true); return; }
    }
    state.ri = i;
    refreshAll();
    setStatus(`Showing ${i ? `alternative ${i}` : 'the fastest route'}${R.label ? ` ${R.label}` : ''}.`);
    loadDetails(R, () => state.routes[i] === R);
  }

  // Fill in town names in the background; the road name stays as a fallback.
  async function names(R) {
    const pts = R.pts;
    let next = 0;
    const worker = async () => {
      while (next < pts.length) {
        const p = pts[next++];
        if (p.stop) continue;
        try {
          const r = await getJSON(`${API.reverse}?latitude=${p.lat.toFixed(4)}&longitude=${p.lon.toFixed(4)}&localityLanguage=en`, 10000);
          p.place = [r.city || r.locality, r.principalSubdivisionCode?.split('-')[1] || r.principalSubdivision].filter(Boolean).join(', ');
        } catch { /* keep road name */ }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  // ================= inputs, saving, sharing =================
  const OPTS = ['traffic', 'breakEvery', 'breakLen', 'interval', 'units', 'gtime'];
  const localValue = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  function dateLimits() {
    const now = new Date();
    const min = new Date(now);
    min.setMinutes(Math.floor(min.getMinutes() / 15) * 15, 0, 0);
    const max = new Date(now.getFullYear(), now.getMonth(), now.getDate() + FORECAST_DAYS - 1, 23, 45);
    $('depart').min = localValue(min);
    $('depart').max = localValue(max);
    return { min, max };
  }
  const packPlace = (i) => {
    const base = i._place ? `${i._place.name}@${i._place.lat.toFixed(5)},${i._place.lon.toFixed(5)}` : i.value.trim();
    return i._stay && base ? `${base}~${i._stay.value}` : base;
  };
  function unpackPlace(s) {
    if (!s) return null;
    let stay = null;
    const st = s.match(/~(\d+)$/);
    if (st) { stay = +st[1]; s = s.slice(0, st.index); }
    const m = s.match(/^(.*)@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
    return m ? { name: m[1], lat: +m[2], lon: +m[3], stay } : { name: s, stay };
  }
  function saveInputs() {
    try {
      localStorage.setItem('routeWeather', JSON.stringify({
        ...Object.fromEntries(OPTS.map((f) => [f, $(f).value])),
        stops: allInputs().map(packPlace).filter(Boolean), depart: $('depart').value,
      }));
    } catch { /* storage off */ }
  }
  function rememberTrip() {
    try {
      const stops = allInputs().filter((i) => i.value.trim()).map(packPlace).map(unpackPlace);
      const list = JSON.parse(localStorage.getItem('routeWeatherRecent') || '[]');
      const key = stops.map((s) => s.name).join('|');
      const next = [{ key, stops }, ...list.filter((t) => t.key !== key)].slice(0, 5);
      localStorage.setItem('routeWeatherRecent', JSON.stringify(next));
      paintRecent();
    } catch { /* storage off */ }
  }
  function paintRecent() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('routeWeatherRecent') || '[]'); } catch { /* ignore */ }
    $('recent').innerHTML = list.length
      ? '<span class="muted">Recent:</span>' + list.map((t, i) => `<button type="button" class="chip" data-i="${i}">${esc(t.stops.map((s) => s.name.split(',')[0]).join(' → '))}</button>`).join('')
      : '';
    $('recent').onclick = (e) => {
      const b = e.target.closest('[data-i]');
      if (b) fillStops(list[+b.dataset.i].stops);
    };
  }
  function fillStops(stops) {
    $('vias').innerHTML = '';
    $('addStop').hidden = false;
    setPlace($('from'), stops[0]);
    setPlace($('to'), stops.at(-1));
    stops.slice(1, -1).forEach((s) => addVia(s));
  }
  function shareUrl() {
    const q = new URLSearchParams();
    const inputs = allInputs().filter((i) => i.value.trim());
    q.set('from', packPlace(inputs[0]));
    inputs.slice(1, -1).forEach((i) => q.append('via', packPlace(i)));
    q.set('to', packPlace(inputs.at(-1)));
    q.set('depart', $('depart').value);
    for (const f of OPTS) if ($(f).value) q.set(f, $(f).value);
    return `${location.origin}${location.pathname}?${q}`;
  }
  async function share() {
    const url = shareUrl();
    const title = `Road-trip weather: ${allInputs().map((i) => i.value.split(',')[0]).filter(Boolean).join(' → ')}`;
    try {
      if (navigator.share) { await navigator.share({ title, url }); return; }
      await navigator.clipboard.writeText(url);
      setStatus('Link copied. Anyone who opens it sees this trip.');
    } catch (e) {
      if (e.name !== 'AbortError') setStatus(`Copy this link: ${url}`);
    }
  }

  function syncTraffic() {
    const g = $('gtime').value.trim();
    $('traffic').disabled = !!g;
    if (g) $('gbox').open = true;
  }

  function load() {
    const { min, max } = dateLimits();
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('routeWeather') || '{}'); } catch { /* ignore */ }
    const q = new URLSearchParams(location.search);
    const fromUrl = q.has('from') && q.has('to');
    const src = fromUrl ? Object.fromEntries(OPTS.map((f) => [f, q.get(f)])) : saved;
    for (const f of OPTS) {
      if (src[f] == null) continue;
      if (f === 'gtime') $(f).value = src[f];
      else if ([...$(f).options].some((o) => o.value === src[f])) $(f).value = src[f];
    }
    if (!src.units) $('units').value = /^en-(US|LR|MM)$/.test(navigator.language) ? 'imperial' : 'metric';
    syncTraffic();
    const stops = fromUrl ? [q.get('from'), ...q.getAll('via'), q.get('to')] : saved.stops || [];
    if (stops.length >= 2) fillStops(stops.map(unpackPlace));
    const tmr = new Date(min.getFullYear(), min.getMonth(), min.getDate() + 1, 8, 0);
    const want = fromUrl ? q.get('depart') : saved.depart;
    const wd = want ? new Date(want) : null;
    $('depart').value = wd && wd >= min && wd <= max ? want : localValue(tmr);
    paintRecent();
    if (fromUrl) plan();
  }

  // ================= wiring =================
  combo($('from'));
  combo($('to'));
  $('form').addEventListener('submit', plan);
  $('addStop').addEventListener('click', () => addVia()?.focus());
  $('swap').addEventListener('click', () => {
    const vals = allInputs().map((i) => ({ name: i.value, lat: i._place?.lat, lon: i._place?.lon, stay: i._stay ? +i._stay.value : null })).reverse();
    fillStops(vals);
  });
  $('now').addEventListener('click', () => {
    const d = new Date();
    d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
    $('depart').value = localValue(d);
  });
  $('depart').addEventListener('change', () => {
    const { min, max } = dateLimits();
    const v = new Date($('depart').value);
    if (v < min) setStatus('That time has passed. Pick a time from now on.', true);
    else if (v > max) setStatus(`The forecast only reaches ${FORECAST_DAYS - 1} days ahead, to ${max.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}.`, true);
    else setStatus('');
  });
  $('locate').addEventListener('click', () => {
    if (!navigator.geolocation) { setStatus('Your browser cannot share your location.', true); return; }
    setStatus('Finding where you are…');
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const { latitude: lat, longitude: lon } = pos.coords;
      let name = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
      try {
        const r = await getJSON(`${API.reverse}?latitude=${lat}&longitude=${lon}&localityLanguage=en`, 8000);
        name = [r.city || r.locality, r.principalSubdivision].filter(Boolean).join(', ') || name;
      } catch { /* keep coordinates */ }
      setPlace($('from'), { name: `My location (${name})`, lat, lon });
      setStatus('');
    }, (err) => setStatus(err.code === 1 ? 'Location permission was declined. Type the start instead.' : 'Could not get your location. Type the start instead.', true),
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 });
  });
  $('share').addEventListener('click', share);
  $('shift').addEventListener('input', (e) => setShift(+e.target.value));
  $('reset').addEventListener('click', () => setShift(0));
  $('bestList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-h]');
    if (b) setShift(+b.dataset.h);
  });
  $('strip').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-h]');
    if (b) setShift(+b.dataset.h);
  });
  $('routes').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-r]');
    if (b) selectRoute(+b.dataset.r);
  });
  $('scenario').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-s]');
    if (!b) return;
    state.scenario = b.dataset.s;
    for (const x of $('scenario').children) x.setAttribute('aria-pressed', String(x === b));
    if (state.routes.length) { buildStrip(); render(); }
  });
  $('daylight').addEventListener('change', () => { if (state.routes.length) { buildStrip(); render(); } });
  for (const id of ['traffic', 'breakEvery', 'breakLen']) $(id).addEventListener('change', () => { saveInputs(); refreshAll(); });
  $('vias').addEventListener('change', (e) => { if (e.target.matches('select')) { saveInputs(); refreshAll(); } });
  $('gtime').addEventListener('change', () => {
    const g = parseDuration($('gtime').value);
    syncTraffic();
    if (Number.isNaN(g)) { setStatus('Type the Google Maps time like "8 h 15 min" or "8:15".', true); return; }
    state.googleSec = g;
    saveInputs();
    if (state.routes.length) { refreshAll(); setStatus(g ? `Times now match Google Maps: ${dur(g)} of driving.` : 'Back to the routing service\'s drive time.'); }
  });
  $('units').addEventListener('change', () => { saveInputs(); state.metric = $('units').value === 'metric'; if (state.routes.length) { buildStrip(); render(); } });
  $('shift').addEventListener('keydown', (e) => {
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      setShift(clamp(state.shift + (e.key === 'PageUp' ? 6 : -6), +$('shift').min, +$('shift').max));
    }
  });

  load();
}
