'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_TRAIL_POINTS = 150;
const MAX_DRIVER_SESSIONS = 300;
const MAX_LOGIN_HISTORY = 200;
const ONLINE_THRESHOLD_MS = 45 * 1000;
const IDLE_THRESHOLD_MS = 180 * 1000;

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
  return `${slugify(name)}-${crypto.randomBytes(5).toString('hex')}`;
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

function createSeedBuses() {
  const now = Date.now();
  return [
    {
      id: generateId(),
      name: 'Autobús 01',
      route: 'Ruta Centro - Norte',
      plate: 'ABC-101',
      driverName: 'Chofer 1',
      color: '#2563eb',
      token: generateToken('Autobús 01'),
      active: false,
      location: null,
      lastSeen: null,
      battery: null,
      trail: [],
      totalActiveMs: 0,
      currentSession: null,
      createdAt: now,
    },
    {
      id: generateId(),
      name: 'Autobús 02',
      route: 'Ruta Sur - Terminal',
      plate: 'XYZ-202',
      driverName: 'Chofer 2',
      color: '#10b981',
      token: generateToken('Autobús 02'),
      active: false,
      location: null,
      lastSeen: null,
      battery: null,
      trail: [],
      totalActiveMs: 0,
      currentSession: null,
      createdAt: now + 1,
    },
  ];
}

// --- Shared Bus Domain Helpers ---

class BaseStore {
  getCurrentSessionDurationMs(bus, now = Date.now()) {
    if (!bus.currentSession) return 0;
    const endRef = bus.active
      ? Math.min(now, (bus.lastSeen || now) + ONLINE_THRESHOLD_MS)
      : bus.currentSession.lastPingAt || now;
    return Math.max(0, endRef - bus.currentSession.startedAt);
  }

