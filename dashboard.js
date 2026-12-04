'use strict';

const CONFIG = {
  channelId: '3560945',
  readApiKey: '8SMB8W3NPEG34PWP',
  pollMs: 15000,
  historyPoints: 12,
  staleAfterMs: 5 * 60 * 1000,
  demoMode: true,

  remoteBinId: '6aa2922bffd5d16053f5eba8',
  remoteApiKey: '$2a$10$rRJGu72j4m4U/9qHRg7nLuoCZow2XWwXJesd9VN1tOKFU/h1XXy7q'
};

const LIMITS = {
  moisture: { alertLow: 10, watchLow: 20, watchHigh: 60, alertHigh: 80 }, 
  tds: { watch: 500, alert: 2000 },                                       
  turbidity: { watch: 5, alert: 50 },                                     
  metal: { watch: 50, alert: 100 }                                       
};

const rule = (state, note) => ({ state, note });

const METRICS = [
  {
    key: 'moisture', field: 'field1', label: 'Soil moisture', short: 'Moisture', unit: '%', decimals: 1,
    valid: [0, 100], expected: `${LIMITS.moisture.watchLow} to ${LIMITS.moisture.watchHigh} %`,
    assess: v => v < LIMITS.moisture.alertLow ? rule('alert', 'Very dry')
      : v < LIMITS.moisture.watchLow ? rule('watch', 'Dry')
      : v > LIMITS.moisture.alertHigh ? rule('alert', 'Waterlogged')
      : v > LIMITS.moisture.watchHigh ? rule('watch', 'Wet')
      : rule('ok', 'In range')
  },
  {
    key: 'tds', field: 'field2', label: 'TDS', short: 'TDS', unit: 'ppm', decimals: 0,
    valid: [0, 10000], expected: `${LIMITS.tds.watch} ppm or less`,
    assess: v => v > LIMITS.tds.alert ? rule('alert', 'Very high')
      : v > LIMITS.tds.watch ? rule('watch', 'Elevated')
      : rule('ok', 'Within limit')
  },
  {
    key: 'turbidity', field: 'field3', label: 'Turbidity', short: 'Turbidity', unit: 'NTU', decimals: 1,
    valid: [0, 4000], expected: `${LIMITS.turbidity.watch} NTU or less`,
    assess: v => v > LIMITS.turbidity.alert ? rule('alert', 'Very high')
      : v > LIMITS.turbidity.watch ? rule('watch', 'Elevated')
      : rule('ok', 'Within limit')
  },
  {
    key: 'metal', field: 'field4', label: 'Metal detection', short: 'Metal', unit: 'mg/kg', decimals: 0,
    valid: [0, Infinity], expected: `${LIMITS.metal.watch} mg/kg or less`,
    assess: v => v > LIMITS.metal.alert ? rule('alert', 'Above alert limit')
      : v > LIMITS.metal.watch ? rule('watch', 'Elevated')
      : rule('ok', 'Within limit')
  }
];

const $ = id => document.getElementById(id);
const el = {
  sensor: $('sensor-line'), sensorText: $('sensor-text'), updated: $('updated'),
  verdict: $('verdict'), verdictTitle: $('verdict-title'), verdictText: $('verdict-text'),
  rows: $('readings'), refresh: $('refresh-btn'), logout: $('logout-btn'),
  tabs: $('chart-tabs'), canvas: $('trend-chart'), chartTitle: $('chart-title')
};
const app = { feeds: [], lastResults: null, busy: false, chartKey: 'moisture', chart: null, source: null };

const REFRESH_LABEL = 'Refresh readings';
const TAG_TEXT = { nodata: 'No data', invalid: 'Invalid reading' };

