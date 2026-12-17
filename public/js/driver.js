(() => {
  'use strict';

  const SEND_INTERVAL_MS = 3000;

  // Extract token from /c/<token> or ?token=<token>
  function getTokenFromUrl() {
    const pathMatch = window.location.pathname.match(/^\/c\/([^/]+)/);
    if (pathMatch) return decodeURIComponent(pathMatch[1]);
    const params = new URLSearchParams(window.location.search);
    return params.get('token') || '';
  }

  const token = getTokenFromUrl();

  const dom = {
    busName: document.getElementById('busName'),
    busMeta: document.getElementById('busMeta'),
    busColorDot: document.getElementById('busColorDot'),
    alertBox: document.getElementById('alertBox'),
    statusCard: document.getElementById('statusCard'),
    signalIcon: document.getElementById('signalIcon'),
    statusTitle: document.getElementById('statusTitle'),
    statusDesc: document.getElementById('statusDesc'),
    toggleBtn: document.getElementById('toggleBtn'),
    finishBtn: document.getElementById('finishBtn'),
    metricSpeed: document.getElementById('metricSpeed'),
    metricAccuracy: document.getElementById('metricAccuracy'),
    metricLastSent: document.getElementById('metricLastSent'),
    metricCount: document.getElementById('metricCount'),
    coordsText: document.getElementById('coordsText'),
    wakeLockNote: document.getElementById('wakeLockNote'),
  };

  const state = {
    bus: null,
    tracking: false,
    watchId: null,
    lastSentAt: 0,
    sentCount: 0,
    batteryLevel: null,
    wakeLock: null,
    map: null,
    marker: null,
    accuracyCircle: null,
  };

  // --- UI Helpers ---

  function showAlert(message, isWarn = false) {
    dom.alertBox.textContent = message;
    dom.alertBox.className = `alert-box ${isWarn ? 'warn' : ''}`;
    dom.alertBox.classList.remove('hidden');
  }

  function hideAlert() {
    dom.alertBox.classList.add('hidden');
  }

  function setStatus(mode, title, desc) {
    dom.statusCard.className = `status-card status-${mode}`;
    dom.statusTitle.textContent = title;
    dom.statusDesc.textContent = desc;
    if (mode === 'live') {
      dom.signalIcon.textContent = '🟢';
      dom.toggleBtn.textContent = 'Pausar envío';
      dom.toggleBtn.className = 'btn-big btn-pause';
      dom.finishBtn.classList.remove('hidden');
    } else if (mode === 'waiting') {
      dom.signalIcon.textContent = '📡';
      dom.toggleBtn.textContent = 'Activar Ubicación';
      dom.toggleBtn.className = 'btn-big btn-start';
    } else {
      dom.signalIcon.textContent = '⏸️';
      dom.toggleBtn.textContent = 'Reanudar Ubicación';
      dom.toggleBtn.className = 'btn-big btn-start';
    }
  }

  // --- Mini Map ---

  function initMiniMap() {
    state.map = L.map('driverMap', {
      center: [19.4326, -99.1332],
      zoom: 14,
      zoomControl: false,
      attributionControl: false,
    });
    L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
      maxZoom: 19,
    }).addTo(state.map);
  }

  function updateMiniMap(lat, lng, accuracy) {
    if (!state.map) return;
    const latlng = [lat, lng];
    const color = (state.bus && state.bus.color) || '#2563eb';
    if (!state.marker) {
      state.marker = L.circleMarker(latlng, {
        radius: 9,
        fillColor: color,
        color: '#ffffff',
        weight: 3,
        fillOpacity: 1,
      }).addTo(state.map);
      state.accuracyCircle = L.circle(latlng, {
        radius: Math.min(accuracy || 20, 300),
        color,
        fillColor: color,
        fillOpacity: 0.14,
        weight: 1,
      }).addTo(state.map);
      state.map.setView(latlng, 16);
    } else {
      state.marker.setLatLng(latlng);
      state.accuracyCircle.setLatLng(latlng);
      state.accuracyCircle.setRadius(Math.min(accuracy || 20, 300));
      state.map.panTo(latlng, { animate: true });
    }
  }

  // --- Battery & Wake Lock ---

  async function initBattery() {
    if (!navigator.getBattery) return;
    try {
      const bat = await navigator.getBattery();
      const update = () => {
        state.batteryLevel = Math.round(bat.level * 100);
      };
      update();
      bat.addEventListener('levelchange', update);
    } catch {
      // Optional feature
    }
  }

  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      state.wakeLock = await navigator.wakeLock.request('screen');
      dom.wakeLockNote.textContent = 'Pantalla activa automáticamente mientras compartes tu ubicación.';
      state.wakeLock.addEventListener('release', () => {
        state.wakeLock = null;
      });
    } catch {
      // Ignore if browser rejects wake lock
    }
  }

  async function releaseWakeLock() {
    if (state.wakeLock) {
      try {
        await state.wakeLock.release();
      } catch {
        // ignore
      }
      state.wakeLock = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.tracking && !state.wakeLock) {
      requestWakeLock();
    }
  });

  // --- Location Transmission ---

  async function sendPosition(position, force = false) {
    const now = Date.now();
    if (!force && now - state.lastSentAt < SEND_INTERVAL_MS) return;

    const { latitude, longitude, accuracy, speed, heading } = position.coords;
    dom.coordsText.textContent = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
    dom.metricAccuracy.textContent = accuracy ? `±${Math.round(accuracy)} m` : '-- m';
    dom.metricSpeed.textContent =
      speed !== null && speed !== undefined && speed >= 0
        ? `${Math.round(speed * 3.6)} km/h`
        : '0 km/h';

    updateMiniMap(latitude, longitude, accuracy);

    state.lastSentAt = now;
    try {
      const res = await fetch(`/api/driver/${encodeURIComponent(token)}/location`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lat: latitude,
          lng: longitude,
          accuracy,
          speed,
          heading,
          battery: state.batteryLevel,
          timestamp: position.timestamp || now,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Error enviando ubicación');
      }
      state.sentCount += 1;
      dom.metricCount.textContent = String(state.sentCount);
      dom.metricLastSent.textContent = new Date().toLocaleTimeString();
      hideAlert();
      setStatus(
        'live',
        'Compartiendo ubicación en vivo',
        'El panel de control ya está viendo tu posición en el mapa.'
      );
    } catch (err) {
      showAlert(`Sin conexión con el servidor (${err.message}). Reintentando automáticamente...`, true);
    }
  }

  function handleGeoError(err) {
    if (err.code === 1) {
      // PERMISSION_DENIED
      stopWatching(false);
      setStatus(
        'stopped',
        'Permiso de ubicación denegado',
        'Debes permitir el acceso al GPS en tu navegador y luego presionar "Reanudar Ubicación".'
      );
      showAlert(
        'Permiso bloqueado: toca el ícono de candado/ajustes junto a la barra de direcciones, activa "Ubicación" y recarga la página.'
      );
    } else if (err.code === 2) {
      showAlert('No se detecta señal GPS. Verifica que la ubicación/GPS de tu teléfono esté encendida.', true);
    } else if (err.code === 3) {
      showAlert('La señal GPS está tardando en responder. Reintentando...', true);
    }
  }

  function startTracking() {
    if (!state.bus) return;
    if (!navigator.geolocation) {
      showAlert('Tu navegador no soporta geolocalización GPS.');
      return;
    }
    if (!window.isSecureContext) {
      showAlert(
        'Este enlace se abrió sin HTTPS. Los celulares bloquean el GPS en conexiones HTTP; pide al administrador el enlace HTTPS.',
        false
      );
    }

    if (state.tracking) return;
    state.tracking = true;
    state.lastSentAt = 0;

    setStatus(
      'waiting',
      'Obteniendo señal GPS...',
      'Si el navegador te pregunta por permiso de ubicación, selecciona "Permitir".'
    );
    requestWakeLock();

    state.watchId = navigator.geolocation.watchPosition(
      (pos) => sendPosition(pos, state.sentCount === 0),
      handleGeoError,
      {
        enableHighAccuracy: true,
        maximumAge: 2000,
        timeout: 15000,
      }
    );
  }

  function stopWatching(notifyServer = false) {
    state.tracking = false;
    if (state.watchId !== null) {
      navigator.geolocation.clearWatch(state.watchId);
      state.watchId = null;
    }
    releaseWakeLock();

    if (notifyServer && token) {
      fetch(`/api/driver/${encodeURIComponent(token)}/stop`, { method: 'POST' }).catch(() => {});
    }
  }

  // --- Controls ---

  dom.toggleBtn.addEventListener('click', () => {
    if (state.tracking) {
      stopWatching(false);
      setStatus(
        'stopped',
        'Envío pausado',
        'Presiona "Reanudar Ubicación" cuando quieras continuar compartiendo.'
      );
    } else {
      startTracking();
    }
  });

  dom.finishBtn.addEventListener('click', () => {
    stopWatching(true);
    dom.finishBtn.classList.add('hidden');
    setStatus(
      'stopped',
      'Ruta finalizada',
      'Dejaste de compartir tu ubicación. Puedes cerrar esta pestaña o volver a activar cuando salgas.'
    );
  });

  // Notify server cleanly if tab is closed while tracking
  window.addEventListener('pagehide', () => {
    if (state.tracking && token && navigator.sendBeacon) {
      navigator.sendBeacon(`/api/driver/${encodeURIComponent(token)}/stop`, '');
    }
  });

  // --- Bootstrap ---

  async function init() {
    initMiniMap();
    initBattery();

    if (!token) {
      dom.busName.textContent = 'Enlace incompleto';
      dom.busMeta.textContent = 'Falta el identificador del autobús';
      setStatus('stopped', 'Enlace no válido', 'Solicita un nuevo enlace al administrador.');
      dom.toggleBtn.disabled = true;
      return;
    }

    try {
      const res = await fetch(`/api/driver/${encodeURIComponent(token)}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Enlace no encontrado');
      }
      state.bus = data;
      document.title = `${data.name} — Compartir Ubicación`;
      dom.busName.textContent = data.name;
      dom.busColorDot.style.background = data.color || '#2563eb';
      const metaParts = [data.route, data.plate ? `Placa ${data.plate}` : '', data.driverName].filter(Boolean);
      dom.busMeta.textContent = metaParts.join(' · ') || 'Unidad registrada';

      // Automatically request GPS as soon as the driver opens the link
      startTracking();
    } catch (err) {
      dom.busName.textContent = 'Enlace no válido';
      dom.busMeta.textContent = err.message;
      setStatus('stopped', 'Autobús no encontrado', 'Este enlace fue eliminado o regenerado. Pide el link actualizado.');
      dom.toggleBtn.disabled = true;
      showAlert(err.message);
    }
  }

  init();
})();
