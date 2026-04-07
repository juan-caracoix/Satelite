const WebSocket = require('ws');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

// ─── CONFIG ────────────────────────────────────────────────────────────────
const PORT = 8080;

// Observer location (Buenos Aires by default – change as needed)
const OBSERVER = {
  lat: -34.6037,
  lng: -58.3816,
  alt: 25,        // meters above sea level
  name: 'Buenos Aires'
};

// N2YO API key – set your key here or via env var
const N2YO_KEY = process.env.N2YO_API_KEY || 'YOUR_N2YO_API_KEY';

// Search radius (degrees) for visible satellites
const SEARCH_RADIUS = 70;   // elevation >= 0° within this radius
const MIN_ELEVATION = 0;    // minimum elevation in degrees

// Polling intervals (ms)
const VISIBLE_POLL_MS    = 10_000;  // visible satellites list
const ISS_POLL_MS        =  5_000;  // ISS position (Open-Notify, no key needed)
const POSITIONS_POLL_MS  = 10_000;  // individual sat positions via N2YO

// NORAD IDs for a few interesting satellites (used for position polling)
const TRACKED_SATS = [
  { id: 25544, name: 'ISS (ZARYA)' },
  { id: 20580, name: 'HST (Hubble)' },
  { id: 43226, name: 'NOAA-20' },
  { id: 37849, name: 'Suomi NPP' },
  { id: 28654, name: 'NOAA-19' },
];

// ─── HELPERS ───────────────────────────────────────────────────────────────
function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout: 8000 }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('JSON parse error: ' + data.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
  });
}

function n2yoUrl(path) {
  return `https://api.n2yo.com/rest/v1/satellite/${path}&apiKey=${N2YO_KEY}`;
}

// ─── DATA STORE ────────────────────────────────────────────────────────────
const state = {
  visibleSats:    [],   // list from N2YO above-horizon query
  issPosition:    null, // from Open-Notify
  satPositions:   {},   // NORAD_ID → latest position object
  history: {
    visible_count: [],  // { t, v } arrays (last 60 points)
    avg_altitude:  [],
    avg_velocity:  [],
    iss_altitude:  [],
  },
  errors: [],
  lastUpdate: null,
};

function pushHistory(key, value) {
  const MAX = 60;
  state.history[key].push({ t: Date.now(), v: value });
  if (state.history[key].length > MAX) state.history[key].shift();
}

// ─── FETCHERS ──────────────────────────────────────────────────────────────

/** Fetch satellites visible from observer location using N2YO */
async function fetchVisibleSats() {
  try {
    const url = n2yoUrl(
      `above/${OBSERVER.lat}/${OBSERVER.lng}/${OBSERVER.alt}/${SEARCH_RADIUS}/0`
    );
    const data = await fetchJSON(url);
    if (data.above) {
      state.visibleSats = data.above;
      pushHistory('visible_count', data.above.length);

      const alts = data.above.map(s => s.satlat ? null : null); // satalt not in above
      // N2YO /above returns: satname, satid, intDesignator, launchDate, satlat, satlng, satalt
      const validAlts = data.above.filter(s => s.satalt).map(s => s.satalt);
      if (validAlts.length) {
        pushHistory('avg_altitude', validAlts.reduce((a,b)=>a+b,0)/validAlts.length);
      }
      return data;
    }
  } catch (e) {
    state.errors.push({ t: Date.now(), msg: 'visibleSats: ' + e.message });
    // Keep errors array small
    if (state.errors.length > 20) state.errors.shift();
    console.warn('[N2YO visible]', e.message);
  }
  return null;
}

/** Fetch ISS position from Open-Notify (no API key needed) */
async function fetchISS() {
  try {
    const data = await fetchJSON('http://api.open-notify.org/iss-now.json');
    if (data.iss_position) {
      state.issPosition = {
        lat: parseFloat(data.iss_position.latitude),
        lng: parseFloat(data.iss_position.longitude),
        timestamp: data.timestamp,
      };
      return data;
    }
  } catch (e) {
    state.errors.push({ t: Date.now(), msg: 'ISS: ' + e.message });
    if (state.errors.length > 20) state.errors.shift();
    console.warn('[Open-Notify ISS]', e.message);
  }
  return null;
}

