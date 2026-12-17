'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createApp } = require('../server');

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

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bustrack-test-'));
  const storePath = path.join(tmpDir, 'store.json');

  const { server } = createApp({
    storePath,
    adminUser: 'admin',
    adminPass: 'secret2026',
    keepAliveEnabled: false,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Public Ping & Health endpoints work without login
    const ping = await requestJson(baseUrl, 'GET', '/api/ping');
    assert.strictEqual(ping.status, 200);
    assert.strictEqual(ping.json.pong, true);

    const health = await requestJson(baseUrl, 'GET', '/api/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.json.ok, true);
    assert.ok(health.json.keepAlive.lastExternalPingAt, 'Should record last external ping');

    // 2. Admin routes blocked without login
    const unauthBuses = await requestJson(baseUrl, 'GET', '/api/buses');
    assert.strictEqual(unauthBuses.status, 401);

    const unauthActivity = await requestJson(baseUrl, 'GET', '/api/activity');
    assert.strictEqual(unauthActivity.status, 401);

    // 3. Failed login recorded and rejected
    const badLogin = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      username: 'admin',
      password: 'wrong-password',
    });
    assert.strictEqual(badLogin.status, 401);

    // 4. Valid login issues HttpOnly session cookie
    const goodLogin = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      username: 'admin',
      password: 'secret2026',
    });
    assert.strictEqual(goodLogin.status, 200);
    assert.strictEqual(goodLogin.json.user.username, 'admin');
    const cookie = extractCookie(goodLogin.headers['set-cookie']);
    assert.ok(cookie.startsWith('bustrack_session='), 'Should set session cookie');

    const authHeaders = { Cookie: cookie };

    // 5. /api/auth/me confirms session
    const me = await requestJson(baseUrl, 'GET', '/api/auth/me', null, authHeaders);
    assert.strictEqual(me.status, 200);
    assert.strictEqual(me.json.authenticated, true);
    assert.strictEqual(me.json.user.username, 'admin');

    // 6. Create Bus
    const created = await requestJson(
      baseUrl,
      'POST',
      '/api/buses',
      {
        name: 'Autobús Express 99',
        route: 'Aeropuerto - Centro',
        plate: 'EXP-999',
        driverName: 'Carlos López',
        color: '#ef4444',
      },
      authHeaders
    );
    assert.strictEqual(created.status, 201);
    const bus = created.json.bus;
    assert.ok(bus.token.startsWith('autobus-express-99-'));

    // 7. Driver page & metadata remain public (no admin login needed)
    const driverPage = await requestJson(baseUrl, 'GET', `/c/${bus.token}`);
    assert.strictEqual(driverPage.status, 200);
    assert.ok(driverPage.text.includes('Compartir Ubicación'));

    const driverInfo = await requestJson(baseUrl, 'GET', `/api/driver/${bus.token}`);
    assert.strictEqual(driverInfo.status, 200);
    assert.strictEqual(driverInfo.json.name, 'Autobús Express 99');

    // 8. Authenticated SSE stream receives live GPS update & tracks driver session
    let resolveUpdate;
    const updateReceived = new Promise((r) => {
      resolveUpdate = r;
    });

    const sse = await listenSseEvents(baseUrl, '/api/stream', cookie, (event, data) => {
      if (event === 'bus_update' && data.id === bus.id && data.status === 'online') {
        resolveUpdate(data);
      }
    });

    const loc1 = await requestJson(baseUrl, 'POST', `/api/driver/${bus.token}/location`, {
      lat: 19.432608,
      lng: -99.133209,
      accuracy: 10,
      speed: 12.5,
      heading: 180,
      battery: 88,
    });
    assert.strictEqual(loc1.status, 200);

    const liveBus = await Promise.race([
      updateReceived,
      new Promise((_, rej) => setTimeout(() => rej(new Error('SSE timeout')), 3000)),
    ]);
    assert.strictEqual(liveBus.status, 'online');
    assert.strictEqual(liveBus.location.speedKmh, 45);
    assert.ok(liveBus.currentSession, 'Should have active driver session');

    // Wait briefly and send second GPS point ~17m north (realistic bus speed)
    await new Promise((r) => setTimeout(r, 600));
    await requestJson(baseUrl, 'POST', `/api/driver/${bus.token}/location`, {
      lat: 19.432758,
      lng: -99.133209,
      accuracy: 9,
      speed: 11,
    });

    // Stop driver session and verify it moves to driverSessions history
    const stopped = await requestJson(baseUrl, 'POST', `/api/driver/${bus.token}/stop`);
    assert.strictEqual(stopped.status, 200);

    // 9. Verify /api/activity stores bus activity time + completed session + login history
    const activity = await requestJson(baseUrl, 'GET', '/api/activity', null, authHeaders);
    assert.strictEqual(activity.status, 200);
    assert.strictEqual(activity.json.loginHistory.length, 2, 'Should have 1 failed + 1 successful login');
    assert.strictEqual(activity.json.loginHistory[0].success, true);
    assert.strictEqual(activity.json.loginHistory[1].success, false);

    const busSession = activity.json.driverSessions.find((s) => s.busId === bus.id);
    assert.ok(busSession, 'Completed driver session should be stored');
    assert.strictEqual(busSession.active, false);
    assert.ok(busSession.durationMs >= 500, 'Session duration should be recorded');
    assert.ok(busSession.distanceKm > 0, 'Session distance should be recorded');

    const busSummary = activity.json.busesSummary.find((b) => b.id === bus.id);
    assert.ok(busSummary.totalActiveMs >= 500);
    assert.strictEqual(busSummary.sessionsCount, 1);

    // 10. Logout invalidates cookie
    const logout = await requestJson(baseUrl, 'POST', '/api/auth/logout', null, authHeaders);
    assert.strictEqual(logout.status, 200);

    const afterLogout = await requestJson(baseUrl, 'GET', '/api/buses', null, authHeaders);
    assert.strictEqual(afterLogout.status, 401);

    sse.close();
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('✅ Todas las pruebas de Login, Actividad/Turnos, SSE y Keep-Alive pasaron correctamente.');
}

runTests().catch((err) => {
  console.error('❌ Fallo en las pruebas:', err);
  process.exit(1);
});