/* ---- Manual control (set from mani.html) ------------------------------ */
const DEFAULT_LIMITS = JSON.parse(JSON.stringify(LIMITS));
const EXPECTED_AUTO = {
  moisture: () => `${LIMITS.moisture.watchLow} to ${LIMITS.moisture.watchHigh} %`,
  tds: () => `${LIMITS.tds.watch} ppm or less`,
  turbidity: () => `${LIMITS.turbidity.watch} NTU or less`,
  metal: () => `${LIMITS.metal.watch} mg/kg or less`
};
const DEFAULT_TEXT = {
  station: 'Field sensor #01, Kyebi sector',
  heading: document.querySelector('main h1').textContent,
  brandSub: document.querySelector('.brand small').textContent,
  footer: document.querySelector('.site span').textContent
};
let STATION = DEFAULT_TEXT.station;
const STATE_NOTES = { ok: 'In range', watch: 'Needs attention', alert: 'Critical' };

function applyManual(m) {
  app.manual = m && m.enabled ? m : null;
  const t = (app.manual && app.manual.text) || {};

  for (const k of Object.keys(LIMITS)) {
    Object.assign(LIMITS[k], DEFAULT_LIMITS[k]);
    const set = app.manual && app.manual.limits && app.manual.limits[k];
    if (!set) continue;
    for (const p of Object.keys(LIMITS[k])) {
      if (set[p] === '' || set[p] === null || set[p] === undefined) continue;
      const n = Number(set[p]);
      if (Number.isFinite(n)) LIMITS[k][p] = n;
    }
  }

  STATION = t.station || DEFAULT_TEXT.station;
  document.querySelector('main h1').textContent = t.heading || DEFAULT_TEXT.heading;
  document.querySelector('.brand small').textContent = t.brandSub || DEFAULT_TEXT.brandSub;
  document.querySelector('.site span').textContent = t.footer || DEFAULT_TEXT.footer;
}

function manualFeeds(m) {
  const rows = Array.isArray(m.history) ? m.history : [];
  const step = Math.max(1, Number(m.spacingSeconds) || 15) * 1000;
  const newest = Date.now() - Math.max(0, Number(m.ageSeconds) || 0) * 1000;
  return rows.map((row, i) => {
    const feed = { created_at: new Date(newest - (rows.length - 1 - i) * step).toISOString() };
    METRICS.forEach(mt => { feed[mt.field] = row[mt.key] === undefined || row[mt.key] === null ? '' : row[mt.key]; });
    return feed;
  });
}

function applyStatusOverrides(results) {
  const over = (app.manual && app.manual.status) || {};
  return results.map(r => {
    const o = over[r.metric.key];
    if (!o || !o.state || o.state === 'auto') return r;
    if (o.state === 'nodata' || o.state === 'invalid') return { metric: r.metric, state: o.state };
    return Object.assign({}, r, { state: o.state, note: o.note || (r.state === o.state && r.note) || STATE_NOTES[o.state] || o.state });
  });
}

function readValue(feed, metric) {
  const raw = feed ? feed[metric.field] : null;
  if (raw === null || raw === undefined || raw === '') return { state: 'nodata' };
  const value = Number(raw);
  if (!Number.isFinite(value)) return { state: 'invalid' };
  if (value < metric.valid[0] || value > metric.valid[1]) return { state: 'invalid' };
  return Object.assign({ value }, metric.assess(value));
}

const evaluate = feed => METRICS.map(metric => Object.assign({ metric }, readValue(feed, metric)));

