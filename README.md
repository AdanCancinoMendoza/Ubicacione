# BusTrack — Rastreo GPS 24/7 para Autobuses (100% Gratuito)

Sistema web listo para desplegar **gratis y 24/7 en Vercel** (sin suspensión), Render o en tu computadora local, usando **APIs 100% gratuitas**.

---

## Funcionalidades principales

- **Mapa en vivo 100% gratuito**: Leaflet.js + OpenStreetMap / CartoDB + Nominatim (sin tarjetas ni API keys).
- **Enlace directo por chofer (`/c/<token>`)**: El chofer solo abre el link en su celular y automáticamente empieza a enviar su GPS sin iniciar sesión.
- **Inicio de sesión del administrador**: Usuario y contraseña (`ADMIN_USER` / `ADMIN_PASS`) con sesión segura `HttpOnly` de 7 días e **historial de inicios de sesión**.
- **Tiempo de actividad y turnos**: Registra automáticamente hora de inicio, fin, tiempo activo (hoy y acumulado) y kilómetros recorridos por unidad, con exportación a **CSV**.
- **Compatible con Vercel 24/7 (sin suspensión)** y almacenamiento permanente gratuito con **Upstash Redis** (sin dependencias npm).

---

## Subir gratis a Vercel (24/7 sin suspensión)

1. Sube tus cambios a GitHub (`git push`).
2. En [Vercel](https://vercel.com/new) importa tu repositorio. `vercel.json` configura todo automáticamente.
3. En **Environment Variables** agrega:
   - `ADMIN_USER` = `admin` *(o tu usuario)*
   - `ADMIN_PASS` = *(tu contraseña)*
4. Haz clic en **Deploy**.
5. **Para guardar datos permanentemente (Gratis, 1 clic):**
   - Dentro de tu proyecto en Vercel entra a **Storage → Create Database → Upstash Redis** (plan Free).
   - Conéctalo a tu proyecto (Vercel agregará `KV_REST_API_URL` y `KV_REST_API_TOKEN` automáticamente).
   - Haz un **Redeploy** en la pestaña **Deployments** y listo: todos tus autobuses, ubicaciones, tiempos de actividad e inicios de sesión quedarán guardados permanentemente.

---

## Correr en tu computadora local

Requiere **Node.js 18 o superior**.

```bash
npm start
```

Abre `http://localhost:3000` (usuario por defecto: `admin` / `admin123`).

---

## Pruebas automáticas

```bash
npm test
```
