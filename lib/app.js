'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createStorage, computeStatus } = require('./storage');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MAX_BODY_BYTES = 64 * 1024;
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

function sanitizeText(val, maxLen = 80) {
  return String(val || '').trim().slice(0, maxLen);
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

// --- Stateless HMAC-SHA256 Session Cookies (works identically on Local, Render & Vercel Serverless) ---

function signSessionToken(payloadObj, secret) {
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  if (!safeEqual(sig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload || !payload.username || !payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function buildSessionCookie(req, token, maxAgeSec) {
  const isSecure =
    req.headers['x-forwarded-proto'] === 'https' ||
    Boolean(process.env.VERCEL) ||
    Boolean(req.socket?.encrypted);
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
  // Handle Vercel pre-parsed req.body cleanly
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return Promise.resolve(req.body);
    }
    if (typeof req.body === 'string') {
      const trimmed = req.body.trim();
      if (!trimmed) return Promise.resolve({});
      try {
        return Promise.resolve(JSON.parse(trimmed));
      } catch {
        return Promise.reject(new Error('JSON inválido'));
      }
    }
  }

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

function createBusTracker(options = {}) {
  const isServerless =
    options.isServerless !== undefined ? Boolean(options.isServerless) : Boolean(process.env.VERCEL);
  const adminUser =
    options.adminUser !== undefined
      ? String(options.adminUser).trim()
      : (process.env.ADMIN_USER || 'admin').trim();
  const adminPass =
    options.adminPass !== undefined
      ? String(options.adminPass).trim()
      : (process.env.ADMIN_PASS || process.env.ADMIN_PIN || 'admin123').trim();

  // Deterministic fallback secret so stateless cookies remain valid across all Vercel instances
  const sessionSecret =
    (options.sessionSecret || process.env.SESSION_SECRET || '').trim() ||
    crypto.createHash('sha256').update(`bustrack:${adminUser}:${adminPass}:v1`).digest('hex');

  const keepAliveUrl =
    options.keepAliveUrl !== undefined
      ? String(options.keepAliveUrl).trim()
      : (process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL || '').trim();
  const keepAliveEnabled =
    options.keepAliveEnabled !== undefined
      ? Boolean(options.keepAliveEnabled)
      : !isServerless && process.env.KEEP_ALIVE_ENABLED !== 'false';
  const keepAliveIntervalMs =
    options.keepAliveIntervalMs ||
    Math.max(60_000, (Number(process.env.KEEP_ALIVE_INTERVAL_MIN) || 10) * 60 * 1000);

  const storage = options.storage || createStorage(options);
  const sseClients = new Set();
  const lastBroadcastStatus = new Map();
  const startedAt = Date.now();

  const keepAliveState = {
    mode: isServerless ? 'serverless' : 'server',
    storageType: storage.type,
    persistentStorage: Boolean(storage.persistent),
    enabled: Boolean(!isServerless && keepAliveEnabled && keepAliveUrl),
    targetUrl: keepAliveUrl || null,
    intervalMs: keepAliveIntervalMs,
    pingCount: 0,
    lastPingAt: null,
    lastPingOk: null,
    lastExternalPingAt: null,
  };

  function broadcast(event, data) {
    if (sseClients.size === 0) return;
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
      const payload = verifySessionToken(cookieToken, sessionSecret);
      if (payload) return payload;
    }
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const payload = verifySessionToken(authHeader.slice(7).trim(), sessionSecret);
      if (payload) return payload;
    }
    return null;
  }

  // Background intervals only when running as a persistent server (not serverless)
  let statusInterval = null;
  let keepAliveTimer = null;

  if (!isServerless) {
    statusInterval = setInterval(async () => {
      try {
        const now = Date.now();
        const expired = await storage.closeExpiredSessions(now);
        for (const bus of expired) {
          broadcast('bus_update', bus);
          lastBroadcastStatus.set(bus.id, bus.status);
        }
        if (sseClients.size > 0 && storage.buses) {
          for (const bus of storage.buses.values()) {
            const currentStatus = computeStatus(bus, now);
            const prevStatus = lastBroadcastStatus.get(bus.id);
            if (prevStatus && prevStatus !== currentStatus) {
              broadcast('bus_update', storage.serializeBus(bus, storage.driverSessions, now));
            }
            lastBroadcastStatus.set(bus.id, currentStatus);
          }
        }
        for (const res of sseClients) {
          try {
            res.write(': ping\n\n');
          } catch {
            sseClients.delete(res);
          }
        }
      } catch {
        // ignore transient tick errors
      }
    }, 15000);
    statusInterval.unref();

    if (keepAliveState.enabled) {
      keepAliveTimer = setInterval(async () => {
        const result = await pingExternalUrl(keepAliveUrl);
        keepAliveState.pingCount += 1;
        keepAliveState.lastPingAt = Date.now();
        keepAliveState.lastPingOk = result.ok;
      }, keepAliveIntervalMs);
      keepAliveTimer.unref();
    }
  }

  async function handleRequest(req, res) {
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
          mode: isServerless ? 'serverless' : 'server',
          storage: storage.type,
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
          now: Date.now(),
        });
      }

      // --- Health check (public) ---
      if (method === 'GET' && pathname === '/api/health') {
        const count = await storage.countBuses();
        return sendJson(res, 200, {
          ok: true,
          mode: isServerless ? 'serverless' : 'server',
          storageType: storage.type,
          persistentStorage: Boolean(storage.persistent),
          startedAt,
          uptimeMs: Date.now() - startedAt,
          buses: count,
          sseClients: sseClients.size,
          keepAlive: keepAliveState,
        });
      }

      // --- Auth Endpoints ---
      if (method === 'GET' && pathname === '/api/auth/me') {
        const session = getAuthenticatedSession(req);
        return sendJson(res, 200, {
          authenticated: Boolean(session),
          mode: isServerless ? 'serverless' : 'server',
          storageType: storage.type,
          persistentStorage: Boolean(storage.persistent),
          user: session
            ? {
                username: session.username,
                loginAt: session.iat,
                sessionDurationMs: Date.now() - session.iat,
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
          await storage.recordLogin({
            username,
            success: false,
            ip,
            userAgent,
            reason: 'Credenciales incorrectas',
          });
          return sendJson(res, 401, { error: 'Usuario o contraseña incorrectos' });
        }

        const now = Date.now();
        const token = signSessionToken(
          { username, iat: now, exp: now + SESSION_TTL_MS },
          sessionSecret
        );
        await storage.recordLogin({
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
            mode: isServerless ? 'serverless' : 'server',
            storageType: storage.type,
            persistentStorage: Boolean(storage.persistent),
            user: {
              username,
              loginAt: now,
            },
          },
          {
            'Set-Cookie': buildSessionCookie(req, token, Math.floor(SESSION_TTL_MS / 1000)),
          }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': buildSessionCookie(req, '', 0) }
        );
      }

      // --- Driver Endpoints (Public, token-authenticated) ---
      const driverMatch = pathname.match(/^\/api\/driver\/([^/]+)(\/location|\/stop)?$/);
      if (driverMatch) {
        const token = driverMatch[1];
        const action = driverMatch[2] || '';

        if (method === 'GET' && action === '') {
          const bus = await storage.getBusByToken(token);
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
          const bus = await storage.updateLocation(token, body);
          if (!bus) return sendJson(res, 404, { error: 'Enlace de autobús no válido' });
          lastBroadcastStatus.set(bus.id, bus.status);
          broadcast('bus_update', bus);
          return sendJson(res, 200, { ok: true, receivedAt: bus.lastSeen });
        }

        if (method === 'POST' && action === '/stop') {
          const bus = await storage.stopTracking(token);
          if (!bus) return sendJson(res, 404, { error: 'Enlace de autobús no válido' });
          lastBroadcastStatus.set(bus.id, bus.status);
          broadcast('bus_update', bus);
          return sendJson(res, 200, { ok: true });
        }
      }

      // --- Protected Admin API Routes ---
      if (pathname.startsWith('/api/')) {
        const session = getAuthenticatedSession(req);
        if (!session) {
          return sendJson(res, 401, { error: 'Debes iniciar sesión para acceder al panel' });
        }

        // SSE Stream (used in persistent server mode)
        if (method === 'GET' && pathname === '/api/stream') {
          if (isServerless) {
            return sendJson(res, 400, { error: 'Usa polling /api/buses en modo serverless' });
          }
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          sseClients.add(res);
          const snapshot = await storage.listBuses();
          res.write(`event: snapshot\ndata: ${JSON.stringify({ buses: snapshot })}\n\n`);
          req.on('close', () => {
            sseClients.delete(res);
          });
          return;
        }

        // Activity & Login Audit Report
        if (method === 'GET' && pathname === '/api/activity') {
          const now = Date.now();
          const report = await storage.getActivityReport(now);
          return sendJson(res, 200, {
            ...report,
            server: {
              mode: isServerless ? 'serverless' : 'server',
              storageType: storage.type,
              persistentStorage: Boolean(storage.persistent),
              startedAt,
              uptimeMs: now - startedAt,
              keepAlive: keepAliveState,
            },
            currentUser: {
              username: session.username,
              loginAt: session.iat,
              sessionDurationMs: now - session.iat,
            },
          });
        }

        // Bus CRUD
        if (pathname === '/api/buses') {
          if (method === 'GET') {
            const buses = await storage.listBuses();
            return sendJson(res, 200, { buses });
          }
          if (method === 'POST') {
            const body = await readBody(req);
            const bus = await storage.createBus(body);
            lastBroadcastStatus.set(bus.id, bus.status);
            broadcast('bus_created', bus);
            return sendJson(res, 201, { bus });
          }
        }

        const busIdMatch = pathname.match(/^\/api\/buses\/([^/]+)(\/clear-trail)?$/);
        if (busIdMatch) {
          const id = busIdMatch[1];
          const action = busIdMatch[2] || '';

          if (method === 'PUT' && action === '') {
            const body = await readBody(req);
            const bus = await storage.updateBus(id, body);
            if (!bus) return sendJson(res, 404, { error: 'Autobús no encontrado' });
            broadcast('bus_update', bus);
            return sendJson(res, 200, { bus });
          }

          if (method === 'DELETE' && action === '') {
            const deleted = await storage.deleteBus(id);
            if (!deleted) return sendJson(res, 404, { error: 'Autobús no encontrado' });
            lastBroadcastStatus.delete(id);
            broadcast('bus_deleted', { id });
            return sendJson(res, 200, { ok: true });
          }

          if (method === 'POST' && action === '/clear-trail') {
            const bus = await storage.clearTrail(id);
            if (!bus) return sendJson(res, 404, { error: 'Autobús no encontrado' });
            broadcast('bus_update', bus);
            return sendJson(res, 200, { bus });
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
  }

  function cleanup() {
    if (statusInterval) clearInterval(statusInterval);
    if (keepAliveTimer) clearInterval(keepAliveTimer);
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    if (typeof storage.saveNow === 'function') storage.saveNow();
  }

  return { handleRequest, storage, cleanup };
}

module.exports = { createBusTracker };
