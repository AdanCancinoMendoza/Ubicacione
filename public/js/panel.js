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

  // 100% Free Tile Layers — NO API KEY REQUIRED
  const TILE_LAYERS = {
    osm: {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
      darkFilter: false,
    },
    dark: {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
      darkFilter: true,
    },
    satellite: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Tiles &copy; Esri &mdash; World Imagery',
      maxZoom: 19,
      darkFilter: false,
    },
    topo: {
      url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      attribution: '&copy; OpenStreetMap &copy; OpenTopoMap',
      maxZoom: 17,
      darkFilter: false,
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
    mapEl: document.getElementById('map'),
    followBanner: document.getElementById('followBanner'),
    followBusName: document.getElementById('followBusName'),
    stopFollowBtn: document.getElementById('stopFollowBtn'),
    // Person Modal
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
    const key = TILE_LAYERS[styleKey] ? styleKey : 'osm';
    const cfg = TILE_LAYERS[key];
    if (activeTileLayer) map.removeLayer(activeTileLayer);
    dom.mapEl.classList.toggle('map-dark-tiles', Boolean(cfg.darkFilter));
    activeTileLayer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom || 19,
    }).addTo(map);
    dom.mapStyleSelect.value = key;
    localStorage.setItem('geolink_map_style', key);
  }

  const savedStyle = localStorage.getItem('geolink_map_style') || 'osm';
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

  function getShareUrl(token) {
    return `${window.location.origin}/c/${encodeURIComponent(token)}`;
  }

  function getWhatsappUrl(person) {
    const url = getShareUrl(person.token);
    const text = `Hola ${person.name}, abre este enlace para compartir tu ubicación en vivo: ${url}`;
    const digits = String(person.driverName || '').replace(/\D+/g, '');
    if (digits.length >= 10) {
      return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
    }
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
    if (status === 'online') return 'En línea';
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

  function createPersonIcon(person) {
    const isOnline = person.status === 'online';
    const isOffline = person.status === 'offline';
    const pulseHtml = isOnline
      ? `<div class="bus-pulse" style="background:${escapeHtml(person.color)}"></div>`
      : '';

    const html = `
      <div class="bus-marker">
        <div class="bus-pin ${isOffline ? 'offline' : ''}" style="background:${escapeHtml(person.color)}">
          ${pulseHtml}
          <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
            <circle cx="12" cy="7" r="4" />
          </svg>
        </div>
        <div class="bus-label-tag">${escapeHtml(person.name)}</div>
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

  function buildPopupHtml(person) {
    const loc = person.location;
    const speed = loc && loc.speedKmh !== null && loc.speedKmh !== undefined ? `${loc.speedKmh} km/h` : '--';
    const acc = loc && loc.accuracy !== null ? `±${loc.accuracy} m` : '--';
    const bat = person.battery !== null && person.battery !== undefined ? `${person.battery}%` : '--';
    const activeToday = formatDuration(person.todayActiveMs || 0);
    const gmapsUrl = loc ? `https://www.google.com/maps?q=${loc.lat},${loc.lng}` : '#';

    return `
      <div class="popup-box" data-bus-popup="${escapeHtml(person.id)}">
        <div class="popup-title">
          <span>${escapeHtml(person.name)}</span>
          <span class="status-pill ${person.status}">${statusLabel(person.status)}</span>
        </div>
        ${person.route ? `<div style="color:#94a3b8;font-size:0.78rem">${escapeHtml(person.route)}</div>` : ''}
        <div class="popup-grid">
          <div class="popup-kv"><small>Velocidad</small><strong>${speed}</strong></div>
          <div class="popup-kv"><small>Activo hoy</small><strong>${activeToday}</strong></div>
          <div class="popup-kv"><small>Precisión GPS</small><strong>${acc}</strong></div>
          <div class="popup-kv"><small>Batería</small><strong>${bat}</strong></div>
        </div>
        <div style="font-size:0.74rem;color:#94a3b8">
          Última señal: <strong>${formatRelativeTime(person.lastSeen)}</strong>
          ${person.driverName ? ` · Tel: ${escapeHtml(person.driverName)}` : ''}
        </div>
        <div id="addr-${escapeHtml(person.id)}" class="popup-address hidden"></div>
        <div class="popup-actions">
          <button class="mini-btn" onclick="window.__personActions.follow('${escapeHtml(person.id)}')">🎯 Seguir</button>
          <button class="mini-btn" onclick="window.__personActions.geocode('${escapeHtml(person.id)}')">📍 Dirección</button>
          <a class="mini-btn" href="${gmapsUrl}" target="_blank" rel="noopener noreferrer">🗺️ Google Maps</a>
          <button class="mini-btn" onclick="window.__personActions.clearTrail('${escapeHtml(person.id)}')">🧹 Limpiar ruta</button>
        </div>
      </div>
    `;
  }

  function syncPersonOnMap(person) {
    if (person.location && Number.isFinite(person.location.lat) && Number.isFinite(person.location.lng)) {
      const latlng = [person.location.lat, person.location.lng];
      let marker = state.markers.get(person.id);
      if (!marker) {
        marker = L.marker(latlng, { icon: createPersonIcon(person) }).addTo(map);
        marker.bindPopup(buildPopupHtml(person));
        marker.on('click', () => {
          state.selectedBusId = person.id;
          renderSidebar();
        });
        state.markers.set(person.id, marker);
      } else {
        marker.setLatLng(latlng);
        marker.setIcon(createPersonIcon(person));
        marker.setPopupContent(buildPopupHtml(person));
      }

      if (state.followingBusId === person.id) {
        map.panTo(latlng, { animate: true, duration: 0.6 });
      }
    } else {
      removePersonFromMap(person.id);
    }

    const existingTrail = state.trails.get(person.id);
    const points = Array.isArray(person.trail) ? person.trail.map((p) => [p[0], p[1]]) : [];
    if (state.showTrails && points.length >= 2) {
      if (existingTrail) {
        existingTrail.setLatLngs(points);
        existingTrail.setStyle({ color: person.color });
      } else {
        const poly = L.polyline(points, {
          color: person.color,
          weight: 4,
          opacity: 0.72,
          dashArray: person.status === 'offline' ? '6, 8' : null,
        }).addTo(map);
        state.trails.set(person.id, poly);
      }
    } else if (existingTrail) {
      map.removeLayer(existingTrail);
      state.trails.delete(person.id);
    }
  }

  function removePersonFromMap(personId) {
    const marker = state.markers.get(personId);
    if (marker) {
      map.removeLayer(marker);
      state.markers.delete(personId);
    }
    const trail = state.trails.get(personId);
    if (trail) {
      map.removeLayer(trail);
      state.trails.delete(personId);
    }
  }

  function fitAllPeople() {
    const coords = [];
    for (const p of state.buses.values()) {
      if (p.location) coords.push([p.location.lat, p.location.lng]);
    }
    if (coords.length === 0) {
      showToast('Aún no hay personas enviando su ubicación', 'info');
      return;
    }
    if (coords.length === 1) {
      map.setView(coords[0], 15, { animate: true });
    } else {
      map.fitBounds(coords, { padding: [55, 55], maxZoom: 16 });
    }
  }

  function setFollowing(personId) {
    state.followingBusId = personId;
    if (!personId) {
      dom.followBanner.classList.add('hidden');
      return;
    }
    const person = state.buses.get(personId);
    if (!person) {
      dom.followBanner.classList.add('hidden');
      return;
    }
    dom.followBusName.textContent = person.name;
    dom.followBanner.classList.remove('hidden');
    if (person.location) {
      map.setView([person.location.lat, person.location.lng], Math.max(map.getZoom(), 15), { animate: true });
    }
  }

  // --- Sidebar Rendering ---

  function renderSidebar() {
    const people = Array.from(state.buses.values());
    const onlineCount = people.filter((b) => b.status === 'online' || b.status === 'idle').length;
    const offlineCount = people.length - onlineCount;

    dom.statTotal.textContent = people.length;
    dom.statOnline.textContent = onlineCount;
    dom.statOffline.textContent = offlineCount;
    dom.mobileOnlineCount.textContent = onlineCount;

    const query = state.search.trim().toLowerCase();
    const filtered = people.filter((b) => {
      if (state.filter === 'online' && b.status === 'offline') return false;
      if (state.filter === 'offline' && b.status !== 'offline') return false;
      if (!query) return true;
      const haystack = `${b.name} ${b.route} ${b.driverName} ${b.plate}`.toLowerCase();
      return haystack.includes(query);
    });

    if (filtered.length === 0) {
      if (people.length === 0) {
        dom.busList.innerHTML = `
          <div class="empty-guide">
            <strong>¿Cómo empezar a ver ubicaciones?</strong>
            <ol>
              <li>Presiona <strong>+ Persona</strong> arriba y escribe su nombre.</li>
              <li>Copia el enlace que se genera o presiona <strong>💬 WhatsApp</strong> para enviárselo.</li>
              <li>Cuando esa persona abra el link en su celular, aparecerá aquí en tiempo real.</li>
            </ol>
          </div>
        `;
      } else {
        dom.busList.innerHTML = '<div class="empty-state">No se encontraron personas con ese filtro.</div>';
      }
      return;
    }

    dom.busList.innerHTML = filtered
      .map((person) => {
        const speedText =
          person.location && person.location.speedKmh !== null && person.status !== 'offline'
            ? `⚡ ${person.location.speedKmh} km/h`
            : '';
        const batText = person.battery !== null ? `🔋 ${person.battery}%` : '';
        const activeTodayText =
          person.todayActiveMs > 0 ? `⏱️ Hoy: ${formatDuration(person.todayActiveMs)}` : '';

        return `
          <article class="bus-card ${state.selectedBusId === person.id ? 'selected' : ''}" data-bus-id="${escapeHtml(person.id)}">
            <div class="bus-card-top">
              <div class="bus-title-group">
                <span class="bus-color-dot" style="background:${escapeHtml(person.color)}"></span>
                <div style="min-width:0">
                  <div class="bus-name">${escapeHtml(person.name)}</div>
                  <div class="bus-route">${escapeHtml(person.route || 'Sin grupo')}</div>
                </div>
              </div>
              <span class="status-pill ${person.status}">${statusLabel(person.status)}</span>
            </div>

            <div class="bus-meta">
              ${person.driverName ? `<span>📞 ${escapeHtml(person.driverName)}</span>` : ''}
              ${person.plate ? `<span>📝 ${escapeHtml(person.plate)}</span>` : ''}
              <span>🕒 ${formatRelativeTime(person.lastSeen)}</span>
              ${activeTodayText ? `<span>${activeTodayText}</span>` : ''}
              ${speedText ? `<span>${speedText}</span>` : ''}
              ${batText ? `<span>${batText}</span>` : ''}
            </div>

            <div class="bus-actions">
              <button class="mini-btn copy-btn" data-action="copy" data-id="${escapeHtml(person.id)}" title="Copiar link directo">
                📋 Copiar link
              </button>
              <a class="mini-btn wa-btn" href="${getWhatsappUrl(person)}" target="_blank" rel="noopener noreferrer" data-stop-card="true" title="Enviar enlace por WhatsApp">
                💬 WhatsApp
              </a>
              <button class="mini-btn" data-action="share" data-id="${escapeHtml(person.id)}" title="Ver enlace completo">
                🔗 Ver
              </button>
              <button class="mini-btn" data-action="edit" data-id="${escapeHtml(person.id)}" title="Editar persona">
                ✏️
              </button>
              <button class="mini-btn danger-btn" data-action="delete" data-id="${escapeHtml(person.id)}" title="Eliminar persona">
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
    if (!data.busesSummary || data.busesSummary.length === 0) {
      dom.activitySummaryCards.innerHTML = '<div class="empty-state">No hay personas registradas todavía.</div>';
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
            <div class="activity-card-sub">${b.sessionsCount} sesiones · ${b.totalDistanceKm} km</div>
          </div>
        `
        )
        .join('');
    }

    if (!data.driverSessions || data.driverSessions.length === 0) {
      dom.driverSessionsTbody.innerHTML =
        '<tr><td colspan="6" class="empty-cell">Aún no hay actividad registrada. Cuando alguien abra su link aparecerá aquí.</td></tr>';
    } else {
      dom.driverSessionsTbody.innerHTML = data.driverSessions
        .map(
          (s) => `
          <tr>
            <td><strong>${escapeHtml(s.busName)}</strong>${s.route ? `<br><small style="color:#94a3b8">${escapeHtml(s.route)}</small>` : ''}</td>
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
      showToast('No hay actividad para exportar todavía', 'info');
      return;
    }
    const header = ['Persona', 'Telefono', 'Grupo', 'Inicio', 'Fin', 'Duracion_Minutos', 'Distancia_Km', 'Estado'];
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
    a.download = `actividad-personas-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Archivo CSV descargado', 'success');
  }

  // --- Global Popup Callbacks ---

  window.__personActions = {
    follow(personId) {
      setFollowing(personId);
    },
    async geocode(personId) {
      const person = state.buses.get(personId);
      if (!person || !person.location) return;
      const box = document.getElementById(`addr-${personId}`);
      if (!box) return;
      box.classList.remove('hidden');
      box.textContent = 'Buscando dirección...';
      try {
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${person.location.lat}&lon=${person.location.lng}&accept-language=es`;
        const res = await fetch(url);
        const data = await res.json();
        box.textContent = data.display_name || 'Dirección no disponible';
      } catch {
        box.textContent = 'No se pudo consultar la dirección en este momento.';
      }
    },
    async clearTrail(personId) {
      try {
        await apiFetch(`/api/buses/${encodeURIComponent(personId)}/clear-trail`, { method: 'POST' });
        showToast('Recorrido limpiado', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    },
  };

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

  function openPersonModal(person = null) {
    dom.busForm.reset();
    if (person) {
      dom.modalTitle.textContent = `Editar ${person.name}`;
      dom.busIdInput.value = person.id;
      dom.busNameInput.value = person.name;
      dom.busRouteInput.value = person.route || '';
      dom.busDriverInput.value = person.driverName || '';
      dom.busPlateInput.value = person.plate || '';
      setSelectedColor(person.color || COLOR_PALETTE[0]);
      dom.regenTokenField.classList.remove('hidden');
      dom.regenTokenInput.checked = false;
    } else {
      dom.modalTitle.textContent = 'Registrar Persona';
      dom.busIdInput.value = '';
      setSelectedColor(COLOR_PALETTE[state.buses.size % COLOR_PALETTE.length]);
      dom.regenTokenField.classList.add('hidden');
    }
    dom.busModal.classList.remove('hidden');
    dom.busNameInput.focus();
  }

  function closePersonModal() {
    dom.busModal.classList.add('hidden');
  }

  function openShareModal(person) {
    const url = getShareUrl(person.token);
    dom.shareBusLabel.textContent = person.name;
    dom.shareUrlInput.value = url;
    dom.shareWhatsappBtn.href = getWhatsappUrl(person);
    dom.shareOpenBtn.href = url;
    dom.shareModal.classList.remove('hidden');
  }

  function closeShareModal() {
    dom.shareModal.classList.add('hidden');
  }

  // --- Real-time Sync ---

  function setConnectionStatus(status, text) {
    dom.connectionBadge.className = `conn-badge ${status}`;
    dom.connectionText.textContent = text;
  }

  function applySnapshot(people) {
    const seenIds = new Set();
    let anyFirstLocation = false;
    for (const p of people || []) {
      const prev = state.buses.get(p.id);
      if ((!prev || !prev.location) && Boolean(p.location)) anyFirstLocation = true;
      state.buses.set(p.id, p);
      seenIds.add(p.id);
      syncPersonOnMap(p);
    }
    for (const id of Array.from(state.buses.keys())) {
      if (!seenIds.has(id)) {
        state.buses.delete(id);
        removePersonFromMap(id);
        if (state.followingBusId === id) setFollowing(null);
      }
    }
    renderSidebar();
    if (!state.hasAutoFitted && (anyFirstLocation || Array.from(state.buses.values()).some((b) => b.location))) {
      fitAllPeople();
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

  async function pollOnce() {
    try {
      const data = await apiFetch('/api/buses');
      setConnectionStatus('connected', 'En vivo');
      applySnapshot(data.buses || []);
    } catch {
      if (state.user) setConnectionStatus('disconnected', 'Reconectando...');
    }
  }

  function startRealtimeUpdates() {
    stopRealtimeUpdates();

    if (state.mode === 'serverless') {
      setConnectionStatus('connecting', 'Sincronizando');
      pollOnce();
      state.pollTimer = setInterval(pollOnce, 3000);
      return;
    }

    setConnectionStatus('connecting', 'Conectando');
    const es = new EventSource('/api/stream');
    state.eventSource = es;

    es.onopen = () => setConnectionStatus('connected', 'En vivo');

    es.addEventListener('snapshot', (ev) => {
      const data = JSON.parse(ev.data);
      applySnapshot(data.buses || []);
    });

    es.addEventListener('bus_created', (ev) => {
      const p = JSON.parse(ev.data);
      state.buses.set(p.id, p);
      syncPersonOnMap(p);
      renderSidebar();
    });

    es.addEventListener('bus_update', (ev) => {
      const p = JSON.parse(ev.data);
      const prev = state.buses.get(p.id);
      const isFirstLocation = (!prev || !prev.location) && Boolean(p.location);
      state.buses.set(p.id, p);
      syncPersonOnMap(p);
      renderSidebar();
      if (isFirstLocation && !state.hasAutoFitted) {
        fitAllPeople();
        state.hasAutoFitted = true;
      }
    });

    es.addEventListener('bus_deleted', (ev) => {
      const { id } = JSON.parse(ev.data);
      state.buses.delete(id);
      removePersonFromMap(id);
      if (state.followingBusId === id) setFollowing(null);
      renderSidebar();
    });

    es.onerror = () => setConnectionStatus('disconnected', 'Reconectando...');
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
  dom.addBusBtn.addEventListener('click', () => openPersonModal(null));
  dom.closeModalBtn.addEventListener('click', closePersonModal);
  dom.cancelModalBtn.addEventListener('click', closePersonModal);
  dom.closeShareModalBtn.addEventListener('click', closeShareModal);
  dom.stopFollowBtn.addEventListener('click', () => setFollowing(null));
  dom.fitAllBtn.addEventListener('click', fitAllPeople);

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
    for (const p of state.buses.values()) {
      syncPersonOnMap(p);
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
    copyToClipboard(dom.shareUrlInput.value, 'Enlace copiado');
  });

  [dom.busModal, dom.shareModal, dom.activityModal].forEach((modal) => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.add('hidden');
    });
  });

  // Login Form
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

  dom.logoutBtn.addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    requireLoginUI();
    showToast('Sesión cerrada');
  });

  // Person Form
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
        const { bus: person } = await apiFetch(`/api/buses/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        state.buses.set(person.id, person);
        syncPersonOnMap(person);
        renderSidebar();
        closePersonModal();
        showToast(`${person.name} actualizado`, 'success');
        if (payload.regenerateToken) openShareModal(person);
      } else {
        const { bus: person } = await apiFetch('/api/buses', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.buses.set(person.id, person);
        syncPersonOnMap(person);
        renderSidebar();
        closePersonModal();
        showToast(`${person.name} registrado`, 'success');
        openShareModal(person);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Delegated clicks inside people list
  dom.busList.addEventListener('click', async (e) => {
    if (e.target.closest('[data-stop-card="true"]')) return;

    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      e.stopPropagation();
      const action = actionBtn.dataset.action;
      const id = actionBtn.dataset.id;
      const person = state.buses.get(id);
      if (!person) return;

      if (action === 'copy') {
        copyToClipboard(getShareUrl(person.token), `Enlace de ${person.name} copiado`);
      } else if (action === 'share') {
        openShareModal(person);
      } else if (action === 'edit') {
        openPersonModal(person);
      } else if (action === 'delete') {
        if (!confirm(`¿Eliminar a "${person.name}"? Su enlace dejará de funcionar.`)) return;
        try {
          await apiFetch(`/api/buses/${encodeURIComponent(id)}`, { method: 'DELETE' });
          state.buses.delete(id);
          removePersonFromMap(id);
          renderSidebar();
          showToast(`${person.name} eliminado`, 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
      return;
    }

    const card = e.target.closest('.bus-card');
    if (!card) return;
    const person = state.buses.get(card.dataset.busId);
    if (!person) return;

    state.selectedBusId = person.id;
    renderSidebar();
    dom.sidebar.classList.remove('open');

    if (person.location) {
      map.setView([person.location.lat, person.location.lng], Math.max(map.getZoom(), 15), { animate: true });
      const marker = state.markers.get(person.id);
      if (marker) marker.openPopup();
    } else {
      showToast(`${person.name} aún no ha abierto su enlace.`, 'info');
      openShareModal(person);
    }
  });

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
