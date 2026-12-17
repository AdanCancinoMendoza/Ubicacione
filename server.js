'use strict';

const http = require('http');
const { createBusTracker } = require('./lib/app');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

function createApp(options = {}) {
  const { handleRequest, storage, cleanup } = createBusTracker(options);
  const server = http.createServer((req, res) => {
    handleRequest(req, res);
  });
  server.on('close', cleanup);
  return { server, store: storage };
}

if (require.main === module) {
  const { server, store } = createApp();
  server.listen(PORT, HOST, () => {
    const adminUser = (process.env.ADMIN_USER || 'admin').trim();
    console.log(`\n🚌 BusTrack — Panel de Rastreo de Autobuses activo!`);
    console.log(`   Panel Administrador : http://localhost:${PORT}`);
    console.log(`   Usuario por defecto : ${adminUser} (cambia ADMIN_USER / ADMIN_PASS en producción)`);
    console.log(`   Almacenamiento      : ${store.type === 'upstash' ? 'Upstash Redis (permanente)' : 'Archivo local JSON'}`);
    console.log(`   Ping Keep-Alive     : http://localhost:${PORT}/api/ping\n`);
  });
}

module.exports = { createApp };