/** Fetch positions for tracked satellites via N2YO /positions */
async function fetchSatPositions() {
  for (const sat of TRACKED_SATS) {
    try {
      const url = n2yoUrl(
        `positions/${sat.id}/${OBSERVER.lat}/${OBSERVER.lng}/${OBSERVER.alt}/1`
      );
      const data = await fetchJSON(url);
      if (data.positions && data.positions[0]) {
        const p = data.positions[0];
        state.satPositions[sat.id] = {
          name: sat.name,
          id: sat.id,
          lat: p.satlatitude,
          lng: p.satlongitude,
          alt: p.sataltitude,       // km
          azimuth: p.azimuth,
          elevation: p.elevation,
          ra: p.ra,
          dec: p.dec,
          timestamp: p.timestamp,
          eclipsed: p.eclipsed,
        };

        // Track ISS altitude history
        if (sat.id === 25544) {
          pushHistory('iss_altitude', p.sataltitude);
          pushHistory('avg_velocity', calcVelocity(p.sataltitude));
        }
      }
    } catch (e) {
      console.warn(`[N2YO pos ${sat.id}]`, e.message);
    }
    // Stagger requests to avoid hitting rate limits
    await new Promise(r => setTimeout(r, 500));
  }
}

/** Rough orbital velocity estimate from altitude (km) using vis-viva */
function calcVelocity(altKm) {
  const R = 6371;   // Earth radius km
  const GM = 398600.4418; // km³/s²
  const r = R + altKm;
  return Math.sqrt(GM / r); // km/s
}

// ─── HTTP SERVER (SERVES HTML + WEBSOCKET) ─────────────────────────────────
const server = http.createServer((req, res) => {
  // Serve the dashboard HTML on root path
  if (req.url === '/' || req.url === '/index.html') {
    fs.readFile(path.join(__dirname, 'dashboard.html'), (err, data) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Error loading dashboard');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(data);
    });
  } 
  // Health check endpoint
  else if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', clients: wss.clients.size }));
  }
  // Default: redirect to root
  else {
    res.writeHead(302, { 'Location': '/' });
    res.end();
  }
});

const wss = new WebSocket.Server({ server });

function broadcast(type, payload) {
  const msg = JSON.stringify({ type, payload, ts: Date.now() });
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) client.send(msg);
  });
}

wss.on('connection', (ws, req) => {
  console.log(`[WS] Client connected (total: ${wss.clients.size})`);

  // Send full state snapshot on connect
  ws.send(JSON.stringify({ type: 'snapshot', payload: state, ts: Date.now() }));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);
      // Client can request a fresh snapshot
      if (msg.type === 'request_snapshot') {
        ws.send(JSON.stringify({ type: 'snapshot', payload: state, ts: Date.now() }));
      }
    } catch {}
  });

  ws.on('close', () => console.log(`[WS] Client disconnected (total: ${wss.clients.size})`));
});

// ─── POLLING LOOPS ─────────────────────────────────────────────────────────

// ISS – every 5 s
setInterval(async () => {
  await fetchISS();
  state.lastUpdate = Date.now();
  broadcast('iss_update', { issPosition: state.issPosition });
}, ISS_POLL_MS);

// Visible satellites – every 10 s
setInterval(async () => {
  await fetchVisibleSats();
  state.lastUpdate = Date.now();
  broadcast('visible_update', {
    visibleSats:  state.visibleSats,
    history:      state.history,
  });
}, VISIBLE_POLL_MS);

// Individual positions – every 10 s (staggered)
setInterval(async () => {
  await fetchSatPositions();
  state.lastUpdate = Date.now();
  broadcast('positions_update', {
    satPositions: state.satPositions,
    history:      state.history,
  });
}, POSITIONS_POLL_MS);

// ─── BOOT ──────────────────────────────────────────────────────────────────
async function boot() {
  console.log('🛰️  Satellite Monitor Server starting...');
  console.log(`📍 Observer: ${OBSERVER.name} (${OBSERVER.lat}, ${OBSERVER.lng})`);
  console.log(`🔑 N2YO key: ${N2YO_KEY === 'YOUR_N2YO_API_KEY' ? '⚠️  NOT SET – set N2YO_API_KEY env var' : '✅ set'}`);

  // Initial data fetch before accepting connections
  await fetchISS();
  await fetchVisibleSats();
  await fetchSatPositions();
  state.lastUpdate = Date.now();

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Server listening on port ${PORT}`);
    console.log(`📊 Dashboard: Open the forwarded port URL in your browser`);
    console.log(`🩺 Health check: /health`);
  });
}

boot().catch(console.error);