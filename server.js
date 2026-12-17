'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_USER = (process.env.ADMIN_USER || 'admin').trim();
const ADMIN_PASS = (process.env.ADMIN_PASS || process.env.ADMIN_PIN || 'admin123').trim();
const SESSION_SECRET = (process.env.SESSION_SECRET || '').trim();
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const KEEP_ALIVE_URL = (process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL || '').trim();
const KEEP_ALIVE_ENABLED = process.env.KEEP_ALIVE_ENABLED !== 'false';
const KEEP_ALIVE_INTERVAL_MS = Math.max(
  60_000,
  (Number(process.env.KEEP_ALIVE_INTERVAL_MIN) || 10) * 60 * 1000
);

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TRAIL_POINTS = 150;
const MAX_DRIVER_SESSIONS = 300;
const MAX_LOGIN_HISTORY = 200;
const ONLINE_THRESHOLD_MS = 45 * 1000;
const IDLE_THRESHOLD_MS = 180 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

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
  return (
    String(str || 'bus')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 18) || 'bus'
  );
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

function getStartOfToday(now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    cookies[key] = val;
  }
  return cookies;
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim().slice(0, 64);
  return String(req.socket?.remoteAddress || 'desconocida').slice(0, 64);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// --- Persistence & Activity Store ---

