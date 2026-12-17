# BusTrack — Rastreo GPS en Tiempo Real para Autobuses (100% Gratuito)

Sistema web listo para usar que te permite ver la ubicación en vivo de tus autobuses con solo enviar un enlace al navegador del celular de cada chofer.

- **Sin APIs de pago ni tarjetas de crédito** (sin Google Maps API).
- **Sin dependencias externas en el servidor** (Node.js puro, listo para correr con `npm start`).
- **Actualización en tiempo real** mediante Server-Sent Events (SSE).

---

## APIs Gratuitas Utilizadas

| Función | Servicio / API | Costo |
| --- | --- | --- |
| Mapa interactivo | **Leaflet.js** + **OpenStreetMap** / **CartoDB** | 100% Gratis (sin API Key) |
| GPS del chofer | **Geolocation API** nativa del navegador | 100% Gratis |
| Dirección aproximada | **OpenStreetMap Nominatim** (bajo demanda) | 100% Gratis |
| Pantalla activa | **Screen Wake Lock API** del navegador | 100% Gratis |
| Tiempo real | **Server-Sent Events (SSE)** nativo | 100% Gratis |

---

## Cómo iniciar en tu computadora

Requiere **Node.js 18 o superior**.

```bash
npm start
```

Abre tu navegador en:
- **Panel de control (Administrador):** `http://localhost:3000`

### Probar inmediatamente
1. En el panel verás 2 autobuses de ejemplo listos (`Autobús 01` y `Autobús 02`) o puedes crear uno nuevo con **+ Registrar Autobús**.
2. Haz clic en **▶ Simular** en cualquier unidad para ver cómo se mueve en tiempo real en el mapa y dibuja su recorrido.
3. O haz clic en **🔗 Link chofer → Probar enlace aquí** para abrir la vista del chofer en otra pestaña y probar con tu propio GPS.

---

## Cómo usarlo con tus choferes en la calle (HTTPS Gratis)

> **Importante:** Por seguridad, los navegadores de celular (Chrome/Safari) **solo permiten usar el GPS si el enlace usa `https://`** (o `localhost` en la misma computadora).

Tienes dos formas muy fáciles y gratuitas de obtener un enlace `https://`:

### Opción A — Túnel HTTPS instantáneo desde tu PC (sin subir a servidores)
Con **Cloudflare Tunnel** (gratis, sin cuenta):
```bash
# Terminal 1: inicia el proyecto
npm start

# Terminal 2: crea un link HTTPS público gratuito
cloudflared tunnel --url http://localhost:3000
```
Cloudflare te dará una URL como `https://ejemplo-aleatorio.trycloudflare.com`.
Abre el panel desde esa URL HTTPS, copia el link del chofer (o presiona **💬 WhatsApp**) y envíaselo a tu chofer.

*(También funciona con `ngrok http 3000`.)*

### Opción B — Hosting gratuito 24/7 en la nube (Render.com / Railway / Koyeb)
1. Sube esta carpeta a un repositorio de GitHub.
2. Crea un **Web Service** gratuito en [Render.com](https://render.com) conectado a tu repositorio:
   - **Build Command:** *(déjalo vacío)*
   - **Start Command:** `node server.js`
3. Render te dará un dominio HTTPS permanente (por ejemplo `https://mis-autobuses.onrender.com`).

---

## Proteger el Panel con PIN (Opcional)

Si publicas el sistema en internet, puedes proteger el panel administrador con un PIN para que solo tú puedas ver/editar la flota, mientras los links `/c/<token>` de tus choferes siguen funcionando directo sin pedir PIN:

```bash
ADMIN_PIN=1234 npm start
```

---

## Estructura del Proyecto

```text
├── server.js              # Servidor Node.js (API REST + SSE + persistencia JSON)
├── package.json
├── data/
│   └── store.json         # Se genera automáticamente con tus autobuses y recorridos
├── public/
│   ├── index.html         # Panel administrador con mapa en vivo
│   ├── driver.html        # Página móvil ultra simple para el chofer (/c/<token>)
│   ├── css/
│   │   ├── panel.css
│   │   └── driver.css
│   └── js/
│       ├── panel.js
│       └── driver.js
└── tests/
    └── api.test.js        # Pruebas automáticas de API y SSE
```

---

## Pruebas automáticas

```bash
npm test
```