  getBusTodayActiveMs(bus, driverSessions, now = Date.now()) {
    const startOfToday = getStartOfToday(now);
    let total = 0;

    for (const s of driverSessions) {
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

  serializeBus(bus, driverSessions = [], now = Date.now()) {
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
      todayActiveMs: this.getBusTodayActiveMs(bus, driverSessions, now),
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

  buildFinalizedSessionRecord(bus, reason = 'detenido', endTimestamp = null) {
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
    bus.currentSession = null;
    bus.active = false;
    return record;
  }

  applyLocationUpdate(bus, payload, now = Date.now()) {
    const lat = Number(payload.lat);
    const lng = Number(payload.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw new Error('Coordenadas GPS inválidas');
    }

    const accuracy = Number.isFinite(Number(payload.accuracy)) ? Math.max(0, Math.round(Number(payload.accuracy))) : null;
    const speedRaw = payload.speed !== null && payload.speed !== undefined ? Number(payload.speed) : null;
    const speedKmh = Number.isFinite(speedRaw) && speedRaw >= 0 ? Math.round(speedRaw * 3.6 * 10) / 10 : null;
    const headingRaw = payload.heading !== null && payload.heading !== undefined ? Number(payload.heading) : null;
    const heading = Number.isFinite(headingRaw) && headingRaw >= 0 && headingRaw <= 360 ? Math.round(headingRaw) : null;
    const batteryRaw = payload.battery !== null && payload.battery !== undefined ? Number(payload.battery) : null;
    const battery = Number.isFinite(batteryRaw) && batteryRaw >= 0 && batteryRaw <= 100 ? Math.round(batteryRaw) : bus.battery;

    let finalizedRecord = null;
    if (bus.currentSession && bus.lastSeen && now - bus.lastSeen > IDLE_THRESHOLD_MS) {
      finalizedRecord = this.buildFinalizedSessionRecord(bus, 'sin señal', bus.lastSeen);
    }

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

    return { finalizedRecord };
  }

  buildActivityReport(buses, driverSessions, loginHistory, now = Date.now()) {
    const serialized = buses
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((b) => this.serializeBus(b, driverSessions, now));

    const busesSummary = serialized.map((b) => {
      const past = driverSessions.filter((s) => s.busId === b.id);
      const pastDist = past.reduce((acc, s) => acc + (s.distanceKm || 0), 0);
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
        sessionsCount: past.length + (b.currentSession ? 1 : 0),
        lastSeen: b.lastSeen,
      };
    });

    const activeSessions = [];
    for (const bus of buses) {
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

    const sortedPast = driverSessions.slice().sort((a, b) => b.startedAt - a.startedAt);
    const sortedLogins = loginHistory.slice().sort((a, b) => b.timestamp - a.timestamp);

    return {
      busesSummary,
      driverSessions: [...activeSessions, ...sortedPast].slice(0, 150),
      loginHistory: sortedLogins.slice(0, 100),
    };
  }
}

// --- 1. Local JSON File Storage (Local / Render / Fallback) ---

class FileStorage extends BaseStore {
  constructor(storePath) {
    super();
    this.type = 'file';
    this.persistent = !Boolean(process.env.VERCEL);
    this.storePath = storePath;
    this.buses = new Map();
    this.driverSessions = [];
    this.loginHistory = [];
    this.saveTimer = null;
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.storePath)) {
        const raw = fs.readFileSync(this.storePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.driverSessions)) {
          this.driverSessions = parsed.driverSessions.slice(-MAX_DRIVER_SESSIONS);
        }
        if (Array.isArray(parsed.loginHistory)) {
          this.loginHistory = parsed.loginHistory.slice(-MAX_LOGIN_HISTORY);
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

    for (const seed of createSeedBuses()) {
      this.buses.set(seed.id, seed);
    }
    this.saveNow();
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 250);
    this.saveTimer.unref();
  }

  saveNow() {
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      const payload = JSON.stringify(
        {
          version: 3,
          updatedAt: Date.now(),
          buses: Array.from(this.buses.values()),
          driverSessions: this.driverSessions.slice(-MAX_DRIVER_SESSIONS),
          loginHistory: this.loginHistory.slice(-MAX_LOGIN_HISTORY),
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

  async countBuses() {
    return this.buses.size;
  }

  async listBuses(now = Date.now()) {
    await this.closeExpiredSessions(now);
    return Array.from(this.buses.values())
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((b) => this.serializeBus(b, this.driverSessions, now));
  }

  async getBusByToken(token) {
    for (const bus of this.buses.values()) {
      if (bus.token === token) return bus;
    }
    return null;
  }

  async createBus(data) {
    const name = sanitizeText(data.name, 60);
    if (!name) throw new Error('El nombre de la unidad es obligatorio');
    const bus = {
      id: generateId(),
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
    this.buses.set(bus.id, bus);
    this.scheduleSave();
    return this.serializeBus(bus, this.driverSessions);
  }

  async updateBus(id, data) {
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
    if (data.regenerateToken === true) bus.token = generateToken(bus.name);
    this.scheduleSave();
    return this.serializeBus(bus, this.driverSessions);
  }

  async deleteBus(id) {
    const bus = this.buses.get(id);
    if (!bus) return false;
    if (bus.currentSession) {
      const rec = this.buildFinalizedSessionRecord(bus, 'unidad eliminada');
      if (rec) this.driverSessions.push(rec);
    }
    this.buses.delete(id);
    this.scheduleSave();
    return true;
  }

  async clearTrail(id) {
    const bus = this.buses.get(id);
    if (!bus) return null;
    bus.trail = bus.location ? [[bus.location.lat, bus.location.lng, bus.lastSeen || Date.now()]] : [];
    this.scheduleSave();
    return this.serializeBus(bus, this.driverSessions);
  }

  async updateLocation(token, payload) {
    const bus = await this.getBusByToken(token);
    if (!bus) return null;
    const now = Date.now();
    const { finalizedRecord } = this.applyLocationUpdate(bus, payload, now);
    if (finalizedRecord) {
      this.driverSessions.push(finalizedRecord);
      if (this.driverSessions.length > MAX_DRIVER_SESSIONS) {
        this.driverSessions = this.driverSessions.slice(-MAX_DRIVER_SESSIONS);
      }
    }
    this.scheduleSave();
    return this.serializeBus(bus, this.driverSessions, now);
  }

  async stopTracking(token) {
    const bus = await this.getBusByToken(token);
    if (!bus) return null;
    const now = Date.now();
    if (bus.currentSession) {
      const rec = this.buildFinalizedSessionRecord(bus, 'finalizado por chofer', now);
      if (rec) {
        this.driverSessions.push(rec);
        if (this.driverSessions.length > MAX_DRIVER_SESSIONS) {
          this.driverSessions = this.driverSessions.slice(-MAX_DRIVER_SESSIONS);
        }
      }
    } else {
      bus.active = false;
    }
    this.scheduleSave();
    return this.serializeBus(bus, this.driverSessions, now);
  }

  async closeExpiredSessions(now = Date.now()) {
    const changed = [];
    for (const bus of this.buses.values()) {
      if (bus.currentSession && bus.lastSeen && now - bus.lastSeen > IDLE_THRESHOLD_MS) {
        const rec = this.buildFinalizedSessionRecord(bus, 'pérdida de señal', bus.lastSeen);
        if (rec) {
          this.driverSessions.push(rec);
          if (this.driverSessions.length > MAX_DRIVER_SESSIONS) {
            this.driverSessions = this.driverSessions.slice(-MAX_DRIVER_SESSIONS);
          }
        }
        changed.push(this.serializeBus(bus, this.driverSessions, now));
      }
    }
    if (changed.length > 0) this.scheduleSave();
    return changed;
  }

  async recordLogin({ username, success, ip, userAgent, reason = '' }) {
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

  async getActivityReport(now = Date.now()) {
    await this.closeExpiredSessions(now);
    return this.buildActivityReport(
      Array.from(this.buses.values()),
      this.driverSessions,
      this.loginHistory,
      now
    );
  }
}

// --- 2. Upstash Redis REST Storage (100% Free Permanent Storage on Vercel) ---

class UpstashStorage extends BaseStore {
  constructor({ url, token }) {
    super();
    this.type = 'upstash';
    this.persistent = true;
    this.url = url.replace(/\/+$/, '');
    this.token = token;
    this.seeded = false;
  }

  async cmd(...args) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Upstash error ${res.status}: ${txt.slice(0, 120)}`);
    }
    const data = await res.json();
    if (data.error) throw new Error(`Upstash Redis error: ${data.error}`);
    return data.result;
  }

  async ensureSeeded() {
    if (this.seeded) return;
    const initFlag = await this.cmd('GET', 'bustrack:initialized');
    if (initFlag) {
      this.seeded = true;
      return;
    }
    const existing = await this.cmd('HLEN', 'bustrack:buses');
    if (!existing || Number(existing) === 0) {
      for (const seed of createSeedBuses()) {
        await this.cmd('HSET', 'bustrack:buses', seed.id, JSON.stringify(seed));
        await this.cmd('HSET', 'bustrack:tokens', seed.token, seed.id);
      }
    }
    await this.cmd('SET', 'bustrack:initialized', '1');
    this.seeded = true;
  }

  async getAllRawBuses() {
    await this.ensureSeeded();
    const raw = await this.cmd('HVALS', 'bustrack:buses');
    if (!Array.isArray(raw)) return [];
    const buses = [];
    for (const item of raw) {
      try {
        buses.push(JSON.parse(item));
      } catch {
        // ignore corrupted item
      }
    }
    return buses;
  }

  async getRawBusById(id) {
    await this.ensureSeeded();
    const raw = await this.cmd('HGET', 'bustrack:buses', id);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async getRawDriverSessions() {
    const raw = await this.cmd('LRANGE', 'bustrack:driver_sessions', 0, MAX_DRIVER_SESSIONS - 1);
    if (!Array.isArray(raw)) return [];
    return raw
      .map((x) => {
        try {
          return JSON.parse(x);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  async getRawLoginHistory() {
    const raw = await this.cmd('LRANGE', 'bustrack:login_history', 0, MAX_LOGIN_HISTORY - 1);
    if (!Array.isArray(raw)) return [];
    return raw
      .map((x) => {
        try {
          return JSON.parse(x);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  async pushDriverSession(record) {
    await this.cmd('LPUSH', 'bustrack:driver_sessions', JSON.stringify(record));
    await this.cmd('LTRIM', 'bustrack:driver_sessions', 0, MAX_DRIVER_SESSIONS - 1);
  }

  async countBuses() {
    await this.ensureSeeded();
    const n = await this.cmd('HLEN', 'bustrack:buses');
    return Number(n) || 0;
  }

  async listBuses(now = Date.now()) {
    const [buses, sessions] = await Promise.all([this.getAllRawBuses(), this.getRawDriverSessions()]);
    // Close any expired active sessions cleanly
    for (const bus of buses) {
      if (bus.currentSession && bus.lastSeen && now - bus.lastSeen > IDLE_THRESHOLD_MS) {
        const rec = this.buildFinalizedSessionRecord(bus, 'pérdida de señal', bus.lastSeen);
        if (rec) {
          await this.pushDriverSession(rec);
          sessions.unshift(rec);
        }
        await this.cmd('HSET', 'bustrack:buses', bus.id, JSON.stringify(bus));
      }
    }
    return buses
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((b) => this.serializeBus(b, sessions, now));
  }

  async getBusByToken(token) {
    await this.ensureSeeded();
    const busId = await this.cmd('HGET', 'bustrack:tokens', token);
    if (busId) {
      const found = await this.getRawBusById(busId);
      if (found && found.token === token) return found;
    }
    // Fallback scan in case token index was out of sync
    const all = await this.getAllRawBuses();
    return all.find((b) => b.token === token) || null;
  }

  async createBus(data) {
    await this.ensureSeeded();
    const name = sanitizeText(data.name, 60);
    if (!name) throw new Error('El nombre de la unidad es obligatorio');
    const count = await this.countBuses();
    const bus = {
      id: generateId(),
      name,
      route: sanitizeText(data.route, 80),
      plate: sanitizeText(data.plate, 30),
      driverName: sanitizeText(data.driverName, 60),
      color: sanitizeColor(data.color, count),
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
    await this.cmd('HSET', 'bustrack:buses', bus.id, JSON.stringify(bus));
    await this.cmd('HSET', 'bustrack:tokens', bus.token, bus.id);
    return this.serializeBus(bus, []);
  }

  async updateBus(id, data) {
    const bus = await this.getRawBusById(id);
    if (!bus) return null;
    const oldToken = bus.token;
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
      await this.cmd('HDEL', 'bustrack:tokens', oldToken);
      await this.cmd('HSET', 'bustrack:tokens', bus.token, bus.id);
    }
    await this.cmd('HSET', 'bustrack:buses', bus.id, JSON.stringify(bus));
    const sessions = await this.getRawDriverSessions();
    return this.serializeBus(bus, sessions);
  }

  async deleteBus(id) {
    const bus = await this.getRawBusById(id);
    if (!bus) return false;
    if (bus.currentSession) {
      const rec = this.buildFinalizedSessionRecord(bus, 'unidad eliminada');
      if (rec) await this.pushDriverSession(rec);
    }
    await this.cmd('HDEL', 'bustrack:buses', id);
    await this.cmd('HDEL', 'bustrack:tokens', bus.token);
    return true;
  }

  async clearTrail(id) {
    const bus = await this.getRawBusById(id);
    if (!bus) return null;
    bus.trail = bus.location ? [[bus.location.lat, bus.location.lng, bus.lastSeen || Date.now()]] : [];
    await this.cmd('HSET', 'bustrack:buses', bus.id, JSON.stringify(bus));
    const sessions = await this.getRawDriverSessions();
    return this.serializeBus(bus, sessions);
  }

  async updateLocation(token, payload) {
    const bus = await this.getBusByToken(token);
    if (!bus) return null;
    const now = Date.now();
    const { finalizedRecord } = this.applyLocationUpdate(bus, payload, now);
    if (finalizedRecord) {
      await this.pushDriverSession(finalizedRecord);
    }
    await this.cmd('HSET', 'bustrack:buses', bus.id, JSON.stringify(bus));
    return this.serializeBus(bus, [], now);
  }

  async stopTracking(token) {
    const bus = await this.getBusByToken(token);
    if (!bus) return null;
    const now = Date.now();
    if (bus.currentSession) {
      const rec = this.buildFinalizedSessionRecord(bus, 'finalizado por chofer', now);
      if (rec) await this.pushDriverSession(rec);
    } else {
      bus.active = false;
    }
    await this.cmd('HSET', 'bustrack:buses', bus.id, JSON.stringify(bus));
    return this.serializeBus(bus, [], now);
  }

  async closeExpiredSessions() {
    return [];
  }

  async recordLogin({ username, success, ip, userAgent, reason = '' }) {
    const entry = {
      id: generateId(),
      username: sanitizeText(username, 50) || '(vacío)',
      success: Boolean(success),
      reason: sanitizeText(reason, 80),
      ip: sanitizeText(ip, 64),
      userAgent: sanitizeText(userAgent, 140),
      timestamp: Date.now(),
    };
    await this.cmd('LPUSH', 'bustrack:login_history', JSON.stringify(entry));
    await this.cmd('LTRIM', 'bustrack:login_history', 0, MAX_LOGIN_HISTORY - 1);
    return entry;
  }

  async getActivityReport(now = Date.now()) {
    const [buses, sessions, logins] = await Promise.all([
      this.getAllRawBuses(),
      this.getRawDriverSessions(),
      this.getRawLoginHistory(),
    ]);
    return this.buildActivityReport(buses, sessions, logins, now);
  }

  saveNow() {
    // Upstash writes immediately on every operation
  }
}

function createStorage(options = {}) {
  const restUrl =
    options.upstashUrl ||
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    '';
  const restToken =
    options.upstashToken ||
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    '';

  if (restUrl && restToken) {
    return new UpstashStorage({ url: restUrl.trim(), token: restToken.trim() });
  }

  const defaultDir = process.env.VERCEL
    ? '/tmp/bustrack-data'
    : process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  const storePath = options.storePath || path.join(defaultDir, 'store.json');
  return new FileStorage(storePath);
}

module.exports = {
  createStorage,
  FileStorage,
  UpstashStorage,
  computeStatus,
  ONLINE_THRESHOLD_MS,
  IDLE_THRESHOLD_MS,
};
