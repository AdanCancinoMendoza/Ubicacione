(() => {
  'use strict';

  const SEND_INTERVAL_MS = 3000;

  function getTokenFromUrl() {
    const pathMatch = window.location.pathname.match(/^\/c\/([^/]+)/);
    if (pathMatch) return decodeURIComponent(pathMatch[1]);
    const params = new URLSearchParams(window.location.search);
    return params.get('token') || '';
  }

  const token = getTokenFromUrl();

  const dom = {
    busName: document.getElementById('busName'),
    busColorDot: document.getElementById('busColorDot'),
    alertBox: document.getElementById('alertBox'),
    statusCard: document.getElementById('statusCard'),
    signalIcon: document.getElementById('signalIcon'),
    statusTitle: document.getElementById('statusTitle'),
    statusDesc: document.getElementById('statusDesc'),
    lastUpdateText: document.getElementById('lastUpdateText'),
    retryBtn: document.getElementById('retryBtn'),
    finishBtn: document.getElementById('finishBtn'),
    wakeLockNote: document.getElementById('wakeLockNote'),
  };

  const state = {
    person: null,
    tracking: false,
    watchId: null,
    lastSentAt: 0,
    sentCount: 0,
    batteryLevel: null,
    wakeLock: null,
  };

  function showAlert(message, isWarn = false) {
    dom.alertBox.textContent = message;
    dom.alertBox.className = `alert-box ${isWarn ? 'warn' : ''}`;
    dom.alertBox.classList.remove('hidden');
  }

  function hideAlert() {
    dom.alertBox.classList.add('hidden');
  }

  function setStatus(mode, title, desc) {
    dom.statusCard.className = `minimal-card status-${mode}`;
    dom.statusTitle.textContent = title;
    dom.statusDesc.textContent = desc;

    if (mode === 'live') {
      dom.signalIcon.textContent = '🟢';
      dom.retryBtn.classList.add('hidden');
      dom.finishBtn.classList.remove('hidden');
    } else if (mode === 'waiting') {
      dom.signalIcon.textContent = '📍';
      dom.retryBtn.classList.add('hidden');
      dom.finishBtn.classList.add('hidden');
    } else {
      dom.signalIcon.textContent = '⏸️';
      dom.retryBtn.classList.remove('hidden');
      dom.finishBtn.classList.add('hidden');
    }
  }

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
      // Opcional
    }
  }

  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      state.wakeLock = await navigator.wakeLock.request('screen');
      dom.wakeLockNote.textContent = 'La pantalla permanecerá activa automáticamente mientras compartes tu ubicación.';
      state.wakeLock.addEventListener('release', () => {
        state.wakeLock = null;
      });
    } catch {
      // Opcional
    }
  }

  async function releaseWakeLock() {
    if (state.wakeLock) {
      try {
        await state.wakeLock.release();
      } catch {
        // Ignorar
      }
      state.wakeLock = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.tracking && !state.wakeLock) {
      requestWakeLock();
    }
  });

  async function sendPosition(position, force = false) {
    const now = Date.now();
    if (!force && now - state.lastSentAt < SEND_INTERVAL_MS) return;

    const { latitude, longitude, accuracy, speed, heading } = position.coords;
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
        throw new Error(errData.error || 'Error al enviar los datos');
      }
      state.sentCount += 1;
      hideAlert();
      setStatus(
        'live',
        'Compartiendo ubicación en vivo',
        'Tu ubicación se está actualizando automáticamente.'
      );
      dom.lastUpdateText.textContent = `Último envío: ${new Date().toLocaleTimeString()}`;
      dom.lastUpdateText.classList.remove('hidden');
    } catch (err) {
      showAlert(`Sin conexión (${err.message}). Intentando nuevamente...`, true);
    }
  }

  function handleGeoError(err) {
    if (err.code === 1) {
      stopWatching(false);
      setStatus(
        'stopped',
        'Permiso de ubicación requerido',
        'Permite el acceso a la ubicación en tu navegador y toca "Activar ubicación".'
      );
      showAlert('Permiso bloqueado: actívalo en el ícono de ajustes junto a la barra de direcciones.');
    } else if (err.code === 2) {
      showAlert('Sin señal GPS. Verifica que la ubicación de tu celular esté encendida.', true);
    } else if (err.code === 3) {
      showAlert('Buscando señal GPS...', true);
    }
  }

  function startTracking() {
    if (!state.person) return;
    if (!navigator.geolocation) {
      setStatus('stopped', 'Navegador no compatible', 'Este navegador no soporta GPS.');
      return;
    }
    if (!window.isSecureContext) {
      showAlert('Este enlace requiere HTTPS para acceder al GPS del celular.');
    }
    if (state.tracking) return;

    state.tracking = true;
    state.lastSentAt = 0;
    setStatus(
      'waiting',
      'Conectando ubicación en vivo...',
      'Si el navegador te pregunta, selecciona "Permitir".'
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
      fetch(`/api/driver/${encodeURIComponent(token)}/stop`, { method: 'POST' }).catch(() => { });
    }
  }

  dom.retryBtn.addEventListener('click', () => startTracking());

  dom.finishBtn.addEventListener('click', () => {
    stopWatching(true);
    dom.lastUpdateText.classList.add('hidden');
    setStatus(
      'stopped',
      'Ubicación detenida',
      'Dejaste de compartir tu ubicación. Puedes cerrar esta pestaña.'
    );
  });

  window.addEventListener('pagehide', () => {
    if (state.tracking && token && navigator.sendBeacon) {
      navigator.sendBeacon(`/api/driver/${encodeURIComponent(token)}/stop`, '');
    }
  });

  async function init() {
    initBattery();

    if (!token) {
      dom.busName.textContent = 'Enlace incompleto';
      setStatus('stopped', 'Enlace no válido', 'Solicita un nuevo enlace.');
      dom.retryBtn.classList.add('hidden');
      return;
    }

    try {
      const res = await fetch(`/api/driver/${encodeURIComponent(token)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo encontrar el enlace');

      state.person = data;
      document.title = `${data.name} — Ubicación en Vivo`;
      dom.busName.textContent = data.name;
      dom.busColorDot.style.background = data.color || '#2563eb';

      // Iniciar automáticamente al abrir, sin necesidad de pulsar ningún botón
      startTracking();
    } catch (err) {
      dom.busName.textContent = 'Enlace no válido';
      setStatus('stopped', 'Enlace no encontrado', 'Este enlace fue eliminado o reemplazado.');
      dom.retryBtn.classList.add('hidden');
      showAlert(err.message);
    }
  }

  init();
})();