function describeAge(ms) {
  if (!Number.isFinite(ms)) return 'at an unknown time';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

function buildVerdict(results) {
  const by = {};
  results.forEach(r => { by[r.metric.key] = r; });
  const missing = results.filter(r => r.state === 'nodata' || r.state === 'invalid').map(r => r.metric.label);
  const watching = results.filter(r => r.state === 'watch');
  const gap = missing.length ? ` No usable reading from: ${missing.join(', ')}.` : '';

  if (by.metal.state === 'alert') {
    return ['alert', 'Metal level is high. Do not plant yet.',
      'The metal sensor is above the alert limit. Keep food crops off this plot until a laboratory test confirms the soil is safe.' + gap];
  }
  if (by.tds.state === 'alert') {
    return ['alert', 'Dissolved solids are very high',
      'TDS is above the alert limit. A heavy salt or mineral load can damage crop roots. Do not irrigate with this water until it has been tested.' + gap];
  }
  if (by.moisture.state === 'alert') {
    return by.moisture.note === 'Waterlogged'
      ? ['alert', 'Soil is waterlogged', 'Roots can rot in soil this wet. Wait for the plot to drain before planting.' + gap]
      : ['alert', 'Soil is critically dry', 'Seeds will not establish in soil this dry. Water the plot before planting.' + gap];
  }
  if (by.turbidity.state === 'alert') {
    return ['alert', 'Turbidity is very high',
      'Suspended sediment is well above the limit, which suggests soil is washing off the plot. Check for erosion and bare ground before planting.' + gap];
  }
  if (watching.length) {
    const list = watching.map(r => `${r.metric.short}: ${r.note.toLowerCase()}`).join('; ');
    return ['watch', 'Soil needs attention',
      `Check before planting. ${list}. Ask the agricultural officer if readings do not improve.` + gap];
  }
  if (missing.length) {
    return ['watch', 'No problems found, but readings are incomplete', 'Every available reading is within range.' + gap];
  }
  return ['ok', 'All readings are within range',
    'Soil moisture, dissolved solids, turbidity and metal readings are all within range. Planting Cassava, Maize, Cocoa, or Plantains can go ahead.'];
}

function buildRows() {
  METRICS.forEach(m => {
    const tr = document.createElement('tr');
    tr.innerHTML =
      `<th scope="row">${m.label}</th>` +
      `<td class="reading" id="r-${m.key}">\u2014</td>` +
      `<td class="expected" id="e-${m.key}">${m.expected}</td>` +
      `<td><span class="tag" id="s-${m.key}" data-state="nodata">${TAG_TEXT.nodata}</span></td>`;
    el.rows.appendChild(tr);
  });
}

function paintTable(results, fresh) {
  el.rows.dataset.fresh = String(fresh);
  results.forEach(r => {
    const { key, decimals, unit } = r.metric;
    const hasValue = r.value !== undefined;
    const manualExpected = app.manual && app.manual.expected && app.manual.expected[key];
    $('e-' + key).textContent = manualExpected || EXPECTED_AUTO[key]();
    $('r-' + key).textContent = hasValue ? `${r.value.toFixed(decimals)}${unit ? ' ' + unit : ''}` : '\u2014';
    const tag = $('s-' + key);
    const notCurrent = !fresh && hasValue;
    tag.dataset.state = notCurrent ? 'stale' : r.state;
    tag.textContent = notCurrent ? 'Not current' : (r.note || TAG_TEXT[r.state]);
  });
}

function setSensor(state, text) {
  if (!document.getElementById('live-sensor-dot-style')) {
    const style = document.createElement('style');
    style.id = 'live-sensor-dot-style';
    style.textContent = '#sensor-line[data-state="live"]::before { background-color: #16a34a !important; } ' +
      '#sensor-line[data-state="demo"]::before { background-color: #fff200 !important; box-shadow: 0 0 8px #fff200; }';
    document.head.appendChild(style);
  }
  el.sensor.dataset.state = state;
  el.sensorText.textContent = `${STATION}: ${text}`;
}

function setVerdict(state, title, text) {
  el.verdict.dataset.state = state;
  if (el.verdictTitle.textContent !== title) el.verdictTitle.textContent = title;
  if (el.verdictText.textContent !== text) el.verdictText.textContent = text;
}

function showPaused() {
  setSensor('paused', 'paused remotely');
  setVerdict('idle', 'Sensor paused remotely',
    'The live data stream was switched off from the mobile controller. Readings shown are from before the pause. Switch it back on from the controller to resume.');
  if (app.lastResults) paintTable(app.lastResults, false);
}

function showOffline(detail) {
  setSensor('offline', 'no connection to the data service');
  setVerdict('idle', 'No connection to the sensor data',
    `${detail} Any readings shown are the last ones received. Retrying every ${Math.round(CONFIG.pollMs / 1000)} seconds.`);
  if (app.lastResults) paintTable(app.lastResults, false);
}

function ingest(feeds, simulated) {
  app.feeds = feeds;
  renderChart();
  if (!feeds.length) { showOffline('The data channel has no readings yet.'); return; }

  const latest = feeds[feeds.length - 1];
  const at = new Date(latest.created_at);
  const age = Date.now() - at.getTime();
  const manual = simulated === 'manual';
  const results = applyStatusOverrides(evaluate(latest));
  app.lastResults = results;

  if (!(age <= CONFIG.staleAfterMs)) {
    paintTable(results, false);
    setSensor('stale', manual ? 'no recent data (values set by an administrator)' : 'no recent data');
    setVerdict('idle', 'No recent readings',
      `The last reading arrived ${describeAge(age)}. The values shown come from that reading and may no longer be true.`);
    el.updated.textContent = 'Last reading is out of date.';
    return;
  }

  paintTable(results, true);
  setSensor(simulated ? 'demo' : 'live', manual ? 'showing values set by an administrator, not sensor data'
    : simulated ? 'showing simulated readings, not live data' : 'reporting');
  const cv = manual && app.manual.verdict;
  setVerdict(...(cv && cv.mode === 'custom' ? [cv.state || 'idle', cv.title || '', cv.text || ''] : buildVerdict(results)));
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const customUpdated = manual && app.manual.text && app.manual.text.updated;
  el.updated.textContent = customUpdated || `Last reading at ${time}, ${describeAge(age)}.`;
}

const chartMetric = () => METRICS.find(m => m.key === app.chartKey);

function initChart() {
  if (typeof Chart !== 'undefined') {
    try {
      initChartJs();
      return;
    } catch (err) {
      console.warn('Chart.js failed, drawing the chart without it:', err);
      app.chart = null;
    }
  }
  app.fallback = true;
  el.canvas.style.display = 'block';
  window.addEventListener('resize', drawFallbackChart);
}

function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function drawFallbackChart() {
  const canvas = el.canvas;
  const holder = canvas.parentElement;
  const ctx = canvas.getContext && canvas.getContext('2d');
  if (!ctx) return;
  const m = chartMetric();
  const dpr = window.devicePixelRatio || 1;
  const w = holder.clientWidth || 600;
  const h = holder.clientHeight || 280;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = '13px Arial, Helvetica, sans-serif';

  const pts = app.feeds.map(f => {
    const r = readValue(f, m);
    const d = new Date(f.created_at);
    return {
      v: r.value === undefined ? null : r.value,
      label: Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
  });
  const vals = pts.filter(p => p.v !== null).map(p => p.v);
  if (!vals.length) {
    ctx.fillStyle = '#5a645e';
    ctx.textAlign = 'center';
    ctx.fillText('No readings to plot', w / 2, h / 2);
    return;
  }

  const left = 56, right = 16, top = 28, bottom = 30;
  const pw = w - left - right, ph = h - top - bottom;
  const max = m.key === 'moisture' ? 100 : niceMax(Math.max.apply(null, vals.concat([1])));
  const x = i => left + (pts.length === 1 ? pw / 2 : (i * pw) / (pts.length - 1));
  const y = v => top + ph - (Math.min(v, max) / max) * ph;

  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let g = 0; g <= 4; g++) {
    const gv = (max * g) / 4;
    ctx.strokeStyle = '#dfe3dd';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, y(gv));
    ctx.lineTo(w - right, y(gv));
    ctx.stroke();
    ctx.fillStyle = '#5a645e';
    ctx.fillText(String(Math.round(gv * 10) / 10), left - 8, y(gv));
  }
  if (m.unit) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(m.unit, 4, 0);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const every = Math.max(1, Math.ceil(pts.length / 6));
  pts.forEach((p, i) => {
    if (i % every === 0 || i === pts.length - 1) {
      ctx.textAlign = i === pts.length - 1 ? 'right' : 'center';
      ctx.fillText(p.label, x(i) + (i === pts.length - 1 ? 8 : 0), h - bottom + 8);
    }
  });

  ctx.strokeStyle = '#0b7f5a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  let pen = false;
  pts.forEach((p, i) => {
    if (p.v === null) { pen = false; return; }
    if (pen) ctx.lineTo(x(i), y(p.v)); else ctx.moveTo(x(i), y(p.v));
    pen = true;
  });
  ctx.stroke();

  pts.forEach((p, i) => {
    if (p.v === null) return;
    ctx.beginPath();
    ctx.arc(x(i), y(p.v), 4, 0, Math.PI * 2);
    ctx.fillStyle = '#7fb23f';
    ctx.fill();
    ctx.strokeStyle = '#0b7f5a';
    ctx.lineWidth = 2;
    ctx.stroke();
  });

  const lastIdx = pts.map(p => p.v !== null).lastIndexOf(true);
  ctx.fillStyle = '#1c231f';
  ctx.font = 'bold 14px Arial, Helvetica, sans-serif';
  ctx.textAlign = lastIdx === pts.length - 1 ? 'right' : 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(pts[lastIdx].v.toFixed(m.decimals) + (m.unit ? ' ' + m.unit : ''), x(lastIdx), y(pts[lastIdx].v) - 8);
}

