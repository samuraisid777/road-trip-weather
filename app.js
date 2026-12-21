'use strict';
{
  // ================= helpers =================
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rad = Math.PI / 180;
  const pad = (n) => String(n).padStart(2, '0');

  const API = {
    photon: 'https://photon.komoot.io/api/',
    meteoGeo: 'https://geocoding-api.open-meteo.com/v1/search',
    nominatim: 'https://nominatim.openstreetmap.org/search',
    osrm: 'https://router.project-osrm.org/route/v1/driving/',
    meteo: 'https://api.open-meteo.com/v1/forecast',
    reverse: 'https://api.bigdatacloud.net/data/reverse-geocode-client',
  };
  const FORECAST_DAYS = 16; // today + 15 days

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
    stops: [], points: [], line: [], totalD: 0, totalT: 0,
    weather: [], baseDepart: 0, shift: 0, startOff: 0, startAbbr: '',
    winStart: 0, winEnd: 0, best: [],
    map: null, layers: null, metric: true,
  };

  async function getJSON(url, ms = 20000, signal) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    signal?.addEventListener('abort', () => ctl.abort());
    try {
      const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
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
  const temp = (c) => c == null ? '–' : state.metric ? `${Math.round(c)}°C` : `${Math.round(c * 9 / 5 + 32)}°F`;
  const speed = (k) => k == null ? '–' : state.metric ? `${Math.round(k)} km/h` : `${Math.round(k / 1.609)} mph`;
  const vis = (m) => m == null ? '–' : m >= 10000 ? (state.metric ? '10+ km' : '6+ mi') : state.metric ? `${(m / 1000).toFixed(1)} km` : `${(m / 1609.344).toFixed(1)} mi`;
  const snow = (cm) => state.metric ? `${cm.toFixed(1)} cm/h` : `${(cm / 2.54).toFixed(1)} in/h`;
  const visWord = (m) => m == null ? '' : m >= 10000 ? 'Clear' : m >= 5000 ? 'Good' : m >= 2000 ? 'Hazy' : m >= 1000 ? 'Poor' : 'Very poor';
  const dur = (s) => {
    s = Math.max(0, Math.round(s / 60)) * 60;
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return h ? `${h} h ${pad(m)} min` : `${m} min`;
  };
  const shifted = (unix, off) => new Date((unix + off) * 1000);
  const fmtClock = (unix, off) => shifted(unix, off).toLocaleTimeString(undefined, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
  const fmtDay = (unix, off) => shifted(unix, off).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  const fmtTime = (unix, off) => `${fmtDay(unix, off)}, ${fmtClock(unix, off)}`;
  const fmtShortDay = (unix, off) => { const d = shifted(unix, off); return `${d.toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short' })} ${d.getUTCDate()}`; };

  // ================= sun =================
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
  function bearing(a, b) {
    const [la1, lo1, la2, lo2] = [a[0] * rad, a[1] * rad, b[0] * rad, b[1] * rad];
    const y = Math.sin(lo2 - lo1) * Math.cos(la2);
    const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(lo2 - lo1);
    return (Math.atan2(y, x) / rad + 360) % 360;
  }
  const compass = (deg) => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(deg / 45) % 8];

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
    const [cities, places] = await Promise.allSettled([
      getJSON(`${API.meteoGeo}?count=4&language=en&name=${encodeURIComponent(q.split(',')[0].trim())}`, 8000, signal),
      getJSON(`${API.photon}?limit=7&lang=en&q=${encodeURIComponent(q)}${b}`, 8000, signal)
        .catch((e) => signal?.aborted ? Promise.reject(e)
          : new Promise((ok) => setTimeout(ok, 400)).then(() => getJSON(`${API.photon}?limit=7&lang=en&q=${encodeURIComponent(q)}${b}`, 8000, signal))),
    ]);
    const out = [];
    const near = (a, c) => Math.abs(a.lat - c.lat) < 0.05 && Math.abs(a.lon - c.lon) < 0.05;
    const add = (it) => { if (it && !out.some((o) => near(o, it) && o.name === it.name)) out.push(it); };
    // cities ranked by population first, but only when the text matches the start of the name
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
          if (e.message !== 'cancelled') { menu.innerHTML = `<li class="hint" role="presentation">${esc(e.message)}</li>`; }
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
  let viaSeq = 0;
  function addVia(place) {
    if ($('vias').children.length >= 3) return null;
    const n = ++viaSeq;
    const wrap = document.createElement('div');
    wrap.className = 'field';
    wrap.innerHTML = `<div class="label-row"><label for="via${n}">Stop</label><button type="button" class="link" data-remove>Remove</button></div>
      <div class="combo"><input id="via${n}" type="text" placeholder="A town to pass through" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="via${n}-menu">
      <ul id="via${n}-menu" class="menu" role="listbox" hidden></ul></div>`;
    $('vias').append(wrap);
    const input = wrap.querySelector('input');
    combo(input);
    if (place) setPlace(input, place);
    wrap.querySelector('[data-remove]').addEventListener('click', () => { wrap.remove(); $('addStop').hidden = false; });
    $('addStop').hidden = $('vias').children.length >= 3;
    return input;
  }
  const allInputs = () => [$('from'), ...$('vias').querySelectorAll('input'), $('to')];
  function setPlace(input, p) {
    input.value = p?.name ?? '';
    input._place = p && p.lat != null ? { ...p } : null;
  }

  // ================= routing =================
  async function route(places) {
    const url = `${API.osrm}${places.map((p) => `${p.lon},${p.lat}`).join(';')}?overview=full&geometries=geojson&annotations=distance,duration&steps=true`;
    const r = await getJSON(url, 30000);
    if (r.code !== 'Ok' || !r.routes?.length) throw new Error('No driving route found between these places.');
    const rt = r.routes[0];
    const coords = rt.geometry.coordinates; // [lon, lat]
    let dists = rt.legs.flatMap((l) => l.annotation.distance);
    let durs = rt.legs.flatMap((l) => l.annotation.duration);
    if (dists.length !== coords.length - 1) {
      // fall back to straight-line segments, spreading the route time by distance
      dists = coords.slice(1).map((c, i) => hav(coords[i], c));
      const k = rt.duration / dists.reduce((a, b) => a + b, 0);
      durs = dists.map((d) => d * k);
    }
    const cumD = [0], cumT = [0];
    for (let i = 0; i < coords.length - 1; i++) {
      cumD.push(cumD[i] + dists[i]);
      cumT.push(cumT[i] + durs[i]);
    }
    const roads = [];
    let acc = 0;
    const legEnds = [];
    for (const leg of rt.legs) {
      for (const s of leg.steps) { roads.push({ at: acc, name: s.ref || s.name || '' }); acc += s.distance; }
      legEnds.push(acc);
    }
    const scale = cumD.at(-1) / (acc || 1);
    return { coords, cumD, cumT, roads, legEnds: legEnds.map((d) => d * scale), totalD: cumD.at(-1), totalT: cumT.at(-1) };
  }
  function hav([lo1, la1], [lo2, la2]) {
    const a = Math.sin((la2 - la1) * rad / 2) ** 2 + Math.cos(la1 * rad) * Math.cos(la2 * rad) * Math.sin((lo2 - lo1) * rad / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(a));
  }

  function pickInterval(totalKm, choice) {
    if (choice !== 'auto') return +choice;
    const nice = [5, 10, 20, 25, 50, 75, 100, 150, 200, 250];
    return nice.find((n) => totalKm / n <= 30) ?? 300;
  }

  function checkpoints(r, intervalKm) {
    const step = intervalKm * 1000;
    const targets = [];
    for (let d = 0; d < r.totalD - step * 0.35; d += step) targets.push(d);
    targets.push(r.totalD);
    const at = (d) => {
      let i = 0;
      let lo = 0, hi = r.cumD.length - 2;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (r.cumD[mid] <= d) { i = mid; lo = mid + 1; } else hi = mid - 1; }
      const seg = r.cumD[i + 1] - r.cumD[i] || 1;
      const f = Math.min(1, Math.max(0, (d - r.cumD[i]) / seg));
      const [lo1, la1] = r.coords[i], [lo2, la2] = r.coords[i + 1] ?? r.coords[i];
      return { lat: la1 + f * (la2 - la1), lon: lo1 + f * (lo2 - lo1), t: r.cumT[i] + f * (r.cumT[i + 1] - r.cumT[i]) };
    };
    return targets.map((d) => {
      const p = at(d);
      const a = at(Math.max(0, d - 2000)), b = at(Math.min(r.totalD, d + 2000));
      let road = '';
      for (const s of r.roads) { if (s.at <= d) road = s.name || road; else break; }
      return { d, t: p.t, lat: p.lat, lon: p.lon, heading: bearing([a.lat, a.lon], [b.lat, b.lon]), road, place: '' };
    });
  }

  // ================= weather =================
  const HOURLY = 'temperature_2m,apparent_temperature,precipitation_probability,precipitation,snowfall,weather_code,wind_speed_10m,wind_gusts_10m,visibility';
  async function weatherFor(points) {
    const out = [];
    for (let i = 0; i < points.length; i += 40) {
      const chunk = points.slice(i, i + 40);
      const url = `${API.meteo}?latitude=${chunk.map((p) => p.lat.toFixed(4)).join(',')}` +
        `&longitude=${chunk.map((p) => p.lon.toFixed(4)).join(',')}` +
        `&hourly=${HOURLY}&timezone=auto&timeformat=unixtime&forecast_days=${FORECAST_DAYS}`;
      const r = await getJSON(url, 30000);
      out.push(...(Array.isArray(r) ? r : [r]));
      setStatus(`Getting the forecast… ${Math.min(points.length, i + 40)} of ${points.length} checkpoints`);
    }
    return out;
  }

  function sample(wx, t) {
    const h = wx?.hourly, T = h?.time;
    if (!T?.length) return null;
    const f = (t - T[0]) / 3600;
    if (f < -0.5 || f > T.length - 1) return null;
    const i = Math.max(0, Math.floor(f)), j = Math.min(i + 1, T.length - 1), r = Math.max(0, f - i), n = r < 0.5 ? i : j;
    const lerp = (k) => { const a = h[k]?.[i], b = h[k]?.[j]; return a == null ? b ?? null : b == null ? a : a + (b - a) * r; };
    const hi = (k) => { const a = h[k]?.[i], b = h[k]?.[j]; return a == null && b == null ? null : Math.max(a ?? -Infinity, b ?? -Infinity); };
    const s = {
      temp: lerp('temperature_2m'), feels: lerp('apparent_temperature'),
      pop: hi('precipitation_probability'), rain: h.precipitation?.[n] ?? null, snow: h.snowfall?.[n] ?? null,
      code: h.weather_code?.[n] ?? null, wind: lerp('wind_speed_10m'), gust: hi('wind_gusts_10m'),
      vis: h.visibility?.[n] ?? null,
    };
    return s.temp == null && s.code == null ? null : s;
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
    if (w) bump(w[2], w[2] >= 2 ? w[0] : '');
    if (s.snow != null && s.snow > 0) bump(s.snow >= 1 ? 3 : 2, `snow ${snow(s.snow)}`);
    if (s.gust != null) bump(s.gust >= 90 ? 3 : s.gust >= 65 ? 2 : s.gust >= 50 ? 1 : 0, `gusts ${speed(s.gust)}`);
    if (s.vis != null) bump(s.vis < 200 ? 3 : s.vis < 1000 ? 2 : s.vis < 3000 ? 1 : 0, `visibility ${vis(s.vis)}`);
    if (s.temp != null && s.temp <= 1 && (s.rain ?? 0) > 0) bump(3, 'risk of ice');
    if (s.pop != null && s.pop >= 70 && lv < 1) bump(1, `${Math.round(s.pop)}% chance of rain`);
    if (light?.glare) bump(1, 'low sun ahead');
    return { level: lv, why: [...new Set(why)].join(', ') };
  }

  // ================= timing =================
  function tripSettings() {
    const traffic = 1 + (+$('traffic').value) / 100;
    const [every, mins] = $('breaks').value.split(':').map(Number);
    return { traffic, every: every || 0, mins: mins || 0 };
  }
  function elapsed(driveSec, cfg) {
    const drive = driveSec * cfg.traffic;
    if (!cfg.every) return drive;
    const period = cfg.every * 3600;
    // skip a break that would fall in the last 30 minutes of the drive
    const maxStops = Math.max(0, Math.floor((state.totalT * cfg.traffic - 1800) / period));
    const stops = Math.min(maxStops, Math.max(0, Math.floor(drive / period - 1e-9)));
    return drive + stops * cfg.mins * 60;
  }

  function evaluate(depart, daylight = false) {
    const cfg = tripSettings();
    let score = 0, worst = -1, missing = 0, dark = 0;
    const rows = state.points.map((p, k) => {
      const eta = depart + elapsed(p.t, cfg);
      const s = sample(state.weather[k], eta);
      const light = lightAt(p, eta, s);
      const sev = severity(s, light);
      if (sev.level < 0) missing++;
      else {
        score += [0, 1, 4, 10][sev.level];
        worst = Math.max(worst, sev.level);
      }
      if (light.key === 'night') dark++;
      return { p, eta, s, sev, light, off: state.weather[k]?.utc_offset_seconds ?? 0, abbr: state.weather[k]?.timezone_abbreviation ?? '' };
    });
    if (daylight) score += (dark / rows.length) * 6;
    return { rows, score, worst, missing, dark, depart };
  }

  // Sun events and darkness along the whole drive, sampled every 5 minutes.
  function lightStory(ev) {
    const rows = ev.rows;
    const t0 = rows[0].eta, t1 = rows.at(-1).eta;
    const posAt = (t) => {
      let k = 0;
      while (k < rows.length - 2 && rows[k + 1].eta < t) k++;
      const a = rows[k], b = rows[k + 1] ?? a;
      const f = b.eta > a.eta ? Math.min(1, Math.max(0, (t - a.eta) / (b.eta - a.eta))) : 0;
      return { lat: a.p.lat + f * (b.p.lat - a.p.lat), lon: a.p.lon + f * (b.p.lon - a.p.lon), d: a.p.d + f * (b.p.d - a.p.d), k: f < 0.5 ? k : k + 1 };
    };
    const events = [], spans = [];
    let darkSec = 0, prev = null, cur = null;
    const step = 300;
    for (let t = t0; t <= t1 + 1; t += step) {
      const tt = Math.min(t, t1);
      const pos = posAt(tt);
      const alt = sun(tt, pos.lat, pos.lon).alt;
      const isDark = alt < HORIZON;
      if (isDark && tt < t1) darkSec += Math.min(step, t1 - tt);
      if (isDark && !cur) cur = { from: tt, pos };
      if (cur && (!isDark || tt === t1)) { cur.to = tt; spans.push(cur); cur = null; }
      if (prev && (prev.alt < HORIZON) !== isDark) {
        const f = (HORIZON - prev.alt) / (alt - prev.alt);
        const te = prev.t + f * (tt - prev.t);
        events.push({ type: isDark ? 'Sunset' : 'Sunrise', t: te, pos: posAt(te) });
      }
      prev = { t: tt, alt };
      if (tt === t1) break;
    }
    if (cur) { cur.to = t1; spans.push(cur); }
    // ignore slivers of darkness shorter than 10 minutes
    const real = spans.filter((sp) => sp.to - sp.from >= 600);
    darkSec = real.reduce((a, sp) => a + (sp.to - sp.from), 0);
    return { events, darkSec, total: t1 - t0, spans: real, t0, t1 };
  }

  // ================= rendering =================
  function render() {
    const depart = state.baseDepart + state.shift * 3600;
    const ev = evaluate(depart, $('daylight').checked);
    const last = ev.rows.at(-1);
    const sh = state.shift;
    $('departLabel').textContent = `${fmtTime(depart, state.startOff)} ${state.startAbbr}`;
    const rel = Math.abs(sh) < 0.01 ? 'your chosen time'
      : `${sh > 0 ? '' : '−'}${dur(Math.abs(sh) * 3600).replace(' 00 min', ' h').replace(' h h', ' h')} ${sh > 0 ? 'later than' : 'earlier than'} your time`;
    $('arriveLabel').textContent = `Arrive ${fmtTime(last.eta, last.off)} ${last.abbr} · ${rel}`;
    const story = lightStory(ev);
    renderSummary(ev, story);
    renderLight(ev, story);
    renderTable(ev);
    renderMap(ev);
    drawChart(ev);
    markStrip();
    for (const b of $('bestList').children) b.classList.toggle('on', Math.abs(+b.dataset.h - sh) < 0.01);
  }

  function renderSummary(ev, story) {
    const cfg = tripSettings();
    const total = elapsed(state.totalT, cfg);
    const known = ev.rows.filter((r) => r.s);
    const temps = known.map((r) => r.s.temp).filter((t) => t != null);
    const wet = known.filter((r) => (r.s.pop ?? 0) >= 50 || (r.s.rain ?? 0) >= 0.5 || (r.s.snow ?? 0) > 0).length;
    const worstRow = known.reduce((a, r) => (!a || r.sev.level > a.sev.level ? r : a), null);
    const names = state.stops.map((s) => s.name.split(',')[0]);
    const stats = [
      [dist(state.totalD), esc(names.join(' → '))],
      [dur(total), `on the road with traffic and breaks (route estimate ${dur(state.totalT)})`],
      [worstRow ? `<span class="pill s${worstRow.sev.level}">${SEV[worstRow.sev.level]}</span>` : '–',
        worstRow && worstRow.sev.level >= 1 ? `worst: ${esc(worstRow.sev.why)} near ${esc(placeName(worstRow.p))}` : 'worst conditions on the way'],
      [temps.length ? `${temp(Math.min(...temps))} – ${temp(Math.max(...temps))}` : '–', 'temperature range'],
      [`${wet} of ${ev.rows.length}`, 'checkpoints with rain or snow likely'],
      [story.darkSec > 0 ? dur(story.darkSec) : 'None', 'driving with the sun down'],
    ];
    if (ev.missing) stats.push([`${ev.missing}`, 'checkpoints are past the end of the forecast']);
    $('summary').innerHTML = stats.map(([b, s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`).join('');
  }

  const placeName = (p) => p.place || p.road || dist(p.d);

  function renderLight(ev, story) {
    const rows = ev.rows;
    const first = rows[0], last = rows.at(-1);
    const startSun = sunTimes(first.p, first.eta), endSun = sunTimes(last.p, last.eta);
    const glare = rows.filter((r) => r.light.glare);
    const known = rows.filter((r) => r.s?.vis != null);
    const minVis = known.reduce((a, r) => (!a || r.s.vis < a.s.vis ? r : a), null);
    const goodVis = known.filter((r) => r.s.vis >= 5000).length;
    const lowVis = known.filter((r) => r.s.vis < 2000);
    const evs = story.events.map((e) =>
      `<li>${e.type} at <b>${esc(fmtClock(e.t, rows[e.pos.k].off))}</b> near ${esc(placeName(rows[e.pos.k].p))} (${dist(e.pos.d)} in)</li>`);
    const blocks = [];
    const spanText = (sp) => {
      const a = sp.from <= story.t0 + 60 ? 'from the start' : `from ${esc(fmtClock(sp.from, rows[sp.pos.k].off))} near ${esc(placeName(rows[sp.pos.k].p))} (${dist(sp.pos.d)} in)`;
      const b = sp.to >= story.t1 - 60 ? 'to arrival' : `until ${esc(fmtClock(sp.to, rows.at(-1).off))}`;
      return `${a} ${b}`;
    };
    blocks.push(`<div><b>${story.darkSec > 0 ? `${dur(story.darkSec)} with the sun down` : 'All in daylight'}</b><span>${
      story.darkSec <= 0 ? 'The whole drive is between sunrise and sunset.'
        : `${Math.round((story.darkSec / story.total) * 100)}% of the drive, ${story.spans.map(spanText).join('; and ')}. Headlights on, and watch for wildlife.`}</span>
      ${evs.length ? `<ul>${evs.join('')}</ul>` : ''}</div>`);
    blocks.push(`<div><b>Sunrise ${startSun.rise} · sunset ${startSun.set}</b><span>at the start, ${esc(state.stops[0].name.split(',')[0])}</span>
      <b style="margin-top:8px">Sunrise ${endSun.rise} · sunset ${endSun.set}</b><span>at the destination, ${esc(state.stops.at(-1).name.split(',')[0])}</span></div>`);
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

  function sunTimes(p, t) {
    // sunrise and sunset on the local day of time t, at point p
    const off = state.weather[state.points.indexOf(p)]?.utc_offset_seconds ?? 0;
    const day0 = Math.floor((t + off) / 86400) * 86400 - off;
    let rise = null, set = null, prev = sun(day0, p.lat, p.lon).alt;
    for (let s = day0 + 120; s <= day0 + 86400; s += 120) {
      const a = sun(s, p.lat, p.lon).alt;
      if (prev < HORIZON && a >= HORIZON && rise == null) rise = s;
      if (prev >= HORIZON && a < HORIZON && set == null) set = s;
      prev = a;
    }
    return { rise: rise ? fmtClock(rise, off) : '–', set: set ? fmtClock(set, off) : '–' };
  }

  function renderTable(ev) {
    $('table').tBodies[0].innerHTML = ev.rows.map((r) => {
      const s = r.s, w = s ? WMO[s.code] : null, lv = r.sev.level, L = r.light;
      return `<tr>
        <td data-l="Distance"><b>${dist(r.p.d)}</b></td>
        <td data-l="You're there"><b>${esc(fmtClock(r.eta, r.off))}</b><small>${esc(fmtDay(r.eta, r.off))} · ${esc(r.abbr)}</small></td>
        <td data-l="Place">${esc(r.p.place || r.p.road || '–')}${r.p.place && r.p.road ? `<small>${esc(r.p.road)}</small>` : ''}</td>
        <td data-l="Weather">${w ? `<span class="wx" aria-hidden="true">${w[1]}</span>${esc(w[0])}` : '–'}</td>
        <td data-l="Temp">${temp(s?.temp)}${s?.feels != null ? `<small>feels ${temp(s.feels)}</small>` : ''}</td>
        <td data-l="Rain / snow">${s?.pop != null ? `${Math.round(s.pop)}%` : '–'}${s?.snow ? `<small>snow ${snow(s.snow)}</small>` : s?.rain ? `<small>${s.rain.toFixed(1)} mm/h</small>` : ''}</td>
        <td data-l="Wind">${speed(s?.wind)}${s?.gust != null ? `<small>gusts ${speed(s.gust)}</small>` : ''}</td>
        <td data-l="Visibility">${vis(s?.vis)}${s?.vis != null ? `<small>${visWord(s.vis)}</small>` : ''}</td>
        <td data-l="Light"><span class="tag t-${L.key}">${L.label}</span>${L.glare ? ` <span class="tag t-glare">Sun ahead</span>` : ''}</td>
        <td data-l="Conditions"><span class="pill ${lv < 0 ? 'sn' : 's' + lv}">${lv < 0 ? 'No data' : SEV[lv]}</span>${r.sev.why && lv >= 1 ? `<small>${esc(r.sev.why)}</small>` : ''}</td>
      </tr>`;
    }).join('');
  }

  function renderMap(ev) {
    if (!window.L) { $('map').textContent = 'Map unavailable (the map library did not load).'; return; }
    if (!state.map) {
      state.map = L.map('map', { scrollWheelZoom: false, tap: true });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18, attribution: '&copy; OpenStreetMap contributors',
      }).addTo(state.map);
    }
    const fresh = !state.layers;
    if (state.layers) state.layers.remove();
    state.layers = L.layerGroup().addTo(state.map);
    const line = L.polyline(state.line, { color: css('--brand') || '#0b5d4b', weight: 5, opacity: 0.8 }).addTo(state.layers);
    ev.rows.forEach((r) => {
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
      L.circleMarker([s.lat, s.lon], { radius: 10, color: '#fff', weight: 3, fillColor: css('--accent'), fillOpacity: 1 })
        .bindTooltip(i === 0 ? `Start: ${s.name}` : i === state.stops.length - 1 ? `End: ${s.name}` : `Stop: ${s.name}`)
        .addTo(state.layers);
    });
    if (fresh) state.map.fitBounds(line.getBounds(), { padding: [20, 20] });
    setTimeout(() => state.map.invalidateSize(), 0);
  }

  let lastEv = null;
  function drawChart(ev = lastEv) {
    const svg = $('chart');
    if (!ev || $('results').hidden) return;
    lastEv = ev;
    const W = svg.clientWidth || 600, H = svg.clientHeight || 340;
    const m = { l: 46, r: 40, t: 12, b: 96 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const x = (d) => m.l + (d / state.totalD) * iw;
    const tv = (c) => state.metric ? c : c * 9 / 5 + 32;
    const temps = ev.rows.map((r) => r.s?.temp).filter((t) => t != null).map(tv);
    const lo = temps.length ? Math.floor(Math.min(...temps) - 2) : 0, hi = temps.length ? Math.ceil(Math.max(...temps) + 2) : 30;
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
    ev.rows.forEach((r) => {
      if (r.s?.pop == null) return;
      out += `<rect x="${x(r.p.d) - bw / 2}" y="${yp(r.s.pop)}" width="${bw}" height="${m.t + ih - yp(r.s.pop)}" fill="#3d8bfd" opacity=".45"><title>${dist(r.p.d)}: ${Math.round(r.s.pop)}% chance of rain or snow</title></rect>`;
    });
    const pts = ev.rows.filter((r) => r.s?.temp != null).map((r) => `${x(r.p.d).toFixed(1)},${y(tv(r.s.temp)).toFixed(1)}`);
    if (pts.length) out += `<polyline points="${pts.join(' ')}" fill="none" stroke="${css('--accent')}" stroke-width="3" stroke-linejoin="round"/>`;
    // bands: conditions, light, visibility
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
        const x2 = next ? (x(r.p.d) + x(next.p.d)) / 2 : x(state.totalD);
        out += `<rect x="${x1}" y="${by}" width="${Math.max(1, x2 - x1)}" height="13" fill="${color(r)}"><title>${esc(dist(r.p.d) + ': ' + tip(r))}</title></rect>`;
        if (bi === 1 && r.light.glare) out += `<circle cx="${x(r.p.d)}" cy="${by + 6.5}" r="3.5" fill="#d6336c"><title>Low sun ahead</title></circle>`;
      });
    });
    const ticks = W < 500 ? 3 : 5;
    for (let k = 0; k <= ticks; k++) {
      const d = (state.totalD * k) / ticks;
      out += `<text x="${x(d)}" y="${H - 6}" text-anchor="${k === 0 ? 'start' : k === ticks ? 'end' : 'middle'}">${dist(d)}</text>`;
    }
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = out;
  }
  const chartObserver = new ResizeObserver(() => drawChart());
  chartObserver.observe($('chart'));

  // ================= departure window =================
  function computeWindow() {
    const cfg = tripSettings();
    const now = Math.ceil(Date.now() / 1000 / 1800) * 1800;
    const ends = state.weather.map((w) => w.hourly?.time?.at(-1)).filter(Boolean);
    const lastHour = ends.length ? Math.min(...ends) : now;
    state.winStart = now;
    state.winEnd = Math.max(now, lastHour - elapsed(state.totalT, cfg));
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
    for (let t = first; t <= state.winEnd; t += 3600) {
      const ev = evaluate(t, daylight);
      evs.push({ h: (t - state.baseDepart) / 3600, ev });
    }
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
    go.disabled = true;
    try {
      state.metric = $('units').value === 'metric';
      setStatus('Finding the places…');
      const inputs = allInputs().filter((i, k, a) => i.value.trim() || k === 0 || k === a.length - 1);
      const stops = [];
      for (const i of inputs) {
        const p = await geocode(i);
        i._place = p;
        stops.push(p);
      }
      setStatus(`Planning the drive from ${stops[0].name} to ${stops.at(-1).name}…`);
      const r = await route(stops);
      const pts = checkpoints(r, pickInterval(r.totalD / 1000, $('interval').value));
      setStatus(`Getting the forecast for ${pts.length} checkpoints…`);
      const wx = await weatherFor(pts);
      Object.assign(state, {
        stops, points: pts, weather: wx, totalD: r.totalD, totalT: r.totalT,
        line: r.coords.map(([lo, la]) => [la, lo]),
        startOff: wx[0]?.utc_offset_seconds ?? 0, startAbbr: wx[0]?.timezone_abbreviation ?? '',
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
      rememberTrip(stops);
      setStatus(`Done: ${pts.length} checkpoints along ${dist(r.totalD)}.${note}`, !!note && note.includes('ends'));
      names();
    } catch (err) {
      console.error(err);
      setStatus(err.message || 'Something went wrong. Check your connection and try again.', true);
    } finally {
      go.disabled = false;
    }
  }

  // Fill in town names in the background; the road name stays as a fallback.
  async function names() {
    const pts = state.points;
    let next = 0;
    const worker = async () => {
      while (next < pts.length) {
        const p = pts[next++];
        try {
          const r = await getJSON(`${API.reverse}?latitude=${p.lat.toFixed(4)}&longitude=${p.lon.toFixed(4)}&localityLanguage=en`, 10000);
          p.place = [r.city || r.locality, r.principalSubdivisionCode?.split('-')[1] || r.principalSubdivision].filter(Boolean).join(', ');
        } catch { /* keep road name */ }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (state.points === pts) render();
  }

  // ================= inputs, saving, sharing =================
  const OPTS = ['traffic', 'breaks', 'interval', 'units'];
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
  const packPlace = (i) => i._place ? `${i._place.name}@${i._place.lat.toFixed(5)},${i._place.lon.toFixed(5)}` : i.value.trim();
  function unpackPlace(s) {
    const m = s?.match(/^(.*)@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
    return m ? { name: m[1], lat: +m[2], lon: +m[3] } : s ? { name: s } : null;
  }
  function saveInputs() {
    try {
      localStorage.setItem('routeWeather', JSON.stringify({
        ...Object.fromEntries(OPTS.map((f) => [f, $(f).value])),
        stops: allInputs().map(packPlace).filter(Boolean), depart: $('depart').value,
      }));
    } catch { /* storage off */ }
  }
  function rememberTrip(stops) {
    try {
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
    for (const f of OPTS) q.set(f, $(f).value);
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

  function load() {
    const { min, max } = dateLimits();
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('routeWeather') || '{}'); } catch { /* ignore */ }
    const q = new URLSearchParams(location.search);
    const fromUrl = q.has('from') && q.has('to');
    const src = fromUrl ? Object.fromEntries(OPTS.map((f) => [f, q.get(f)])) : saved;
    for (const f of OPTS) if (src[f] && [...$(f).options].some((o) => o.value === src[f])) $(f).value = src[f];
    if (!src.units) $('units').value = /^en-(US|LR|MM)$/.test(navigator.language) ? 'imperial' : 'metric';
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
    const vals = allInputs().map((i) => ({ name: i.value, lat: i._place?.lat, lon: i._place?.lon })).reverse();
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
  $('daylight').addEventListener('change', () => { if (!state.points.length) return; buildStrip(); render(); });
  for (const id of ['traffic', 'breaks']) $(id).addEventListener('change', () => { saveInputs(); if (state.points.length) { setupSlider(); buildStrip(); render(); } });
  $('units').addEventListener('change', () => { saveInputs(); state.metric = $('units').value === 'metric'; if (state.points.length) { buildStrip(); render(); } });
  $('shift').addEventListener('keydown', (e) => {
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      setShift(Math.max(+$('shift').min, Math.min(+$('shift').max, state.shift + (e.key === 'PageUp' ? 6 : -6))));
    }
  });

  load();
}