class BusStore {
  constructor(storePath) {
    this.storePath = storePath;
    this.buses = new Map();
    this.driverSessions = []; // Completed & active bus shift history
    this.loginHistory = []; // Admin login audit log
    this.authSessions = new Map(); // token -> { token, username, createdAt, lastActiveAt, ip, userAgent }
    this.sessionSecret = SESSION_SECRET || crypto.randomBytes(24).toString('hex');
    this.saveTimer = null;
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.storePath)) {
        const raw = fs.readFileSync(this.storePath, 'utf8');
        const parsed = JSON.parse(raw);

        if (!SESSION_SECRET && parsed.sessionSecret) {
          this.sessionSecret = String(parsed.sessionSecret);
        }

        if (Array.isArray(parsed.driverSessions)) {
          this.driverSessions = parsed.driverSessions.slice(-MAX_DRIVER_SESSIONS);
        }

        if (Array.isArray(parsed.loginHistory)) {
          this.loginHistory = parsed.loginHistory.slice(-MAX_LOGIN_HISTORY);
        }

        if (Array.isArray(parsed.authSessions)) {
          const now = Date.now();
          for (const s of parsed.authSessions) {
            if (s && s.token && now - (s.lastActiveAt || s.createdAt) < SESSION_TTL_MS) {
              this.authSessions.set(s.token, s);
            }
          }
        }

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
                totalActiveMs: Number(b.totalActiveMs) || 0,
                currentSession: b.currentSession || null,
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

    // First run seed: 2 ready-to-use buses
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
        totalActiveMs: 0,
        currentSession: null,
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
    this.saveTimer.unref();
  }

  saveNow() {
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      const payload = JSON.stringify(
        {
          version: 2,
          updatedAt: Date.now(),
          sessionSecret: this.sessionSecret,
          buses: Array.from(this.buses.values()),
          driverSessions: this.driverSessions.slice(-MAX_DRIVER_SESSIONS),
          loginHistory: this.loginHistory.slice(-MAX_LOGIN_HISTORY),
          authSessions: Array.from(this.authSessions.values()),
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

  // --- Auth Sessions & Login Audit ---

  recordLogin({ username, success, ip, userAgent, reason = '' }) {
    const entry = {
      id: generateId(),
      username: sanitizeText(username, 50) || '(vacío)',
      success: Boolean(success),
      reason: sanitizeText(reason, 80),
      ip: sanitizeText(ip, 64),
      userAgent: sanitizeText(userAgent, 140),
      timestamp: Date.now(),
    };
    this.loginHistory.push(entry);
    if (this.loginHistory.length > MAX_LOGIN_HISTORY) {
      this.loginHistory = this.loginHistory.slice(-MAX_LOGIN_HISTORY);
    }
    this.scheduleSave();
    return entry;
  }

  createAuthSession({ username, ip, userAgent }) {
    const token = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    const session = {
      token,
      username,
      createdAt: now,
      lastActiveAt: now,
      ip: sanitizeText(ip, 64),
      userAgent: sanitizeText(userAgent, 140),
    };
    this.authSessions.set(token, session);
    this.scheduleSave();
    return session;
  }

  getAuthSession(token) {
    if (!token) return null;
    const session = this.authSessions.get(token);
    if (!session) return null;
    const now = Date.now();
    if (now - (session.lastActiveAt || session.createdAt) > SESSION_TTL_MS) {
      this.authSessions.delete(token);
      this.scheduleSave();
      return null;
    }
    if (now - session.lastActiveAt > 30_000) {
      session.lastActiveAt = now;
      this.scheduleSave();
    }
    return session;
  }

  revokeAuthSession(token) {
    if (!token) return false;
    const existed = this.authSessions.delete(token);
    if (existed) this.scheduleSave();
    return existed;
  }

  // --- Bus Activity & Serialization ---

  getCurrentSessionDurationMs(bus, now = Date.now()) {
    if (!bus.currentSession) return 0;
    const endRef = bus.active ? Math.min(now, (bus.lastSeen || now) + ONLINE_THRESHOLD_MS) : bus.currentSession.lastPingAt || now;
    return Math.max(0, endRef - bus.currentSession.startedAt);
  }

  getBusTodayActiveMs(bus, now = Date.now()) {
    const startOfToday = getStartOfToday(now);
    let total = 0;

    for (const s of this.driverSessions) {
      if (s.busId !== bus.id) continue;
      if ((s.endedAt || s.startedAt) < startOfToday) continue;
      const clampedStart = Math.max(s.startedAt, startOfToday);
      const clampedEnd = Math.max(clampedStart, s.endedAt || s.startedAt);
      total += clampedEnd - clampedStart;
    }

    if (bus.currentSession) {
      const clampedStart = Math.max(bus.currentSession.startedAt, startOfToday);
      const liveEnd = Math.max(clampedStart, Math.min(now, (bus.lastSeen || now) + ONLINE_THRESHOLD_MS));
      total += liveEnd - clampedStart;
    }

    return total;
  }

  serializeBus(bus, now = Date.now()) {
    const status = computeStatus(bus, now);
    const currentDurationMs = bus.currentSession ? this.getCurrentSessionDurationMs(bus, now) : 0;
    return {
      id: bus.id,
      name: bus.name,
      route: bus.route,
      plate: bus.plate,
      driverName: bus.driverName,
      color: bus.color,
      token: bus.token,
      active: bus.active,
      status,
      location: bus.location || null,
      lastSeen: bus.lastSeen || null,
      battery: bus.battery ?? null,
      trail: Array.isArray(bus.trail) ? bus.trail : [],
      totalActiveMs: (bus.totalActiveMs || 0) + currentDurationMs,
      todayActiveMs: this.getBusTodayActiveMs(bus, now),
      currentSession: bus.currentSession
        ? {
            id: bus.currentSession.id,
            startedAt: bus.currentSession.startedAt,
            durationMs: currentDurationMs,
            distanceKm: Math.round((bus.currentSession.distanceMeters || 0) / 10) / 100,
            pings: bus.currentSession.pings || 1,
          }
        : null,
      createdAt: bus.createdAt,
    };
  }

  finalizeDriverSession(bus, reason = 'detenido', endTimestamp = null) {
    if (!bus.currentSession) return null;
    const session = bus.currentSession;
    const endedAt = Math.max(session.startedAt, endTimestamp || session.lastPingAt || Date.now());
    const durationMs = Math.max(0, endedAt - session.startedAt);

    bus.totalActiveMs = (bus.totalActiveMs || 0) + durationMs;
    const record = {
      id: session.id,
      busId: bus.id,
      busName: bus.name,
      route: bus.route,
      driverName: bus.driverName,
      color: bus.color,
      startedAt: session.startedAt,
      endedAt,
      durationMs,
      distanceKm: Math.round((session.distanceMeters || 0) / 10) / 100,
      maxSpeedKmh: session.maxSpeedKmh || 0,
      pings: session.pings || 1,
      reason,
      active: false,
    };

    this.driverSessions.push(record);
    if (this.driverSessions.length > MAX_DRIVER_SESSIONS) {
      this.driverSessions = this.driverSessions.slice(-MAX_DRIVER_SESSIONS);
    }
    bus.currentSession = null;
    bus.active = false;
    this.scheduleSave();
    return record;
  }

  // --- CRUD ---

  list() {
    const now = Date.now();
    return Array.from(this.buses.values())
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((b) => this.serializeBus(b, now));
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
      totalActiveMs: 0,
      currentSession: null,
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
    const bus = this.buses.get(id);
    if (!bus) return false;
    if (bus.currentSession) {
      this.finalizeDriverSession(bus, 'unidad eliminada');
    }
    this.buses.delete(id);
    this.scheduleSave();
    return true;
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

    // Close stale session if inactive > IDLE_THRESHOLD_MS before starting new one
    if (bus.currentSession && bus.lastSeen && now - bus.lastSeen > IDLE_THRESHOLD_MS) {
      this.finalizeDriverSession(bus, 'sin señal', bus.lastSeen);
    }

    // Distance & fallback speed
    let stepDistMeters = 0;
    let computedSpeed = speedKmh;
    if (bus.location && bus.lastSeen) {
      const dtSec = (now - bus.lastSeen) / 1000;
      const distM = haversineMeters(bus.location.lat, bus.location.lng, lat, lng);
      if (dtSec >= 0.5 && dtSec <= 120 && distM >= 3 && distM <= dtSec * 50) {
        stepDistMeters = distM;
      }
      if (computedSpeed === null && dtSec >= 1 && dtSec <= 60) {
        if (distM > 3) {
          const est = (distM / dtSec) * 3.6;
          if (est <= 160) computedSpeed = Math.round(est * 10) / 10;
        } else {
          computedSpeed = 0;
        }
      }
    }

    // Start or update active driver session
    if (!bus.currentSession) {
      bus.currentSession = {
        id: generateId(),
        startedAt: now,
        lastPingAt: now,
        distanceMeters: 0,
        maxSpeedKmh: computedSpeed || 0,
        pings: 1,
      };
    } else {
      bus.currentSession.lastPingAt = now;
      bus.currentSession.pings = (bus.currentSession.pings || 0) + 1;
      bus.currentSession.distanceMeters = (bus.currentSession.distanceMeters || 0) + stepDistMeters;
      if (computedSpeed !== null && computedSpeed > (bus.currentSession.maxSpeedKmh || 0)) {
        bus.currentSession.maxSpeedKmh = computedSpeed;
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

    // Append to trail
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
    if (bus.currentSession) {
      this.finalizeDriverSession(bus, 'finalizado por chofer', Date.now());
    } else {
      bus.active = false;
      this.scheduleSave();
    }
    return bus;
  }

  getActivityReport(now = Date.now()) {
    const busesSummary = this.list().map((b) => {
      const pastCount = this.driverSessions.filter((s) => s.busId === b.id).length;
      const pastDist = this.driverSessions
        .filter((s) => s.busId === b.id)
        .reduce((acc, s) => acc + (s.distanceKm || 0), 0);
      const liveDist = b.currentSession ? b.currentSession.distanceKm : 0;
      return {
        id: b.id,
        name: b.name,
        route: b.route,
        driverName: b.driverName,
        color: b.color,
        status: b.status,
        todayActiveMs: b.todayActiveMs,
        totalActiveMs: b.totalActiveMs,
        totalDistanceKm: Math.round((pastDist + liveDist) * 100) / 100,
        sessionsCount: pastCount + (b.currentSession ? 1 : 0),
        lastSeen: b.lastSeen,
      };
    });

    // Combine live sessions + completed history (newest first)
    const activeSessions = [];
    for (const bus of this.buses.values()) {
      if (bus.currentSession) {
        activeSessions.push({
          id: bus.currentSession.id,
          busId: bus.id,
          busName: bus.name,
          route: bus.route,
          driverName: bus.driverName,
          color: bus.color,
          startedAt: bus.currentSession.startedAt,
          endedAt: null,
          durationMs: this.getCurrentSessionDurationMs(bus, now),
          distanceKm: Math.round((bus.currentSession.distanceMeters || 0) / 10) / 100,
          maxSpeedKmh: bus.currentSession.maxSpeedKmh || 0,
          pings: bus.currentSession.pings || 1,
          reason: 'en curso',
          active: true,
        });
      }
    }

    const allSessions = [...activeSessions, ...this.driverSessions.slice().reverse()].slice(0, 150);

    return {
      busesSummary,
      driverSessions: allSessions,
      loginHistory: this.loginHistory.slice().reverse().slice(0, 100),
      activeAdminSessions: this.authSessions.size,
    };
  }
}

// --- Keep-Alive Helper (Anti-sleep for Render) ---

function pingExternalUrl(targetUrl) {
  return new Promise((resolve) => {
    try {
      const url = new URL('/api/ping', targetUrl);
      const client = url.protocol === 'https:' ? https : http;
      const req = client.get(
        url,
        {
          timeout: 10000,
          headers: { 'User-Agent': 'BusTrack-KeepAlive/1.0' },
        },
        (res) => {
          res.resume();
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode });
        }
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, error: 'timeout' });
      });
      req.on('error', (err) => {
        resolve({ ok: false, error: err.message });
      });
    } catch (err) {
      resolve({ ok: false, error: err.message });
    }
  });
}