function initChartJs() {
  Chart.defaults.color = '#5a645e';
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;

  app.chart = new Chart(el.canvas, {
    type: 'line',
    data: {
      labels: [],
      datasets: [{
        data: [], borderColor: '#0b7f5a', backgroundColor: '#0b7f5a',
        pointBackgroundColor: '#7fb23f', pointBorderColor: '#0b7f5a',
        borderWidth: 2, tension: 0, pointRadius: 4, spanGaps: false
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0 } },
        y: { grid: { color: '#dfe3dd' }, title: { display: true, text: '' } }
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            label: ctx => {
              const m = chartMetric();
              return `${m.label}: ${ctx.parsed.y.toFixed(m.decimals)}${m.unit ? ' ' + m.unit : ''}`;
            }
          }
        }
      }
    }
  });
}

function renderChart() {
  const m = chartMetric();
  el.chartTitle.textContent = `Trend: ${m.label}`;
  if (!app.chart) {
    if (app.fallback) drawFallbackChart();
    return;
  }

  const y = app.chart.options.scales.y;
  y.beginAtZero = true;
  y.suggestedMin = undefined;
  y.suggestedMax = m.key === 'moisture' ? 100 : undefined;
  y.title.text = m.unit;

  app.chart.data.labels = app.feeds.map(f => {
    const d = new Date(f.created_at);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  });
  app.chart.data.datasets[0].data = app.feeds.map(f => {
    const r = readValue(f, m);
    return r.value === undefined ? null : r.value;
  });
  app.chart.update();
}

