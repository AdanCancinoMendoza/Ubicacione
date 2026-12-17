'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_PIN = (process.env.ADMIN_PIN || '').trim();
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TRAIL_POINTS = 150;
const ONLINE_THRESHOLD_MS = 45 * 1000;
const IDLE_THRESHOLD_MS = 180 * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const DEFAULT_COLORS = [
  '#2563eb',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#06b6d4',
  '#ec4899',
  '#f97316',
];

// --- Utilities ---

function slugify(str) {
  return String(str || 'bus')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 18) || 'bus';
}

function generateId() {
  return crypto.randomBytes(6).toString('hex');
}

function generateToken(name) {
  const prefix = slugify(name);
  const rand = crypto.randomBytes(5).toString('hex');
  return `${prefix}-${rand}`;
}

function sanitizeText(val, maxLen = 80) {
  return String(val || '').trim().slice(0, maxLen);
}

function sanitizeColor(val, fallbackIndex = 0) {
  const str = String(val || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(str)) return str;
  return DEFAULT_COLORS[fallbackIndex % DEFAULT_COLORS.length];
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeStatus(bus, now = Date.now()) {
  if (!bus.active || !bus.location || !bus.lastSeen) return 'offline';
  const elapsed = now - bus.lastSeen;
  if (elapsed <= ONLINE_THRESHOLD_MS) return 'online';
  if (elapsed <= IDLE_THRESHOLD_MS) return 'idle';
  return 'offline';
}

function serializeBus(bus, now = Date.now()) {
  return {
    id: bus.id,
    name: bus.name,
    route: bus.route,
    plate: bus.plate,
    driverName: bus.driverName,
    color: bus.color,
    token: bus.token,
    active: bus.active,
    status: computeStatus(bus, now),
    location: bus.location || null,
    lastSeen: bus.lastSeen || null,
    battery: bus.battery ?? null,
    trail: Array.isArray(bus.trail) ? bus.trail : [],
    createdAt: bus.createdAt,
  };
}

// --- Persistence ---

class BusStore {
  constructor(storePath) {
    this.storePath = storePath;
    this.buses = new Map();
    this.saveTimer = null;
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.storePath)) {
        const raw = fs.readFileSync(this.storePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.buses)) {
          for (const b of parsed.buses) {
            if (b && b.id && b.token) {
              this.buses.set(b.id, {
                id: b.id,
                name: sanitizeText(b.name, 60) || 'Autobús',
                route: sanitizeText(b.route, 80),
                plate: sanitizeText(b.plate, 30),
                driverName: sanitizeText(b.driverName, 60),
                color: sanitizeColor(b.color),
                token: String(b.token),
                active: Boolean(b.active),
                location: b.location || null,
                lastSeen: b.lastSeen || null,
                battery: b.battery ?? null,
                trail: Array.isArray(b.trail) ? b.trail.slice(-MAX_TRAIL_POINTS) : [],
                createdAt: b.createdAt || Date.now(),
              });
            }
          }
          return;
        }
      }
    } catch (err) {
      console.error('Error leyendo store.json, inicializando nuevo:', err.message);
    }

    // First run seed: 2 ready-to-use buses so the panel is immediately useful
    const now = Date.now();
    const seeds = [
      {
        name: 'Autobús 01',
        route: 'Ruta Centro - Norte',
        plate: 'ABC-101',
        driverName: 'Chofer 1',
        color: '#2563eb',
      },
      {
        name: 'Autobús 02',
        route: 'Ruta Sur - Terminal',
        plate: 'XYZ-202',
        driverName: 'Chofer 2',
        color: '#10b981',
      },
    ];
    for (const seed of seeds) {
      const id = generateId();
      this.buses.set(id, {
        id,
        ...seed,
        token: generateToken(seed.name),
        active: false,
        location: null,
        lastSeen: null,
        battery: null,
        trail: [],
        createdAt: now,
      });
    }
    this.saveNow();
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 300);
  }

  saveNow() {
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      const payload = JSON.stringify(
        {
          version: 1,
          updatedAt: Date.now(),
          buses: Array.from(this.buses.values()),
        },
        null,
        2
      );
      const tmpPath = `${this.storePath}.tmp`;
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, this.storePath);
    } catch (err) {
      console.error('Error guardando store.json:', err.message);
    }
  }

  list() {
    const now = Date.now();
    return Array.from(this.buses.values())
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((b) => serializeBus(b, now));
  }

  getById(id) {
    return this.buses.get(id) || null;
  }

  getByToken(token) {
    for (const bus of this.buses.values()) {
      if (bus.token === token) return bus;
    }
    return null;
  }

  create(data) {
    const name = sanitizeText(data.name, 60);
    if (!name) {
      throw new Error('El nombre de la unidad es obligatorio');
    }
    const id = generateId();
    const bus = {
      id,
      name,
      route: sanitizeText(data.route, 80),
      plate: sanitizeText(data.plate, 30),
      driverName: sanitizeText(data.driverName, 60),
      color: sanitizeColor(data.color, this.buses.size),
      token: generateToken(name),
      active: false,
      location: null,
      lastSeen: null,
      battery: null,
      trail: [],
      createdAt: Date.now(),
    };
    this.buses.set(id, bus);
    this.scheduleSave();
    return bus;
  }

  update(id, data) {
    const bus = this.buses.get(id);
    if (!bus) return null;
    if (data.name !== undefined) {
      const name = sanitizeText(data.name, 60);
      if (!name) throw new Error('El nombre de la unidad no puede estar vacío');
      bus.name = name;
    }
    if (data.route !== undefined) bus.route = sanitizeText(data.route, 80);
    if (data.plate !== undefined) bus.plate = sanitizeText(data.plate, 30);
    if (data.driverName !== undefined) bus.driverName = sanitizeText(data.driverName, 60);
    if (data.color !== undefined) bus.color = sanitizeColor(data.color);
    if (data.regenerateToken === true) {
      bus.token = generateToken(bus.name);
    }
    this.scheduleSave();
    return bus;
  }

  delete(id) {
    const existed = this.buses.delete(id);
    if (existed) this.scheduleSave();
    return existed;
  }

  clearTrail(id) {
    const bus = this.buses.get(id);
    if (!bus) return null;
    bus.trail = bus.location ? [[bus.location.lat, bus.location.lng, bus.lastSeen || Date.now()]] : [];
    this.scheduleSave();
    return bus;
  }

  updateLocation(token, payload) {
    const bus = this.getByToken(token);
    if (!bus) return null;

    const lat = Number(payload.lat);
    const lng = Number(payload.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw new Error('Coordenadas GPS inválidas');
    }

    const now = Date.now();
    const accuracy = Number.isFinite(Number(payload.accuracy)) ? Math.max(0, Math.round(Number(payload.accuracy))) : null;
    const speedRaw = payload.speed !== null && payload.speed !== undefined ? Number(payload.speed) : null;
    const speedKmh = Number.isFinite(speedRaw) && speedRaw >= 0 ? Math.round(speedRaw * 3.6 * 10) / 10 : null;
    const headingRaw = payload.heading !== null && payload.heading !== undefined ? Number(payload.heading) : null;
    const heading = Number.isFinite(headingRaw) && headingRaw >= 0 && headingRaw <= 360 ? Math.round(headingRaw) : null;
    const batteryRaw = payload.battery !== null && payload.battery !== undefined ? Number(payload.battery) : null;
    const battery = Number.isFinite(batteryRaw) && batteryRaw >= 0 && batteryRaw <= 100 ? Math.round(batteryRaw) : bus.battery;

    // Fallback speed estimation if browser doesn't report speed
    let computedSpeed = speedKmh;
    if (computedSpeed === null && bus.location && bus.lastSeen) {
      const dtSec = (now - bus.lastSeen) / 1000;
      if (dtSec >= 1 && dtSec <= 60) {
        const distM = haversineMeters(bus.location.lat, bus.location.lng, lat, lng);
        if (distM > 3) {
          const est = (distM / dtSec) * 3.6;
          if (est <= 160) computedSpeed = Math.round(est * 10) / 10;
        } else {
          computedSpeed = 0;
        }
      }
    }

    bus.location = {
      lat: Math.round(lat * 1e6) / 1e6,
      lng: Math.round(lng * 1e6) / 1e6,
      accuracy,
      speedKmh: computedSpeed,
      heading,
    };
    bus.active = true;
    bus.lastSeen = now;
    bus.battery = battery;

    // Append to trail if moved >= 8m or first point or > 60s
    const lastPoint = bus.trail[bus.trail.length - 1];
    let shouldPush = false;
    if (!lastPoint) {
      shouldPush = true;
    } else {
      const dist = haversineMeters(lastPoint[0], lastPoint[1], bus.location.lat, bus.location.lng);
      const dt = now - (lastPoint[2] || 0);
      if (dist >= 8 || dt >= 60000) {
        shouldPush = true;
      }
    }
    if (shouldPush) {
      bus.trail.push([bus.location.lat, bus.location.lng, now]);
      if (bus.trail.length > MAX_TRAIL_POINTS) {
        bus.trail = bus.trail.slice(-MAX_TRAIL_POINTS);
      }
    }

    this.scheduleSave();
    return bus;
  }

  stopTracking(token) {
    const bus = this.getByToken(token);
    if (!bus) return null;
    bus.active = false;
    this.scheduleSave();
    return bus;
  }
}

