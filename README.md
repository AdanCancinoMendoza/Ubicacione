# BusTrack — Rastreo GPS 24/7 para Autobuses (100% Gratuito)

Sistema web listo para subir a **Render** que te permite ver la ubicación en tiempo real de tus autobuses con solo abrir un link en el navegador de cada chofer, con **inicio de sesión**, **registro de tiempo de actividad** y **sistema anti-suspensión 24/7**.

---

## Funcionalidades principales

- **Mapa en vivo 100% gratuito**: Leaflet.js + OpenStreetMap / CartoDB + Nominatim (sin tarjetas ni API keys).
- **Enlace directo por chofer (`/c/<token>`)**: El chofer solo abre el link en su celular y automáticamente empieza a enviar su GPS sin tener que iniciar sesión.
- **Inicio de sesión del administrador**: Protegido por usuario y contraseña con sesión segura persistente (cookie `HttpOnly` de 7 días) e **historial de inicios de sesión** (fecha, usuario, éxito/rechazo, IP y dispositivo).
- **Registro de tiempo de actividad y turnos**: Guarda automáticamente la hora de inicio, fin, duración activa (hoy y total acumulado) y distancia recorrida de cada autobús, con **exportación a CSV**.
- **Anti-suspensión 24/7 para Render**:
  - Endpoint ultra rápido `/api/ping` y `/api/health`.
  - **Auto Keep-Alive interno** que se activa solo en Render usando `RENDER_EXTERNAL_URL` cada 10 minutos.
  - **Workflow gratuito de GitHub Actions** (`.github/workflows/keep-alive.yml`) para hacer ping externo cada 10 minutos y mantener el servicio despierto todo el tiempo.

---

## Cómo iniciar en tu computadora

Requiere **Node.js 18 o superior**.

```bash
npm start
```

Abre `http://localhost:3000` e inicia sesión con las credenciales por defecto:
- **Usuario:** `admin`
- **Contraseña:** `admin123`

*(Puedes cambiarlas con variables de entorno: `ADMIN_USER=miusuario ADMIN_PASS=miclave npm start`.)*

---

## Subir a Render y mantenerlo encendido 24/7 sin suspensión

### 1. Desplegar en Render
1. Sube esta carpeta a un repositorio de **GitHub**.
2. En [Render.com](https://dashboard.render.com), elige **New → Blueprint** (detecta automáticamente `render.yaml`) o **New → Web Service**:
   - **Build Command:** *(vacío)*
   - **Start Command:** `node server.js`
   - **Health Check Path:** `/api/health`
   - **Variables de entorno:**
     - `ADMIN_USER` = tu usuario (ej. `admin`)
     - `ADMIN_PASS` = tu contraseña segura
     - `KEEP_ALIVE_ENABLED` = `true`
     - `KEEP_ALIVE_INTERVAL_MIN` = `10`

### 2. Activar doble protección anti-suspensión (Gratis)
Render ya activa automáticamente nuestro **Auto Keep-Alive interno** porque inyecta `RENDER_EXTERNAL_URL`. Para asegurar **100% que nunca se duerma** incluso ante reinicios de Render, activa **cualquiera de estos dos pings externos gratuitos** apuntando a `https://TU-APP.onrender.com/api/ping`:

- **Opción A (ya incluida en tu repo de GitHub):**
  1. En tu repositorio de GitHub ve a **Settings → Secrets and variables → Actions → New repository secret**.
  2. Crea el secreto `RENDER_APP_URL` con tu URL de Render (ej. `https://bustrack-gps.onrender.com`).
  3. El archivo `.github/workflows/keep-alive.yml` hará ping automáticamente cada 10 minutos 24/7.
- **Opción B (recomendada, cada 5 minutos exactos):**
  1. Crea una cuenta gratuita en [cron-job.org](https://cron-job.org) o [UptimeRobot](https://uptimerobot.com).
  2. Agrega un monitor HTTP GET hacia `https://TU-APP.onrender.com/api/ping` cada **5 minutos**.
  *(En el panel, en **📊 Actividad → ⚡ Servicio 24/7**, puedes copiar la URL exacta con un clic y ver cuándo llegó el último ping.)*

---

## Pruebas automáticas

```bash
npm test
```
