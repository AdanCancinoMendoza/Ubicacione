(() => {
  'use strict';

  const COLOR_PALETTE = [
    '#2563eb',
    '#10b981',
    '#f59e0b',
    '#ef4444',
    '#8b5cf6',
    '#06b6d4',
    '#ec4899',
    '#f97316',
  ];

  // Free Tile Layers (no API key required)
  const TILE_LAYERS = {
    voyager: {
      url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
      attribution: '&copy; OpenStreetMap &copy; CARTO',
    },
    osm: {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '&copy; OpenStreetMap contributors',
    },
    dark: {
      url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
      attribution: '&copy; OpenStreetMap &copy; CARTO',
    },
  };

  // Application State
  const state = {
    buses: new Map(),
    markers: new Map(),
    trails: new Map(),
    filter: 'all',
    search: '',
    selectedBusId: null,
    followingBusId: null,
    showTrails: true,
    user: null,
    mode: 'server',
    storageType: 'file',
    persistentStorage: true,
    eventSource: null,
    pollTimer: null,
    simulators: new Map(),
    hasAutoFitted: false,
    lastActivityData: null,
  };

  // DOM Elements
  const dom = {
    sidebar: document.getElementById('sidebar'),
    openSidebarBtn: document.getElementById('openSidebarBtn'),
    closeSidebarBtn: document.getElementById('closeSidebarBtn'),
    connectionBadge: document.getElementById('connectionBadge'),
    connectionText: document.getElementById('connectionText'),
    statTotal: document.getElementById('statTotal'),
    statOnline: document.getElementById('statOnline'),
    statOffline: document.getElementById('statOffline'),
    mobileOnlineCount: document.getElementById('mobileOnlineCount'),
    addBusBtn: document.getElementById('addBusBtn'),
    activityBtn: document.getElementById('activityBtn'),
    searchInput: document.getElementById('searchInput'),
    filterTabs: document.querySelectorAll('.filter-tab'),
    busList: document.getElementById('busList'),
    httpsNotice: document.getElementById('httpsNotice'),
    storageNotice: document.getElementById('storageNotice'),
    currentUserLabel: document.getElementById('currentUserLabel'),
    logoutBtn: document.getElementById('logoutBtn'),
    fitAllBtn: document.getElementById('fitAllBtn'),
    toggleTrailsBtn: document.getElementById('toggleTrailsBtn'),
    mapStyleSelect: document.getElementById('mapStyleSelect'),
    followBanner: document.getElementById('followBanner'),
    followBusName: document.getElementById('followBusName'),
    stopFollowBtn: document.getElementById('stopFollowBtn'),
    // Bus Modal
    busModal: document.getElementById('busModal'),
    modalTitle: document.getElementById('modalTitle'),
    closeModalBtn: document.getElementById('closeModalBtn'),
    cancelModalBtn: document.getElementById('cancelModalBtn'),
    busForm: document.getElementById('busForm'),
    busIdInput: document.getElementById('busIdInput'),
    busNameInput: document.getElementById('busNameInput'),
    busRouteInput: document.getElementById('busRouteInput'),
    busDriverInput: document.getElementById('busDriverInput'),
    busPlateInput: document.getElementById('busPlateInput'),
    busColorInput: document.getElementById('busColorInput'),
    colorSwatches: document.getElementById('colorSwatches'),
    regenTokenField: document.getElementById('regenTokenField'),
    regenTokenInput: document.getElementById('regenTokenInput'),
    // Share Modal
    shareModal: document.getElementById('shareModal'),
    closeShareModalBtn: document.getElementById('closeShareModalBtn'),
    shareBusLabel: document.getElementById('shareBusLabel'),
    shareUrlInput: document.getElementById('shareUrlInput'),
    shareCopyBtn: document.getElementById('shareCopyBtn'),
    shareWhatsappBtn: document.getElementById('shareWhatsappBtn'),
    shareOpenBtn: document.getElementById('shareOpenBtn'),
    // Activity Modal
    activityModal: document.getElementById('activityModal'),
    closeActivityModalBtn: document.getElementById('closeActivityModalBtn'),
    refreshActivityBtn: document.getElementById('refreshActivityBtn'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    activityTabs: document.querySelectorAll('.modal-tab'),
    activityPanes: document.querySelectorAll('.activity-pane'),
    activitySummaryCards: document.getElementById('activitySummaryCards'),
    driverSessionsTbody: document.getElementById('driverSessionsTbody'),
    loginHistoryTbody: document.getElementById('loginHistoryTbody'),
    serverStatusCards: document.getElementById('serverStatusCards'),
    pingUrlInput: document.getElementById('pingUrlInput'),
    copyPingUrlBtn: document.getElementById('copyPingUrlBtn'),
    // Login Modal
    loginModal: document.getElementById('loginModal'),
    loginForm: document.getElementById('loginForm'),
    loginUserInput: document.getElementById('loginUserInput'),
    loginPassInput: document.getElementById('loginPassInput'),
    loginError: document.getElementById('loginError'),
    loginSubmitBtn: document.getElementById('loginSubmitBtn'),
    toastContainer: document.getElementById('toastContainer'),
  };

  // --- Map Init ---
  const map = L.map('map', {
    center: [19.4326, -99.1332],
    zoom: 12,
    zoomControl: true,
  });

  let activeTileLayer = null;
  function setMapStyle(styleKey) {
    const cfg = TILE_LAYERS[styleKey] || TILE_LAYERS.voyager;
    if (activeTileLayer) map.removeLayer(activeTileLayer);
    activeTileLayer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: 19,
    }).addTo(map);
    localStorage.setItem('bustrack_map_style', styleKey);
  }

  const savedStyle = localStorage.getItem('bustrack_map_style') || 'voyager';
  dom.mapStyleSelect.value = savedStyle;
  setMapStyle(savedStyle);

  map.on('dragstart', () => {
    if (state.followingBusId) setFollowing(null);
  });

  // --- Helpers ---

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getDriverUrl(token) {
    return `${window.location.origin}/c/${encodeURIComponent(token)}`;
  }

  function getWhatsappUrl(bus) {
    const url = getDriverUrl(bus.token);
    const text = `Hola${bus.driverName ? ' ' + bus.driverName : ''}, abre este enlace para compartir la ubicación en vivo de ${bus.name}: ${url}`;
    return `https://wa.me/?text=${encodeURIComponent(text)}`;
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) return `${hrs}h ${mins}m`;
    if (mins > 0) return `${mins}m ${secs}s`;
    return `${secs}s`;
  }

  function formatDateTime(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleString('es-MX', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  function formatRelativeTime(ts) {
    if (!ts) return 'Nunca';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 5) return 'ahora mismo';
    if (diffSec < 60) return `hace ${diffSec}s`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `hace ${mins} min`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `hace ${hrs}h`;
    return new Date(ts).toLocaleDateString();
  }

  function statusLabel(status) {
    if (status === 'online') return 'En ruta';
    if (status === 'idle') return 'En espera';
    return 'Sin señal';
  }

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    dom.toastContainer.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  async function copyToClipboard(text, msg = 'Copiado al portapapeles') {
    try {
      await navigator.clipboard.writeText(text);
      showToast(msg, 'success');
    } catch {
      const temp = document.createElement('textarea');
      temp.value = text;
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      temp.remove();
      showToast(msg, 'success');
    }
  }

  function requireLoginUI() {
    stopRealtimeUpdates();
    state.user = null;
    dom.logoutBtn.classList.add('hidden');
    dom.currentUserLabel.textContent = 'Sesión: desconectado';
    dom.loginModal.classList.remove('hidden');
    dom.loginUserInput.focus();
  }

  async function apiFetch(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, { ...options, headers, credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      requireLoginUI();
      throw new Error(data.error || 'Sesión expirada');
    }
    if (!res.ok) {
      const err = new Error(data.error || `Error ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // --- Map Markers & Trails ---

  function createBusIcon(bus) {
    const isOnline = bus.status === 'online';
    const isOffline = bus.status === 'offline';
    const pulseHtml = isOnline
      ? `<div class="bus-pulse" style="background:${escapeHtml(bus.color)}"></div>`
      : '';

    const html = `
      <div class="bus-marker">
        <div class="bus-pin ${isOffline ? 'offline' : ''}" style="background:${escapeHtml(bus.color)}">
          ${pulseHtml}
          <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/>
            <path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/>
            <circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/>
          </svg>
        </div>
        <div class="bus-label-tag">${escapeHtml(bus.name)}</div>
      </div>
    `;

    return L.divIcon({
      className: 'bus-marker-wrapper',
      html,
      iconSize: [90, 56],
      iconAnchor: [45, 22],
      popupAnchor: [0, -24],
    });
  }

  function buildPopupHtml(bus) {
    const loc = bus.location;
    const speed = loc && loc.speedKmh !== null && loc.speedKmh !== undefined ? `${loc.speedKmh} km/h` : '--';
    const acc = loc && loc.accuracy !== null ? `±${loc.accuracy} m` : '--';
    const bat = bus.battery !== null && bus.battery !== undefined ? `${bus.battery}%` : '--';
    const activeToday = formatDuration(bus.todayActiveMs || 0);
    const gmapsUrl = loc ? `https://www.google.com/maps?q=${loc.lat},${loc.lng}` : '#';

    return `
      <div class="popup-box" data-bus-popup="${escapeHtml(bus.id)}">
        <div class="popup-title">
          <span>${escapeHtml(bus.name)}</span>
          <span class="status-pill ${bus.status}">${statusLabel(bus.status)}</span>
        </div>
        ${bus.route ? `<div style="color:#94a3b8;font-size:0.78rem">${escapeHtml(bus.route)}</div>` : ''}
        <div class="popup-grid">
          <div class="popup-kv"><small>Velocidad</small><strong>${speed}</strong></div>
          <div class="popup-kv"><small>Activo hoy</small><strong>${activeToday}</strong></div>
          <div class="popup-kv"><small>Precisión GPS</small><strong>${acc}</strong></div>
          <div class="popup-kv"><small>Batería</small><strong>${bat}</strong></div>
        </div>
        <div style="font-size:0.74rem;color:#94a3b8">
          Última señal: <strong>${formatRelativeTime(bus.lastSeen)}</strong>
          ${bus.driverName ? ` · ${escapeHtml(bus.driverName)}` : ''}
        </div>
        <div id="addr-${escapeHtml(bus.id)}" class="popup-address hidden"></div>
        <div class="popup-actions">
          <button class="mini-btn" onclick="window.__busActions.follow('${escapeHtml(bus.id)}')">🎯 Seguir</button>
          <button class="mini-btn" onclick="window.__busActions.geocode('${escapeHtml(bus.id)}')">📍 Dirección</button>
          <a class="mini-btn" href="${gmapsUrl}" target="_blank" rel="noopener noreferrer">🗺️ Google Maps</a>
          <button class="mini-btn" onclick="window.__busActions.clearTrail('${escapeHtml(bus.id)}')">🧹 Limpiar ruta</button>
        </div>
      </div>
    `;
  }

  function syncBusOnMap(bus) {
    if (bus.location && Number.isFinite(bus.location.lat) && Number.isFinite(bus.location.lng)) {
      const latlng = [bus.location.lat, bus.location.lng];
      let marker = state.markers.get(bus.id);
      if (!marker) {
        marker = L.marker(latlng, { icon: createBusIcon(bus) }).addTo(map);
        marker.bindPopup(buildPopupHtml(bus));
        marker.on('click', () => {
          state.selectedBusId = bus.id;
          renderSidebar();
        });
        state.markers.set(bus.id, marker);
      } else {
        marker.setLatLng(latlng);
        marker.setIcon(createBusIcon(bus));
        marker.setPopupContent(buildPopupHtml(bus));
      }

      if (state.followingBusId === bus.id) {
        map.panTo(latlng, { animate: true, duration: 0.6 });
      }
    } else {
      removeBusFromMap(bus.id);
    }

    const existingTrail = state.trails.get(bus.id);
    const points = Array.isArray(bus.trail) ? bus.trail.map((p) => [p[0], p[1]]) : [];
    if (state.showTrails && points.length >= 2) {
      if (existingTrail) {
        existingTrail.setLatLngs(points);
        existingTrail.setStyle({ color: bus.color });
      } else {
        const poly = L.polyline(points, {
          color: bus.color,
          weight: 4,
          opacity: 0.72,
          dashArray: bus.status === 'offline' ? '6, 8' : null,
        }).addTo(map);
        state.trails.set(bus.id, poly);
      }
    } else if (existingTrail) {
      map.removeLayer(existingTrail);
      state.trails.delete(bus.id);
    }
  }

  function removeBusFromMap(busId) {
    const marker = state.markers.get(busId);
    if (marker) {
      map.removeLayer(marker);
      state.markers.delete(busId);
    }
    const trail = state.trails.get(busId);
    if (trail) {
      map.removeLayer(trail);
      state.trails.delete(busId);
    }
  }

  function fitAllBuses() {
    const coords = [];
    for (const bus of state.buses.values()) {
      if (bus.location) coords.push([bus.location.lat, bus.location.lng]);
    }
    if (coords.length === 0) {
      showToast('Aún no hay autobuses enviando ubicación', 'info');
      return;
    }
    if (coords.length === 1) {
      map.setView(coords[0], 15, { animate: true });
    } else {
      map.fitBounds(coords, { padding: [55, 55], maxZoom: 16 });
    }
  }

  function setFollowing(busId) {
    state.followingBusId = busId;
    if (!busId) {
      dom.followBanner.classList.add('hidden');
      return;
    }
    const bus = state.buses.get(busId);
    if (!bus) {
      dom.followBanner.classList.add('hidden');
      return;
    }
    dom.followBusName.textContent = bus.name;
    dom.followBanner.classList.remove('hidden');
    if (bus.location) {
      map.setView([bus.location.lat, bus.location.lng], Math.max(map.getZoom(), 15), { animate: true });
    }
  }

  // --- Sidebar Rendering ---

  function renderSidebar() {
    const buses = Array.from(state.buses.values());
    const onlineCount = buses.filter((b) => b.status === 'online' || b.status === 'idle').length;
    const offlineCount = buses.length - onlineCount;

    dom.statTotal.textContent = buses.length;
    dom.statOnline.textContent = onlineCount;
    dom.statOffline.textContent = offlineCount;
    dom.mobileOnlineCount.textContent = onlineCount;

    const query = state.search.trim().toLowerCase();
    const filtered = buses.filter((b) => {
      if (state.filter === 'online' && b.status === 'offline') return false;
      if (state.filter === 'offline' && b.status !== 'offline') return false;
      if (!query) return true;
      const haystack = `${b.name} ${b.route} ${b.driverName} ${b.plate}`.toLowerCase();
      return haystack.includes(query);
    });

    if (filtered.length === 0) {
      dom.busList.innerHTML = `<div class="empty-state">${
        buses.length === 0
          ? 'No tienes autobuses registrados. Haz clic en "+ Autobús".'
          : 'No se encontraron unidades con ese filtro.'
      }</div>`;
      return;
    }

    dom.busList.innerHTML = filtered
      .map((bus) => {
        const isSimulating = state.simulators.has(bus.id);
        const speedText =
          bus.location && bus.location.speedKmh !== null && bus.status !== 'offline'
            ? `⚡ ${bus.location.speedKmh} km/h`
            : '';
        const batText = bus.battery !== null ? `🔋 ${bus.battery}%` : '';
        const activeTodayText =
          bus.todayActiveMs > 0 ? `⏱️ Hoy: ${formatDuration(bus.todayActiveMs)}` : '';

        return `
          <article class="bus-card ${state.selectedBusId === bus.id ? 'selected' : ''}" data-bus-id="${escapeHtml(bus.id)}">
            <div class="bus-card-top">
              <div class="bus-title-group">
                <span class="bus-color-dot" style="background:${escapeHtml(bus.color)}"></span>
                <div style="min-width:0">
                  <div class="bus-name">${escapeHtml(bus.name)}</div>
                  <div class="bus-route">${escapeHtml(bus.route || 'Sin ruta asignada')}</div>
                </div>
              </div>
              <span class="status-pill ${bus.status}">${statusLabel(bus.status)}</span>
            </div>

            <div class="bus-meta">
              ${bus.driverName ? `<span>👤 ${escapeHtml(bus.driverName)}</span>` : ''}
              ${bus.plate ? `<span>🪪 ${escapeHtml(bus.plate)}</span>` : ''}
              <span>🕒 ${formatRelativeTime(bus.lastSeen)}</span>
              ${activeTodayText ? `<span>${activeTodayText}</span>` : ''}
              ${speedText ? `<span>${speedText}</span>` : ''}
              ${batText ? `<span>${batText}</span>` : ''}
            </div>

            <div class="bus-actions">
              <button class="mini-btn copy-btn" data-action="share" data-id="${escapeHtml(bus.id)}" title="Ver o copiar link del chofer">
                🔗 Link chofer
              </button>
              <a class="mini-btn wa-btn" href="${getWhatsappUrl(bus)}" target="_blank" rel="noopener noreferrer" data-stop-card="true" title="Enviar enlace por WhatsApp">
                💬 WhatsApp
              </a>
              <button class="mini-btn sim-btn ${isSimulating ? 'running' : ''}" data-action="simulate" data-id="${escapeHtml(bus.id)}" title="Simular movimiento GPS para probar">
                ${isSimulating ? '⏹ Detener' : '▶ Simular'}
              </button>
              <button class="mini-btn" data-action="edit" data-id="${escapeHtml(bus.id)}" title="Editar autobús">
                ✏️
              </button>
              <button class="mini-btn danger-btn" data-action="delete" data-id="${escapeHtml(bus.id)}" title="Eliminar autobús">
                🗑️
              </button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  // --- Activity & Login Audit Modal ---

  async function loadActivityModal() {
    dom.pingUrlInput.value = `${window.location.origin}/api/ping`;
    try {
      const data = await apiFetch('/api/activity');
      state.lastActivityData = data;
      renderActivityData(data);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderActivityData(data) {
    // 1. Summary cards per bus
    if (!data.busesSummary || data.busesSummary.length === 0) {
      dom.activitySummaryCards.innerHTML = '<div class="empty-state">No hay unidades registradas.</div>';
    } else {
      dom.activitySummaryCards.innerHTML = data.busesSummary
        .map(
          (b) => `
          <div class="activity-card">
            <div class="activity-card-title">
              <span class="bus-color-dot" style="background:${escapeHtml(b.color)}"></span>
              <span>${escapeHtml(b.name)}</span>
            </div>
            <div class="activity-card-big">${formatDuration(b.todayActiveMs)}</div>
            <div class="activity-card-sub">Activo hoy · Total: ${formatDuration(b.totalActiveMs)}</div>
            <div class="activity-card-sub">${b.sessionsCount} turnos · ${b.totalDistanceKm} km</div>
          </div>
        `
        )
        .join('');
    }

    // 2. Driver sessions table
    if (!data.driverSessions || data.driverSessions.length === 0) {
      dom.driverSessionsTbody.innerHTML =
        '<tr><td colspan="6" class="empty-cell">Aún no hay turnos registrados. Cuando un chofer abra su link aparecerá aquí.</td></tr>';
    } else {
      dom.driverSessionsTbody.innerHTML = data.driverSessions
        .map(
          (s) => `
          <tr>
            <td><strong>${escapeHtml(s.busName)}</strong>${s.driverName ? `<br><small style="color:#94a3b8">${escapeHtml(s.driverName)}</small>` : ''}</td>
            <td>${formatDateTime(s.startedAt)}</td>
            <td>${s.active ? '<span class="status-pill online">En curso</span>' : formatDateTime(s.endedAt)}</td>
            <td><strong>${formatDuration(s.durationMs)}</strong></td>
            <td>${s.distanceKm} km</td>
            <td>${escapeHtml(s.reason || '—')}</td>
          </tr>
        `
        )
        .join('');
    }

    // 3. Login history table
    if (!data.loginHistory || data.loginHistory.length === 0) {
      dom.loginHistoryTbody.innerHTML =
        '<tr><td colspan="5" class="empty-cell">Sin registros de inicio de sesión todavía.</td></tr>';
    } else {
      dom.loginHistoryTbody.innerHTML = data.loginHistory
        .map(
          (l) => `
          <tr>
            <td>${formatDateTime(l.timestamp)}</td>
            <td><strong>${escapeHtml(l.username)}</strong></td>
            <td><span class="status-pill ${l.success ? 'online' : 'offline'}">${l.success ? 'Exitoso' : 'Rechazado'}</span></td>
            <td>${escapeHtml(l.ip)}</td>
            <td title="${escapeHtml(l.userAgent)}">${escapeHtml((l.userAgent || '').slice(0, 38))}</td>
          </tr>
        `
        )
        .join('');
    }

    // 4. Server 24/7 uptime & Storage cards
    const ka = data.server.keepAlive || {};
    const userSess = data.currentUser || {};
    const isServerless = data.server.mode === 'serverless';
    const storageLabel =
      data.server.storageType === 'upstash'
        ? 'Upstash Redis'
        : isServerless
          ? 'Temporal (/tmp)'
          : 'JSON Local';

    dom.serverStatusCards.innerHTML = `
      <div class="activity-card">
        <div class="activity-card-title">🟢 Disponibilidad 24/7</div>
        <div class="activity-card-big">${isServerless ? 'Vercel 24/7' : formatDuration(data.server.uptimeMs)}</div>
        <div class="activity-card-sub">${isServerless ? 'Sin suspensión automática' : 'Desde ' + formatDateTime(data.server.startedAt)}</div>
      </div>
      <div class="activity-card">
        <div class="activity-card-title">💾 Base de Datos</div>
        <div class="activity-card-big">${storageLabel}</div>
        <div class="activity-card-sub">${data.server.persistentStorage ? 'Guardado permanente activo' : 'Conecta Upstash en Vercel Storage'}</div>
      </div>
      <div class="activity-card">
        <div class="activity-card-title">⚡ Modo Tiempo Real</div>
        <div class="activity-card-big">${isServerless ? 'Live Sync 3s' : 'SSE Directo'}</div>
        <div class="activity-card-sub">${
          isServerless
            ? 'Actualización cada 3 segundos'
            : ka.enabled
              ? `Keep-Alive: ${ka.pingCount} pings`
              : 'Endpoint: /api/ping'
        }</div>
      </div>
      <div class="activity-card">
        <div class="activity-card-title">👤 Tu Sesión Actual</div>
        <div class="activity-card-big">${formatDuration(userSess.sessionDurationMs || 0)}</div>
        <div class="activity-card-sub">Usuario: ${escapeHtml(userSess.username || '—')}</div>
      </div>
    `;
  }

  function exportSessionsCsv() {
    const sessions = state.lastActivityData?.driverSessions || [];
    if (sessions.length === 0) {
      showToast('No hay turnos para exportar todavía', 'info');
      return;
    }
    const header = ['Unidad', 'Chofer', 'Ruta', 'Inicio', 'Fin', 'Duracion_Minutos', 'Distancia_Km', 'Estado'];
    const rows = sessions.map((s) => [
      s.busName,
      s.driverName || '',
      s.route || '',
      new Date(s.startedAt).toISOString(),
      s.endedAt ? new Date(s.endedAt).toISOString() : 'EN_CURSO',
      Math.round((s.durationMs || 0) / 6000) / 10,
      s.distanceKm || 0,
      s.reason || '',
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `actividad-autobuses-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Archivo CSV descargado', 'success');
  }

  // --- Global Popup Callbacks ---

  window.__busActions = {
    follow(busId) {
      setFollowing(busId);
    },
    async geocode(busId) {
      const bus = state.buses.get(busId);
      if (!bus || !bus.location) return;
      const box = document.getElementById(`addr-${busId}`);
      if (!box) return;
      box.classList.remove('hidden');
      box.textContent = 'Buscando dirección...';
      try {
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${bus.location.lat}&lon=${bus.location.lng}&accept-language=es`;
        const res = await fetch(url);
        const data = await res.json();
        box.textContent = data.display_name || 'Dirección no disponible';
      } catch {
        box.textContent = 'No se pudo consultar la dirección en este momento.';
      }
    },
    async clearTrail(busId) {
      try {
        await apiFetch(`/api/buses/${encodeURIComponent(busId)}/clear-trail`, { method: 'POST' });
        showToast('Recorrido limpiado', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    },
  };

  // --- Demo GPS Simulator ---

  function toggleSimulator(busId) {
    const bus = state.buses.get(busId);
    if (!bus) return;

    if (state.simulators.has(busId)) {
      clearInterval(state.simulators.get(busId));
      state.simulators.delete(busId);
      fetch(`/api/driver/${encodeURIComponent(bus.token)}/stop`, { method: 'POST' }).catch(() => {});
      showToast(`Simulación detenida para ${bus.name}`);
      renderSidebar();
      return;
    }

    const center = map.getCenter();
    let lat = bus.location ? bus.location.lat : center.lat + (Math.random() - 0.5) * 0.01;
    let lng = bus.location ? bus.location.lng : center.lng + (Math.random() - 0.5) * 0.01;
    let angle = Math.random() * Math.PI * 2;
    let battery = 92;

    const sendStep = () => {
      const currentBus = state.buses.get(busId);
      if (!currentBus) {
        clearInterval(state.simulators.get(busId));
        state.simulators.delete(busId);
        return;
      }
      angle += (Math.random() - 0.5) * 0.35;
      const stepDist = 0.00045;
      lat += Math.cos(angle) * stepDist;
      lng += Math.sin(angle) * stepDist;
      const heading = ((angle * 180) / Math.PI + 360) % 360;
      const speedMs = 8 + Math.random() * 6;
      battery = Math.max(15, battery - 0.1);

      fetch(`/api/driver/${encodeURIComponent(currentBus.token)}/location`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lat,
          lng,
          accuracy: 8,
          speed: speedMs,
          heading,
          battery: Math.round(battery),
        }),
      }).catch(() => {});
    };

    sendStep();
    const timer = setInterval(sendStep, 2500);
    state.simulators.set(busId, timer);
    showToast(`Simulando GPS en vivo para ${bus.name}`, 'success');
    renderSidebar();
  }

  // --- Modals ---

  function initColorSwatches() {
    dom.colorSwatches.innerHTML = COLOR_PALETTE.map(
      (c) => `<button type="button" class="color-swatch" data-color="${c}" style="background:${c}" aria-label="Color ${c}"></button>`
    ).join('');

    dom.colorSwatches.addEventListener('click', (e) => {
      const btn = e.target.closest('.color-swatch');
      if (!btn) return;
      setSelectedColor(btn.dataset.color);
    });

    dom.busColorInput.addEventListener('input', () => {
      setSelectedColor(dom.busColorInput.value);
    });
  }

  function setSelectedColor(color) {
    dom.busColorInput.value = color;
    dom.colorSwatches.querySelectorAll('.color-swatch').forEach((el) => {
      el.classList.toggle('active', el.dataset.color.toLowerCase() === color.toLowerCase());
    });
  }

  function openBusModal(bus = null) {
    dom.busForm.reset();
    if (bus) {
      dom.modalTitle.textContent = `Editar ${bus.name}`;
      dom.busIdInput.value = bus.id;
      dom.busNameInput.value = bus.name;
      dom.busRouteInput.value = bus.route || '';
      dom.busDriverInput.value = bus.driverName || '';
      dom.busPlateInput.value = bus.plate || '';
      setSelectedColor(bus.color || COLOR_PALETTE[0]);
      dom.regenTokenField.classList.remove('hidden');
      dom.regenTokenInput.checked = false;
    } else {
      dom.modalTitle.textContent = 'Registrar Autobús';
      dom.busIdInput.value = '';
      setSelectedColor(COLOR_PALETTE[state.buses.size % COLOR_PALETTE.length]);
      dom.regenTokenField.classList.add('hidden');
    }
    dom.busModal.classList.remove('hidden');
    dom.busNameInput.focus();
  }

  function closeBusModal() {
    dom.busModal.classList.add('hidden');
  }

  function openShareModal(bus) {
    const url = getDriverUrl(bus.token);
    dom.shareBusLabel.textContent = bus.name;
    dom.shareUrlInput.value = url;
    dom.shareWhatsappBtn.href = getWhatsappUrl(bus);
    dom.shareOpenBtn.href = url;
    dom.shareModal.classList.remove('hidden');
  }

  function closeShareModal() {
    dom.shareModal.classList.add('hidden');
  }

  // --- Real-time Sync (SSE for Persistent Server / Smart 3s Polling for Vercel Serverless) ---

  function setConnectionStatus(status, text) {
    dom.connectionBadge.className = `conn-badge ${status}`;
    dom.connectionText.textContent = text;
  }

  function applyBusesSnapshot(buses) {
    const seenIds = new Set();
    let anyFirstLocation = false;
    for (const bus of buses || []) {
      const prev = state.buses.get(bus.id);
      if ((!prev || !prev.location) && Boolean(bus.location)) anyFirstLocation = true;
      state.buses.set(bus.id, bus);
      seenIds.add(bus.id);
      syncBusOnMap(bus);
    }
    for (const id of Array.from(state.buses.keys())) {
      if (!seenIds.has(id)) {
        state.buses.delete(id);
        removeBusFromMap(id);
        if (state.followingBusId === id) setFollowing(null);
      }
    }
    renderSidebar();
    if (!state.hasAutoFitted && (anyFirstLocation || Array.from(state.buses.values()).some((b) => b.location))) {
      fitAllBuses();
      state.hasAutoFitted = true;
    }
  }

  function stopRealtimeUpdates() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  async function pollBusesOnce() {
    try {
      const data = await apiFetch('/api/buses');
      setConnectionStatus('connected', 'En vivo');
      applyBusesSnapshot(data.buses || []);
    } catch {
      if (state.user) setConnectionStatus('disconnected', 'Reconectando...');
    }
  }

  function startRealtimeUpdates() {
    stopRealtimeUpdates();

    if (state.mode === 'serverless') {
      setConnectionStatus('connecting', 'Sincronizando');
      pollBusesOnce();
      state.pollTimer = setInterval(pollBusesOnce, 3000);
      return;
    }

    setConnectionStatus('connecting', 'Conectando');
    const es = new EventSource('/api/stream');
    state.eventSource = es;

    es.onopen = () => {
      setConnectionStatus('connected', 'En vivo');
    };

    es.addEventListener('snapshot', (ev) => {
      const data = JSON.parse(ev.data);
      applyBusesSnapshot(data.buses || []);
    });

    es.addEventListener('bus_created', (ev) => {
      const bus = JSON.parse(ev.data);
      state.buses.set(bus.id, bus);
      syncBusOnMap(bus);
      renderSidebar();
    });

    es.addEventListener('bus_update', (ev) => {
      const bus = JSON.parse(ev.data);
      const prev = state.buses.get(bus.id);
      const isFirstLocation = (!prev || !prev.location) && Boolean(bus.location);
      state.buses.set(bus.id, bus);
      syncBusOnMap(bus);
      renderSidebar();
      if (isFirstLocation && !state.hasAutoFitted) {
        fitAllBuses();
        state.hasAutoFitted = true;
      }
    });

    es.addEventListener('bus_deleted', (ev) => {
      const { id } = JSON.parse(ev.data);
      if (state.simulators.has(id)) {
        clearInterval(state.simulators.get(id));
        state.simulators.delete(id);
      }
      state.buses.delete(id);
      removeBusFromMap(id);
      if (state.followingBusId === id) setFollowing(null);
      renderSidebar();
    });

    es.onerror = () => {
      setConnectionStatus('disconnected', 'Reconectando...');
    };
  }

  function onAuthenticated(user, meta = {}) {
    state.user = user;
    if (meta.mode) state.mode = meta.mode;
    if (meta.storageType) state.storageType = meta.storageType;
    if (meta.persistentStorage !== undefined) state.persistentStorage = meta.persistentStorage;

    dom.storageNotice.classList.toggle(
      'hidden',
      !(state.mode === 'serverless' && !state.persistentStorage)
    );
    dom.loginModal.classList.add('hidden');
    dom.loginError.classList.add('hidden');
    dom.logoutBtn.classList.remove('hidden');
    dom.currentUserLabel.textContent = `👤 ${user.username} · Inicio ${formatDateTime(user.loginAt)}`;
    startRealtimeUpdates();
  }

  // --- Event Listeners ---

  dom.openSidebarBtn.addEventListener('click', () => dom.sidebar.classList.add('open'));
  dom.closeSidebarBtn.addEventListener('click', () => dom.sidebar.classList.remove('open'));
  dom.addBusBtn.addEventListener('click', () => openBusModal(null));
  dom.closeModalBtn.addEventListener('click', closeBusModal);
  dom.cancelModalBtn.addEventListener('click', closeBusModal);
  dom.closeShareModalBtn.addEventListener('click', closeShareModal);
  dom.stopFollowBtn.addEventListener('click', () => setFollowing(null));
  dom.fitAllBtn.addEventListener('click', fitAllBuses);

  dom.activityBtn.addEventListener('click', () => {
    dom.activityModal.classList.remove('hidden');
    loadActivityModal();
  });
  dom.closeActivityModalBtn.addEventListener('click', () => dom.activityModal.classList.add('hidden'));
  dom.refreshActivityBtn.addEventListener('click', loadActivityModal);
  dom.exportCsvBtn.addEventListener('click', exportSessionsCsv);
  dom.copyPingUrlBtn.addEventListener('click', () =>
    copyToClipboard(dom.pingUrlInput.value, 'URL /api/ping copiada')
  );

  dom.activityTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      dom.activityTabs.forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.tab;
      dom.activityPanes.forEach((pane) => {
        pane.classList.toggle('hidden', pane.id !== `tab-${target}`);
      });
    });
  });

  dom.toggleTrailsBtn.addEventListener('click', () => {
    state.showTrails = !state.showTrails;
    dom.toggleTrailsBtn.classList.toggle('active', state.showTrails);
    for (const bus of state.buses.values()) {
      syncBusOnMap(bus);
    }
  });

  dom.mapStyleSelect.addEventListener('change', (e) => setMapStyle(e.target.value));

  dom.searchInput.addEventListener('input', (e) => {
    state.search = e.target.value;
    renderSidebar();
  });

  dom.filterTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      dom.filterTabs.forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      state.filter = tab.dataset.filter;
      renderSidebar();
    });
  });

  dom.shareCopyBtn.addEventListener('click', () => {
    copyToClipboard(dom.shareUrlInput.value, 'Enlace del chofer copiado');
  });

  [dom.busModal, dom.shareModal, dom.activityModal].forEach((modal) => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.add('hidden');
    });
  });

  // Login Form Submit
  dom.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    dom.loginError.classList.add('hidden');
    dom.loginSubmitBtn.disabled = true;
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          username: dom.loginUserInput.value.trim(),
          password: dom.loginPassInput.value,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        dom.loginError.textContent = data.error || 'Error al iniciar sesión';
        dom.loginError.classList.remove('hidden');
        return;
      }
      dom.loginForm.reset();
      onAuthenticated(data.user, data);
      showToast(`Bienvenido, ${data.user.username}`, 'success');
    } catch {
      dom.loginError.textContent = 'No se pudo conectar con el servidor.';
      dom.loginError.classList.remove('hidden');
    } finally {
      dom.loginSubmitBtn.disabled = false;
    }
  });

  // Logout
  dom.logoutBtn.addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    requireLoginUI();
    showToast('Sesión cerrada');
  });

  // Bus Form submit
  dom.busForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = dom.busIdInput.value;
    const payload = {
      name: dom.busNameInput.value.trim(),
      route: dom.busRouteInput.value.trim(),
      driverName: dom.busDriverInput.value.trim(),
      plate: dom.busPlateInput.value.trim(),
      color: dom.busColorInput.value,
      regenerateToken: Boolean(id && dom.regenTokenInput.checked),
    };

    try {
      if (id) {
        const { bus } = await apiFetch(`/api/buses/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        state.buses.set(bus.id, bus);
        syncBusOnMap(bus);
        renderSidebar();
        closeBusModal();
        showToast(`${bus.name} actualizado`, 'success');
        if (payload.regenerateToken) openShareModal(bus);
      } else {
        const { bus } = await apiFetch('/api/buses', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.buses.set(bus.id, bus);
        syncBusOnMap(bus);
        renderSidebar();
        closeBusModal();
        showToast(`${bus.name} registrado`, 'success');
        openShareModal(bus);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Delegated clicks inside bus list
  dom.busList.addEventListener('click', async (e) => {
    if (e.target.closest('[data-stop-card="true"]')) return;

    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      e.stopPropagation();
      const action = actionBtn.dataset.action;
      const id = actionBtn.dataset.id;
      const bus = state.buses.get(id);
      if (!bus) return;

      if (action === 'share') {
        openShareModal(bus);
      } else if (action === 'simulate') {
        toggleSimulator(id);
      } else if (action === 'edit') {
        openBusModal(bus);
      } else if (action === 'delete') {
        if (!confirm(`¿Eliminar "${bus.name}"? El enlace del chofer dejará de funcionar.`)) return;
        try {
          await apiFetch(`/api/buses/${encodeURIComponent(id)}`, { method: 'DELETE' });
          state.buses.delete(id);
          removeBusFromMap(id);
          renderSidebar();
          showToast(`${bus.name} eliminado`, 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
      return;
    }

    const card = e.target.closest('.bus-card');
    if (!card) return;
    const bus = state.buses.get(card.dataset.busId);
    if (!bus) return;

    state.selectedBusId = bus.id;
    renderSidebar();
    dom.sidebar.classList.remove('open');

    if (bus.location) {
      map.setView([bus.location.lat, bus.location.lng], Math.max(map.getZoom(), 15), { animate: true });
      const marker = state.markers.get(bus.id);
      if (marker) marker.openPopup();
    } else {
      showToast(`${bus.name} aún no ha enviado su ubicación. Comparte su link al chofer.`, 'info');
      openShareModal(bus);
    }
  });

  // Periodic refresh of relative timestamps & active durations
  setInterval(() => {
    if (state.buses.size > 0 && state.user) renderSidebar();
  }, 5000);

  // --- Bootstrap ---

  async function init() {
    initColorSwatches();

    const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
    if (window.location.protocol !== 'https:' && !isLocal) {
      dom.httpsNotice.classList.remove('hidden');
    }

    if (navigator.geolocation && !state.hasAutoFitted) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (!state.hasAutoFitted) {
            map.setView([pos.coords.latitude, pos.coords.longitude], 13);
          }
        },
        () => {},
        { maximumAge: 600000, timeout: 4000 }
      );
    }

    try {
      const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
      const auth = await res.json();
      if (auth.authenticated && auth.user) {
        onAuthenticated(auth.user, auth);
      } else {
        requireLoginUI();
      }
    } catch {
      requireLoginUI();
    }
  }

  init();
})();
