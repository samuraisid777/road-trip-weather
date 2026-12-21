'use strict';
{
  // ---------- helpers ----------
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const API = {
    nominatim: 'https://nominatim.openstreetmap.org/search',
    meteoGeo: 'https://geocoding-api.open-meteo.com/v1/search',
    osrm: 'https://router.project-osrm.org/route/v1/driving/',
    meteo: 'https://api.open-meteo.com/v1/forecast',
    reverse: 'https://api.bigdatacloud.net/data/reverse-geocode-client',
  };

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
    from: null, to: null,
    points: [], line: [], totalD: 0, totalT: 0,
    weather: [], baseDepart: 0, shift: 0, startOff: 0, startAbbr: '',
    map: null, layers: null, metric: true,
  };

  async function getJSON(url, ms = 20000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
      return await r.json();
    } catch (e) {
      if (e.name === 'AbortError') throw new Error(`${new URL(url).host} took too long to answer`);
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

  // ---------- units & formatting ----------
  const dist = (m) => state.metric ? `${Math.round(m / 1000)} km` : `${Math.round(m / 1609.344)} mi`;
  const temp = (c) => c == null ? '–' : state.metric ? `${Math.round(c)}°C` : `${Math.round(c * 9 / 5 + 32)}°F`;
  const speed = (k) => k == null ? '–' : state.metric ? `${Math.round(k)} km/h` : `${Math.round(k / 1.609)} mph`;
  const vis = (m) => m == null ? '–' : m >= 10000 ? (state.metric ? '10+ km' : '6+ mi') : state.metric ? `${(m / 1000).toFixed(1)} km` : `${(m / 1609.344).toFixed(1)} mi`;
  const dur = (s) => {
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
  };
  const fmtTime = (unix, off, withDay = true) => {
    const d = new Date((unix + off) * 1000);
    const opts = withDay
      ? { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
      : { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' };
    return d.toLocaleString(undefined, opts);
  };

  const fmtClock = (unix, off) => new Date((unix + off) * 1000).toLocaleTimeString(undefined, { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' });
  const fmtDay = (unix, off) => new Date((unix + off) * 1000).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });

  // ---------- step 1: geocode ----------
  async function geocode(q) {
    const m = q.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (m) return { lat: +m[1], lon: +m[2], name: q.trim() };
    try {
      const r = await getJSON(`${API.nominatim}?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`);
      if (r.length) return { lat: +r[0].lat, lon: +r[0].lon, name: r[0].display_name.split(',').slice(0, 2).join(',') };
    } catch { /* fall back below */ }
    const r = await getJSON(`${API.meteoGeo}?count=1&name=${encodeURIComponent(q.split(',')[0])}`);
    const g = r.results?.[0];
    if (!g) throw new Error(`Couldn't find "${q}". Try a city name or "lat,lon".`);
    return { lat: g.latitude, lon: g.longitude, name: [g.name, g.admin1].filter(Boolean).join(', ') };
  }

  // ---------- step 2: route ----------
  async function route(a, b) {
    const url = `${API.osrm}${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson&annotations=distance,duration&steps=true`;
    const r = await getJSON(url, 30000);
    if (r.code !== 'Ok' || !r.routes?.length) throw new Error('No driving route found between these places.');
    const rt = r.routes[0];
    const coords = rt.geometry.coordinates; // [lon, lat]
    const leg = rt.legs[0];
    const ann = leg.annotation;
    const cumD = [0], cumT = [0];
    for (let i = 0; i < coords.length - 1; i++) {
      cumD.push(cumD[i] + (ann.distance[i] ?? 0));
      cumT.push(cumT[i] + (ann.duration[i] ?? 0));
    }
    // road names by distance along the route
    const roads = [];
    let acc = 0;
    for (const s of leg.steps) {
      roads.push({ at: acc, name: s.ref || s.name || '' });
      acc += s.distance;
    }
    return { coords, cumD, cumT, roads, totalD: cumD.at(-1), totalT: cumT.at(-1) };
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
    const pts = [];
    let i = 0;
    for (const d of targets) {
      while (i < r.cumD.length - 2 && r.cumD[i + 1] < d) i++;
      const seg = r.cumD[i + 1] - r.cumD[i] || 1;
      const f = Math.min(1, Math.max(0, (d - r.cumD[i]) / seg));
      const [lo1, la1] = r.coords[i], [lo2, la2] = r.coords[i + 1] ?? r.coords[i];
      let road = '';
      for (const s of r.roads) { if (s.at <= d) road = s.name || road; else break; }
      pts.push({
        d,
        t: r.cumT[i] + f * (r.cumT[i + 1] - r.cumT[i]),
        lat: la1 + f * (la2 - la1),
        lon: lo1 + f * (lo2 - lo1),
        road, place: '',
      });
    }
    return pts;
  }

  // ---------- step 3: weather ----------
  const HOURLY = 'temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,visibility,is_day';
  async function weatherFor(points) {
    const out = [];
    for (let i = 0; i < points.length; i += 40) {
      const chunk = points.slice(i, i + 40);
      const url = `${API.meteo}?latitude=${chunk.map((p) => p.lat.toFixed(4)).join(',')}` +
        `&longitude=${chunk.map((p) => p.lon.toFixed(4)).join(',')}` +
        `&hourly=${HOURLY}&timezone=auto&timeformat=unixtime&past_days=2&forecast_days=16`;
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
    if (f < 0 || f > T.length - 1) return null;
    const i = Math.floor(f), j = Math.min(i + 1, T.length - 1), r = f - i, n = r < 0.5 ? i : j;
    const lerp = (k) => { const a = h[k]?.[i], b = h[k]?.[j]; return a == null ? b ?? null : b == null ? a : a + (b - a) * r; };
    const hi = (k) => { const a = h[k]?.[i], b = h[k]?.[j]; return a == null && b == null ? null : Math.max(a ?? -Infinity, b ?? -Infinity); };
    const s = {
      temp: lerp('temperature_2m'), feels: lerp('apparent_temperature'),
      pop: hi('precipitation_probability'), rain: h.precipitation?.[n] ?? null,
      code: h.weather_code?.[n] ?? null, wind: lerp('wind_speed_10m'), gust: hi('wind_gusts_10m'),
      vis: h.visibility?.[n] ?? null, day: h.is_day?.[n] ?? null,
    };
    return s.temp == null && s.code == null ? null : s;
  }

  function severity(s) {
    if (!s) return { level: -1, why: 'No forecast for this time' };
    const why = [];
    let lv = 0;
    const bump = (n, reason) => { if (n > lv) lv = n; if (n >= 2) why.push(reason); };
    const w = WMO[s.code];
    if (w) bump(w[2], w[0]);
    if (s.gust != null) bump(s.gust >= 90 ? 3 : s.gust >= 65 ? 2 : s.gust >= 50 ? 1 : 0, `gusts ${speed(s.gust)}`);
    if (s.vis != null) bump(s.vis < 200 ? 3 : s.vis < 1000 ? 2 : s.vis < 3000 ? 1 : 0, `visibility ${vis(s.vis)}`);
    if (s.temp != null && s.temp <= 1 && (s.rain ?? 0) > 0) bump(3, 'risk of ice');
    if (s.pop != null && s.pop >= 70 && lv < 1) bump(1, 'rain likely');
    return { level: lv, why: [...new Set(why)].join(', ') };
  }

  // ---------- timing ----------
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
    let score = 0, worst = -1, missing = 0;
    const rows = state.points.map((p, k) => {
      const eta = depart + elapsed(p.t, cfg);
      const s = sample(state.weather[k], eta);
      const sev = severity(s);
      if (sev.level < 0) missing++;
      else {
        score += [0, 1, 4, 10][sev.level] + (daylight && s.day === 0 ? 0.6 : 0);
        worst = Math.max(worst, sev.level);
      }
      return { p, eta, s, sev, off: state.weather[k]?.utc_offset_seconds ?? 0, abbr: state.weather[k]?.timezone_abbreviation ?? '' };
    });
    return { rows, score, worst, missing, depart };
  }

  // ---------- rendering ----------
  function render() {
    const depart = state.baseDepart + state.shift * 3600;
    const ev = evaluate(depart, $('daylight').checked);
    const last = ev.rows.at(-1);
    const sh = state.shift;
    $('departLabel').textContent = `${fmtTime(depart, state.startOff)} ${state.startAbbr}`;
    $('arriveLabel').textContent =
      `Arrive ${fmtTime(last.eta, last.off)} ${last.abbr}` +
      (sh ? ` · ${sh > 0 ? '+' : '−'}${Math.abs(sh)} h from your plan` : ' · your planned time');
    renderSummary(ev);
    renderTable(ev);
    renderMap(ev);
    drawChart();
    markStrip();
  }

  function renderSummary(ev) {
    const cfg = tripSettings();
    const total = elapsed(state.totalT, cfg);
    const known = ev.rows.filter((r) => r.s);
    const temps = known.map((r) => r.s.temp).filter((t) => t != null);
    const wet = known.filter((r) => (r.s.pop ?? 0) >= 50 || (r.s.rain ?? 0) >= 0.5).length;
    const worstRow = known.reduce((a, r) => (!a || r.sev.level > a.sev.level ? r : a), null);
    const night = known.filter((r) => r.s.day === 0).length;
    const stats = [
      [dist(state.totalD), `${esc(state.from.name)} → ${esc(state.to.name)}`],
      [dur(total), `on the road, incl. traffic and breaks (route estimate ${dur(state.totalT)})`],
      [worstRow ? `<span class="pill s${worstRow.sev.level}">${SEV[worstRow.sev.level]}</span>` : '–',
        worstRow && worstRow.sev.level >= 2 ? `worst: ${esc(worstRow.sev.why)} near ${dist(worstRow.p.d)}` : 'worst conditions on the way'],
      [temps.length ? `${temp(Math.min(...temps))} – ${temp(Math.max(...temps))}` : '–', 'temperature range'],
      [`${wet} of ${ev.rows.length}`, 'checkpoints with rain likely'],
      [`${night} of ${ev.rows.length}`, 'checkpoints after dark'],
    ];
    if (ev.missing) stats.push([`${ev.missing}`, 'checkpoints outside the forecast range']);
    $('summary').innerHTML = stats.map(([b, s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`).join('');
  }

  function renderTable(ev) {
    $('table').tBodies[0].innerHTML = ev.rows.map((r) => {
      const s = r.s, w = s ? WMO[s.code] : null;
      const lv = r.sev.level;
      return `<tr>
        <td data-l="Distance"><b>${dist(r.p.d)}</b></td>
        <td data-l="You're there"><b>${esc(fmtClock(r.eta, r.off))}</b><small>${esc(fmtDay(r.eta, r.off))} · ${esc(r.abbr)}${s ? (s.day ? ' · daylight' : ' · dark') : ''}</small></td>
        <td data-l="Place">${esc(r.p.place || r.p.road || '–')}${r.p.place && r.p.road ? `<small>${esc(r.p.road)}</small>` : ''}</td>
        <td data-l="Weather">${w ? `<span class="wx" aria-hidden="true">${w[1]}</span>${esc(w[0])}` : '–'}</td>
        <td data-l="Temp">${temp(s?.temp)}${s?.feels != null ? `<small>feels ${temp(s.feels)}</small>` : ''}</td>
        <td data-l="Rain">${s?.pop != null ? `${Math.round(s.pop)}%` : '–'}${s?.rain ? `<small>${s.rain.toFixed(1)} mm/h</small>` : ''}</td>
        <td data-l="Wind">${speed(s?.wind)}${s?.gust != null ? `<small>gusts ${speed(s.gust)}</small>` : ''}</td>
        <td data-l="Visibility">${vis(s?.vis)}</td>
        <td data-l="Conditions"><span class="pill ${lv < 0 ? 'sn' : 's' + lv}">${lv < 0 ? 'No data' : SEV[lv]}</span>${r.sev.why && lv >= 2 ? `<small>${esc(r.sev.why)}</small>` : ''}</td>
      </tr>`;
    }).join('');
  }

  function renderMap(ev) {
    if (!window.L) { $('map').textContent = 'Map unavailable (could not load the map library).'; return; }
    if (!state.map) {
      state.map = L.map('map', { scrollWheelZoom: false });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18, attribution: '&copy; OpenStreetMap contributors',
      }).addTo(state.map);
    }
    const fresh = !state.layers;
    if (state.layers) state.layers.remove();
    state.layers = L.layerGroup().addTo(state.map);
    const line = L.polyline(state.line, { color: css('--brand') || '#0b5d4b', weight: 5, opacity: 0.8 }).addTo(state.layers);
    ev.rows.forEach((r, k) => {
      const lv = r.sev.level;
      const color = lv < 0 ? '#9aa5a0' : css(SEV_VAR[lv]);
      const w = r.s ? WMO[r.s.code] : null;
      L.circleMarker([r.p.lat, r.p.lon], {
        radius: k === 0 || k === ev.rows.length - 1 ? 9 : 7, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1,
      }).bindPopup(
        `<b>${dist(r.p.d)}</b> · ${esc(r.p.place || r.p.road)}<br>${esc(fmtTime(r.eta, r.off))} ${esc(r.abbr)}<br>` +
        (r.s ? `${w ? w[1] + ' ' + esc(w[0]) : ''}, ${temp(r.s.temp)}, rain ${r.s.pop ?? '–'}%<br>${SEV[lv]}${r.sev.why ? ': ' + esc(r.sev.why) : ''}` : 'No forecast for this time'),
      ).addTo(state.layers);
    });
    if (fresh) state.map.fitBounds(line.getBounds(), { padding: [20, 20] });
    setTimeout(() => state.map.invalidateSize(), 0);
  }

  function drawChart() {
    const svg = $('chart');
    if (!state.points.length || $('results').hidden) return;
    const ev = evaluate(state.baseDepart + state.shift * 3600, $('daylight').checked);
    const W = svg.clientWidth || 600, H = svg.clientHeight || 300;
    const m = { l: 40, r: 40, t: 12, b: 46 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const x = (d) => m.l + (d / state.totalD) * iw;
    const temps = ev.rows.map((r) => r.s?.temp).filter((t) => t != null).map((c) => state.metric ? c : c * 9 / 5 + 32);
    const lo = temps.length ? Math.floor(Math.min(...temps) - 2) : 0, hi = temps.length ? Math.ceil(Math.max(...temps) + 2) : 30;
    const y = (v) => m.t + ih - ((v - lo) / (hi - lo || 1)) * ih;
    const yp = (p) => m.t + ih - (p / 100) * ih;
    const bw = Math.max(2, iw / ev.rows.length * 0.6);
    let out = '';
    // grid + axes labels
    for (let k = 0; k <= 4; k++) {
      const v = lo + ((hi - lo) * k) / 4, yy = y(v);
      out += `<line x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}" stroke="currentColor" opacity=".08"/>`;
      out += `<text x="${m.l - 6}" y="${yy + 4}" text-anchor="end">${Math.round(v)}°</text>`;
      out += `<text x="${W - m.r + 6}" y="${yp(k * 25) + 4}">${k * 25}%</text>`;
    }
    // rain probability bars
    ev.rows.forEach((r) => {
      if (r.s?.pop == null) return;
      out += `<rect x="${x(r.p.d) - bw / 2}" y="${yp(r.s.pop)}" width="${bw}" height="${m.t + ih - yp(r.s.pop)}" fill="#3d8bfd" opacity=".45"><title>${dist(r.p.d)}: ${Math.round(r.s.pop)}% chance of rain</title></rect>`;
    });
    // temperature line
    const pts = ev.rows.filter((r) => r.s?.temp != null).map((r) => `${x(r.p.d).toFixed(1)},${y(state.metric ? r.s.temp : r.s.temp * 9 / 5 + 32).toFixed(1)}`);
    if (pts.length) out += `<polyline points="${pts.join(' ')}" fill="none" stroke="${css('--accent')}" stroke-width="3" stroke-linejoin="round"/>`;
    // severity band
    const by = m.t + ih + 8;
    ev.rows.forEach((r, k) => {
      const next = ev.rows[k + 1];
      const x1 = k === 0 ? x(0) : (x(r.p.d) + x(ev.rows[k - 1].p.d)) / 2;
      const x2 = next ? (x(r.p.d) + x(next.p.d)) / 2 : x(state.totalD);
      const c = r.sev.level < 0 ? css('--none') : css(SEV_VAR[r.sev.level]);
      out += `<rect x="${x1}" y="${by}" width="${Math.max(1, x2 - x1)}" height="10" fill="${c}"><title>${dist(r.p.d)}: ${r.sev.level < 0 ? 'no data' : SEV[r.sev.level]}</title></rect>`;
    });
    // distance labels
    const ticks = 5;
    for (let k = 0; k <= ticks; k++) {
      const d = (state.totalD * k) / ticks;
      out += `<text x="${x(d)}" y="${H - 8}" text-anchor="${k === 0 ? 'start' : k === ticks ? 'end' : 'middle'}">${dist(d)}</text>`;
    }
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = out;
  }
  const chartObserver = new ResizeObserver(() => drawChart());
  chartObserver.observe($('chart'));

  // ---------- departure comparison strip ----------
  function buildStrip() {
    const span = +$('span').value;
    const step = span > 72 ? 2 : 1;
    const daylight = $('daylight').checked;
    const evs = [];
    for (let h = -span; h <= span; h += step) {
      const ev = evaluate(state.baseDepart + h * 3600, daylight);
      evs.push({ h, ev });
    }
    const max = Math.max(1, ...evs.map((e) => e.ev.score));
    const valid = evs.filter((e) => !e.ev.missing);
    state.best = valid.length ? valid.reduce((a, e) => (e.ev.score < a.ev.score || (e.ev.score === a.ev.score && Math.abs(e.h) < Math.abs(a.h)) ? e : a)) : null;
    $('strip').innerHTML = evs.map(({ h, ev }) => {
      const c = ev.missing ? css('--none') : css(SEV_VAR[Math.max(0, ev.worst)]);
      const pct = ev.missing ? 8 : 10 + (ev.score / max) * 90;
      const label = `${fmtTime(ev.depart, state.startOff)}: ${ev.missing ? 'forecast not available for the whole trip' : `worst ${SEV[Math.max(0, ev.worst)]}`}`;
      return `<button type="button" role="listitem" data-h="${h}" style="height:${pct}%;background:${c}" title="${esc(label)}" aria-label="${esc(label)}"></button>`;
    }).join('');
    $('stripAxis').innerHTML = [-span, -span / 2, 0, span / 2, span]
      .map((h) => `<span>${esc(fmtTime(state.baseDepart + h * 3600, state.startOff))}</span>`).join('');
    $('best').disabled = !state.best;
    markStrip();
  }
  function markStrip() {
    let closest = null, gap = Infinity;
    for (const b of $('strip').children) {
      b.classList.remove('cur');
      const g = Math.abs(+b.dataset.h - state.shift);
      if (g < gap) { gap = g; closest = b; }
    }
    closest?.classList.add('cur');
  }

  function setShift(h) {
    state.shift = h;
    $('shift').value = h;
    render();
  }

  // ---------- main flow ----------
  function departUnix(val, off) {
    const [d, tm] = val.split('T');
    const [Y, M, D] = d.split('-').map(Number);
    const [hh, mm] = tm.split(':').map(Number);
    return Date.UTC(Y, M - 1, D, hh, mm) / 1000 - off;
  }

  async function plan(e) {
    e?.preventDefault();
    const go = $('go');
    go.disabled = true;
    save();
    try {
      state.metric = $('units').value === 'metric';
      setStatus('Finding the places…');
      const from = await geocode($('from').value);
      const to = await geocode($('to').value);
      setStatus(`Planning the drive from ${from.name} to ${to.name}…`);
      const r = await route(from, to);
      const pts = checkpoints(r, pickInterval(r.totalD / 1000, $('interval').value));
      setStatus(`Getting the forecast for ${pts.length} checkpoints…`);
      const wx = await weatherFor(pts);
      Object.assign(state, {
        from, to, points: pts, weather: wx, totalD: r.totalD, totalT: r.totalT,
        line: r.coords.map(([lo, la]) => [la, lo]),
        startOff: wx[0]?.utc_offset_seconds ?? 0, startAbbr: wx[0]?.timezone_abbreviation ?? '',
        shift: 0,
      });
      state.baseDepart = departUnix($('depart').value, state.startOff);
      if (state.layers) { state.layers.remove(); state.layers = null; }
      $('results').hidden = false;
      setupSlider();
      buildStrip();
      render();
      setStatus(`Done: ${pts.length} checkpoints along ${dist(r.totalD)}.`);
      names();
    } catch (err) {
      console.error(err);
      setStatus(err.message || 'Something went wrong. Check your connection and try again.', true);
    } finally {
      go.disabled = false;
    }
  }

  function setupSlider() {
    const span = +$('span').value;
    const s = $('shift');
    s.min = -span; s.max = span; s.value = state.shift;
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

  // ---------- inputs ----------
  const FIELDS = ['from', 'to', 'depart', 'traffic', 'breaks', 'interval', 'units'];
  function save() {
    try { localStorage.setItem('routeWeather', JSON.stringify(Object.fromEntries(FIELDS.map((f) => [f, $(f).value])))); } catch { /* storage off */ }
  }
  function load() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('routeWeather') || '{}'); } catch { /* ignore */ }
    for (const f of FIELDS) if (saved[f] && f !== 'depart') $(f).value = saved[f];
    const now = new Date();
    const tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 7, 0);
    const pad = (n) => String(n).padStart(2, '0');
    const def = `${tmr.getFullYear()}-${pad(tmr.getMonth() + 1)}-${pad(tmr.getDate())}T07:00`;
    // keep a saved departure only if it is still in the future
    $('depart').value = saved.depart && new Date(saved.depart) > now ? saved.depart : def;
  }

  $('form').addEventListener('submit', plan);
  $('swap').addEventListener('click', () => {
    const a = $('from').value;
    $('from').value = $('to').value;
    $('to').value = a;
  });
  $('shift').addEventListener('input', (e) => setShift(+e.target.value));
  $('reset').addEventListener('click', () => setShift(0));
  $('best').addEventListener('click', () => state.best && setShift(state.best.h));
  $('strip').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-h]');
    if (b) setShift(+b.dataset.h);
  });
  $('span').addEventListener('change', () => { if (!state.points.length) return; setupSlider(); setShift(Math.max(-+$('span').value, Math.min(+$('span').value, state.shift))); buildStrip(); });
  $('daylight').addEventListener('change', () => { if (!state.points.length) return; buildStrip(); render(); });
  for (const id of ['traffic', 'breaks']) $(id).addEventListener('change', () => { save(); if (state.points.length) { buildStrip(); render(); } });
  $('units').addEventListener('change', () => { save(); state.metric = $('units').value === 'metric'; if (state.points.length) { buildStrip(); render(); } });
  $('shift').addEventListener('keydown', (e) => {
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      setShift(Math.max(+$('shift').min, Math.min(+$('shift').max, state.shift + (e.key === 'PageUp' ? 6 : -6))));
    }
  });

  load();
}
