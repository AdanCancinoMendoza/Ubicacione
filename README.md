# GeoLink — Ubicación de Personas en Vivo 24/7 (100% Gratuito)

Sistema web listo para desplegar **gratis y 24/7 en Vercel** (sin suspensión) que te permite ver la ubicación en tiempo real de cualquier persona con solo enviarle un enlace a su navegador, usando **APIs 100% gratuitas y sin API keys**.

---

## Funcionalidades principales

- **Mapa en vivo 100% gratuito sin API keys**: Leaflet.js + **OpenStreetMap** (Estándar y Modo Oscuro), **Esri Satélite**, **OpenTopoMap** y direcciones con **Nominatim**.
- **Enlace directo por persona (`/c/<token>`)**: Crea una persona, copia su link o envíalo por **WhatsApp**. Al abrirlo en su celular aparece en tu mapa sin iniciar sesión.
- **Inicio de sesión del administrador**: Usuario y contraseña (`ADMIN_USER` / `ADMIN_PASS`) con sesión segura `HttpOnly` de 7 días e **historial de inicios de sesión**.
- **Tiempo de actividad y sesiones**: Registra automáticamente hora de inicio, fin, tiempo activo (hoy y acumulado) y distancia recorrida por persona, con exportación a **CSV**.
- **Listo para Vercel 24/7** + almacenamiento permanente gratuito con **Upstash Redis**.

---

## Subir y actualizar en Vercel

1. Sube cambios a GitHub:
   ```bash
   git add .
   git commit -m "Actualizar proyecto"
   git push
   ```
2. En **Vercel → Storage → Create Database → Upstash Redis (Free)**, conéctalo a tu proyecto para guardar tus personas, ubicaciones y actividad permanentemente.
3. En **Environment Variables** configura `ADMIN_USER` y `ADMIN_PASS`, luego haz **Redeploy**.

---

## Pruebas automáticas

```bash
npm test
```