function buildTabs() {
  METRICS.forEach(m => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = m.short;
    b.dataset.key = m.key;
    b.setAttribute('aria-pressed', String(m.key === app.chartKey));
    el.tabs.appendChild(b);
  });
  el.tabs.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    app.chartKey = b.dataset.key;
    el.tabs.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    renderChart();
  });
}

function readRemote() {
  const fallback = { active: true, source: null, manual: null };
  if (!CONFIG.remoteApiKey) return Promise.resolve(fallback);
  return fetch(`https://api.jsonbin.io/v3/b/${CONFIG.remoteBinId}/latest`, {
    headers: { 'X-Master-Key': CONFIG.remoteApiKey },
    cache: 'no-store'
  }).then(res => {
    if (!res.ok) throw new Error(`JSONBin responded ${res.status}`);
    return res.json();
  }).then(body => {
    const record = body.record;
    return { active: Boolean(record.sensorActive), source: record.dataSource === 'live' ? 'live' : 'simulated', manual: record.manual || null };
  }).catch(err => {
    console.warn('Remote switch check failed, treating the sensor as active:', err);
    return fallback;
  });
}

function fetchFeeds() {
  let url = `https://api.thingspeak.com/channels/${CONFIG.channelId}/feeds.json?results=${encodeURIComponent(CONFIG.historyPoints)}`;
  if (CONFIG.readApiKey) url += `&api_key=${encodeURIComponent(CONFIG.readApiKey)}`;
  return fetch(url).then(res => {
    if (!res.ok) throw new Error(`ThingSpeak responded ${res.status}`);
    return res.json();
  }).then(body => Array.isArray(body.feeds) ? body.feeds : []);
}

