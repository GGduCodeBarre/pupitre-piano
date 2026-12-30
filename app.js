/* ============================================================================
   PUPITRE PIANO v4.0 — PWA Hors-Ligne (PDF + Images JPG/PNG/WebP/BMP/GIF)
   Samsung Galaxy Tab S7 FE, S Pen, Texte Clavier & Pédale Bluetooth
   ============================================================================ */
(() => {
  'use strict';

  const BACKUP_FILENAME = '_bibliotheque_piano.json';
  const PDF_WORKER_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const DB_NAME = 'PupitrePianoDB';
  const DB_VERSION = 2;
  const CATALOG_VERSION = 3; // v3 inclut PDF + Images
  const LIST_CHUNK_SIZE = 120;
  const MAX_CACHED_FILE_BYTES = 25 * 1024 * 1024; // 25 Mo max par fichier en cache miroir

  const SUPPORTED_EXT_REGEX = /\.(pdf|jpe?g|png|webp|bmp|gif)$/i;

  const DEFAULT_PEDAL_PREV = ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'];
  const DEFAULT_PEDAL_NEXT = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Space', 'Enter'];

  // Palette de 20 couleurs pour Stylo, Surligneur et Texte clavier
  const ANNOTATION_COLORS = [
    { hex: '#111827', name: 'Noir encre' },
    { hex: '#475569', name: 'Gris ardoise' },
    { hex: '#78350f', name: 'Brun sépia' },
    { hex: '#991b1b', name: 'Bordeaux' },
    { hex: '#dc2626', name: 'Rouge vif' },
    { hex: '#ea580c', name: 'Orange vif' },
    { hex: '#d97706', name: 'Ambre doré' },
    { hex: '#facc15', name: 'Jaune fluo' },
    { hex: '#a3e635', name: 'Citron vert' },
    { hex: '#16a34a', name: 'Vert franc' },
    { hex: '#065f46', name: 'Vert sapin' },
    { hex: '#2dd4bf', name: 'Menthe fluo' },
    { hex: '#06b6d4', name: 'Cyan' },
    { hex: '#38bdf8', name: 'Bleu ciel' },
    { hex: '#2563eb', name: 'Bleu royal' },
    { hex: '#1e3a8a', name: 'Bleu nuit' },
    { hex: '#6366f1', name: 'Indigo' },
    { hex: '#9333ea', name: 'Violet' },
    { hex: '#ec4899', name: 'Rose vif' },
    { hex: '#f472b6', name: 'Rose pastel' }
  ];

  function getMediaInfoFromFileName(fileName) {
    const lower = (fileName || '').toLowerCase();
    if (lower.endsWith('.pdf')) {
      return { mediaType: 'pdf', mimeType: 'application/pdf', formatBadge: 'PDF' };
    }
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
      return { mediaType: 'image', mimeType: 'image/jpeg', formatBadge: 'JPG' };
    }
    if (lower.endsWith('.png')) {
      return { mediaType: 'image', mimeType: 'image/png', formatBadge: 'PNG' };
    }
    if (lower.endsWith('.webp')) {
      return { mediaType: 'image', mimeType: 'image/webp', formatBadge: 'WEBP' };
    }
    if (lower.endsWith('.bmp')) {
      return { mediaType: 'image', mimeType: 'image/bmp', formatBadge: 'BMP' };
    }
    if (lower.endsWith('.gif')) {
      return { mediaType: 'image', mimeType: 'image/gif', formatBadge: 'GIF' };
    }
    return null;
  }

  function stripSupportedExt(fileName) {
    return (fileName || '').replace(SUPPORTED_EXT_REGEX, '');
  }

  function loadImageFromBytes(uint8Bytes, mimeType = 'image/png') {
    return new Promise((resolve, reject) => {
      const blob = new Blob([uint8Bytes], { type: mimeType || 'image/png' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = async () => {
        try {
          if (img.decode) await img.decode();
        } catch (_) {}
        resolve({ img, url });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Fichier image illisible'));
      };
      img.src = url;
    });
  }

  function createDefaultProfileSettings(overrides = {}) {
    return Object.assign({
      hideTutorials: false,
      defaultSort: 'az',
      showMemoBar: true,
      resumeLastPage: false,
      fitMode: 'height',
      autoCollapseToolbar: false,
      keepScreenAwake: true,
      sPenOnly: true,
      tapMargins: true,
      swipeTurn: true,
      autoSaveOnExit: false,
      filtersCollapsed: false,
      penColor: '#111827',
      penWidth: 0.0028,
      hlColor: '#facc15',
      hlWidth: 0.020,
      hlOpacity: 0.35,
      textColor: '#1e3a8a',
      textSize: 0.022,
      textBold: true,
      textItalic: false,
      eraserRadius: 0.016
    }, overrides);
  }

  function createDefaultProfiles() {
    return [
      {
        id: 'p_donna',
        name: 'Donna',
        color: '#ec4899',
        favorites: {},
        recentOpened: {},
        status: {},
        memos: {},
        settings: createDefaultProfileSettings({ penColor: '#111827', hlColor: '#f472b6', textColor: '#be185d' })
      },
      {
        id: 'p_gaetan',
        name: 'Gaëtan',
        color: '#2563eb',
        favorites: {},
        recentOpened: {},
        status: {},
        memos: {},
        settings: createDefaultProfileSettings({ penColor: '#111827', hlColor: '#facc15', textColor: '#1d4ed8' })
      }
    ];
  }

  /* -------------------- ÉTAT GLOBAL -------------------- */
  const state = {
    db: null,
    swReg: null,
    dirHandle: null,
    savedDirHandle: null,
    dirMode: 'none', // 'fsa' | 'cached_fsa' | 'fallback' | 'demo' | 'none'
    folderName: '',
    bgCacheAbort: 0,

    scores: [], // [{ id, name, fileName, folder, mediaType, mimeType, formatBadge, handle, fileObj, memoryBytes, lastModified, size, pageCount }]
    filteredScores: [],
    renderedCount: 0,
    selectedScoreId: null,

    // Filtres bibliothèque
    activeTab: 'all',      // 'all' | 'favorites' | 'recent' | 'modified'
    activeStatus: 'all',   // 'all' | 'todo' | 'learning' | 'mastered'
    activeSubfolder: 'ALL',
    sortBy: 'az',          // 'az' | 'za' | 'recent' | 'modified'
    searchQuery: '',

    // Données persistantes multi-profils (Donna & Gaëtan par défaut)
    appData: {
      schemaVersion: 3,
      activeProfileId: 'p_donna',
      profiles: createDefaultProfiles(),
      pedal: {
        prevKeys: [...DEFAULT_PEDAL_PREV],
        nextKeys: [...DEFAULT_PEDAL_NEXT]
      },
      annotatedIds: {}
    },

    previewCache: new Map(),
    previewTaskToken: 0,

    // Lecteur Plein Écran (PDF & Images), S Pen & Texte Clavier
    reader: {
      isOpen: false,
      score: null,
      mediaType: 'pdf', // 'pdf' | 'image'
      pdfDoc: null,
      imgEl: null,
      imgObjectUrl: null,
      baseBytes: null,
      pageNum: 1,
      pageCount: 1,
      zoomFactor: 1.0,
      cssWidth: 0,
      cssHeight: 0,
      dpr: 1,

      tool: 'pen', // 'nav' | 'pen' | 'highlighter' | 'text' | 'eraser'
      strokesByPage: {},
      undoByPage: {},
      redoByPage: {},
      dirty: false,

      drawing: null,
      textEditor: {
        active: false,
        editingIndex: -1,
        xNorm: 0.2,
        yNorm: 0.2,
        originalItem: null,
        dragging: null
      },
      lastTapTime: 0,

      renderToken: 0,
      wakeLock: null,
      toolbarCollapsed: false
    },

    learningPedalSide: null,
    deferredInstallPrompt: null,
    backupTimer: null,

    // Synchronisation avec le bouton Retour système Android (chevron < Samsung)
    historyView: null, // null | 'reader' | 'settings'
    ignorePopCount: 0
  };

  /* -------------------- RACCOURCIS DOM SÉCURISÉS -------------------- */
  const $ = (id) => document.getElementById(id);

  function setHidden(id, hidden) {
    const el = typeof id === 'string' ? $(id) : id;
    if (el && el.classList) {
      el.classList.toggle('hidden', !!hidden);
    }
  }

  function toggleClass(id, cls, force) {
    const el = typeof id === 'string' ? $(id) : id;
    if (el && el.classList) {
      if (typeof force === 'boolean') el.classList.toggle(cls, force);
      else el.classList.toggle(cls);
    }
  }

  /* -------------------- INDEXEDDB -------------------- */
  function openDatabase() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('strokes')) db.createObjectStore('strokes');
        if (!db.objectStoreNames.contains('cleanPdfs')) db.createObjectStore('cleanPdfs'); // stocke la base vierge (PDF ou Image)
        if (!db.objectStoreNames.contains('pdfCache')) db.createObjectStore('pdfCache');   // cache miroir binaire (PDF ou Image)
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function dbGet(storeName, key) {
    return new Promise((resolve) => {
      if (!state.db) return resolve(null);
      try {
        const tx = state.db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  function dbPut(storeName, key, value) {
    return new Promise((resolve) => {
      if (!state.db) return resolve(false);
      try {
        const tx = state.db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  function dbDelete(storeName, key) {
    return new Promise((resolve) => {
      if (!state.db) return resolve(false);
      try {
        const tx = state.db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  /* -------------------- UTILITAIRES -------------------- */
  function showToast(msg, duration = 2300) {
    const container = $('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  function normalizeStr(s) {
    return (s || '')
      .toString()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function escapeHtml(str) {
    return (str || '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));
  }

  function formatDateShort(ts) {
    if (!ts) return '—';
    try {
      return new Intl.DateTimeFormat('fr-FR', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      }).format(new Date(ts));
    } catch (_) {
      return '—';
    }
  }

  function formatRelativeTime(ts) {
    if (!ts) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return "à l'instant";
    if (diffSec < 3600) return `il y a ${Math.floor(diffSec / 60)} min`;
    if (diffSec < 86400) return `il y a ${Math.floor(diffSec / 3600)} h`;
    const days = Math.floor(diffSec / 86400);
    if (days < 30) return `il y a ${days} j`;
    return formatDateShort(ts);
  }

  function getActiveProfile() {
    let prof = state.appData.profiles.find((p) => p.id === state.appData.activeProfileId);
    if (!prof) {
      prof = state.appData.profiles[0];
      state.appData.activeProfileId = prof.id;
    }
    if (!prof.settings) {
      prof.settings = createDefaultProfileSettings();
    }
    return prof;
  }

  function getProfSettings() {
    return getActiveProfile().settings;
  }

  function cloneStrokesMap(mapObj) {
    return JSON.parse(JSON.stringify(mapObj || {}));
  }

  function hasAnyStrokesInMap(strokesByPage) {
    if (!strokesByPage) return false;
    return Object.values(strokesByPage).some((arr) => Array.isArray(arr) && arr.length > 0);
  }

  /* -------------------- MIGRATION DOUCE DES PROFILS -------------------- */
  function migrateAndNormalizeAppData(raw) {
    if (!raw || !Array.isArray(raw.profiles) || raw.profiles.length === 0) {
      return state.appData;
    }
    const legacyGlobalPrefs = raw.prefs || {};
    const legacyTapMargins = raw.pedal && typeof raw.pedal.tapMargins === 'boolean' ? raw.pedal.tapMargins : true;

    let profiles = raw.profiles.map((p) => ({
      id: p.id || ('p_' + Math.random().toString(36).slice(2, 8)),
      name: p.name || 'Profil',
      color: p.color || '#ec4899',
      favorites: p.favorites || {},
      recentOpened: p.recentOpened || {},
      status: p.status || {},
      memos: p.memos || {},
      settings: createDefaultProfileSettings(
        Object.assign({ tapMargins: legacyTapMargins }, legacyGlobalPrefs, p.settings || {})
      )
    }));

    let activeId = raw.activeProfileId || profiles[0].id;

    if (profiles.length === 1 && (profiles[0].id === 'p_default' || profiles[0].name === 'Pianiste 1')) {
      profiles[0].id = 'p_donna';
      profiles[0].name = 'Donna';
      profiles[0].color = '#ec4899';
      activeId = 'p_donna';

      profiles.push({
        id: 'p_gaetan',
        name: 'Gaëtan',
        color: '#2563eb',
        favorites: {},
        recentOpened: {},
        status: {},
        memos: {},
        settings: createDefaultProfileSettings(
          Object.assign({ tapMargins: legacyTapMargins }, legacyGlobalPrefs, {
            hlColor: '#facc15',
            textColor: '#1d4ed8'
          })
        )
      });
    }

    return {
      schemaVersion: 3,
      activeProfileId: activeId,
      profiles,
      pedal: {
        prevKeys: Array.isArray(raw.pedal?.prevKeys) ? raw.pedal.prevKeys : [...DEFAULT_PEDAL_PREV],
        nextKeys: Array.isArray(raw.pedal?.nextKeys) ? raw.pedal.nextKeys : [...DEFAULT_PEDAL_NEXT]
      },
      annotatedIds: raw.annotatedIds || {}
    };
  }

  /* -------------------- SERVICE WORKER & MOTEURS HORS-LIGNE -------------------- */
  async function initOfflineCapabilities() {
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }

    let swReady = false;
    if ('serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
        state.swReg = reg;
        swReady = true;

        let refreshing = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (refreshing) return;
          if (state.reader.isOpen && state.reader.dirty) {
            showToast('Mise à jour prête pour la prochaine ouverture.');
            return;
          }
          refreshing = true;
          window.location.reload();
        });
      } catch (err) {
        console.warn('Service Worker non disponible sur ce protocole:', err);
      }
    }

    if (window.pdfjsLib) {
      try {
        const resp = await fetch(PDF_WORKER_CDN, { mode: 'cors' });
        if (resp.ok) {
          const workerBlob = await resp.blob();
          const blobUrl = URL.createObjectURL(new Blob([workerBlob], { type: 'application/javascript' }));
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = blobUrl;
        } else {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_CDN;
        }
      } catch (_) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_CDN;
      }
    }

    const badge = $('offline-badge');
    if (badge) {
      if (window.pdfjsLib && window.PDFLib) {
        badge.textContent = swReady ? 'Hors-ligne prêt ✓' : 'Prêt';
        badge.classList.remove('pending');
        badge.classList.add('ready');
      } else {
        badge.textContent = 'Connexion requise au 1er lancement';
      }
    }
  }

  async function manualAppUpdate() {
    if (!navigator.onLine) {
      showToast('Activez le Wi-Fi quelques secondes pour vérifier les mises à jour.');
      return;
    }
    showToast('Recherche de mise à jour sur GitHub Pages…');
    try {
      if (state.swReg) {
        await state.swReg.update();
        if (state.swReg.waiting) {
          state.swReg.waiting.postMessage({ type: 'SKIP_WAITING' });
          return;
        }
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      window.location.reload();
    } catch (_) {
      window.location.reload();
    }
  }

  /* -------------------- PERSISTANCE PROFILS & CATALOGUE INSTANTANÉ -------------------- */
  async function saveAppState(syncToFolder = true) {
    await dbPut('kv', 'appState', state.appData);
    if (syncToFolder && state.dirMode === 'fsa' && state.dirHandle) {
      scheduleFolderBackup();
    }
  }

  async function saveCatalogCache() {
    if (state.dirMode !== 'fsa' && state.dirMode !== 'cached_fsa') return;
    const serializable = state.scores.map((s) => ({
      id: s.id,
      name: s.name,
      fileName: s.fileName,
      folder: s.folder,
      mediaType: s.mediaType || 'pdf',
      mimeType: s.mimeType || 'application/pdf',
      formatBadge: s.formatBadge || 'PDF',
      lastModified: s.lastModified || 0,
      size: s.size || 0,
      pageCount: s.pageCount || (s.mediaType === 'image' ? 1 : null)
    }));
    await dbPut('kv', 'cachedCatalog', {
      catalogVersion: CATALOG_VERSION,
      folderName: state.folderName,
      updatedAt: Date.now(),
      scores: serializable
    });
  }

  function scheduleFolderBackup() {
    if (state.backupTimer) clearTimeout(state.backupTimer);
    state.backupTimer = setTimeout(() => {
      writeBackupJsonToFolder().catch(() => {});
    }, 1200);
  }

  async function writeBackupJsonToFolder() {
    if (state.dirMode !== 'fsa' || !state.dirHandle) return;
    try {
      const fh = await state.dirHandle.getFileHandle(BACKUP_FILENAME, { create: true });
      const writable = await fh.createWritable();
      const payload = JSON.stringify({
        version: 3,
        exportedAt: Date.now(),
        appData: state.appData
      }, null, 2);
      await writable.write(payload);
      await writable.close();
    } catch (_) {}
  }

  async function tryRestoreFromFolderBackup(dirHandle) {
    try {
      const fh = await dirHandle.getFileHandle(BACKUP_FILENAME, { create: false });
      const file = await fh.getFile();
      const parsed = JSON.parse(await file.text());
      if (parsed && parsed.appData && Array.isArray(parsed.appData.profiles)) {
        const allEmpty = state.appData.profiles.every(
          (p) => Object.keys(p.favorites || {}).length === 0 && Object.keys(p.recentOpened || {}).length === 0
        );
        if (allEmpty) {
          state.appData = migrateAndNormalizeAppData(parsed.appData);
          await dbPut('kv', 'appState', state.appData);
          applyActiveProfileSettingsToUI();
        }
      }
    } catch (_) {}
  }

  /* -------------------- DOSSIER LOCAL (PDF + IMAGES) & CACHE MIROIR -------------------- */
  function updateFolderStatusUI() {
    const badge = $('folder-name-badge');
    if (badge) {
      if (state.folderName) {
        badge.textContent = `📁 ${state.folderName}`;
        setHidden(badge, false);
      } else {
        setHidden(badge, true);
      }
    }
    const titleEl = $('settings-folder-name');
    const metaEl = $('settings-folder-meta');
    if (titleEl && metaEl) {
      if (state.folderName) {
        titleEl.textContent = `📁 ${state.folderName}`;
        const pdfCount = state.scores.filter((s) => s.mediaType === 'pdf').length;
        const imgCount = state.scores.filter((s) => s.mediaType === 'image').length;
        const modeNote = state.dirMode === 'fsa'
          ? 'Accès direct actif (lecture & écrasement)'
          : state.dirMode === 'cached_fsa'
          ? 'Chargement instantané depuis la mémoire locale'
          : state.dirMode === 'demo'
          ? 'Mode démonstration'
          : 'Mode lecture locale';
        metaEl.textContent = `${state.scores.length} fichier${state.scores.length > 1 ? 's' : ''} (${pdfCount} PDF, ${imgCount} image${imgCount > 1 ? 's' : ''}) · ${modeNote}`;
      } else {
        titleEl.textContent = 'Aucun dossier configuré';
        metaEl.textContent = 'Choisissez une seule fois votre dossier de partitions.';
      }
    }
  }

  async function openDirectoryPicker() {
    if ('showDirectoryPicker' in window) {
      try {
        const handle = await window.showDirectoryPicker({
          id: 'pupitre-piano-root',
          mode: 'readwrite'
        });
        await activateDirectoryHandle(handle, { silent: false });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        console.warn('showDirectoryPicker indisponible, bascule fallback:', err);
      }
    }
    const fb = $('fallback-dir-input');
    if (fb) fb.click();
  }

  async function rescanCurrentFolder() {
    setHidden('btn-upgrade-scan-images', true);
    if (state.dirHandle) {
      await scanFsaDirectory(state.dirHandle, { silent: false });
      return;
    }
    if (state.savedDirHandle) {
      try {
        let perm = await state.savedDirHandle.queryPermission({ mode: 'readwrite' });
        if (perm !== 'granted') {
          perm = await state.savedDirHandle.requestPermission({ mode: 'readwrite' });
        }
        if (perm === 'granted') {
          await activateDirectoryHandle(state.savedDirHandle, { silent: false });
          return;
        }
      } catch (_) {}
    }
    await openDirectoryPicker();
  }

  async function activateDirectoryHandle(dirHandle, { silent = false } = {}) {
    state.dirHandle = dirHandle;
    state.savedDirHandle = dirHandle;
    state.dirMode = 'fsa';
    state.folderName = dirHandle.name || 'Partitions';

    setHidden('btn-upgrade-scan-images', true);
    await dbPut('kv', 'dirHandle', dirHandle);
    updateFolderStatusUI();

    await tryRestoreFromFolderBackup(dirHandle);
    await scanFsaDirectory(dirHandle, { silent });
  }

  async function resolveFileHandleByRelPath(rootHandle, relPath) {
    const parts = relPath.split('/').filter(Boolean);
    let currDir = rootHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      currDir = await currDir.getDirectoryHandle(parts[i], { create: false });
    }
    return await currDir.getFileHandle(parts[parts.length - 1], { create: false });
  }

  async function scanFsaDirectory(rootHandle, { silent = false } = {}) {
    const progressWrap = $('scan-progress-bar');
    const progressFill = $('scan-progress-fill');
    const progressText = $('scan-progress-text');

    if (!silent) {
      setHidden(progressWrap, false);
      if (progressFill) progressFill.style.width = '5%';
      if (progressText) progressText.textContent = 'Indexation des PDF et images…';
    }

    const prevPageCounts = new Map(state.scores.map((s) => [s.id, s.pageCount]));

    const rawEntries = [];
    async function walk(dirH, prefix) {
      for await (const [name, entry] of dirH.entries()) {
        if (name.startsWith('.') || name === BACKUP_FILENAME) continue;
        if (entry.kind === 'directory') {
          await walk(entry, prefix ? `${prefix}/${name}` : name);
        } else if (entry.kind === 'file') {
          const info = getMediaInfoFromFileName(name);
          if (info) {
            rawEntries.push({
              handle: entry,
              fileName: name,
              folder: prefix || 'Racine',
              relPath: prefix ? `${prefix}/${name}` : name,
              mediaType: info.mediaType,
              mimeType: info.mimeType,
              formatBadge: info.formatBadge
            });
          }
        }
      }
    }

    await walk(rootHandle, '');

    const total = rawEntries.length;
    const loadedScores = [];
    const BATCH = 30;

    for (let i = 0; i < total; i += BATCH) {
      const slice = rawEntries.slice(i, i + BATCH);
      const results = await Promise.all(slice.map(async (item) => {
        try {
          const file = await item.handle.getFile();
          return {
            id: item.relPath,
            name: stripSupportedExt(item.fileName),
            fileName: item.fileName,
            folder: item.folder,
            mediaType: item.mediaType,
            mimeType: item.mimeType,
            formatBadge: item.formatBadge,
            handle: item.handle,
            fileObj: null,
            memoryBytes: null,
            lastModified: file.lastModified || 0,
            size: file.size || 0,
            pageCount: item.mediaType === 'image' ? 1 : (prevPageCounts.get(item.relPath) || null)
          };
        } catch (_) {
          return null;
        }
      }));
      for (const r of results) {
        if (r) loadedScores.push(r);
      }
      if (!silent && progressFill && progressText) {
        const pct = total > 0 ? Math.round((Math.min(i + BATCH, total) / total) * 100) : 100;
        progressFill.style.width = `${pct}%`;
        progressText.textContent = `${Math.min(i + BATCH, total)} / ${total} fichiers`;
      }
    }

    if (!silent) {
      setTimeout(() => setHidden(progressWrap, true), 280);
    }

    const prevCount = state.scores.length;
    state.scores = loadedScores;
    setHidden('btn-upgrade-scan-images', true);
    await saveCatalogCache();
    updateFolderStatusUI();
    populateSubfolderSelect();
    applyFiltersAndRenderList(!state.selectedScoreId);

    if (!silent) {
      const imgCount = loadedScores.filter((s) => s.mediaType === 'image').length;
      const suffix = imgCount > 0 ? ` (dont ${imgCount} image${imgCount > 1 ? 's' : ''})` : '';
      showToast(`${loadedScores.length} partition${loadedScores.length > 1 ? 's' : ''} prête${loadedScores.length > 1 ? 's' : ''}${suffix}`);
    } else if (loadedScores.length !== prevCount && prevCount > 0) {
      showToast(`Bibliothèque mise à jour (${loadedScores.length} partitions)`);
    }

    mirrorFilesInBackground(loadedScores);
  }

  async function mirrorFilesInBackground(scoresList) {
    const token = ++state.bgCacheAbort;
    for (const sc of scoresList) {
      if (token !== state.bgCacheAbort) return;
      if (!sc.handle || (sc.size && sc.size > MAX_CACHED_FILE_BYTES)) continue;
      try {
        const existing = await dbGet('pdfCache', sc.id);
        if (existing && existing.lastModified === sc.lastModified && existing.bytes) {
          continue;
        }
        const file = await sc.handle.getFile();
        const bytes = new Uint8Array(await file.arrayBuffer());
        await dbPut('pdfCache', sc.id, {
          lastModified: file.lastModified || sc.lastModified,
          bytes
        });
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 18));
    }
  }

  function handleFallbackDirectoryFiles(fileList) {
    const validItems = [];
    for (const file of Array.from(fileList || [])) {
      const info = getMediaInfoFromFileName(file.name);
      if (info) validItems.push({ file, info });
    }
    if (validItems.length === 0) {
      showToast('Aucun fichier PDF ou image trouvé dans ce dossier.');
      return;
    }
    state.dirMode = 'fallback';
    const firstRel = validItems[0].file.webkitRelativePath || '';
    state.folderName = firstRel.includes('/') ? firstRel.split('/')[0] : 'Dossier importé';

    state.scores = validItems.map(({ file, info }) => {
      const rel = file.webkitRelativePath || file.name;
      const parts = rel.split('/');
      const sub = parts.length > 2 ? parts.slice(1, -1).join('/') : 'Racine';
      const id = parts.length > 1 ? parts.slice(1).join('/') : file.name;
      return {
        id,
        name: stripSupportedExt(file.name),
        fileName: file.name,
        folder: sub,
        mediaType: info.mediaType,
        mimeType: info.mimeType,
        formatBadge: info.formatBadge,
        handle: null,
        fileObj: file,
        memoryBytes: null,
        lastModified: file.lastModified || Date.now(),
        size: file.size || 0,
        pageCount: info.mediaType === 'image' ? 1 : null
      };
    });

    state.previewCache.clear();
    updateFolderStatusUI();
    populateSubfolderSelect();
    applyFiltersAndRenderList(true);
    showToast(`${state.scores.length} partitions chargées`);
  }

  /* -------------------- LECTURE DES OCTETS (PDF OU IMAGE, AVEC CACHE INSTANTANÉ) -------------------- */
  async function readRawDiskBytes(score) {
    if (score.memoryBytes) {
      return new Uint8Array(score.memoryBytes.slice(0));
    }

    if (score.handle && state.dirMode === 'fsa') {
      try {
        const f = await score.handle.getFile();
        score.lastModified = f.lastModified;
        score.size = f.size;
        const arr = new Uint8Array(await f.arrayBuffer());
        if (arr.byteLength <= MAX_CACHED_FILE_BYTES) {
          dbPut('pdfCache', score.id, { lastModified: f.lastModified, bytes: arr }).catch(() => {});
        }
        return arr;
      } catch (_) {}
    }

    const cached = await dbGet('pdfCache', score.id);
    if (cached && cached.bytes) {
      const raw = cached.bytes instanceof Uint8Array ? cached.bytes : new Uint8Array(cached.bytes);
      return new Uint8Array(raw.slice(0));
    }

    if (state.savedDirHandle) {
      let perm = await state.savedDirHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        perm = await state.savedDirHandle.requestPermission({ mode: 'readwrite' });
      }
      if (perm === 'granted') {
        state.dirHandle = state.savedDirHandle;
        state.dirMode = 'fsa';
        score.handle = await resolveFileHandleByRelPath(state.dirHandle, score.id);
        const f = await score.handle.getFile();
        score.lastModified = f.lastModified;
        score.size = f.size;
        const arr = new Uint8Array(await f.arrayBuffer());
        if (arr.byteLength <= MAX_CACHED_FILE_BYTES) {
          dbPut('pdfCache', score.id, { lastModified: f.lastModified, bytes: arr }).catch(() => {});
        }
        updateFolderStatusUI();
        return arr;
      }
    }

    if (score.fileObj) {
      return new Uint8Array(await score.fileObj.arrayBuffer());
    }

    throw new Error('Fichier inaccessible');
  }

  async function ensureLiveFileWriteHandle(score) {
    if (state.dirMode === 'fsa' && score.handle) {
      let perm = await score.handle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        perm = await score.handle.requestPermission({ mode: 'readwrite' });
      }
      if (perm === 'granted') return score.handle;
    }

    if (state.savedDirHandle) {
      let perm = await state.savedDirHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        perm = await state.savedDirHandle.requestPermission({ mode: 'readwrite' });
      }
      if (perm === 'granted') {
        state.dirHandle = state.savedDirHandle;
        state.dirMode = 'fsa';
        updateFolderStatusUI();
        score.handle = await resolveFileHandleByRelPath(state.dirHandle, score.id);
        return score.handle;
      }
    }
    return null;
  }

  /* -------------------- PARTITIONS DE DÉMO (2 PDF + 1 IMAGE PNG) -------------------- */
  async function loadDemoScores() {
    if (!window.PDFLib) {
      showToast('Moteur PDF en cours de chargement…');
      return;
    }
    const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
    const demoPdfSpecs = [
      {
        id: 'Chopin/Chopin - Nocturne Op. 9 No. 2.pdf',
        name: 'Chopin - Nocturne Op. 9 No. 2',
        folder: 'Chopin',
        tempo: 'Andante (♩. = 54)',
        pages: 3,
        modifiedOffset: 1000 * 60 * 45
      },
      {
        id: 'Debussy/Debussy - Clair de Lune.pdf',
        name: 'Debussy - Clair de Lune',
        folder: 'Debussy',
        tempo: 'Andante très expressif (9/8)',
        pages: 4,
        modifiedOffset: 1000 * 60 * 60 * 26
      }
    ];

    const created = [];
    for (const spec of demoPdfSpecs) {
      const doc = await PDFDocument.create();
      const fontBold = await doc.embedFont(StandardFonts.TimesRomanBold);
      const fontItalic = await doc.embedFont(StandardFonts.TimesRomanItalic);

      for (let p = 1; p <= spec.pages; p++) {
        const page = doc.addPage([595.28, 841.89]);
        const { width, height } = page.getSize();

        if (p === 1) {
          page.drawText(spec.name, { x: 52, y: height - 62, size: 17, font: fontBold, color: rgb(0.08, 0.08, 0.1) });
          page.drawText(spec.tempo, { x: 52, y: height - 86, size: 11.5, font: fontItalic, color: rgb(0.22, 0.22, 0.26) });
        } else {
          page.drawText(`${spec.name}  —  Page ${p}`, { x: 52, y: height - 46, size: 10.5, font: fontItalic, color: rgb(0.35, 0.35, 0.4) });
        }

        const topStart = p === 1 ? height - 135 : height - 95;
        const systemsCount = p === 1 ? 4 : 5;
        for (let s = 0; s < systemsCount; s++) {
          const baseTrebleY = topStart - s * 148;
          const baseBassY = baseTrebleY - 58;
          const leftX = 52;
          const rightX = width - 48;

          page.drawLine({ start: { x: leftX, y: baseTrebleY }, end: { x: leftX, y: baseBassY - 32 }, thickness: 1.8, color: rgb(0.1, 0.1, 0.12) });
          for (let l = 0; l < 5; l++) {
            const yt = baseTrebleY - l * 8;
            const yb = baseBassY - l * 8;
            page.drawLine({ start: { x: leftX, y: yt }, end: { x: rightX, y: yt }, thickness: 0.7, color: rgb(0.18, 0.18, 0.22) });
            page.drawLine({ start: { x: leftX, y: yb }, end: { x: rightX, y: yb }, thickness: 0.7, color: rgb(0.18, 0.18, 0.22) });
          }

          const measures = 4;
          const sysW = rightX - leftX;
          for (let m = 1; m <= measures; m++) {
            const bx = leftX + (sysW / measures) * m;
            page.drawLine({ start: { x: bx, y: baseTrebleY }, end: { x: bx, y: baseBassY - 32 }, thickness: m === measures ? 1.5 : 0.8, color: rgb(0.15, 0.15, 0.2) });
          }

          for (let n = 0; n < 12; n++) {
            const nx = leftX + 26 + n * ((sysW - 42) / 12);
            const nyt = baseTrebleY - 28 + ((n * 3 + s * 2 + p) % 7) * 4;
            const nyb = baseBassY - 28 + ((n * 2 + s + p) % 6) * 4;
            page.drawEllipse({ x: nx, y: nyt, xScale: 4.3, yScale: 3.1, color: rgb(0.08, 0.08, 0.1) });
            page.drawLine({ start: { x: nx + 3.9, y: nyt }, end: { x: nx + 3.9, y: nyt + 23 }, thickness: 0.95, color: rgb(0.08, 0.08, 0.1) });
            page.drawEllipse({ x: nx, y: nyb, xScale: 4.3, yScale: 3.1, color: rgb(0.08, 0.08, 0.1) });
            page.drawLine({ start: { x: nx + 3.9, y: nyb }, end: { x: nx + 3.9, y: nyb + 21 }, thickness: 0.95, color: rgb(0.08, 0.08, 0.1) });
          }
        }
      }

      const bytes = await doc.save();
      created.push({
        id: spec.id,
        name: spec.name,
        fileName: spec.name + '.pdf',
        folder: spec.folder,
        mediaType: 'pdf',
        mimeType: 'application/pdf',
        formatBadge: 'PDF',
        handle: null,
        fileObj: null,
        memoryBytes: bytes,
        lastModified: Date.now() - spec.modifiedOffset,
        size: bytes.byteLength,
        pageCount: spec.pages
      });
    }

    // 3e partition de démo : une partition au format IMAGE PNG
    const imgCanvas = document.createElement('canvas');
    imgCanvas.width = 1400;
    imgCanvas.height = 1980;
    const ictx = imgCanvas.getContext('2d');
    ictx.fillStyle = '#ffffff';
    ictx.fillRect(0, 0, imgCanvas.width, imgCanvas.height);
    ictx.fillStyle = '#111827';
    ictx.font = 'bold 42px Georgia, serif';
    ictx.fillText('Erik Satie — Gymnopédie No. 1 (Partition Image)', 110, 145);
    ictx.font = 'italic 27px Georgia, serif';
    ictx.fillStyle = '#374151';
    ictx.fillText('Lent et douloureux (3/4)', 110, 195);

    ictx.strokeStyle = '#1f2937';
    for (let sys = 0; sys < 4; sys++) {
      const ty = 310 + sys * 390;
      const by = ty + 140;
      ictx.lineWidth = 4;
      ictx.beginPath();
      ictx.moveTo(110, ty);
      ictx.lineTo(110, by + 72);
      ictx.stroke();

      ictx.lineWidth = 1.8;
      for (let l = 0; l < 5; l++) {
        ictx.beginPath();
        ictx.moveTo(110, ty + l * 18);
        ictx.lineTo(1290, ty + l * 18);
        ictx.stroke();

        ictx.beginPath();
        ictx.moveTo(110, by + l * 18);
        ictx.lineTo(1290, by + l * 18);
        ictx.stroke();
      }

      for (let m = 1; m <= 4; m++) {
        const bx = 110 + ((1290 - 110) / 4) * m;
        ictx.lineWidth = m === 4 ? 3.2 : 1.8;
        ictx.beginPath();
        ictx.moveTo(bx, ty);
        ictx.lineTo(bx, by + 72);
        ictx.stroke();
      }

      ictx.fillStyle = '#111827';
      for (let n = 0; n < 8; n++) {
        const nx = 175 + n * 140;
        const nyt = ty + 54 - ((n * 2 + sys) % 5) * 9;
        const nyb = by + 54 - ((n + sys * 2) % 4) * 9;
        ictx.beginPath();
        ictx.ellipse(nx, nyt, 11, 8, -0.25, 0, Math.PI * 2);
        ictx.fill();
        ictx.lineWidth = 2.2;
        ictx.beginPath();
        ictx.moveTo(nx + 10, nyt);
        ictx.lineTo(nx + 10, nyt - 54);
        ictx.stroke();

        ictx.beginPath();
        ictx.ellipse(nx, nyb, 11, 8, -0.25, 0, Math.PI * 2);
        ictx.fill();
        ictx.beginPath();
        ictx.moveTo(nx + 10, nyb);
        ictx.lineTo(nx + 10, nyb - 50);
        ictx.stroke();
      }
    }

    const imgBlob = await new Promise((res) => imgCanvas.toBlob(res, 'image/png'));
    const imgBytes = new Uint8Array(await imgBlob.arrayBuffer());
    created.push({
      id: 'Satie/Satie - Gymnopédie No. 1.png',
      name: 'Satie - Gymnopédie No. 1',
      fileName: 'Satie - Gymnopédie No. 1.png',
      folder: 'Satie',
      mediaType: 'image',
      mimeType: 'image/png',
      formatBadge: 'PNG',
      handle: null,
      fileObj: null,
      memoryBytes: imgBytes,
      lastModified: Date.now() - 1000 * 60 * 15,
      size: imgBytes.byteLength,
      pageCount: 1
    });

    state.dirMode = 'demo';
    state.folderName = 'Partitions de démo';
    state.scores = created;
    state.previewCache.clear();
    updateFolderStatusUI();
    populateSubfolderSelect();
    applyFiltersAndRenderList(true);
    closeSettingsModal();
    showToast('3 partitions de démo chargées (2 PDF + 1 image PNG)');
  }

  /* -------------------- FILTRES, TRI & LISTE DE GAUCHE -------------------- */
  function populateSubfolderSelect() {
    const sel = $('subfolder-select');
    const row = $('subfolder-row');
    if (!sel || !row) return;

    const folders = Array.from(new Set(state.scores.map((s) => s.folder))).sort((a, b) =>
      a.localeCompare(b, 'fr', { numeric: true })
    );

    sel.innerHTML = '<option value="ALL">📂 Tous les dossiers</option>';
    for (const f of folders) {
      const opt = document.createElement('option');
      opt.value = f;
      opt.textContent = f === 'Racine' ? '📁 Racine du dossier' : `📂 ${f}`;
      sel.appendChild(opt);
    }
    state.activeSubfolder = 'ALL';
    const hasSubfolders = folders.length > 1 || (folders.length === 1 && folders[0] !== 'Racine');
    setHidden(row, !hasSubfolders);
  }

  function updateCountsUI() {
    const prof = getActiveProfile();
    const cAll = $('count-all');
    const cFav = $('count-fav');
    if (cAll) cAll.textContent = state.scores.length;
    if (cFav) {
      const favCount = state.scores.reduce((acc, s) => acc + (prof.favorites[s.id] ? 1 : 0), 0);
      cFav.textContent = favCount;
    }
  }

  function syncSortButtonsUI() {
    document.querySelectorAll('.sort-seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.sort === state.sortBy);
    });
  }

  function applyFiltersAndRenderList(autoSelectFirst = false) {
    updateCountsUI();
    const prof = getActiveProfile();
    const q = normalizeStr(state.searchQuery.trim());

    const hasActiveFilter =
      state.activeTab !== 'all' ||
      state.activeStatus !== 'all' ||
      state.activeSubfolder !== 'ALL' ||
      q.length > 0;
    setHidden('btn-reset-filters', !hasActiveFilter);

    let list = state.scores.filter((s) => {
      if (state.activeTab === 'favorites' && !prof.favorites[s.id]) return false;
      if (state.activeTab === 'recent' && !prof.recentOpened[s.id]) return false;

      if (state.activeStatus !== 'all') {
        const st = prof.status[s.id] || 'none';
        if (st !== state.activeStatus) return false;
      }

      if (state.activeSubfolder !== 'ALL' && s.folder !== state.activeSubfolder) {
        return false;
      }

      if (q) {
        const hay = normalizeStr(`${s.name} ${s.folder} ${s.formatBadge || ''} ${prof.memos[s.id] || ''}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    let effectiveSort = state.sortBy;
    if (state.activeTab === 'recent') effectiveSort = 'recent';
    if (state.activeTab === 'modified') effectiveSort = 'modified';

    list.sort((a, b) => {
      if (effectiveSort === 'az') {
        return a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' });
      }
      if (effectiveSort === 'za') {
        return b.name.localeCompare(a.name, 'fr', { numeric: true, sensitivity: 'base' });
      }
      if (effectiveSort === 'modified') {
        return (b.lastModified || 0) - (a.lastModified || 0);
      }
      if (effectiveSort === 'recent') {
        const ta = prof.recentOpened[a.id]?.ts || 0;
        const tb = prof.recentOpened[b.id]?.ts || 0;
        if (tb !== ta) return tb - ta;
        return a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' });
      }
      return 0;
    });

    state.filteredScores = list;
    const sumEl = $('results-summary');
    if (sumEl) {
      sumEl.textContent = `${list.length} partition${list.length > 1 ? 's' : ''}`;
    }

    const container = $('score-list');
    if (!container) return;
    container.innerHTML = '';
    state.renderedCount = 0;

    if (state.scores.length === 0) {
      renderInitialEmptyState(container);
      return;
    }

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-list-state';
      empty.innerHTML = `
        <div class="empty-icon">🔍</div>
        <h3>Aucune partition trouvée</h3>
        <p class="tuto-hint">Essayez un autre mot-clé ou réinitialisez les filtres.</p>
      `;
      container.appendChild(empty);
      return;
    }

    renderNextScoreChunk();

    if (autoSelectFirst) {
      const stillExists = list.some((s) => s.id === state.selectedScoreId);
      selectScore(stillExists ? state.selectedScoreId : list[0].id);
    }
  }

  function renderInitialEmptyState(container) {
    const hasSaved = !!state.savedDirHandle;
    container.innerHTML = `
      <div class="empty-list-state">
        <div class="empty-icon">🎼</div>
        <h3>Configuration initiale du dossier</h3>
        <p class="tuto-hint">Sélectionnez une seule fois votre dossier local de partitions (PDF, JPG, PNG, WebP…) : tout chargera ensuite directement à chaque ouverture.</p>
        <div class="empty-actions">
          ${hasSaved ? `<button id="btn-dyn-reconnect" class="btn btn-gold">📁 Charger mon dossier "${escapeHtml(state.savedDirHandle.name)}"</button>` : ''}
          <button id="btn-dyn-open" class="btn btn-primary">📁 Choisir le dossier de partitions</button>
          <button id="btn-dyn-demo" class="btn btn-ghost btn-sm">🎹 Tester avec 3 partitions de démo</button>
        </div>
      </div>
    `;
    $('btn-dyn-reconnect')?.addEventListener('click', rescanCurrentFolder);
    $('btn-dyn-open')?.addEventListener('click', openDirectoryPicker);
    $('btn-dyn-demo')?.addEventListener('click', loadDemoScores);
  }

  function renderNextScoreChunk() {
    const container = $('score-list');
    const list = state.filteredScores;
    if (!container || state.renderedCount >= list.length) return;

    const prof = getActiveProfile();
    const frag = document.createDocumentFragment();
    const limit = Math.min(state.renderedCount + LIST_CHUNK_SIZE, list.length);

    for (let i = state.renderedCount; i < limit; i++) {
      const s = list[i];
      const isFav = !!prof.favorites[s.id];
      const st = prof.status[s.id] || 'none';
      const rec = prof.recentOpened[s.id];
      const isAnnotated = !!state.appData.annotatedIds[s.id];

      const row = document.createElement('div');
      row.className = 'score-item' + (s.id === state.selectedScoreId ? ' selected' : '');
      row.dataset.id = s.id;

      let statusHtml = '';
      if (st === 'todo') statusHtml = '<span class="badge-mini badge-status-todo">📖 À déchiffrer</span>';
      else if (st === 'learning') statusHtml = '<span class="badge-mini badge-status-learning">🎯 En cours</span>';
      else if (st === 'mastered') statusHtml = '<span class="badge-mini badge-status-mastered">🏆 Maîtrisé</span>';

      const formatHtml = s.mediaType === 'image'
        ? `<span class="badge-mini badge-img">🖼️ ${escapeHtml(s.formatBadge || 'IMG')}</span>`
        : '';

      const folderHtml = s.folder && s.folder !== 'Racine'
        ? `<span class="badge-mini">📂 ${escapeHtml(s.folder)}</span>`
        : '';

      const inkHtml = isAnnotated
        ? '<span class="badge-mini badge-ink">✏️ Annotée</span>'
        : '';

      const dateInfo = (state.activeTab === 'recent' || state.sortBy === 'recent') && rec
        ? `Lu ${formatRelativeTime(rec.ts)}`
        : formatDateShort(s.lastModified);

      row.innerHTML = `
        <button class="score-fav-btn ${isFav ? 'is-fav' : ''}" title="Favori">${isFav ? '★' : '☆'}</button>
        <div class="score-main">
          <div class="score-name">${escapeHtml(s.name)}</div>
          <div class="score-sub">
            ${formatHtml}
            ${folderHtml}
            ${statusHtml}
            ${inkHtml}
            <span>${dateInfo}</span>
          </div>
        </div>
        <button class="score-open-quick" title="Ouvrir">Ouvrir ▸</button>
      `;

      row.querySelector('.score-fav-btn').addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleFavorite(s.id);
      });

      row.querySelector('.score-open-quick').addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectScore(s.id);
        openReaderById(s.id);
      });

      row.addEventListener('click', () => selectScore(s.id));
      row.addEventListener('dblclick', () => openReaderById(s.id));

      frag.appendChild(row);
    }

    container.appendChild(frag);
    state.renderedCount = limit;
  }

  /* -------------------- APERÇU À DROITE (1re PAGE PDF OU IMAGE) -------------------- */
  async function selectScore(scoreId) {
    const score = state.scores.find((s) => s.id === scoreId);
    if (!score) return;

    state.selectedScoreId = scoreId;

    document.querySelectorAll('.score-item').forEach((el) => {
      el.classList.toggle('selected', el.dataset.id === scoreId);
    });

    setHidden('preview-empty', true);
    setHidden('preview-content', false);

    updatePreviewMetadataUI(score);
    await renderFirstPagePreview(score);
  }

  function formatPreviewPageBadgeText(score) {
    if (score.mediaType === 'image') {
      return `🖼️ ${score.formatBadge || 'Image'} · 1 page`;
    }
    return score.pageCount
      ? `📄 ${score.pageCount} page${score.pageCount > 1 ? 's' : ''}`
      : '📄 …';
  }

  function updatePreviewMetadataUI(score) {
    const prof = getActiveProfile();
    const s = prof.settings;

    const titleEl = $('preview-title');
    if (titleEl) titleEl.textContent = score.name;

    const folderTag = $('preview-folder-tag');
    if (folderTag) folderTag.textContent = score.folder === 'Racine' ? '📁 Racine' : `📂 ${score.folder}`;

    const pageCountEl = $('preview-page-count');
    if (pageCountEl) {
      pageCountEl.textContent = formatPreviewPageBadgeText(score);
    }

    const dateEl = $('preview-file-date');
    if (dateEl) dateEl.textContent = `Modifié : ${formatDateShort(score.lastModified)}`;

    setHidden('preview-annotated-tag', !state.appData.annotatedIds[score.id]);

    const isFav = !!prof.favorites[score.id];
    const favBtn = $('btn-preview-fav');
    if (favBtn) {
      favBtn.textContent = isFav ? '★ Favori' : '☆ Favori';
      favBtn.classList.toggle('active', isFav);
    }

    const profLabel = $('preview-profile-label');
    if (profLabel) profLabel.textContent = prof.name;

    const statusSel = $('preview-status-select');
    if (statusSel) statusSel.value = prof.status[score.id] || 'none';

    setHidden('preview-memo-wrap', !s.showMemoBar);
    const memoIn = $('preview-memo-input');
    if (memoIn) memoIn.value = prof.memos[score.id] || '';
  }

  async function renderFirstPagePreview(score) {
    const token = ++state.previewTaskToken;
    const canvas = $('preview-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    if (state.previewCache.has(score.id)) {
      const cached = state.previewCache.get(score.id);
      state.previewCache.delete(score.id);
      state.previewCache.set(score.id, cached);

      score.pageCount = cached.pageCount;
      const pcEl = $('preview-page-count');
      if (pcEl) pcEl.textContent = formatPreviewPageBadgeText(score);

      const img = new Image();
      img.onload = () => {
        if (token !== state.previewTaskToken) return;
        canvas.width = cached.width;
        canvas.height = cached.height;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
      };
      img.src = cached.dataUrl;
      return;
    }

    setHidden('preview-loading', false);

    try {
      const rawBytes = await readRawDiskBytes(score);
      if (token !== state.previewTaskToken) return;

      const off = document.createElement('canvas');
      const offCtx = off.getContext('2d');

      if (score.mediaType === 'image') {
        score.pageCount = 1;
        const { img, url } = await loadImageFromBytes(rawBytes, score.mimeType);
        try {
          if (token !== state.previewTaskToken) return;
          const natW = img.naturalWidth || 1000;
          const natH = img.naturalHeight || 1414;
          const targetW = Math.min(960, natW);
          const scale = targetW / natW;
          off.width = Math.max(1, Math.round(natW * scale));
          off.height = Math.max(1, Math.round(natH * scale));
          offCtx.fillStyle = '#ffffff';
          offCtx.fillRect(0, 0, off.width, off.height);
          offCtx.drawImage(img, 0, 0, off.width, off.height);
        } finally {
          URL.revokeObjectURL(url);
        }
      } else {
        const loadingTask = window.pdfjsLib.getDocument({ data: rawBytes.slice(0) });
        const pdfDoc = await loadingTask.promise;
        if (token !== state.previewTaskToken) {
          pdfDoc.destroy();
          return;
        }

        if (score.pageCount !== pdfDoc.numPages) {
          score.pageCount = pdfDoc.numPages;
          saveCatalogCache().catch(() => {});
        }

        const page1 = await pdfDoc.getPage(1);
        const unscaled = page1.getViewport({ scale: 1 });
        const scale = 860 / unscaled.width;
        const viewport = page1.getViewport({ scale });

        off.width = Math.round(viewport.width);
        off.height = Math.round(viewport.height);
        offCtx.fillStyle = '#ffffff';
        offCtx.fillRect(0, 0, off.width, off.height);

        await page1.render({ canvasContext: offCtx, viewport }).promise;
        pdfDoc.destroy();
      }

      if (token !== state.previewTaskToken) return;

      const pcEl = $('preview-page-count');
      if (pcEl) pcEl.textContent = formatPreviewPageBadgeText(score);

      canvas.width = off.width;
      canvas.height = off.height;
      ctx.drawImage(off, 0, 0);

      if (state.previewCache.size >= 45) {
        const oldestKey = state.previewCache.keys().next().value;
        state.previewCache.delete(oldestKey);
      }
      state.previewCache.set(score.id, {
        dataUrl: off.toDataURL('image/jpeg', 0.86),
        pageCount: score.pageCount,
        width: off.width,
        height: off.height
      });
    } catch (err) {
      console.warn('Aperçu différé:', err);
    } finally {
      if (token === state.previewTaskToken) {
        setHidden('preview-loading', true);
      }
    }
  }

  /* -------------------- FAVORIS PAR PROFIL -------------------- */
  function toggleFavorite(scoreId) {
    const prof = getActiveProfile();
    if (prof.favorites[scoreId]) delete prof.favorites[scoreId];
    else prof.favorites[scoreId] = true;

    saveAppState(true);
    updateCountsUI();

    if (state.activeTab === 'favorites') {
      applyFiltersAndRenderList(false);
    } else {
      document.querySelectorAll('.score-item').forEach((el) => {
        if (el.dataset.id === scoreId) {
          const btn = el.querySelector('.score-fav-btn');
          const fav = !!prof.favorites[scoreId];
          if (btn) {
            btn.classList.toggle('is-fav', fav);
            btn.textContent = fav ? '★' : '☆';
          }
        }
      });
    }

    if (state.selectedScoreId === scoreId) {
      const score = state.scores.find((s) => s.id === scoreId);
      if (score) updatePreviewMetadataUI(score);
    }
    if (state.reader.isOpen && state.reader.score && state.reader.score.id === scoreId) {
      updateReaderFavUI();
    }
  }

  /* -------------------- BOUTON RETOUR ANDROID / SAMSUNG (CHEVRON <) -------------------- */
  function pushHistoryView(viewName, hashStr) {
    if (state.historyView === viewName) return;
    try {
      if (state.historyView !== null) {
        history.replaceState({ pupitreView: viewName }, '', hashStr);
      } else {
        history.pushState({ pupitreView: viewName }, '', hashStr);
      }
      state.historyView = viewName;
    } catch (_) {}
  }

  function popHistoryViewSilently(expectedView = null) {
    if (state.historyView === null) return;
    if (expectedView && state.historyView !== expectedView) return;
    state.historyView = null;
    state.ignorePopCount += 1;
    try {
      history.back();
    } catch (_) {
      state.ignorePopCount = Math.max(0, state.ignorePopCount - 1);
    }
  }

  function closeSettingsModal({ fromHistoryPop = false } = {}) {
    state.learningPedalSide = null;
    setHidden('modal-settings', true);
    if (!fromHistoryPop) {
      popHistoryViewSilently('settings');
    }
  }

  async function handleAndroidBackPopState() {
    if (state.ignorePopCount > 0) {
      state.ignorePopCount -= 1;
      return;
    }

    // Le navigateur vient de dépiler l'entrée courante suite à l'appui sur le chevron Retour (<)
    const poppedView = state.historyView;
    state.historyView = null;

    // 1. Si la fenêtre Paramètres était ouverte, le chevron Retour la referme sans quitter l'application
    const settingsModal = $('modal-settings');
    if ((poppedView === 'settings' || (settingsModal && !settingsModal.classList.contains('hidden'))) && !state.reader.isOpen) {
      closeSettingsModal({ fromHistoryPop: true });
      return;
    }

    // 2. Si une partition est ouverte (même avec la barre d'outils masquée en plein écran !)
    if (state.reader.isOpen) {
      if (state.reader.textEditor.active) {
        commitActiveTextEditor();
      }
      setHidden('ink-palette-popover', true);
      setHidden('page-jump-popover', true);

      // Si la boîte de confirmation d'annotations non enregistrées était déjà affichée, Retour l'annule
      const unsavedModal = $('modal-unsaved');
      if (unsavedModal && !unsavedModal.classList.contains('hidden')) {
        setHidden(unsavedModal, true);
        pushHistoryView('reader', '#partition');
        return;
      }

      // Aucune modification en attente -> retour immédiat à la liste des partitions
      if (!state.reader.dirty) {
        await finalizeCloseReader({ fromHistoryPop: true });
        return;
      }

      // Modifications en attente + sauvegarde automatique activée dans le profil -> sauvegarde et retour direct
      if (getProfSettings().autoSaveOnExit) {
        const ok = await saveAnnotationsOverwrite();
        if (ok) {
          await finalizeCloseReader({ fromHistoryPop: true });
        } else {
          pushHistoryView('reader', '#partition');
        }
        return;
      }

      // Modifications non enregistrées -> ré-armer l'état lecteur et afficher la demande de confirmation
      pushHistoryView('reader', '#partition');
      setHidden('modal-unsaved', false);
    }
  }

  /* -------------------- LECTEUR PLEIN ÉCRAN (PDF & IMAGES) & WAKE LOCK -------------------- */
  async function acquireWakeLock() {
    if (!getProfSettings().keepScreenAwake) {
      await releaseWakeLock();
      setHidden('wakelock-indicator', true);
      return;
    }
    if ('wakeLock' in navigator) {
      try {
        state.reader.wakeLock = await navigator.wakeLock.request('screen');
        setHidden('wakelock-indicator', false);
      } catch (_) {
        setHidden('wakelock-indicator', true);
      }
    } else {
      setHidden('wakelock-indicator', true);
    }
  }

  async function releaseWakeLock() {
    if (state.reader.wakeLock) {
      try { await state.reader.wakeLock.release(); } catch (_) {}
      state.reader.wakeLock = null;
    }
  }

  function cleanupReaderResources() {
    if (state.reader.pdfDoc) {
      try { state.reader.pdfDoc.destroy(); } catch (_) {}
      state.reader.pdfDoc = null;
    }
    if (state.reader.imgObjectUrl) {
      try { URL.revokeObjectURL(state.reader.imgObjectUrl); } catch (_) {}
      state.reader.imgObjectUrl = null;
    }
    state.reader.imgEl = null;
  }

  async function openReaderById(scoreId) {
    const score = state.scores.find((s) => s.id === scoreId);
    if (!score) return;

    // Empiler l'état d'historique immédiatement pendant le geste tactile pour que le chevron Retour (<) Samsung fonctionne à coup sûr
    pushHistoryView('reader', '#partition');

    try {
      cleanupReaderResources();

      const savedStrokesRec = await dbGet('strokes', score.id);
      const savedCleanBytes = await dbGet('cleanPdfs', score.id);

      let baseBytesToDisplay;
      let initialStrokes = {};

      if (savedCleanBytes && savedStrokesRec && savedStrokesRec.pages) {
        const rawClean = savedCleanBytes instanceof Uint8Array ? savedCleanBytes : new Uint8Array(savedCleanBytes);
        baseBytesToDisplay = new Uint8Array(rawClean.slice(0));
        initialStrokes = cloneStrokesMap(savedStrokesRec.pages);
      } else {
        baseBytesToDisplay = await readRawDiskBytes(score);
        initialStrokes = {};
      }

      const prof = getActiveProfile();
      const s = prof.settings;
      let totalPages = 1;

      if (score.mediaType === 'image') {
        const { img, url } = await loadImageFromBytes(baseBytesToDisplay, score.mimeType);
        state.reader.mediaType = 'image';
        state.reader.imgEl = img;
        state.reader.imgObjectUrl = url;
        state.reader.pdfDoc = null;
        totalPages = 1;
      } else {
        const loadingTask = window.pdfjsLib.getDocument({ data: baseBytesToDisplay.slice(0) });
        const pdfDoc = await loadingTask.promise;
        state.reader.mediaType = 'pdf';
        state.reader.pdfDoc = pdfDoc;
        totalPages = pdfDoc.numPages;
      }

      const prevSession = prof.recentOpened[score.id];
      const startPage = (s.resumeLastPage && prevSession?.lastPage && prevSession.lastPage <= totalPages)
        ? prevSession.lastPage
        : 1;

      state.reader.score = score;
      state.reader.baseBytes = baseBytesToDisplay;
      state.reader.pageCount = totalPages;
      state.reader.pageNum = startPage;
      state.reader.zoomFactor = 1.0;
      state.reader.strokesByPage = initialStrokes;
      state.reader.undoByPage = {};
      state.reader.redoByPage = {};
      state.reader.dirty = false;
      state.reader.isOpen = true;
      closeActiveTextEditor(false);

      score.pageCount = totalPages;
      prof.recentOpened[score.id] = { ts: Date.now(), lastPage: startPage };
      saveAppState(true);

      toggleClass('library-view', 'active', false);
      toggleClass('reader-view', 'active', true);

      const rt = $('reader-title');
      if (rt) rt.textContent = score.name;
      const rpt = $('reader-page-total');
      if (rpt) rpt.textContent = totalPages;
      const ps = $('page-slider');
      if (ps) {
        ps.max = totalPages;
        ps.value = startPage;
      }
      const psv = $('page-slider-val');
      if (psv) psv.textContent = String(startPage);

      updateReaderFavUI();
      updateReaderToolUI();
      updateDirtyUI();
      setToolbarCollapsed(!!s.autoCollapseToolbar, false);

      await acquireWakeLock();
      await renderCurrentReaderPage();
    } catch (err) {
      console.error('Erreur ouverture partition:', err);
      if (!state.reader.isOpen) {
        popHistoryViewSilently('reader');
      }
      showToast("Impossible d'ouvrir cette partition");
    }
  }

  function updateReaderFavUI() {
    if (!state.reader.score) return;
    const prof = getActiveProfile();
    const isFav = !!prof.favorites[state.reader.score.id];
    const btn = $('btn-reader-fav');
    if (btn) {
      btn.textContent = isFav ? '★' : '☆';
      btn.style.color = isFav ? 'var(--gold)' : 'var(--text-main)';
    }
  }

  function setToolbarCollapsed(collapsed, rerender = true) {
    state.reader.toolbarCollapsed = collapsed;
    setHidden('reader-toolbar', collapsed);
    setHidden('floating-pupitre-pill', !collapsed);
    setHidden('ink-palette-popover', true);
    setHidden('page-jump-popover', true);
    if (rerender && state.reader.isOpen) {
      renderCurrentReaderPage();
    }
  }

  async function requestCloseReader() {
    commitActiveTextEditor();
    if (!state.reader.dirty) {
      return finalizeCloseReader();
    }
    if (getProfSettings().autoSaveOnExit) {
      const ok = await saveAnnotationsOverwrite();
      if (ok) return finalizeCloseReader();
      return;
    }
    setHidden('modal-unsaved', false);
  }

  async function finalizeCloseReader({ fromHistoryPop = false } = {}) {
    closeActiveTextEditor(false);
    setHidden('modal-unsaved', true);
    setHidden('ink-palette-popover', true);
    setHidden('page-jump-popover', true);

    cleanupReaderResources();
    state.reader.isOpen = false;
    await releaseWakeLock();

    toggleClass('reader-view', 'active', false);
    toggleClass('library-view', 'active', true);

    if (!fromHistoryPop) {
      popHistoryViewSilently('reader');
    }

    applyFiltersAndRenderList(false);
    if (state.selectedScoreId) {
      const sc = state.scores.find((s) => s.id === state.selectedScoreId);
      if (sc) {
        updatePreviewMetadataUI(sc);
        renderFirstPagePreview(sc);
      }
    }
  }

  /* -------------------- RENDU DE PAGE (PDF & IMAGE) SANS SCINTILLEMENT -------------------- */
  async function renderCurrentReaderPage() {
    if (!state.reader.isOpen) return;
    if (state.reader.mediaType === 'pdf' && !state.reader.pdfDoc) return;
    if (state.reader.mediaType === 'image' && !state.reader.imgEl) return;

    const token = ++state.reader.renderToken;
    const pageNum = state.reader.pageNum;

    const rpn = $('reader-page-num');
    if (rpn) rpn.textContent = pageNum;
    const ppt = $('pill-page-text');
    if (ppt) ppt.textContent = `${pageNum} / ${state.reader.pageCount}`;
    const ps = $('page-slider');
    if (ps) ps.value = pageNum;
    const psv = $('page-slider-val');
    if (psv) psv.textContent = pageNum;

    const bPrev = $('btn-prev-page');
    if (bPrev) bPrev.disabled = pageNum <= 1;
    const bNext = $('btn-next-page');
    if (bNext) bNext.disabled = pageNum >= state.reader.pageCount;

    const stage = $('reader-stage');
    const availW = Math.max(280, stage.clientWidth - 18);
    const availH = Math.max(280, stage.clientHeight - 18);
    const fitMode = getProfSettings().fitMode;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.2);

    const off = document.createElement('canvas');
    const offCtx = off.getContext('2d');
    let cssWidth = 600;
    let cssHeight = 850;

    if (state.reader.mediaType === 'image') {
      const img = state.reader.imgEl;
      const natW = img.naturalWidth || 1200;
      const natH = img.naturalHeight || 1700;
      const fitScale = fitMode === 'width'
        ? availW / natW
        : Math.min(availW / natW, availH / natH);

      const cssScale = fitScale * state.reader.zoomFactor;
      cssWidth = Math.max(1, Math.round(natW * cssScale));
      cssHeight = Math.max(1, Math.round(natH * cssScale));

      off.width = Math.max(1, Math.round(cssWidth * dpr));
      off.height = Math.max(1, Math.round(cssHeight * dpr));
      offCtx.fillStyle = '#ffffff';
      offCtx.fillRect(0, 0, off.width, off.height);
      offCtx.drawImage(img, 0, 0, off.width, off.height);
    } else {
      const page = await state.reader.pdfDoc.getPage(pageNum);
      if (token !== state.reader.renderToken) return;

      const baseVp = page.getViewport({ scale: 1 });
      const fitScale = fitMode === 'width'
        ? availW / baseVp.width
        : Math.min(availW / baseVp.width, availH / baseVp.height);

      const cssScale = fitScale * state.reader.zoomFactor;
      cssWidth = Math.round(baseVp.width * cssScale);
      cssHeight = Math.round(baseVp.height * cssScale);

      const renderVp = page.getViewport({ scale: cssScale * dpr });
      off.width = Math.round(renderVp.width);
      off.height = Math.round(renderVp.height);
      offCtx.fillStyle = '#ffffff';
      offCtx.fillRect(0, 0, off.width, off.height);

      await page.render({ canvasContext: offCtx, viewport: renderVp }).promise;
      if (token !== state.reader.renderToken) return;
    }

    state.reader.cssWidth = cssWidth;
    state.reader.cssHeight = cssHeight;
    state.reader.dpr = dpr;

    const container = $('sheet-container');
    container.style.width = `${cssWidth}px`;
    container.style.height = `${cssHeight}px`;

    const pdfCanvas = $('pdf-canvas');
    pdfCanvas.width = off.width;
    pdfCanvas.height = off.height;
    pdfCanvas.style.width = `${cssWidth}px`;
    pdfCanvas.style.height = `${cssHeight}px`;
    pdfCanvas.getContext('2d').drawImage(off, 0, 0);

    for (const cid of ['ink-canvas', 'active-stroke-canvas']) {
      const c = $(cid);
      c.width = off.width;
      c.height = off.height;
      c.style.width = `${cssWidth}px`;
      c.style.height = `${cssHeight}px`;
    }

    const zl = $('zoom-label');
    if (zl) zl.textContent = `${Math.round(state.reader.zoomFactor * 100)}%`;

    if (state.reader.textEditor.active) {
      refreshTextEditorPositionAndStyle();
    }

    redrawPageStrokes();
    updateUndoRedoButtons();
    stage.scrollTop = 0;
  }

  function goToPage(targetPage, fromPedalSide = null) {
    if (!state.reader.isOpen) return;
    commitActiveTextEditor();

    const clamped = Math.max(1, Math.min(state.reader.pageCount, targetPage));
    if (clamped === state.reader.pageNum) return;

    state.reader.pageNum = clamped;
    const prof = getActiveProfile();
    if (state.reader.score && prof.recentOpened[state.reader.score.id]) {
      prof.recentOpened[state.reader.score.id].lastPage = clamped;
      saveAppState(false);
    }

    if (fromPedalSide) {
      const el = fromPedalSide === 'left' ? $('pedal-flash-left') : $('pedal-flash-right');
      if (el) {
        el.classList.add('show');
        setTimeout(() => el.classList.remove('show'), 220);
      }
    }
    renderCurrentReaderPage();
  }

  /* -------------------- RENDU STYLO, SURLIGNEUR & TEXTE CLAVIER -------------------- */
  function drawSmoothStrokePath(ctx, points, wPx, hPx) {
    if (!points || points.length === 0) return;
    ctx.beginPath();
    if (points.length === 1) {
      const x = points[0][0] * wPx;
      const y = points[0][1] * hPx;
      ctx.moveTo(x, y);
      ctx.lineTo(x + 0.1, y + 0.1);
      return;
    }
    ctx.moveTo(points[0][0] * wPx, points[0][1] * hPx);
    for (let i = 1; i < points.length - 1; i++) {
      const xCurr = points[i][0] * wPx;
      const yCurr = points[i][1] * hPx;
      const xMid = ((points[i][0] + points[i + 1][0]) * 0.5) * wPx;
      const yMid = ((points[i][1] + points[i + 1][1]) * 0.5) * hPx;
      ctx.quadraticCurveTo(xCurr, yCurr, xMid, yMid);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last[0] * wPx, last[1] * hPx);
  }

  function buildTextFontString(st, wPx) {
    const fontPx = Math.max(8, (st.sizeNorm || 0.022) * wPx);
    const weight = st.bold ? '700' : '500';
    const style = st.italic ? 'italic' : 'normal';
    return {
      fontPx,
      fontStr: `${style} ${weight} ${fontPx}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`
    };
  }

  function renderStrokeListOntoCanvas(ctx, strokes, wPx, hPx, skipIndex = -1, useMultiplyForHighlighter = false) {
    if (!useMultiplyForHighlighter) {
      ctx.clearRect(0, 0, wPx, hPx);
    }
    if (!Array.isArray(strokes)) return;

    for (let idx = 0; idx < strokes.length; idx++) {
      if (idx === skipIndex) continue;
      const st = strokes[idx];
      if (!st) continue;

      if (st.tool === 'text') {
        if (!st.text) continue;
        ctx.save();
        if (useMultiplyForHighlighter) ctx.globalCompositeOperation = 'source-over';
        const { fontPx, fontStr } = buildTextFontString(st, wPx);
        ctx.font = fontStr;
        ctx.fillStyle = st.color || '#111827';
        ctx.textBaseline = 'top';
        ctx.globalAlpha = 1.0;
        const lines = String(st.text).split('\n');
        const lineHeight = fontPx * 1.24;
        const startX = (st.x || 0) * wPx;
        const startY = (st.y || 0) * hPx;
        for (let li = 0; li < lines.length; li++) {
          ctx.fillText(lines[li], startX, startY + li * lineHeight);
        }
        ctx.restore();
        continue;
      }

      ctx.save();
      if (useMultiplyForHighlighter) {
        ctx.globalCompositeOperation = st.tool === 'highlighter' ? 'multiply' : 'source-over';
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = st.color || '#111827';
      ctx.lineWidth = Math.max(1, (st.widthNorm || 0.003) * wPx);
      ctx.globalAlpha = st.opacity ?? (st.tool === 'highlighter' ? 0.35 : 1.0);
      drawSmoothStrokePath(ctx, st.points, wPx, hPx);
      ctx.stroke();
      ctx.restore();
    }
  }

  function redrawPageStrokes() {
    const inkCanvas = $('ink-canvas');
    if (!inkCanvas) return;
    const ctx = inkCanvas.getContext('2d');
    const list = state.reader.strokesByPage[state.reader.pageNum] || [];
    const skipIdx = state.reader.textEditor.active ? state.reader.textEditor.editingIndex : -1;
    renderStrokeListOntoCanvas(ctx, list, inkCanvas.width, inkCanvas.height, skipIdx, false);

    const activeCanvas = $('active-stroke-canvas');
    if (activeCanvas) {
      activeCanvas.getContext('2d').clearRect(0, 0, activeCanvas.width, activeCanvas.height);
    }
  }

  function getTextItemBoundsNorm(st) {
    const inkCanvas = $('ink-canvas');
    const wPx = (inkCanvas && inkCanvas.width) ? inkCanvas.width : 1000;
    const hPx = (inkCanvas && inkCanvas.height) ? inkCanvas.height : 1414;
    const ctx = inkCanvas ? inkCanvas.getContext('2d') : null;

    const { fontPx, fontStr } = buildTextFontString(st, wPx);
    const lines = String(st.text || '').split('\n');
    let maxLineW = fontPx * 1.5;

    if (ctx) {
      ctx.save();
      ctx.font = fontStr;
      for (const line of lines) {
        const m = ctx.measureText(line || ' ').width;
        if (m > maxLineW) maxLineW = m;
      }
      ctx.restore();
    } else {
      for (const line of lines) {
        maxLineW = Math.max(maxLineW, line.length * fontPx * 0.58);
      }
    }

    const totalH = Math.max(fontPx, lines.length * fontPx * 1.24);
    const x0 = st.x || 0;
    const y0 = st.y || 0;
    return {
      x0,
      y0,
      x1: Math.min(1, x0 + maxLineW / wPx),
      y1: Math.min(1, y0 + totalH / hPx)
    };
  }

  function findTextAnnotationAt(xNorm, yNorm) {
    const list = state.reader.strokesByPage[state.reader.pageNum] || [];
    const pad = 0.008;
    for (let i = list.length - 1; i >= 0; i--) {
      const st = list[i];
      if (st && st.tool === 'text' && st.text) {
        const b = getTextItemBoundsNorm(st);
        if (xNorm >= b.x0 - pad && xNorm <= b.x1 + pad && yNorm >= b.y0 - pad && yNorm <= b.y1 + pad) {
          return i;
        }
      }
    }
    return -1;
  }

  /* -------------------- ÉDITEUR DE TEXTE AU CLAVIER SUR LA PARTITION -------------------- */
  function openTextEditorAt(xNorm, yNorm, existingIdx = -1) {
    if (state.reader.textEditor.active) {
      commitActiveTextEditor();
    }

    const s = getProfSettings();
    const p = state.reader.pageNum;
    const list = state.reader.strokesByPage[p] || [];

    let initText = '';
    let x = Math.max(0.02, Math.min(0.84, xNorm));
    let y = Math.max(0.02, Math.min(0.90, yNorm));
    let originalItem = null;

    if (existingIdx >= 0 && list[existingIdx] && list[existingIdx].tool === 'text') {
      const item = list[existingIdx];
      originalItem = JSON.parse(JSON.stringify(item));
      initText = item.text || '';
      x = item.x;
      y = item.y;
      s.textColor = item.color || s.textColor;
      s.textSize = item.sizeNorm || s.textSize;
      s.textBold = !!item.bold;
      s.textItalic = !!item.italic;
      updateReaderToolUI();
    }

    state.reader.textEditor.active = true;
    state.reader.textEditor.editingIndex = existingIdx;
    state.reader.textEditor.xNorm = x;
    state.reader.textEditor.yNorm = y;
    state.reader.textEditor.originalItem = originalItem;

    const input = $('sheet-text-input');
    setHidden('text-editor-overlay', false);
    if (input) {
      input.value = initText;
      autoResizeTextInput();
    }

    refreshTextEditorPositionAndStyle();
    redrawPageStrokes();

    setTimeout(() => {
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }, 30);
  }

  function refreshTextEditorPositionAndStyle() {
    const overlay = $('text-editor-overlay');
    const input = $('sheet-text-input');
    if (!overlay || !input || !state.reader.textEditor.active) return;

    const s = getProfSettings();
    const cw = state.reader.cssWidth || 700;
    const ch = state.reader.cssHeight || 990;

    const leftPx = Math.round(state.reader.textEditor.xNorm * cw);
    const topPx = Math.round(state.reader.textEditor.yNorm * ch);

    overlay.style.left = `${Math.max(4, Math.min(cw - 190, leftPx))}px`;
    overlay.style.top = `${Math.max(4, topPx - 34)}px`;

    const fontPx = Math.max(11, Math.round((s.textSize || 0.022) * cw));
    input.style.fontSize = `${fontPx}px`;
    input.style.color = s.textColor || '#111827';
    input.style.fontWeight = s.textBold ? '700' : '500';
    input.style.fontStyle = s.textItalic ? 'italic' : 'normal';
    autoResizeTextInput();
  }

  function autoResizeTextInput() {
    const input = $('sheet-text-input');
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.max(34, input.scrollHeight + 4)}px`;
    const lines = (input.value || '').split('\n');
    const longest = Math.max(10, ...lines.map((l) => l.length));
    const fontPx = parseFloat(input.style.fontSize) || 16;
    input.style.width = `${Math.min((state.reader.cssWidth || 700) * 0.85, Math.max(185, longest * fontPx * 0.64 + 28))}px`;
  }

  function commitActiveTextEditor() {
    const te = state.reader.textEditor;
    if (!te.active) return;

    const input = $('sheet-text-input');
    const rawVal = input ? input.value.replace(/\s+$/g, '') : '';
    const p = state.reader.pageNum;
    const s = getProfSettings();

    if (!state.reader.strokesByPage[p]) state.reader.strokesByPage[p] = [];
    const list = state.reader.strokesByPage[p];

    if (rawVal.trim().length > 0) {
      const newItem = {
        tool: 'text',
        text: rawVal,
        x: Number(te.xNorm.toFixed(5)),
        y: Number(te.yNorm.toFixed(5)),
        color: s.textColor,
        sizeNorm: s.textSize,
        bold: !!s.textBold,
        italic: !!s.textItalic
      };

      if (te.editingIndex >= 0 && te.editingIndex < list.length) {
        const changed = JSON.stringify(te.originalItem) !== JSON.stringify(newItem);
        if (changed) {
          list[te.editingIndex] = te.originalItem;
          pushUndoSnapshot(p);
          state.reader.strokesByPage[p][te.editingIndex] = newItem;
          markReaderDirty();
        }
      } else {
        pushUndoSnapshot(p);
        state.reader.strokesByPage[p].push(newItem);
        markReaderDirty();
      }
    } else if (te.editingIndex >= 0 && te.editingIndex < list.length) {
      list[te.editingIndex] = te.originalItem;
      pushUndoSnapshot(p);
      state.reader.strokesByPage[p].splice(te.editingIndex, 1);
      markReaderDirty();
    }

    closeActiveTextEditor(true);
  }

  function deleteActiveTextEditorItem() {
    const te = state.reader.textEditor;
    if (!te.active) return;
    const p = state.reader.pageNum;
    const list = state.reader.strokesByPage[p] || [];
    if (te.editingIndex >= 0 && te.editingIndex < list.length) {
      list[te.editingIndex] = te.originalItem;
      pushUndoSnapshot(p);
      state.reader.strokesByPage[p].splice(te.editingIndex, 1);
      markReaderDirty();
    }
    closeActiveTextEditor(true);
  }

  function closeActiveTextEditor(redraw = true) {
    state.reader.textEditor.active = false;
    state.reader.textEditor.editingIndex = -1;
    state.reader.textEditor.originalItem = null;
    state.reader.textEditor.dragging = null;
    setHidden('text-editor-overlay', true);
    const input = $('sheet-text-input');
    if (input) input.blur();
    if (redraw && state.reader.isOpen) {
      redrawPageStrokes();
    }
  }

  /* -------------------- ANNULER / RÉTABLIR & GOMME -------------------- */
  function pushUndoSnapshot(pageNum) {
    if (!state.reader.undoByPage[pageNum]) state.reader.undoByPage[pageNum] = [];
    const current = state.reader.strokesByPage[pageNum] || [];
    state.reader.undoByPage[pageNum].push(JSON.parse(JSON.stringify(current)));
    if (state.reader.undoByPage[pageNum].length > 45) {
      state.reader.undoByPage[pageNum].shift();
    }
    state.reader.redoByPage[pageNum] = [];
    updateUndoRedoButtons();
  }

  function undoStroke() {
    commitActiveTextEditor();
    const p = state.reader.pageNum;
    const stack = state.reader.undoByPage[p];
    if (!stack || stack.length === 0) return;

    if (!state.reader.redoByPage[p]) state.reader.redoByPage[p] = [];
    state.reader.redoByPage[p].push(JSON.parse(JSON.stringify(state.reader.strokesByPage[p] || [])));

    state.reader.strokesByPage[p] = stack.pop();
    markReaderDirty();
    redrawPageStrokes();
    updateUndoRedoButtons();
  }

  function redoStroke() {
    commitActiveTextEditor();
    const p = state.reader.pageNum;
    const rStack = state.reader.redoByPage[p];
    if (!rStack || rStack.length === 0) return;

    if (!state.reader.undoByPage[p]) state.reader.undoByPage[p] = [];
    state.reader.undoByPage[p].push(JSON.parse(JSON.stringify(state.reader.strokesByPage[p] || [])));

    state.reader.strokesByPage[p] = rStack.pop();
    markReaderDirty();
    redrawPageStrokes();
    updateUndoRedoButtons();
  }

  function clearCurrentPageAnnotations() {
    closeActiveTextEditor(false);
    const p = state.reader.pageNum;
    const current = state.reader.strokesByPage[p] || [];
    if (current.length === 0) {
      showToast('Aucune annotation sur cette page');
      return;
    }
    pushUndoSnapshot(p);
    state.reader.strokesByPage[p] = [];
    markReaderDirty();
    redrawPageStrokes();
    setHidden('ink-palette-popover', true);
    showToast('Annotations de la page effacées');
  }

  function updateUndoRedoButtons() {
    const p = state.reader.pageNum;
    const bUndo = $('btn-undo');
    const bRedo = $('btn-redo');
    if (bUndo) bUndo.disabled = !(state.reader.undoByPage[p] && state.reader.undoByPage[p].length > 0);
    if (bRedo) bRedo.disabled = !(state.reader.redoByPage[p] && state.reader.redoByPage[p].length > 0);
  }

  function markReaderDirty() {
    state.reader.dirty = true;
    updateDirtyUI();
  }

  function updateDirtyUI() {
    const d = !!state.reader.dirty;
    toggleClass('btn-save-pdf', 'dirty', d);
    setHidden('unsaved-dot', !d);
    setHidden('pill-unsaved', !d);
  }

  function distToSegmentSq(px, py, ax, ay, bx, by) {
    const l2 = (bx - ax) * (bx - ax) + (by - ay) * (by - ay);
    if (l2 === 0) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
    let t = ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / l2;
    t = Math.max(0, Math.min(1, t));
    const projX = ax + t * (bx - ax);
    const projY = ay + t * (by - ay);
    return (px - projX) * (px - projX) + (py - projY) * (py - projY);
  }

  function eraseStrokesAt(xNorm, yNorm, snapshotTakenObj) {
    const p = state.reader.pageNum;
    const list = state.reader.strokesByPage[p];
    if (!list || list.length === 0) return;

    const eraserRadius = getProfSettings().eraserRadius || 0.016;
    const kept = [];
    let removedAny = false;

    for (const st of list) {
      let hit = false;

      if (st.tool === 'text') {
        const b = getTextItemBoundsNorm(st);
        if (
          xNorm >= b.x0 - eraserRadius &&
          xNorm <= b.x1 + eraserRadius &&
          yNorm >= b.y0 - eraserRadius &&
          yNorm <= b.y1 + eraserRadius
        ) {
          hit = true;
        }
      } else {
        const thresh = eraserRadius + (st.widthNorm || 0.003) * 0.55;
        const threshSq = thresh * thresh;
        const pts = st.points || [];
        if (pts.length === 1) {
          const dx = pts[0][0] - xNorm;
          const dy = pts[0][1] - yNorm;
          if (dx * dx + dy * dy <= threshSq) hit = true;
        } else {
          for (let i = 0; i < pts.length - 1; i++) {
            if (distToSegmentSq(xNorm, yNorm, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) <= threshSq) {
              hit = true;
              break;
            }
          }
        }
      }

      if (hit) removedAny = true;
      else kept.push(st);
    }

    if (removedAny) {
      if (!snapshotTakenObj.saved) {
        pushUndoSnapshot(p);
        snapshotTakenObj.saved = true;
      }
      state.reader.strokesByPage[p] = kept;
      markReaderDirty();
      redrawPageStrokes();
    }
  }

  /* -------------------- ÉVÉNEMENTS TACTILES, STYLET S PEN & CLAVIER -------------------- */
  function setupInkCanvasEvents() {
    const activeCanvas = $('active-stroke-canvas');
    if (!activeCanvas) return;

    function getNormCoords(ev, rect) {
      const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
      return [Number(x.toFixed(5)), Number(y.toFixed(5))];
    }

    activeCanvas.addEventListener('pointerdown', (e) => {
      if (!state.reader.isOpen) return;
      if (state.historyView !== 'reader') {
        pushHistoryView('reader', '#partition');
      }
      setHidden('ink-palette-popover', true);
      setHidden('page-jump-popover', true);

      if (state.reader.textEditor.active) {
        commitActiveTextEditor();
      }

      const s = getProfSettings();
      const isPen = e.pointerType === 'pen';
      const isTouch = e.pointerType === 'touch';
      const isSpenSideEraser = isPen && ((e.buttons & 32) !== 0 || e.button === 5);

      const rect = activeCanvas.getBoundingClientRect();
      const pt = getNormCoords(e, rect);

      if (state.reader.tool === 'text' && !isSpenSideEraser) {
        activeCanvas.setPointerCapture(e.pointerId);
        const stage = $('reader-stage');
        state.reader.drawing = {
          mode: 'text_tap',
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startScrollLeft: stage.scrollLeft,
          startScrollTop: stage.scrollTop,
          normPt: pt,
          moved: false
        };
        return;
      }

      const shouldNavigate =
        (s.sPenOnly && isTouch) ||
        (!isPen && state.reader.tool === 'nav') ||
        (!s.sPenOnly && state.reader.tool === 'nav');

      activeCanvas.setPointerCapture(e.pointerId);

      if (shouldNavigate) {
        const stage = $('reader-stage');
        state.reader.drawing = {
          mode: 'gesture',
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startScrollLeft: stage.scrollLeft,
          startScrollTop: stage.scrollTop,
          normPt: pt,
          moved: false
        };
        return;
      }

      e.preventDefault();
      const effectiveTool = isSpenSideEraser ? 'eraser' : state.reader.tool;

      if (effectiveTool === 'eraser') {
        const snapState = { saved: false };
        eraseStrokesAt(pt[0], pt[1], snapState);
        state.reader.drawing = {
          mode: 'eraser',
          pointerId: e.pointerId,
          rect,
          snapState
        };
        return;
      }

      const isHl = effectiveTool === 'highlighter';
      const stroke = {
        tool: isHl ? 'highlighter' : 'pen',
        color: isHl ? s.hlColor : s.penColor,
        widthNorm: isHl ? s.hlWidth : s.penWidth,
        opacity: isHl ? s.hlOpacity : 1.0,
        points: [pt]
      };

      activeCanvas.style.opacity = String(stroke.opacity);
      state.reader.drawing = {
        mode: 'draw',
        pointerId: e.pointerId,
        rect,
        stroke
      };
      renderActivePreviewStroke(stroke);
    });

    activeCanvas.addEventListener('pointermove', (e) => {
      const d = state.reader.drawing;
      if (!d || d.pointerId !== e.pointerId) return;

      if (d.mode === 'gesture' || d.mode === 'text_tap') {
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        if (Math.abs(dx) > 9 || Math.abs(dy) > 9) d.moved = true;
        const stage = $('reader-stage');
        if (stage.scrollHeight > stage.clientHeight || stage.scrollWidth > stage.clientWidth) {
          stage.scrollLeft = d.startScrollLeft - dx;
          stage.scrollTop = d.startScrollTop - dy;
        }
        return;
      }

      e.preventDefault();
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];

      if (d.mode === 'eraser') {
        for (const ev of events) {
          const pt = getNormCoords(ev, d.rect);
          eraseStrokesAt(pt[0], pt[1], d.snapState);
        }
        return;
      }

      if (d.mode === 'draw') {
        const pts = d.stroke.points;
        for (const ev of events) {
          const pt = getNormCoords(ev, d.rect);
          const prev = pts[pts.length - 1];
          const distSq = (pt[0] - prev[0]) ** 2 + (pt[1] - prev[1]) ** 2;
          if (distSq > 0.0000008) pts.push(pt);
        }
        renderActivePreviewStroke(d.stroke);
      }
    });

    function finishPointer(e) {
      const d = state.reader.drawing;
      if (!d || d.pointerId !== e.pointerId) return;
      state.reader.drawing = null;

      const s = getProfSettings();

      if (d.mode === 'text_tap') {
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        if (s.swipeTurn && state.reader.zoomFactor <= 1.05 && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.35) {
          if (dx < 0) goToPage(state.reader.pageNum + 1, 'right');
          else goToPage(state.reader.pageNum - 1, 'left');
          return;
        }
        if (!d.moved) {
          const hitIdx = findTextAnnotationAt(d.normPt[0], d.normPt[1]);
          openTextEditorAt(d.normPt[0], d.normPt[1], hitIdx);
        }
        return;
      }

      if (d.mode === 'gesture') {
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;

        if (s.swipeTurn && state.reader.zoomFactor <= 1.05 && Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.35) {
          if (dx < 0) goToPage(state.reader.pageNum + 1, 'right');
          else goToPage(state.reader.pageNum - 1, 'left');
          return;
        }

        if (!d.moved) {
          const now = Date.now();
          if (now - state.reader.lastTapTime < 340 && d.normPt) {
            const hitIdx = findTextAnnotationAt(d.normPt[0], d.normPt[1]);
            if (hitIdx >= 0) {
              openTextEditorAt(d.normPt[0], d.normPt[1], hitIdx);
              state.reader.lastTapTime = 0;
              return;
            }
          }
          state.reader.lastTapTime = now;

          if (s.tapMargins) {
            const vw = window.innerWidth;
            if (e.clientX < vw * 0.14) goToPage(state.reader.pageNum - 1, 'left');
            else if (e.clientX > vw * 0.86) goToPage(state.reader.pageNum + 1, 'right');
          }
        }
        return;
      }

      if (d.mode === 'draw') {
        const p = state.reader.pageNum;
        pushUndoSnapshot(p);
        if (!state.reader.strokesByPage[p]) state.reader.strokesByPage[p] = [];
        state.reader.strokesByPage[p].push(d.stroke);
        activeCanvas.style.opacity = '1';
        markReaderDirty();
        redrawPageStrokes();
      }
    }

    activeCanvas.addEventListener('pointerup', finishPointer);
    activeCanvas.addEventListener('pointercancel', finishPointer);

    const dragHandle = $('text-drag-handle');
    if (dragHandle) {
      dragHandle.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        dragHandle.setPointerCapture(e.pointerId);
        state.reader.textEditor.dragging = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          origXNorm: state.reader.textEditor.xNorm,
          origYNorm: state.reader.textEditor.yNorm
        };
      });
      dragHandle.addEventListener('pointermove', (e) => {
        const dr = state.reader.textEditor.dragging;
        if (!dr || dr.pointerId !== e.pointerId) return;
        e.stopPropagation();
        e.preventDefault();
        const cw = state.reader.cssWidth || 700;
        const ch = state.reader.cssHeight || 990;
        const dxNorm = (e.clientX - dr.startX) / cw;
        const dyNorm = (e.clientY - dr.startY) / ch;
        state.reader.textEditor.xNorm = Math.max(0.01, Math.min(0.92, dr.origXNorm + dxNorm));
        state.reader.textEditor.yNorm = Math.max(0.01, Math.min(0.95, dr.origYNorm + dyNorm));
        refreshTextEditorPositionAndStyle();
      });
      const endDrag = (e) => {
        const dr = state.reader.textEditor.dragging;
        if (dr && dr.pointerId === e.pointerId) {
          state.reader.textEditor.dragging = null;
        }
      };
      dragHandle.addEventListener('pointerup', endDrag);
      dragHandle.addEventListener('pointercancel', endDrag);
    }
  }

  function renderActivePreviewStroke(stroke) {
    const c = $('active-stroke-canvas');
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(1, stroke.widthNorm * c.width);
    ctx.globalAlpha = 1.0;
    drawSmoothStrokePath(ctx, stroke.points, c.width, c.height);
    ctx.stroke();
    ctx.restore();
  }

  /* -------------------- ENREGISTREMENT & ÉCRASEMENT DU FICHIER ORIGINAL (PDF OU IMAGE) -------------------- */
  async function saveAnnotationsOverwrite() {
    commitActiveTextEditor();
    const score = state.reader.score;
    if (!score) return false;
    if (score.mediaType !== 'image' && !window.PDFLib) return false;

    const saveBtn = $('btn-save-pdf');
    const saveLabel = $('save-btn-label');
    if (saveBtn) saveBtn.disabled = true;
    if (saveLabel) saveLabel.textContent = '⏳ Écriture…';

    try {
      let cleanBase = await dbGet('cleanPdfs', score.id);
      if (!cleanBase) {
        cleanBase = new Uint8Array(state.reader.baseBytes.slice(0));
        await dbPut('cleanPdfs', score.id, cleanBase);
      } else if (!(cleanBase instanceof Uint8Array)) {
        cleanBase = new Uint8Array(cleanBase);
      }

      const hasStrokes = hasAnyStrokesInMap(state.reader.strokesByPage);
      let finalBytes;

      if (!hasStrokes) {
        finalBytes = new Uint8Array(cleanBase.slice(0));
        await dbDelete('strokes', score.id);
        delete state.appData.annotatedIds[score.id];
      } else if (score.mediaType === 'image') {
        const { img: cleanImg, url: cleanUrl } = await loadImageFromBytes(cleanBase, score.mimeType);
        try {
          const origW = cleanImg.naturalWidth || 1600;
          const origH = cleanImg.naturalHeight || 2260;
          const maxDim = Math.max(origW, origH);
          const targetMax = Math.min(3840, Math.max(maxDim, 2000));
          const scale = targetMax / maxDim;
          const outW = Math.max(1, Math.round(origW * scale));
          const outH = Math.max(1, Math.round(origH * scale));

          const outCanvas = document.createElement('canvas');
          outCanvas.width = outW;
          outCanvas.height = outH;
          const outCtx = outCanvas.getContext('2d');

          outCtx.fillStyle = '#ffffff';
          outCtx.fillRect(0, 0, outW, outH);
          outCtx.drawImage(cleanImg, 0, 0, outW, outH);

          const page1Strokes = state.reader.strokesByPage[1] || [];
          renderStrokeListOntoCanvas(outCtx, page1Strokes, outW, outH, -1, true);

          let exportMime = 'image/png';
          if (score.mimeType === 'image/jpeg') exportMime = 'image/jpeg';
          else if (score.mimeType === 'image/webp') exportMime = 'image/webp';

          const outBlob = await new Promise((res) => outCanvas.toBlob(res, exportMime, 0.93));
          if (!outBlob) throw new Error("Échec d'encodage de l'image annotée");
          finalBytes = new Uint8Array(await outBlob.arrayBuffer());
        } finally {
          URL.revokeObjectURL(cleanUrl);
        }

        await dbPut('strokes', score.id, {
          scoreId: score.id,
          updatedAt: Date.now(),
          pages: cloneStrokesMap(state.reader.strokesByPage)
        });
        state.appData.annotatedIds[score.id] = Date.now();
      } else {
        const { PDFDocument, degrees, BlendMode } = window.PDFLib;
        const pdfDoc = await PDFDocument.load(cleanBase.slice(0), { ignoreEncryption: true });
        const pages = pdfDoc.getPages();

        for (const [pageKey, strokes] of Object.entries(state.reader.strokesByPage)) {
          if (!Array.isArray(strokes) || strokes.length === 0) continue;
          const pIdx = parseInt(pageKey, 10) - 1;
          if (pIdx < 0 || pIdx >= pages.length) continue;

          const pdfPage = pages[pIdx];
          const crop = pdfPage.getCropBox ? pdfPage.getCropBox() : pdfPage.getMediaBox();
          const rot = ((pdfPage.getRotation().angle % 360) + 360) % 360;

          const viewW = (rot === 90 || rot === 270) ? crop.height : crop.width;
          const viewH = (rot === 90 || rot === 270) ? crop.width : crop.height;

          const exportScale = 2.3;
          const off = document.createElement('canvas');
          off.width = Math.max(1, Math.round(viewW * exportScale));
          off.height = Math.max(1, Math.round(viewH * exportScale));
          const offCtx = off.getContext('2d');

          renderStrokeListOntoCanvas(offCtx, strokes, off.width, off.height, -1, false);

          const pngBlob = await new Promise((res) => off.toBlob(res, 'image/png'));
          const pngBuf = await pngBlob.arrayBuffer();
          const pngImg = await pdfDoc.embedPng(pngBuf);

          const drawOpts = {};
          if (BlendMode && BlendMode.Multiply) {
            drawOpts.blendMode = BlendMode.Multiply;
          }

          if (rot === 0) {
            Object.assign(drawOpts, { x: crop.x, y: crop.y, width: crop.width, height: crop.height });
          } else if (rot === 90) {
            Object.assign(drawOpts, { x: crop.x + crop.width, y: crop.y, width: crop.height, height: crop.width, rotate: degrees(90) });
          } else if (rot === 180) {
            Object.assign(drawOpts, { x: crop.x + crop.width, y: crop.y + crop.height, width: crop.width, height: crop.height, rotate: degrees(180) });
          } else if (rot === 270) {
            Object.assign(drawOpts, { x: crop.x, y: crop.y + crop.height, width: crop.height, height: crop.width, rotate: degrees(-90) });
          }

          pdfPage.drawImage(pngImg, drawOpts);
        }

        finalBytes = await pdfDoc.save();
        await dbPut('strokes', score.id, {
          scoreId: score.id,
          updatedAt: Date.now(),
          pages: cloneStrokesMap(state.reader.strokesByPage)
        });
        state.appData.annotatedIds[score.id] = Date.now();
      }

      if (!finalBytes || finalBytes.byteLength < 60) {
        throw new Error('Flux de fichier invalide — original préservé');
      }

      const liveHandle = (state.dirMode === 'fsa' || state.dirMode === 'cached_fsa')
        ? await ensureLiveFileWriteHandle(score)
        : null;

      if (liveHandle) {
        const writable = await liveHandle.createWritable();
        await writable.write(finalBytes);
        await writable.close();

        const updatedFile = await liveHandle.getFile();
        score.lastModified = updatedFile.lastModified;
        score.size = updatedFile.size;
        if (finalBytes.byteLength <= MAX_CACHED_FILE_BYTES) {
          await dbPut('pdfCache', score.id, {
            lastModified: score.lastModified,
            bytes: new Uint8Array(finalBytes.slice(0))
          });
        }
        await saveCatalogCache();
        showToast('Enregistré ✓');
      } else if (state.dirMode === 'demo') {
        score.memoryBytes = new Uint8Array(finalBytes.slice(0));
        score.lastModified = Date.now();
        score.size = finalBytes.byteLength;
        showToast('Partition de démo enregistrée ✓');
      } else {
        score.memoryBytes = new Uint8Array(finalBytes.slice(0));
        score.lastModified = Date.now();
        if (finalBytes.byteLength <= MAX_CACHED_FILE_BYTES) {
          await dbPut('pdfCache', score.id, {
            lastModified: score.lastModified,
            bytes: new Uint8Array(finalBytes.slice(0))
          });
        }
        const blob = new Blob([finalBytes], { type: score.mimeType || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = score.fileName;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
        showToast('Fichier annoté téléchargé ✓');
      }

      state.previewCache.delete(score.id);
      state.reader.dirty = false;
      updateDirtyUI();
      await saveAppState(true);
      return true;
    } catch (err) {
      console.error('Erreur enregistrement:', err);
      showToast(`Erreur d'enregistrement : ${err.message || 'accès refusé'}`);
      return false;
    } finally {
      if (saveBtn) saveBtn.disabled = false;
      if (saveLabel) saveLabel.textContent = '💾 Enregistrer';
      updateDirtyUI();
    }
  }

  /* -------------------- PALETTE 20 COULEURS & CURSEURS CONTINUS -------------------- */
  function build20ColorsGrid() {
    const grid = $('palette-swatches-grid');
    if (!grid) return;
    grid.innerHTML = '';
    for (const c of ANNOTATION_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch-20';
      btn.dataset.color = c.hex;
      btn.style.background = c.hex;
      btn.title = c.name;
      btn.addEventListener('click', () => applyPickedColor(c.hex));
      grid.appendChild(btn);
    }
  }

  function getActiveToolColor() {
    const s = getProfSettings();
    if (state.reader.tool === 'highlighter') return s.hlColor;
    if (state.reader.tool === 'text') return s.textColor;
    return s.penColor;
  }

  function applyPickedColor(hex) {
    const s = getProfSettings();
    if (state.reader.tool === 'highlighter') {
      s.hlColor = hex;
    } else if (state.reader.tool === 'text') {
      s.textColor = hex;
      if (state.reader.textEditor.active) refreshTextEditorPositionAndStyle();
    } else {
      if (state.reader.tool === 'eraser' || state.reader.tool === 'nav') {
        state.reader.tool = 'pen';
      }
      s.penColor = hex;
    }
    saveAppState(false);
    updateReaderToolUI();
  }

  function updateReaderToolUI() {
    const s = getProfSettings();

    toggleClass('btn-spen-only', 'active', !!s.sPenOnly);
    setHidden('tool-nav', !!s.sPenOnly);

    if (s.sPenOnly && state.reader.tool === 'nav') {
      state.reader.tool = 'pen';
    }

    document.querySelectorAll('.tool-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === state.reader.tool);
    });

    const tool = state.reader.tool;
    const activeColor = getActiveToolColor();

    const swatchDot = $('current-color-swatch');
    if (swatchDot) swatchDot.style.background = activeColor;
    const customInput = $('custom-color-input');
    if (customInput) customInput.value = activeColor;

    document.querySelectorAll('.swatch-20').forEach((sw) => {
      sw.classList.toggle('active', sw.dataset.color.toLowerCase() === activeColor.toLowerCase());
    });

    setHidden('palette-colors-block', tool === 'eraser');
    setHidden('pen-slider-section', tool !== 'pen' && tool !== 'nav');
    setHidden('highlighter-slider-section', tool !== 'highlighter');
    setHidden('text-slider-section', tool !== 'text');
    setHidden('eraser-slider-section', tool !== 'eraser');

    const penVal = Math.round((s.penWidth || 0.0028) * 10000);
    if ($('slider-pen-width')) $('slider-pen-width').value = penVal;
    if ($('pen-width-val')) $('pen-width-val').textContent = (penVal / 10).toFixed(1);
    const penPrev = $('pen-live-preview');
    if (penPrev) {
      penPrev.style.background = s.penColor;
      penPrev.style.height = `${Math.max(2, Math.round(penVal / 5))}px`;
      penPrev.style.opacity = '1';
    }

    const hlVal = Math.round((s.hlWidth || 0.020) * 1000);
    const hlOp = Math.round((s.hlOpacity || 0.35) * 100);
    if ($('slider-hl-width')) $('slider-hl-width').value = hlVal;
    if ($('hl-width-val')) $('hl-width-val').textContent = String(hlVal);
    if ($('slider-hl-opacity')) $('slider-hl-opacity').value = hlOp;
    if ($('hl-opacity-val')) $('hl-opacity-val').textContent = `${hlOp}%`;
    const hlPrev = $('hl-live-preview');
    if (hlPrev) {
      hlPrev.style.background = s.hlColor;
      hlPrev.style.height = `${Math.max(4, Math.round(hlVal * 0.52))}px`;
      hlPrev.style.opacity = String(hlOp / 100);
    }

    const txtVal = Math.round((s.textSize || 0.022) * 1000);
    if ($('slider-text-size')) $('slider-text-size').value = txtVal;
    if ($('text-size-val')) $('text-size-val').textContent = String(txtVal);
    toggleClass('btn-text-bold', 'active', !!s.textBold);
    toggleClass('btn-text-italic', 'active', !!s.textItalic);

    const erVal = Math.round((s.eraserRadius || 0.016) * 1000);
    if ($('slider-eraser-width')) $('slider-eraser-width').value = erVal;
    if ($('eraser-width-val')) $('eraser-width-val').textContent = String(erVal);

    const fitBtn = $('btn-fit-mode');
    if (fitBtn) fitBtn.textContent = s.fitMode === 'height' ? '↕ Page' : '↔ Largeur';
  }

  /* -------------------- PROFILS (DONNA / GAËTAN) & PARAMÈTRES LIÉS AU PROFIL -------------------- */
  function applyActiveProfileSettingsToUI() {
    const prof = getActiveProfile();
    const s = prof.settings;

    document.body.classList.toggle('hide-tutorials', !!s.hideTutorials);

    state.sortBy = s.defaultSort || 'az';
    syncSortButtonsUI();
    setHidden('filters-collapsible', !!s.filtersCollapsed);
    const colBtn = $('btn-toggle-filters');
    if (colBtn) colBtn.textContent = s.filtersCollapsed ? '▾' : '▴';

    renderQuickProfilesTopbar();
    syncProfileSettingsControls();

    applyFiltersAndRenderList(false);
    if (state.selectedScoreId) {
      const sc = state.scores.find((x) => x.id === state.selectedScoreId);
      if (sc) updatePreviewMetadataUI(sc);
    }
    if (state.reader.isOpen) {
      updateReaderFavUI();
      updateReaderToolUI();
    }
  }

  function renderQuickProfilesTopbar() {
    const bar = $('quick-profiles-bar');
    if (!bar) return;
    bar.innerHTML = '';

    for (const p of state.appData.profiles) {
      const isAct = p.id === state.appData.activeProfileId;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quick-prof-pill' + (isAct ? ' active' : '');
      btn.style.setProperty('--prof-color', p.color || '#ec4899');
      const initial = (p.name || 'P').trim().charAt(0).toUpperCase();
      btn.innerHTML = `
        <span class="prof-dot" style="background:${escapeHtml(p.color)}">${escapeHtml(initial)}</span>
        <span>${escapeHtml(p.name)}</span>
      `;
      btn.addEventListener('click', () => {
        if (state.appData.activeProfileId === p.id) return;
        state.appData.activeProfileId = p.id;
        saveAppState(true);
        applyActiveProfileSettingsToUI();
      });
      bar.appendChild(btn);
    }
  }

  function syncProfileSettingsControls() {
    const prof = getActiveProfile();
    const s = prof.settings;

    const badge = $('settings-active-profile-badge');
    if (badge) {
      badge.textContent = prof.name;
      badge.style.background = prof.color || '#ec4899';
    }

    if ($('chk-hide-tutorials')) $('chk-hide-tutorials').checked = !!s.hideTutorials;
    if ($('sel-default-sort')) $('sel-default-sort').value = s.defaultSort || 'az';
    if ($('chk-show-memo')) $('chk-show-memo').checked = !!s.showMemoBar;
    if ($('chk-resume-page')) $('chk-resume-page').checked = !!s.resumeLastPage;
    if ($('sel-default-fit')) $('sel-default-fit').value = s.fitMode || 'height';
    if ($('chk-auto-collapse')) $('chk-auto-collapse').checked = !!s.autoCollapseToolbar;
    if ($('chk-wake-lock')) $('chk-wake-lock').checked = !!s.keepScreenAwake;
    if ($('chk-spen-only')) $('chk-spen-only').checked = !!s.sPenOnly;
    if ($('chk-tap-margins')) $('chk-tap-margins').checked = !!s.tapMargins;
    if ($('chk-swipe-turn')) $('chk-swipe-turn').checked = !!s.swipeTurn;
    if ($('chk-autosave-exit')) $('chk-autosave-exit').checked = !!s.autoSaveOnExit;
  }

  function renderProfilesListInSettings() {
    const listEl = $('profiles-list');
    if (!listEl) return;
    listEl.innerHTML = '';

    for (const p of state.appData.profiles) {
      const isActive = p.id === state.appData.activeProfileId;
      const favCount = Object.keys(p.favorites || {}).length;
      const recCount = Object.keys(p.recentOpened || {}).length;

      const row = document.createElement('div');
      row.className = 'profile-row' + (isActive ? ' active' : '');
      row.innerHTML = `
        <div class="profile-row-info">
          <span class="profile-avatar" style="background:${escapeHtml(p.color)}">${escapeHtml(p.name.charAt(0).toUpperCase())}</span>
          <div>
            <div style="font-weight:700;font-size:0.92rem">
              ${escapeHtml(p.name)}
              ${isActive ? '<span style="color:var(--gold);font-size:0.75rem;margin-left:4px">(Profil actif)</span>' : ''}
            </div>
            <div class="profile-row-meta">★ ${favCount} favori${favCount > 1 ? 's' : ''} · 🕒 ${recCount} consulté${recCount > 1 ? 's' : ''}</div>
          </div>
        </div>
        <div class="profile-row-actions">
          <button type="button" class="btn btn-ghost btn-sm btn-rename-prof">Renommer</button>
          ${state.appData.profiles.length > 1 ? '<button type="button" class="btn btn-danger-ghost btn-sm btn-del-prof">✕</button>' : ''}
        </div>
      `;

      row.querySelector('.profile-row-info').addEventListener('click', () => {
        state.appData.activeProfileId = p.id;
        saveAppState(true);
        renderProfilesListInSettings();
        applyActiveProfileSettingsToUI();
      });

      row.querySelector('.btn-rename-prof').addEventListener('click', () => {
        const nextName = prompt('Nom du profil :', p.name);
        if (nextName && nextName.trim()) {
          p.name = nextName.trim().slice(0, 28);
          saveAppState(true);
          renderProfilesListInSettings();
          applyActiveProfileSettingsToUI();
        }
      });

      const delBtn = row.querySelector('.btn-del-prof');
      if (delBtn) {
        delBtn.addEventListener('click', () => {
          if (!confirm(`Supprimer le profil "${p.name}" ?`)) return;
          state.appData.profiles = state.appData.profiles.filter((x) => x.id !== p.id);
          if (state.appData.activeProfileId === p.id) {
            state.appData.activeProfileId = state.appData.profiles[0].id;
          }
          saveAppState(true);
          renderProfilesListInSettings();
          applyActiveProfileSettingsToUI();
        });
      }

      listEl.appendChild(row);
    }
  }

  /* -------------------- PÉDALE BLUETOOTH -------------------- */
  function renderPedalSettingsUI() {
    const renderChips = (containerId, keys) => {
      const box = $(containerId);
      if (!box) return;
      box.innerHTML = '';
      for (const k of keys) {
        const span = document.createElement('span');
        span.className = 'key-chip';
        span.textContent = k === ' ' ? 'Space' : k;
        box.appendChild(span);
      }
    };
    renderChips('pedal-prev-keys', state.appData.pedal.prevKeys);
    renderChips('pedal-next-keys', state.appData.pedal.nextKeys);
  }

  function handleGlobalKeyDown(e) {
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
      if (e.key === 'Escape' && state.reader.textEditor.active) {
        e.preventDefault();
        commitActiveTextEditor();
      }
      return;
    }

    const keyName = e.key === ' ' ? 'Space' : e.key;
    const codeName = e.code;

    const settingsOpen = !$('modal-settings')?.classList.contains('hidden');
    const pedalPaneOpen = settingsOpen && !$('tab-pedal')?.classList.contains('hidden');

    if (pedalPaneOpen) {
      e.preventDefault();
      const testZone = $('pedal-test-zone');
      if (state.learningPedalSide === 'prev') {
        if (!state.appData.pedal.prevKeys.includes(keyName)) {
          state.appData.pedal.prevKeys.push(keyName);
        }
        state.learningPedalSide = null;
        if ($('btn-learn-prev')) $('btn-learn-prev').textContent = '🎯 Apprendre une touche';
        renderPedalSettingsUI();
        saveAppState(true);
        if (testZone) testZone.textContent = `✓ Touche "${keyName}" associée à Page précédente`;
        return;
      }
      if (state.learningPedalSide === 'next') {
        if (!state.appData.pedal.nextKeys.includes(keyName)) {
          state.appData.pedal.nextKeys.push(keyName);
        }
        state.learningPedalSide = null;
        if ($('btn-learn-next')) $('btn-learn-next').textContent = '🎯 Apprendre une touche';
        renderPedalSettingsUI();
        saveAppState(true);
        if (testZone) testZone.textContent = `✓ Touche "${keyName}" associée à Page suivante`;
        return;
      }

      const isPrev = state.appData.pedal.prevKeys.includes(e.key) || state.appData.pedal.prevKeys.includes(keyName) || state.appData.pedal.prevKeys.includes(codeName);
      const isNext = state.appData.pedal.nextKeys.includes(e.key) || state.appData.pedal.nextKeys.includes(keyName) || state.appData.pedal.nextKeys.includes(codeName);
      if (testZone) {
        if (isPrev) testZone.textContent = `◀ Signal reçu (${keyName}) → Page précédente`;
        else if (isNext) testZone.textContent = `Page suivante ← Signal reçu (${keyName}) ▶`;
        else testZone.textContent = `Touche reçue : "${keyName}"`;
      }
      return;
    }

    if (state.reader.isOpen) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undoStroke();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveAnnotationsOverwrite();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        requestCloseReader();
        return;
      }

      const isPrev =
        state.appData.pedal.prevKeys.includes(e.key) ||
        state.appData.pedal.prevKeys.includes(keyName) ||
        state.appData.pedal.prevKeys.includes(codeName);
      const isNext =
        state.appData.pedal.nextKeys.includes(e.key) ||
        state.appData.pedal.nextKeys.includes(keyName) ||
        state.appData.pedal.nextKeys.includes(codeName);

      if (isNext) {
        e.preventDefault();
        goToPage(state.reader.pageNum + 1, 'right');
      } else if (isPrev) {
        e.preventDefault();
        goToPage(state.reader.pageNum - 1, 'left');
      }
    }
  }

  /* -------------------- LIAISON DES ÉVÉNEMENTS UI -------------------- */
  function bindUIEvents() {
    build20ColorsGrid();

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      setHidden('btn-install-pwa', false);
    });
    $('btn-install-pwa')?.addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      setHidden('btn-install-pwa', true);
    });

    $('btn-open-settings')?.addEventListener('click', () => {
      renderProfilesListInSettings();
      syncProfileSettingsControls();
      renderPedalSettingsUI();
      updateFolderStatusUI();
      if (!state.reader.isOpen) {
        pushHistoryView('settings', '#parametres');
      }
      setHidden('modal-settings', false);
    });

    $('btn-upgrade-scan-images')?.addEventListener('click', rescanCurrentFolder);

    document.querySelectorAll('.settings-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        state.learningPedalSide = null;
        document.querySelectorAll('.settings-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        const target = tab.dataset.stab;
        ['tab-profiles', 'tab-pedal', 'tab-folder'].forEach((pid) => {
          setHidden(pid, pid !== target);
        });
      });
    });

    const bindSetting = (id, handler) => {
      const el = $(id);
      if (el) el.addEventListener('change', () => { handler(el); saveAppState(true); });
    };

    bindSetting('chk-hide-tutorials', (el) => {
      getProfSettings().hideTutorials = el.checked;
      document.body.classList.toggle('hide-tutorials', el.checked);
    });
    bindSetting('sel-default-sort', (el) => {
      getProfSettings().defaultSort = el.value;
      state.sortBy = el.value;
      syncSortButtonsUI();
      applyFiltersAndRenderList(false);
    });
    bindSetting('chk-show-memo', (el) => {
      getProfSettings().showMemoBar = el.checked;
      setHidden('preview-memo-wrap', !el.checked);
    });
    bindSetting('chk-resume-page', (el) => {
      getProfSettings().resumeLastPage = el.checked;
    });
    bindSetting('sel-default-fit', (el) => {
      getProfSettings().fitMode = el.value;
      if (state.reader.isOpen) {
        updateReaderToolUI();
        renderCurrentReaderPage();
      }
    });
    bindSetting('chk-auto-collapse', (el) => {
      getProfSettings().autoCollapseToolbar = el.checked;
    });
    bindSetting('chk-wake-lock', (el) => {
      getProfSettings().keepScreenAwake = el.checked;
      if (state.reader.isOpen) acquireWakeLock();
    });
    bindSetting('chk-spen-only', (el) => {
      getProfSettings().sPenOnly = el.checked;
      updateReaderToolUI();
    });
    bindSetting('chk-tap-margins', (el) => {
      getProfSettings().tapMargins = el.checked;
    });
    bindSetting('chk-swipe-turn', (el) => {
      getProfSettings().swipeTurn = el.checked;
    });
    bindSetting('chk-autosave-exit', (el) => {
      getProfSettings().autoSaveOnExit = el.checked;
    });

    $('btn-rescan-folder')?.addEventListener('click', rescanCurrentFolder);
    $('btn-change-folder')?.addEventListener('click', openDirectoryPicker);
    $('fallback-dir-input')?.addEventListener('change', (e) => handleFallbackDirectoryFiles(e.target.files));
    $('btn-load-demo-settings')?.addEventListener('click', loadDemoScores);
    $('btn-update-app')?.addEventListener('click', manualAppUpdate);

    const searchInput = $('search-input');
    searchInput?.addEventListener('input', () => {
      state.searchQuery = searchInput.value;
      setHidden('btn-clear-search', !state.searchQuery);
      applyFiltersAndRenderList(false);
    });
    $('btn-clear-search')?.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      state.searchQuery = '';
      setHidden('btn-clear-search', true);
      applyFiltersAndRenderList(false);
    });

    $('btn-toggle-filters')?.addEventListener('click', () => {
      const s = getProfSettings();
      s.filtersCollapsed = !s.filtersCollapsed;
      setHidden('filters-collapsible', s.filtersCollapsed);
      $('btn-toggle-filters').textContent = s.filtersCollapsed ? '▾' : '▴';
      saveAppState(false);
    });

    $('btn-reset-filters')?.addEventListener('click', () => {
      state.activeTab = 'all';
      state.activeStatus = 'all';
      state.activeSubfolder = 'ALL';
      state.searchQuery = '';
      if (searchInput) searchInput.value = '';
      setHidden('btn-clear-search', true);
      if ($('subfolder-select')) $('subfolder-select').value = 'ALL';
      document.querySelectorAll('.filter-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === 'all'));
      document.querySelectorAll('.status-pill').forEach((p) => p.classList.toggle('active', p.dataset.status === 'all'));
      applyFiltersAndRenderList(false);
    });

    document.querySelectorAll('.filter-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.filter-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        state.activeTab = tab.dataset.tab;
        applyFiltersAndRenderList(false);
      });
    });

    document.querySelectorAll('.status-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('.status-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        state.activeStatus = pill.dataset.status;
        applyFiltersAndRenderList(false);
      });
    });

    document.querySelectorAll('.sort-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.sortBy = btn.dataset.sort;
        syncSortButtonsUI();
        if ((state.activeTab === 'recent' || state.activeTab === 'modified') && (state.sortBy === 'az' || state.sortBy === 'za')) {
          state.activeTab = 'all';
          document.querySelectorAll('.filter-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === 'all'));
        }
        applyFiltersAndRenderList(false);
      });
    });

    $('subfolder-select')?.addEventListener('change', (e) => {
      state.activeSubfolder = e.target.value;
      applyFiltersAndRenderList(false);
    });

    $('score-list')?.addEventListener('scroll', (e) => {
      const el = e.target;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 180) {
        renderNextScoreChunk();
      }
    });

    $('btn-preview-fav')?.addEventListener('click', () => {
      if (state.selectedScoreId) toggleFavorite(state.selectedScoreId);
    });
    $('btn-open-reader')?.addEventListener('click', () => {
      if (state.selectedScoreId) openReaderById(state.selectedScoreId);
    });
    $('preview-stage')?.addEventListener('click', () => {
      if (state.selectedScoreId) openReaderById(state.selectedScoreId);
    });
    $('preview-status-select')?.addEventListener('change', (e) => {
      if (!state.selectedScoreId) return;
      const prof = getActiveProfile();
      if (e.target.value === 'none') delete prof.status[state.selectedScoreId];
      else prof.status[state.selectedScoreId] = e.target.value;
      saveAppState(true);
      applyFiltersAndRenderList(false);
    });
    $('preview-memo-input')?.addEventListener('input', (e) => {
      if (!state.selectedScoreId) return;
      const prof = getActiveProfile();
      const val = e.target.value.trim();
      if (!val) delete prof.memos[state.selectedScoreId];
      else prof.memos[state.selectedScoreId] = e.target.value;
      saveAppState(true);
    });

    $('btn-reader-back')?.addEventListener('click', requestCloseReader);
    $('btn-pill-back')?.addEventListener('click', requestCloseReader);
    $('btn-reader-fav')?.addEventListener('click', () => {
      if (state.reader.score) toggleFavorite(state.reader.score.id);
    });
    $('btn-prev-page')?.addEventListener('click', () => goToPage(state.reader.pageNum - 1, 'left'));
    $('btn-next-page')?.addEventListener('click', () => goToPage(state.reader.pageNum + 1, 'right'));
    $('btn-pill-prev')?.addEventListener('click', () => goToPage(state.reader.pageNum - 1, 'left'));
    $('btn-pill-next')?.addEventListener('click', () => goToPage(state.reader.pageNum + 1, 'right'));

    $('btn-page-indicator')?.addEventListener('click', () => {
      if (state.reader.pageCount <= 1) return;
      setHidden('ink-palette-popover', true);
      toggleClass('page-jump-popover', 'hidden');
    });
    $('page-slider')?.addEventListener('input', (e) => {
      if ($('page-slider-val')) $('page-slider-val').textContent = e.target.value;
    });
    $('page-slider')?.addEventListener('change', (e) => {
      goToPage(parseInt(e.target.value, 10));
    });

    $('btn-fit-mode')?.addEventListener('click', () => {
      const s = getProfSettings();
      s.fitMode = s.fitMode === 'height' ? 'width' : 'height';
      state.reader.zoomFactor = 1.0;
      saveAppState(false);
      updateReaderToolUI();
      renderCurrentReaderPage();
    });
    $('btn-zoom-in')?.addEventListener('click', () => {
      state.reader.zoomFactor = Math.min(2.5, Number((state.reader.zoomFactor + 0.15).toFixed(2)));
      renderCurrentReaderPage();
    });
    $('btn-zoom-out')?.addEventListener('click', () => {
      state.reader.zoomFactor = Math.max(0.6, Number((state.reader.zoomFactor - 0.15).toFixed(2)));
      renderCurrentReaderPage();
    });

    $('btn-spen-only')?.addEventListener('click', () => {
      const s = getProfSettings();
      s.sPenOnly = !s.sPenOnly;
      saveAppState(false);
      updateReaderToolUI();
      showToast(s.sPenOnly ? 'S Pen seul activé' : 'Dessin au doigt activé');
    });

    document.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = btn.dataset.tool;
        if (state.reader.tool !== chosen) {
          commitActiveTextEditor();
          state.reader.tool = chosen;
          updateReaderToolUI();
        } else {
          toggleClass('ink-palette-popover', 'hidden');
        }
      });
    });

    $('btn-palette-toggle')?.addEventListener('click', () => {
      setHidden('page-jump-popover', true);
      toggleClass('ink-palette-popover', 'hidden');
    });

    $('custom-color-input')?.addEventListener('input', (e) => {
      applyPickedColor(e.target.value);
    });

    $('slider-pen-width')?.addEventListener('input', (e) => {
      const s = getProfSettings();
      s.penWidth = parseFloat(e.target.value) / 10000;
      updateReaderToolUI();
      saveAppState(false);
    });

    $('slider-hl-width')?.addEventListener('input', (e) => {
      const s = getProfSettings();
      s.hlWidth = parseFloat(e.target.value) / 1000;
      updateReaderToolUI();
      saveAppState(false);
    });

    $('slider-hl-opacity')?.addEventListener('input', (e) => {
      const s = getProfSettings();
      s.hlOpacity = parseFloat(e.target.value) / 100;
      updateReaderToolUI();
      saveAppState(false);
    });

    $('slider-text-size')?.addEventListener('input', (e) => {
      const s = getProfSettings();
      s.textSize = parseFloat(e.target.value) / 1000;
      updateReaderToolUI();
      if (state.reader.textEditor.active) refreshTextEditorPositionAndStyle();
      saveAppState(false);
    });

    $('btn-text-bold')?.addEventListener('click', () => {
      const s = getProfSettings();
      s.textBold = !s.textBold;
      updateReaderToolUI();
      if (state.reader.textEditor.active) refreshTextEditorPositionAndStyle();
      saveAppState(false);
    });

    $('btn-text-italic')?.addEventListener('click', () => {
      const s = getProfSettings();
      s.textItalic = !s.textItalic;
      updateReaderToolUI();
      if (state.reader.textEditor.active) refreshTextEditorPositionAndStyle();
      saveAppState(false);
    });

    $('slider-eraser-width')?.addEventListener('input', (e) => {
      const s = getProfSettings();
      s.eraserRadius = parseFloat(e.target.value) / 1000;
      updateReaderToolUI();
      saveAppState(false);
    });

    $('sheet-text-input')?.addEventListener('input', autoResizeTextInput);
    $('btn-text-commit')?.addEventListener('click', (e) => {
      e.stopPropagation();
      commitActiveTextEditor();
    });
    $('btn-text-delete')?.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteActiveTextEditorItem();
    });
    $('btn-text-smaller')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const s = getProfSettings();
      s.textSize = Math.max(0.010, Number((s.textSize - 0.003).toFixed(4)));
      updateReaderToolUI();
      refreshTextEditorPositionAndStyle();
      saveAppState(false);
      $('sheet-text-input')?.focus();
    });
    $('btn-text-bigger')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const s = getProfSettings();
      s.textSize = Math.min(0.058, Number((s.textSize + 0.003).toFixed(4)));
      updateReaderToolUI();
      refreshTextEditorPositionAndStyle();
      saveAppState(false);
      $('sheet-text-input')?.focus();
    });
    document.querySelectorAll('.music-symbols-bar .sym-btn').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const input = $('sheet-text-input');
        if (!input) return;
        const sym = b.dataset.sym || '';
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? input.value.length;
        input.value = input.value.slice(0, start) + sym + input.value.slice(end);
        input.focus();
        input.setSelectionRange(start + sym.length, start + sym.length);
        autoResizeTextInput();
      });
    });

    $('btn-clear-page-ink')?.addEventListener('click', clearCurrentPageAnnotations);
    $('btn-undo')?.addEventListener('click', undoStroke);
    $('btn-redo')?.addEventListener('click', redoStroke);
    $('btn-save-pdf')?.addEventListener('click', saveAnnotationsOverwrite);

    $('btn-collapse-toolbar')?.addEventListener('click', () => setToolbarCollapsed(true));
    $('btn-expand-toolbar')?.addEventListener('click', () => setToolbarCollapsed(false));

    $('btn-unsaved-cancel')?.addEventListener('click', () => {
      setHidden('modal-unsaved', true);
      pushHistoryView('reader', '#partition');
    });
    $('btn-unsaved-discard')?.addEventListener('click', () => finalizeCloseReader());
    $('btn-unsaved-save')?.addEventListener('click', async () => {
      const ok = await saveAnnotationsOverwrite();
      if (ok) finalizeCloseReader();
    });

    let pickedAvatarColor = '#ec4899';
    $('new-profile-colors')?.querySelectorAll('.color-pick').forEach((cp) => {
      cp.addEventListener('click', () => {
        $('new-profile-colors').querySelectorAll('.color-pick').forEach((x) => x.classList.remove('active'));
        cp.classList.add('active');
        pickedAvatarColor = cp.dataset.color;
      });
    });

    $('form-new-profile')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('new-profile-name');
      const name = input ? input.value.trim() : '';
      if (!name) return;
      const newProf = {
        id: 'p_' + Date.now(),
        name,
        color: pickedAvatarColor,
        favorites: {},
        recentOpened: {},
        status: {},
        memos: {},
        settings: createDefaultProfileSettings()
      };
      state.appData.profiles.push(newProf);
      state.appData.activeProfileId = newProf.id;
      if (input) input.value = '';
      saveAppState(true);
      renderProfilesListInSettings();
      applyActiveProfileSettingsToUI();
      showToast(`Profil "${name}" créé`);
    });

    $('btn-export-backup')?.addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({ version: 3, exportedAt: Date.now(), appData: state.appData }, null, 2)], {
        type: 'application/json'
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sauvegarde_pupitre_piano.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2500);
    });
    $('btn-import-backup')?.addEventListener('click', () => $('input-import-backup')?.click());
    $('input-import-backup')?.addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (parsed && parsed.appData && Array.isArray(parsed.appData.profiles)) {
          state.appData = migrateAndNormalizeAppData(parsed.appData);
          await saveAppState(true);
          renderProfilesListInSettings();
          applyActiveProfileSettingsToUI();
          showToast('Profils et réglages importés ✓');
        }
      } catch (_) {
        showToast('Fichier JSON invalide');
      }
    });

    $('btn-learn-prev')?.addEventListener('click', () => {
      state.learningPedalSide = 'prev';
      $('btn-learn-prev').textContent = '⏳ Appuyez sur la pédale…';
      if ($('pedal-test-zone')) $('pedal-test-zone').textContent = 'Appuyez sur la pédale GAUCHE…';
    });
    $('btn-learn-next')?.addEventListener('click', () => {
      state.learningPedalSide = 'next';
      $('btn-learn-next').textContent = '⏳ Appuyez sur la pédale…';
      if ($('pedal-test-zone')) $('pedal-test-zone').textContent = 'Appuyez sur la pédale DROITE…';
    });
    $('btn-reset-pedal')?.addEventListener('click', () => {
      state.appData.pedal.prevKeys = [...DEFAULT_PEDAL_PREV];
      state.appData.pedal.nextKeys = [...DEFAULT_PEDAL_NEXT];
      saveAppState(true);
      renderPedalSettingsUI();
      showToast('Touches de pédale réinitialisées');
    });

    document.querySelectorAll('.btn-close-modal').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.close === 'modal-settings') {
          closeSettingsModal();
        } else {
          state.learningPedalSide = null;
          setHidden(btn.dataset.close, true);
        }
      });
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd && bd.id !== 'modal-unsaved') {
          if (bd.id === 'modal-settings') {
            closeSettingsModal();
          } else {
            state.learningPedalSide = null;
            setHidden(bd, true);
          }
        }
      });
    });

    window.addEventListener('keydown', handleGlobalKeyDown);
    window.addEventListener('popstate', handleAndroidBackPopState);

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (!state.reader.isOpen) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => renderCurrentReaderPage(), 140);
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.reader.isOpen) {
        acquireWakeLock();
      }
    });

    setupInkCanvasEvents();
  }

  /* -------------------- DÉMARRAGE INSTANTANÉ (PDF + IMAGES) -------------------- */
  async function boot() {
    try {
      if (window.location.hash === '#partition' || window.location.hash === '#parametres') {
        history.replaceState({ pupitreView: 'library' }, '', window.location.pathname + window.location.search);
      } else {
        history.replaceState({ pupitreView: 'library' }, '', window.location.href);
      }
    } catch (_) {}

    bindUIEvents();
    await initOfflineCapabilities();

    try {
      state.db = await openDatabase();

      const storedState = await dbGet('kv', 'appState');
      if (storedState) {
        state.appData = migrateAndNormalizeAppData(storedState);
        await dbPut('kv', 'appState', state.appData);
      }

      const cachedCatalog = await dbGet('kv', 'cachedCatalog');
      let loadedCatalogVersion = 0;
      if (cachedCatalog && Array.isArray(cachedCatalog.scores) && cachedCatalog.scores.length > 0) {
        loadedCatalogVersion = cachedCatalog.catalogVersion || 2;
        state.folderName = cachedCatalog.folderName || 'Partitions';
        state.dirMode = 'cached_fsa';
        state.scores = cachedCatalog.scores.map((s) => {
          const inferred = getMediaInfoFromFileName(s.fileName || s.id) || {
            mediaType: 'pdf',
            mimeType: 'application/pdf',
            formatBadge: 'PDF'
          };
          return {
            id: s.id,
            name: s.name,
            fileName: s.fileName,
            folder: s.folder || 'Racine',
            mediaType: s.mediaType || inferred.mediaType,
            mimeType: s.mimeType || inferred.mimeType,
            formatBadge: s.formatBadge || inferred.formatBadge,
            handle: null,
            fileObj: null,
            memoryBytes: null,
            lastModified: s.lastModified || 0,
            size: s.size || 0,
            pageCount: s.pageCount || (inferred.mediaType === 'image' ? 1 : null)
          };
        });
      }

      applyActiveProfileSettingsToUI();
      populateSubfolderSelect();
      updateFolderStatusUI();
      applyFiltersAndRenderList(state.scores.length > 0);

      const savedDir = await dbGet('kv', 'dirHandle');
      if (savedDir) {
        state.savedDirHandle = savedDir;
        if (!state.folderName) state.folderName = savedDir.name || 'Partitions';
        updateFolderStatusUI();

        try {
          const perm = await savedDir.queryPermission({ mode: 'readwrite' });
          if (perm === 'granted') {
            state.dirHandle = savedDir;
            state.dirMode = 'fsa';
            updateFolderStatusUI();
            scanFsaDirectory(savedDir, { silent: state.scores.length > 0 }).catch(() => {});
          } else {
            const readPerm = await savedDir.queryPermission({ mode: 'read' });
            if (readPerm === 'granted') {
              scanFsaDirectory(savedDir, { silent: state.scores.length > 0 }).catch(() => {});
            } else if (loadedCatalogVersion > 0 && loadedCatalogVersion < CATALOG_VERSION) {
              setHidden('btn-upgrade-scan-images', false);
            } else if (state.scores.length === 0) {
              applyFiltersAndRenderList(false);
            }
          }
        } catch (_) {}
      }
    } catch (err) {
      console.warn('Initialisation IndexedDB:', err);
      applyActiveProfileSettingsToUI();
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