// --- HTTP Helpers ---

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Payload demasiado grande'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(res, filePath) {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(PUBLIC_DIR))) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Archivo no encontrado');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(content);
  });
}

// --- Server Factory ---

function createApp(options = {}) {
  const storePath = options.storePath || STORE_FILE;
  const adminPin = options.adminPin !== undefined ? String(options.adminPin).trim() : ADMIN_PIN;
  const store = new BusStore(storePath);
  const sseClients = new Set();
  const lastBroadcastStatus = new Map();

  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function isAdminAuthorized(req, urlObj) {
    if (!adminPin) return true;
    const headerPin = req.headers['x-admin-pin'];
    const queryPin = urlObj.searchParams.get('pin');
    return headerPin === adminPin || queryPin === adminPin;
  }

  // Heartbeat & status transition checker
  const statusInterval = setInterval(() => {
    const now = Date.now();
    for (const bus of store.buses.values()) {
      const currentStatus = computeStatus(bus, now);
      const prevStatus = lastBroadcastStatus.get(bus.id);
      if (prevStatus && prevStatus !== currentStatus) {
        broadcast('bus_update', serializeBus(bus, now));
      }
      lastBroadcastStatus.set(bus.id, currentStatus);
    }
    // Keep SSE connections alive through proxies/tunnels
    for (const res of sseClients) {
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 15000);
  statusInterval.unref();

  const server = http.createServer(async (req, res) => {
    // Basic CORS headers in case panel/driver are proxied
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(urlObj.pathname);
    const method = req.method.toUpperCase();

    try {
      // --- Health check ---
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          buses: store.buses.size,
          sseClients: sseClients.size,
          pinProtected: Boolean(adminPin),
        });
      }

      // --- Auth check ---
      if (method === 'GET' && pathname === '/api/auth/status') {
        return sendJson(res, 200, {
          pinRequired: Boolean(adminPin),
          authorized: isAdminAuthorized(req, urlObj),
        });
      }

      // --- Driver endpoints (Public, token-authenticated) ---
      const driverMatch = pathname.match(/^\/api\/driver\/([^/]+)(\/location|\/stop)?$/);
      if (driverMatch) {
        const token = driverMatch[1];
        const action = driverMatch[2] || '';

        if (method === 'GET' && action === '') {
          const bus = store.getByToken(token);
          if (!bus) return sendJson(res, 404, { error: 'Enlace de autobús no válido o eliminado' });
          return sendJson(res, 200, {
            id: bus.id,
            name: bus.name,
            route: bus.route,
            plate: bus.plate,
            driverName: bus.driverName,
            color: bus.color,
          });
        }

        if (method === 'POST' && action === '/location') {
          const body = await readBody(req);
          const bus = store.updateLocation(token, body);
          if (!bus) return sendJson(res, 404, { error: 'Enlace de autobús no válido' });
          const serialized = serializeBus(bus);
          lastBroadcastStatus.set(bus.id, serialized.status);
          broadcast('bus_update', serialized);
          return sendJson(res, 200, { ok: true, receivedAt: bus.lastSeen });
        }

        if (method === 'POST' && action === '/stop') {
          const bus = store.stopTracking(token);
          if (!bus) return sendJson(res, 404, { error: 'Enlace de autobús no válido' });
          const serialized = serializeBus(bus);
          lastBroadcastStatus.set(bus.id, serialized.status);
          broadcast('bus_update', serialized);
          return sendJson(res, 200, { ok: true });
        }
      }

      // --- Admin SSE stream ---
      if (method === 'GET' && pathname === '/api/stream') {
        if (!isAdminAuthorized(req, urlObj)) {
          return sendJson(res, 401, { error: 'PIN de administrador requerido' });
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        sseClients.add(res);
        res.write(`event: snapshot\ndata: ${JSON.stringify({ buses: store.list() })}\n\n`);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      // --- Admin Bus CRUD API ---
      if (pathname === '/api/buses') {
        if (!isAdminAuthorized(req, urlObj)) {
          return sendJson(res, 401, { error: 'PIN de administrador requerido' });
        }
        if (method === 'GET') {
          return sendJson(res, 200, { buses: store.list() });
        }
        if (method === 'POST') {
          const body = await readBody(req);
          const bus = store.create(body);
          const serialized = serializeBus(bus);
          lastBroadcastStatus.set(bus.id, serialized.status);
          broadcast('bus_created', serialized);
          return sendJson(res, 201, { bus: serialized });
        }
      }

      const busIdMatch = pathname.match(/^\/api\/buses\/([^/]+)(\/clear-trail)?$/);
      if (busIdMatch) {
        if (!isAdminAuthorized(req, urlObj)) {
          return sendJson(res, 401, { error: 'PIN de administrador requerido' });
        }
        const id = busIdMatch[1];
        const action = busIdMatch[2] || '';

        if (method === 'PUT' && action === '') {
          const body = await readBody(req);
          const bus = store.update(id, body);
          if (!bus) return sendJson(res, 404, { error: 'Autobús no encontrado' });
          const serialized = serializeBus(bus);
          broadcast('bus_update', serialized);
          return sendJson(res, 200, { bus: serialized });
        }

        if (method === 'DELETE' && action === '') {
          const deleted = store.delete(id);
          if (!deleted) return sendJson(res, 404, { error: 'Autobús no encontrado' });
          lastBroadcastStatus.delete(id);
          broadcast('bus_deleted', { id });
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'POST' && action === '/clear-trail') {
          const bus = store.clearTrail(id);
          if (!bus) return sendJson(res, 404, { error: 'Autobús no encontrado' });
          const serialized = serializeBus(bus);
          broadcast('bus_update', serialized);
          return sendJson(res, 200, { bus: serialized });
        }
      }

      // --- Clean Driver URL: /c/<token> ---
      if (method === 'GET' && /^\/c\/[^/]+\/?$/.test(pathname)) {
        return serveStaticFile(res, path.join(PUBLIC_DIR, 'driver.html'));
      }

      // --- Static files ---
      if (method === 'GET') {
        const relPath = pathname === '/' ? '/index.html' : pathname;
        return serveStaticFile(res, path.join(PUBLIC_DIR, relPath));
      }

      sendJson(res, 404, { error: 'Ruta no encontrada' });
    } catch (err) {
      sendJson(res, 400, { error: err.message || 'Error en la solicitud' });
    }
  });

  server.on('close', () => {
    clearInterval(statusInterval);
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    store.saveNow();
  });

  return { server, store };
}

if (require.main === module) {
  const { server } = createApp();
  server.listen(PORT, HOST, () => {
    console.log(`\n🚌 Panel de Rastreo de Autobuses activo!`);
    console.log(`   Panel Administrador : http://localhost:${PORT}`);
    console.log(`   Estado API          : http://localhost:${PORT}/api/health`);
    if (ADMIN_PIN) {
      console.log(`   Protección PIN      : Activada`);
    }
    console.log(`\n   Tip: Para que tus choferes abran el link desde sus celulares`);
    console.log(`   en la calle, expón este servidor con HTTPS gratuito (ver README.md).\n`);
  });
}

module.exports = { createApp };