const SIM_MODELS = {
  field1: { mean: 34, pull: 0.06, noise: 0.5, min: 22, max: 52, dp: 1 },
  field2: { mean: 320, pull: 0.05, noise: 4, min: 260, max: 400, dp: 0 },
  field4: { mean: 22, pull: 0.04, noise: 0.7, min: 10, max: 40, dp: 0 }
};
const sim = { feeds: [], last: null, spike: 0, lastAt: 0 };
const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 2;

function simStep(at) {
  sim.spike = sim.spike * 0.7 < 0.05 ? 0 : sim.spike * 0.7;
  if (Math.random() < 0.012) {
    sim.spike += 4 + Math.random() * 5;
    if (sim.last) sim.last.field1 += 5 + Math.random() * 5;
  }

  const prev = sim.last || {};
  const reading = {};
  sim.last = {};
  Object.keys(SIM_MODELS).forEach(field => {
    const m = SIM_MODELS[field];
    const from = prev[field] === undefined || prev[field] === null ? m.mean : prev[field];
    const v = Math.min(m.max, Math.max(m.min, from + m.pull * (m.mean - from) + gauss() * m.noise));
    sim.last[field] = v;
    reading[field] = v.toFixed(m.dp);
  });
  reading.field3 = Math.max(0.3, 2.3 + gauss() * 0.25 + sim.spike).toFixed(1);
  reading.created_at = new Date(at).toISOString();
  return reading;
}

function demoFeeds() {
  const now = Date.now();
  if (!sim.feeds.length) {
    const n = CONFIG.historyPoints;
    for (let i = 0; i < n; i++) sim.feeds.push(simStep(now - (n - 1 - i) * CONFIG.pollMs));
    sim.lastAt = now;
  } else if (now - sim.lastAt >= CONFIG.pollMs * 0.9) {
    sim.feeds.push(simStep(now));
    sim.feeds.shift();
    sim.lastAt = now;
  }
  return sim.feeds.slice();
}

function poll() {
  if (app.busy) return Promise.resolve();
  app.busy = true;
  el.refresh.disabled = true;
  el.refresh.textContent = 'Checking\u2026';
  return readRemote().then(remote => {
    applyManual(remote.manual);
    if (!remote.active) {
      showPaused();
      return null;
    }
    const source = app.manual ? 'manual' : (remote.source || (CONFIG.demoMode ? 'simulated' : 'live'));
    if (app.source !== source) {
      app.source = source;
      app.feeds = [];
      app.lastResults = evaluate(null);
      paintTable(app.lastResults, false);
      renderChart();
    }
    if (source === 'manual') {
      ingest(manualFeeds(app.manual), 'manual');
      return null;
    }
    if (source === 'simulated') {
      ingest(demoFeeds(), true);
      return null;
    }
    return fetchFeeds().then(feeds => ingest(feeds, false));
  }).catch(err => {
    console.warn('Telemetry unavailable:', err);
    showOffline('The dashboard could not reach the data service.');
  }).then(() => {
    app.busy = false;
    el.refresh.disabled = false;
    el.refresh.textContent = REFRESH_LABEL;
  });
}

el.logout.addEventListener('click', () => {
  localStorage.removeItem('biochar_auth');
  window.location.href = 'login.html';
});
el.refresh.addEventListener('click', poll);

buildRows();
buildTabs();
initChart();
renderChart();
poll();
setInterval(poll, CONFIG.pollMs);
