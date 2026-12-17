'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createApp } = require('../server');
const { createBusTracker } = require('../lib/app');
const { UpstashStorage } = require('../lib/storage');

function requestJson(baseUrl, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-json response
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );

    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function listenSseEvents(baseUrl, urlPath, cookieHeader, onEvent) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const req = http.get(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        headers: cookieHeader ? { Cookie: cookieHeader } : {},
      },
      (res) => {
        if (res.statusCode !== 200) {
          return reject(new Error(`SSE failed with status ${res.statusCode}`));
        }
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          const parts = buffer.split('\n\n');
          buffer = parts.pop();
          for (const part of parts) {
            const lines = part.split('\n');
            let event = 'message';
            let data = '';
            for (const line of lines) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            if (data) {
              try {
                onEvent(event, JSON.parse(data));
              } catch {
                // ignore malformed
              }
            }
          }
        });
        resolve({ close: () => req.destroy() });
      }
    );
    req.on('error', reject);
  });
}

function extractCookie(setCookieHeader) {
  if (!setCookieHeader) return '';
  const first = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  return first.split(';')[0];
}

// Local mock of Upstash Redis REST API for automated verification
function createMockUpstashServer(expectedToken) {
  const kv = new Map();
  const hashes = new Map();
  const lists = new Map();

  return http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Unauthorized' }));
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const args = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const cmd = String(args[0]).toUpperCase();
      let result = null;

      if (cmd === 'GET') {
        result = kv.has(args[1]) ? kv.get(args[1]) : null;
      } else if (cmd === 'SET') {
        kv.set(args[1], String(args[2]));
        result = 'OK';
      } else if (cmd === 'HSET') {
        if (!hashes.has(args[1])) hashes.set(args[1], new Map());
        hashes.get(args[1]).set(String(args[2]), String(args[3]));
        result = 1;
      } else if (cmd === 'HGET') {
        result = hashes.get(args[1])?.get(String(args[2])) ?? null;
      } else if (cmd === 'HDEL') {
        result = hashes.get(args[1])?.delete(String(args[2])) ? 1 : 0;
      } else if (cmd === 'HLEN') {
        result = hashes.get(args[1])?.size || 0;
      } else if (cmd === 'HVALS') {
        result = hashes.has(args[1]) ? Array.from(hashes.get(args[1]).values()) : [];
      } else if (cmd === 'LPUSH') {
        if (!lists.has(args[1])) lists.set(args[1], []);
        lists.get(args[1]).unshift(String(args[2]));
        result = lists.get(args[1]).length;
      } else if (cmd === 'LTRIM') {
        const list = lists.get(args[1]) || [];
        lists.set(args[1], list.slice(Number(args[2]), Number(args[3]) + 1));
        result = 'OK';
      } else if (cmd === 'LRANGE') {
        const list = lists.get(args[1]) || [];
        result = list.slice(Number(args[2]), Number(args[3]) + 1);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result }));
    });
  });
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bustrack-test-'));
  const storePath = path.join(tmpDir, 'store.json');

  // --- Suite 1: Persistent Server Mode (Local / Render + SSE + JSON Storage) ---
  const { server } = createApp({
    storePath,
    adminUser: 'admin',
    adminPass: 'secret2026',
    keepAliveEnabled: false,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const ping = await requestJson(baseUrl, 'GET', '/api/ping');
    assert.strictEqual(ping.status, 200);
    assert.strictEqual(ping.json.pong, true);

    const health = await requestJson(baseUrl, 'GET', '/api/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.json.mode, 'server');
    assert.ok(health.json.keepAlive.lastExternalPingAt);

    // Admin routes blocked without login
    assert.strictEqual((await requestJson(baseUrl, 'GET', '/api/buses')).status, 401);
    assert.strictEqual((await requestJson(baseUrl, 'GET', '/api/activity')).status, 401);

    // Failed login
    const badLogin = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      username: 'admin',
      password: 'wrong-password',
    });
    assert.strictEqual(badLogin.status, 401);

    // Valid login
    const goodLogin = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      username: 'admin',
      password: 'secret2026',
    });
    assert.strictEqual(goodLogin.status, 200);
    const cookie = extractCookie(goodLogin.headers['set-cookie']);
    assert.ok(cookie.startsWith('bustrack_session='));
    const authHeaders = { Cookie: cookie };

    const me = await requestJson(baseUrl, 'GET', '/api/auth/me', null, authHeaders);
    assert.strictEqual(me.json.authenticated, true);
    assert.strictEqual(me.json.user.username, 'admin');

    // Create bus
    const created = await requestJson(
      baseUrl,
      'POST',
      '/api/buses',
      {
        name: 'Carlos López',
        route: 'Equipo Norte',
        plate: 'Turno mañana',
        driverName: '5512345678',
        color: '#ef4444',
      },
      authHeaders
    );
    assert.strictEqual(created.status, 201);
    const bus = created.json.bus;

    // Driver routes are public
    const driverPageRes = await requestJson(baseUrl, 'GET', `/c/${bus.token}`);
    assert.strictEqual(driverPageRes.status, 200);
    assert.ok(driverPageRes.text.includes('Ubicación en Vivo'));
    assert.strictEqual((await requestJson(baseUrl, 'GET', `/api/driver/${bus.token}`)).status, 200);

    // SSE live update + driver activity session
    let resolveUpdate;
    const updateReceived = new Promise((r) => {
      resolveUpdate = r;
    });
    const sse = await listenSseEvents(baseUrl, '/api/stream', cookie, (event, data) => {
      if (event === 'bus_update' && data.id === bus.id && data.status === 'online') {
        resolveUpdate(data);
      }
    });

    await requestJson(baseUrl, 'POST', `/api/driver/${bus.token}/location`, {
      lat: 19.432608,
      lng: -99.133209,
      accuracy: 10,
      speed: 12.5,
      heading: 180,
      battery: 88,
    });

    const liveBus = await Promise.race([
      updateReceived,
      new Promise((_, rej) => setTimeout(() => rej(new Error('SSE timeout')), 3000)),
    ]);
    assert.strictEqual(liveBus.location.speedKmh, 45);
    assert.ok(liveBus.currentSession);

    await new Promise((r) => setTimeout(r, 600));
    await requestJson(baseUrl, 'POST', `/api/driver/${bus.token}/location`, {
      lat: 19.432758,
      lng: -99.133209,
      accuracy: 9,
      speed: 11,
    });
    await requestJson(baseUrl, 'POST', `/api/driver/${bus.token}/stop`);

    const activity = await requestJson(baseUrl, 'GET', '/api/activity', null, authHeaders);
    assert.strictEqual(activity.status, 200);
    assert.strictEqual(activity.json.loginHistory.length, 2);
    const busSession = activity.json.driverSessions.find((s) => s.busId === bus.id);
    assert.ok(busSession && busSession.durationMs >= 500 && busSession.distanceKm > 0);

    // Logout clears cookie
    const logout = await requestJson(baseUrl, 'POST', '/api/auth/logout', null, authHeaders);
    assert.strictEqual(logout.status, 200);
    assert.ok(String(logout.headers['set-cookie']).includes('Max-Age=0'));

    sse.close();
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }

  // --- Suite 2: Vercel Serverless Mode + Upstash Redis REST Storage ---
  const mockUpstash = createMockUpstashServer('test-redis-token');
  await new Promise((r) => mockUpstash.listen(0, '127.0.0.1', r));
  const upstashUrl = `http://127.0.0.1:${mockUpstash.address().port}`;

  const upstashStorage = new UpstashStorage({ url: upstashUrl, token: 'test-redis-token' });
  const serverlessApp = createBusTracker({
    isServerless: true,
    storage: upstashStorage,
    adminUser: 'admin',
    adminPass: '7727',
  });
  const serverlessServer = http.createServer((req, res) => serverlessApp.handleRequest(req, res));
  await new Promise((r) => serverlessServer.listen(0, '127.0.0.1', r));
  const slBaseUrl = `http://127.0.0.1:${serverlessServer.address().port}`;

  try {
    const slHealth = await requestJson(slBaseUrl, 'GET', '/api/health');
    assert.strictEqual(slHealth.status, 200);
    assert.strictEqual(slHealth.json.mode, 'serverless');
    assert.strictEqual(slHealth.json.storageType, 'upstash');
    assert.strictEqual(slHealth.json.persistentStorage, true);
    assert.strictEqual(slHealth.json.buses, 0);

    const loginRes = await requestJson(slBaseUrl, 'POST', '/api/auth/login', {
      username: 'admin',
      password: '7727',
    });
    assert.strictEqual(loginRes.status, 200);
    const slCookie = extractCookie(loginRes.headers['set-cookie']);
    const slHeaders = { Cookie: slCookie };

    const newBusRes = await requestJson(
      slBaseUrl,
      'POST',
      '/api/buses',
      { name: 'Pedro Martínez', route: 'Familia', driverName: '5599887766' },
      slHeaders
    );
    assert.strictEqual(newBusRes.status, 201);
    const slBus = newBusRes.json.bus;

    await requestJson(slBaseUrl, 'POST', `/api/driver/${slBus.token}/location`, {
      lat: 19.4,
      lng: -99.1,
      accuracy: 12,
      speed: 10,
      battery: 75,
    });
    await new Promise((r) => setTimeout(r, 550));
    await requestJson(slBaseUrl, 'POST', `/api/driver/${slBus.token}/location`, {
      lat: 19.40014,
      lng: -99.1,
      accuracy: 12,
      speed: 10,
    });
    await requestJson(slBaseUrl, 'POST', `/api/driver/${slBus.token}/stop`);

    const slActivity = await requestJson(slBaseUrl, 'GET', '/api/activity', null, slHeaders);
    assert.strictEqual(slActivity.status, 200);
    assert.strictEqual(slActivity.json.loginHistory.length, 1);
    assert.strictEqual(slActivity.json.driverSessions.length, 1);
    assert.ok(slActivity.json.driverSessions[0].distanceKm > 0);
  } finally {
    if (typeof serverlessServer.closeAllConnections === 'function') serverlessServer.closeAllConnections();
    if (typeof mockUpstash.closeAllConnections === 'function') mockUpstash.closeAllConnections();
    await new Promise((r) => serverlessServer.close(r));
    await new Promise((r) => mockUpstash.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('✅ Todas las pruebas (Modo Servidor/SSE + Modo Vercel Serverless/Upstash Redis) pasaron correctamente.');
}

runTests().catch((err) => {
  console.error('❌ Fallo en las pruebas:', err);
  process.exit(1);
});
