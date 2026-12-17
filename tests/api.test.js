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

function listenSseEvents(baseUrl, urlPath, onEvent) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const req = http.get(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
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

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bustrack-test-'));
  const storePath = path.join(tmpDir, 'store.json');

  // --- Suite 1: Full API + SSE Flow ---
  const { server } = createApp({ storePath, adminPin: '' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health check
    const health = await requestJson(baseUrl, 'GET', '/api/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.json.ok, true);
    assert.strictEqual(health.json.buses, 2, 'Should seed 2 initial buses');

    // 2. Serve Admin HTML
    const adminHtml = await requestJson(baseUrl, 'GET', '/');
    assert.strictEqual(adminHtml.status, 200);
    assert.ok(adminHtml.text.includes('BusTrack'));

    // 3. Create Bus
    const created = await requestJson(baseUrl, 'POST', '/api/buses', {
      name: 'Autobús Express 99',
      route: 'Aeropuerto - Centro',
      plate: 'EXP-999',
      driverName: 'Carlos López',
      color: '#ef4444',
    });
    assert.strictEqual(created.status, 201);
    const bus = created.json.bus;
    assert.strictEqual(bus.name, 'Autobús Express 99');
    assert.ok(bus.token.startsWith('autobus-express-99-'));

    // 4. Clean Driver URL serves driver.html
    const driverPage = await requestJson(baseUrl, 'GET', `/c/${bus.token}`);
    assert.strictEqual(driverPage.status, 200);
    assert.ok(driverPage.text.includes('Compartir Ubicación'));

    // 5. Driver fetches bus metadata
    const driverInfo = await requestJson(baseUrl, 'GET', `/api/driver/${bus.token}`);
    assert.strictEqual(driverInfo.status, 200);
    assert.strictEqual(driverInfo.json.name, 'Autobús Express 99');

    // 6. SSE real-time stream receives location update
    const events = [];
    let resolveUpdate;
    const updateReceived = new Promise((r) => {
      resolveUpdate = r;
    });

    const sse = await listenSseEvents(baseUrl, '/api/stream', (event, data) => {
      events.push({ event, data });
      if (event === 'bus_update' && data.id === bus.id && data.status === 'online') {
        resolveUpdate(data);
      }
    });

    const locRes = await requestJson(baseUrl, 'POST', `/api/driver/${bus.token}/location`, {
      lat: 19.432608,
      lng: -99.133209,
      accuracy: 10,
      speed: 12.5, // m/s -> 45 km/h
      heading: 180,
      battery: 88,
    });
    assert.strictEqual(locRes.status, 200);
    assert.strictEqual(locRes.json.ok, true);

    const liveBus = await Promise.race([
      updateReceived,
      new Promise((_, rej) => setTimeout(() => rej(new Error('SSE timeout')), 3000)),
    ]);
    assert.strictEqual(liveBus.status, 'online');
    assert.strictEqual(liveBus.location.speedKmh, 45);
    assert.strictEqual(liveBus.battery, 88);
    assert.strictEqual(liveBus.trail.length, 1);

    // Second point > 8m away appends to trail
    await requestJson(baseUrl, 'POST', `/api/driver/${bus.token}/location`, {
      lat: 19.433108,
      lng: -99.133209,
      accuracy: 9,
      speed: 10,
    });

    // Clear trail
    const cleared = await requestJson(baseUrl, 'POST', `/api/buses/${bus.id}/clear-trail`);
    assert.strictEqual(cleared.status, 200);
    assert.strictEqual(cleared.json.bus.trail.length, 1);

    // Stop tracking
    const stopped = await requestJson(baseUrl, 'POST', `/api/driver/${bus.token}/stop`);
    assert.strictEqual(stopped.status, 200);

    // Verify status is now offline
    const listRes = await requestJson(baseUrl, 'GET', '/api/buses');
    const updatedBus = listRes.json.buses.find((b) => b.id === bus.id);
    assert.strictEqual(updatedBus.status, 'offline');

    // Invalid coordinates rejected
    const badLoc = await requestJson(baseUrl, 'POST', `/api/driver/${bus.token}/location`, {
      lat: 999,
      lng: -99.13,
    });
    assert.strictEqual(badLoc.status, 400);

    // Delete bus
    const del = await requestJson(baseUrl, 'DELETE', `/api/buses/${bus.id}`);
    assert.strictEqual(del.status, 200);

    sse.close();
  } finally {
    await new Promise((r) => server.close(r));
  }

  // --- Suite 2: Optional ADMIN_PIN Protection ---
  const { server: pinServer } = createApp({
    storePath: path.join(tmpDir, 'store-pin.json'),
    adminPin: '4321',
  });
  await new Promise((r) => pinServer.listen(0, '127.0.0.1', r));
  const pinBaseUrl = `http://127.0.0.1:${pinServer.address().port}`;

  try {
    const unauth = await requestJson(pinBaseUrl, 'GET', '/api/buses');
    assert.strictEqual(unauth.status, 401);

    const auth = await requestJson(pinBaseUrl, 'GET', '/api/buses', null, { 'X-Admin-Pin': '4321' });
    assert.strictEqual(auth.status, 200);
    assert.strictEqual(auth.json.buses.length, 2);

    // Driver endpoint must remain accessible without PIN
    const token = auth.json.buses[0].token;
    const driverOk = await requestJson(pinBaseUrl, 'GET', `/api/driver/${token}`);
    assert.strictEqual(driverOk.status, 200);
  } finally {
    await new Promise((r) => pinServer.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('✅ Todas las pruebas de API, SSE y seguridad PIN pasaron correctamente.');
}

runTests().catch((err) => {
  console.error('❌ Fallo en las pruebas:', err);
  process.exit(1);
});