// --- HTTP Helpers ---

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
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
  const adminUser = options.adminUser !== undefined ? String(options.adminUser).trim() : ADMIN_USER;
  const adminPass = options.adminPass !== undefined ? String(options.adminPass).trim() : ADMIN_PASS;
  const keepAliveUrl = options.keepAliveUrl !== undefined ? String(options.keepAliveUrl).trim() : KEEP_ALIVE_URL;
  const keepAliveEnabled = options.keepAliveEnabled !== undefined ? Boolean(options.keepAliveEnabled) : KEEP_ALIVE_ENABLED;
  const keepAliveIntervalMs = options.keepAliveIntervalMs || KEEP_ALIVE_INTERVAL_MS;

  const store = new BusStore(storePath);
  const sseClients = new Set();
  const lastBroadcastStatus = new Map();
  const startedAt = Date.now();

  const keepAliveState = {
    enabled: Boolean(keepAliveEnabled && keepAliveUrl),
    targetUrl: keepAliveUrl || null,
    intervalMs: keepAliveIntervalMs,
    pingCount: 0,
    lastPingAt: null,
    lastPingOk: null,
    lastExternalPingAt: null,
  };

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

  function getAuthenticatedSession(req) {
    const cookies = parseCookies(req);
    const cookieToken = cookies.bustrack_session;
    if (cookieToken) {
      const sess = store.getAuthSession(cookieToken);
      if (sess) return sess;
    }
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const bearerToken = authHeader.slice(7).trim();
      const sess = store.getAuthSession(bearerToken);
      if (sess) return sess;
    }
    return null;
  }

  function buildSessionCookie(req, token, maxAgeSec) {
    const isSecure =
      req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
    const parts = [
      `bustrack_session=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAgeSec}`,
    ];
    if (isSecure) parts.push('Secure');
    return parts.join('; ');
  }

  // Heartbeat, session timeout finalizer & status transition checker
  const statusInterval = setInterval(() => {
    const now = Date.now();
    for (const bus of store.buses.values()) {
      // Auto-close driver session if no signal past IDLE_THRESHOLD_MS
      if (bus.currentSession && bus.lastSeen && now - bus.lastSeen > IDLE_THRESHOLD_MS) {
        store.finalizeDriverSession(bus, 'pérdida de señal', bus.lastSeen);
        broadcast('bus_update', store.serializeBus(bus, now));
        lastBroadcastStatus.set(bus.id, 'offline');
        continue;
      }

      const currentStatus = computeStatus(bus, now);
      const prevStatus = lastBroadcastStatus.get(bus.id);
      if (prevStatus && prevStatus !== currentStatus) {
        broadcast('bus_update', store.serializeBus(bus, now));
      }
      lastBroadcastStatus.set(bus.id, currentStatus);
    }

    for (const res of sseClients) {
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 15000);
  statusInterval.unref();

  // Built-in Keep-Alive Self-Pinger (activates automatically on Render via RENDER_EXTERNAL_URL)
  let keepAliveTimer = null;
  if (keepAliveState.enabled) {
    keepAliveTimer = setInterval(async () => {
      const result = await pingExternalUrl(keepAliveUrl);
      keepAliveState.pingCount += 1;
      keepAliveState.lastPingAt = Date.now();
      keepAliveState.lastPingOk = result.ok;
    }, keepAliveIntervalMs);
    keepAliveTimer.unref();
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(urlObj.pathname);
    const method = req.method.toUpperCase();

    try {
      // --- Ultra-fast Keep-Alive Ping Endpoint (public) ---
      if ((method === 'GET' || method === 'HEAD') && pathname === '/api/ping') {
        keepAliveState.lastExternalPingAt = Date.now();
        if (method === 'HEAD') {
          res.writeHead(200, { 'Cache-Control': 'no-store' });
          return res.end();
        }
        return sendJson(res, 200, {
          ok: true,
          pong: true,
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
          now: Date.now(),
        });
      }

      // --- Health check (public, used by Render healthCheckPath) ---
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          startedAt,
          uptimeMs: Date.now() - startedAt,
          buses: store.buses.size,
          sseClients: sseClients.size,
          keepAlive: keepAliveState,
        });
      }

      // --- Auth Endpoints ---
      if (method === 'GET' && pathname === '/api/auth/me') {
        const session = getAuthenticatedSession(req);
        return sendJson(res, 200, {
          authenticated: Boolean(session),
          user: session
            ? {
                username: session.username,
                loginAt: session.createdAt,
                sessionDurationMs: Date.now() - session.createdAt,
              }
            : null,
        });
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readBody(req);
        const username = sanitizeText(body.username, 50);
        const password = String(body.password || '');
        const ip = getClientIp(req);
        const userAgent = req.headers['user-agent'] || '';

        const valid = safeEqual(username, adminUser) && safeEqual(password, adminPass);
        if (!valid) {
          store.recordLogin({
            username,
            success: false,
            ip,
            userAgent,
            reason: 'Credenciales incorrectas',
          });
          return sendJson(res, 401, { error: 'Usuario o contraseña incorrectos' });
        }

        const session = store.createAuthSession({ username, ip, userAgent });
        store.recordLogin({
          username,
          success: true,
          ip,
          userAgent,
          reason: 'Acceso concedido',
        });

        return sendJson(
          res,
          200,
          {
            ok: true,
            user: {
              username: session.username,
              loginAt: session.createdAt,
            },
          },
          {
            'Set-Cookie': buildSessionCookie(req, session.token, Math.floor(SESSION_TTL_MS / 1000)),
          }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const cookies = parseCookies(req);
        if (cookies.bustrack_session) {
          store.revokeAuthSession(cookies.bustrack_session);
        }
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': buildSessionCookie(req, '', 0) }
        );
      }

      // --- Driver endpoints (Public, token-authenticated — drivers never need admin login) ---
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
          const serialized = store.serializeBus(bus);
          lastBroadcastStatus.set(bus.id, serialized.status);
          broadcast('bus_update', serialized);
          return sendJson(res, 200, { ok: true, receivedAt: bus.lastSeen });
        }

        if (method === 'POST' && action === '/stop') {
          const bus = store.stopTracking(token);
          if (!bus) return sendJson(res, 404, { error: 'Enlace de autobús no válido' });
          const serialized = store.serializeBus(bus);
          lastBroadcastStatus.set(bus.id, serialized.status);
          broadcast('bus_update', serialized);
          return sendJson(res, 200, { ok: true });
        }
      }

      // --- Protected Admin Routes ---
      if (pathname.startsWith('/api/')) {
        const session = getAuthenticatedSession(req);
        if (!session) {
          return sendJson(res, 401, { error: 'Debes iniciar sesión para acceder al panel' });
        }

        // SSE Stream
        if (method === 'GET' && pathname === '/api/stream') {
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

        // Activity & Login Audit Report
        if (method === 'GET' && pathname === '/api/activity') {
          const now = Date.now();
          return sendJson(res, 200, {
            ...store.getActivityReport(now),
            server: {
              startedAt,
              uptimeMs: now - startedAt,
              keepAlive: keepAliveState,
            },
            currentUser: {
              username: session.username,
              loginAt: session.createdAt,
              sessionDurationMs: now - session.createdAt,
            },
          });
        }

        // Bus CRUD
        if (pathname === '/api/buses') {
          if (method === 'GET') {
            return sendJson(res, 200, { buses: store.list() });
          }
          if (method === 'POST') {
            const body = await readBody(req);
            const bus = store.create(body);
            const serialized = store.serializeBus(bus);
            lastBroadcastStatus.set(bus.id, serialized.status);
            broadcast('bus_created', serialized);
            return sendJson(res, 201, { bus: serialized });
          }
        }

        const busIdMatch = pathname.match(/^\/api\/buses\/([^/]+)(\/clear-trail)?$/);
        if (busIdMatch) {
          const id = busIdMatch[1];
          const action = busIdMatch[2] || '';

          if (method === 'PUT' && action === '') {
            const body = await readBody(req);
            const bus = store.update(id, body);
            if (!bus) return sendJson(res, 404, { error: 'Autobús no encontrado' });
            const serialized = store.serializeBus(bus);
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
            const serialized = store.serializeBus(bus);
            broadcast('bus_update', serialized);
            return sendJson(res, 200, { bus: serialized });
          }
        }

        return sendJson(res, 404, { error: 'Endpoint no encontrado' });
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
    if (keepAliveTimer) clearInterval(keepAliveTimer);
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
    console.log(`\n🚌 BusTrack — Panel de Rastreo de Autobuses activo!`);
    console.log(`   Panel Administrador : http://localhost:${PORT}`);
    console.log(`   Usuario por defecto : ${ADMIN_USER} (cambia ADMIN_USER / ADMIN_PASS en Render)`);
    console.log(`   Ping Keep-Alive     : http://localhost:${PORT}/api/ping`);
    if (KEEP_ALIVE_ENABLED && KEEP_ALIVE_URL) {
      console.log(`   Auto Keep-Alive     : Activado cada ${Math.round(KEEP_ALIVE_INTERVAL_MS / 60000)} min -> ${KEEP_ALIVE_URL}`);
    } else {
      console.log(`   Auto Keep-Alive     : Se activará automáticamente en Render (RENDER_EXTERNAL_URL)`);
    }
    console.log('');
  });
}

module.exports = { createApp };
