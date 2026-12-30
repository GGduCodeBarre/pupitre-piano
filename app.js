/* ============================================================================
   PUPITRE PIANO — Application PWA Hors-Ligne (Samsung Galaxy Tab S7 FE & S Pen)
   ============================================================================ */
(() => {
  'use strict';

  const BACKUP_FILENAME = '_bibliotheque_piano.json';
  const PDF_WORKER_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const DB_NAME = 'PupitrePianoDB';
  const DB_VERSION = 1;
  const LIST_CHUNK_SIZE = 120;

  const DEFAULT_PEDAL_PREV = ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'];
  const DEFAULT_PEDAL_NEXT = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Space', 'Enter'];

  /* -------------------- ÉTAT GLOBAL -------------------- */
  const state = {
    db: null,
    dirHandle: null,
    savedDirHandle: null,
    dirMode: 'none', // 'fsa' | 'fallback' | 'demo'
    folderName: '',

    scores: [],         // [{ id, name, fileName, folder, handle, fileObj, memoryBytes, lastModified, size, pageCount }]
    filteredScores: [],
    renderedCount: 0,
    selectedScoreId: null,

    // Filtres bibliothèque
    activeTab: 'all',     // 'all' | 'favorites' | 'recent' | 'modified'
    activeStatus: 'all',  // 'all' | 'todo' | 'learning' | 'mastered'
    activeSubfolder: 'ALL',
    sortBy: 'az',         // 'az' | 'za' | 'modified' | 'recent'
    searchQuery: '',

    // Données persistantes multi-profils
    appData: {
      activeProfileId: 'p_default',
      profiles: [
        {
          id: 'p_default',
          name: 'Pianiste 1',
          color: '#d97706',
          favorites: {},     // { [scoreId]: true }
          recentOpened: {},  // { [scoreId]: { ts, lastPage } }
          status: {},        // { [scoreId]: 'todo' | 'learning' | 'mastered' }
          memos: {}          // { [scoreId]: string }
        }
      ],
      pedal: {
        prevKeys: [...DEFAULT_PEDAL_PREV],
        nextKeys: [...DEFAULT_PEDAL_NEXT],
        tapMargins: true
      },
      prefs: {
        sPenOnly: true,
        fitMode: 'height',   // 'height' | 'width'
        autoSaveOnExit: false,
        penColor: '#111827',
        penWidth: 0.0030,
        hlColor: '#facc15',
        hlWidth: 0.018
      },
      annotatedIds: {}       // { [scoreId]: timestamp }
    },

    // Cache d'aperçus Page 1 (LRU max 45)
    previewCache: new Map(),
    previewTaskToken: 0,

    // État du Lecteur Plein Écran & S Pen
    reader: {
      isOpen: false,
      score: null,
      pdfDoc: null,
      baseBytes: null,       // Uint8Array propre (sans annotations) ou courant
      pageNum: 1,
      pageCount: 1,
      zoomFactor: 1.0,
      cssWidth: 0,
      cssHeight: 0,
      dpr: 1,

      tool: 'pen',           // 'nav' | 'pen' | 'highlighter' | 'eraser'
      strokesByPage: {},     // { [pageNum]: [ { tool, color, widthNorm, opacity, points: [[x,y], ...] } ] }
      undoByPage: {},        // { [pageNum]: [ snapshotArray ] }
      redoByPage: {},        // { [pageNum]: [ snapshotArray ] }
      dirty: false,

      drawing: null,         // trait ou geste en cours
      renderToken: 0,
      pageBitmapCache: new Map(), // pré-rendu des pages du PDF courant
      wakeLock: null,
      toolbarCollapsed: false
    },

    // Apprentissage touche pédale Bluetooth
    learningPedalSide: null, // 'prev' | 'next' | null
    deferredInstallPrompt: null,
    backupTimer: null
  };

  /* -------------------- RACCOURCIS DOM -------------------- */
  const $ = (id) => document.getElementById(id);

  /* -------------------- INDEXEDDB -------------------- */
  function openDatabase() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('strokes')) db.createObjectStore('strokes');
        if (!db.objectStoreNames.contains('cleanPdfs')) db.createObjectStore('cleanPdfs');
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
  function showToast(msg, duration = 2400) {
    const container = $('toast-container');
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
    return prof;
  }

  function cloneStrokesMap(mapObj) {
    return JSON.parse(JSON.stringify(mapObj || {}));
  }

  function hasAnyStrokesInMap(strokesByPage) {
    if (!strokesByPage) return false;
    return Object.values(strokesByPage).some((arr) => Array.isArray(arr) && arr.length > 0);
  }

  /* -------------------- SERVICE WORKER & MOTEURS PDF HORS-LIGNE -------------------- */
  async function initOfflineCapabilities() {
    let swReady = false;
    if ('serviceWorker' in navigator) {
      try {
        await navigator.serviceWorker.register('./sw.js', { scope: './' });
        swReady = true;
      } catch (err) {
        console.warn('Service Worker non actif sur ce protocole:', err);
      }
    }

    if (window.pdfjsLib) {
      try {
        // Création d'un Blob Worker à partir du script mis en cache par le Service Worker (100% compatible mode avion)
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
    if (window.pdfjsLib && window.PDFLib) {
      badge.textContent = swReady ? 'Hors-ligne prêt ✓' : 'Moteurs PDF prêts';
      badge.classList.remove('pending');
      badge.classList.add('ready');
    } else {
      badge.textContent = 'Connexion requise au 1er lancement';
    }
  }

  /* -------------------- PERSISTANCE PROFILS & SAUVEGARDE DOSSIER -------------------- */
  async function saveAppState(syncToFolder = true) {
    await dbPut('kv', 'appState', state.appData);
    if (syncToFolder && state.dirMode === 'fsa' && state.dirHandle) {
      scheduleFolderBackup();
    }
  }

  function scheduleFolderBackup() {
    if (state.backupTimer) clearTimeout(state.backupTimer);
    state.backupTimer = setTimeout(() => {
      writeBackupJsonToFolder().catch((err) => console.warn('Sauvegarde JSON différée:', err));
    }, 1100);
  }

  async function writeBackupJsonToFolder() {
    if (state.dirMode !== 'fsa' || !state.dirHandle) return;
    try {
      const fh = await state.dirHandle.getFileHandle(BACKUP_FILENAME, { create: true });
      const writable = await fh.createWritable();
      const payload = JSON.stringify({
        version: 1,
        exportedAt: Date.now(),
        appData: state.appData
      }, null, 2);
      await writable.write(payload);
      await writable.close();
    } catch (err) {
      console.warn('Impossible d\'écrire _bibliotheque_piano.json :', err);
    }
  }

  async function tryRestoreFromFolderBackup(dirHandle) {
    try {
      const fh = await dirHandle.getFileHandle(BACKUP_FILENAME, { create: false });
      const file = await fh.getFile();
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (parsed && parsed.appData && Array.isArray(parsed.appData.profiles) && parsed.appData.profiles.length > 0) {
        // Si la base locale n'a que le profil vierge par défaut, on restaure la sauvegarde du dossier
        const prof0 = state.appData.profiles[0];
        const isLocalFresh =
          state.appData.profiles.length === 1 &&
          Object.keys(prof0.favorites || {}).length === 0 &&
          Object.keys(prof0.recentOpened || {}).length === 0 &&
          Object.keys(prof0.status || {}).length === 0;

        if (isLocalFresh) {
          state.appData = Object.assign({}, state.appData, parsed.appData);
          await dbPut('kv', 'appState', state.appData);
          updateProfileHeaderUI();
          showToast('Profils et favoris restaurés depuis le dossier ✓');
        }
      }
    } catch (_) {
      // Aucun fichier _bibliotheque_piano.json existant pour l'instant
    }
  }

  /* -------------------- ACCÈS AU DOSSIER LOCAL (ANDROID / CHROME / FALLBACK) -------------------- */
  async function openDirectoryPicker() {
    if ('showDirectoryPicker' in window) {
      try {
        const handle = await window.showDirectoryPicker({
          id: 'pupitre-piano-root',
          mode: 'readwrite'
        });
        await activateDirectoryHandle(handle);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        console.warn('showDirectoryPicker non disponible dans ce contexte, bascule fallback:', err);
      }
    }
    // Fallback input webkitdirectory (lecture seule + téléchargement à l'enregistrement)
    $('fallback-dir-input').click();
  }

  async function reconnectSavedDirectory() {
    if (!state.savedDirHandle) {
      return openDirectoryPicker();
    }
    try {
      let perm = await state.savedDirHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        perm = await state.savedDirHandle.requestPermission({ mode: 'readwrite' });
      }
      if (perm === 'granted') {
        await activateDirectoryHandle(state.savedDirHandle);
        return;
      }
    } catch (err) {
      console.warn('Réactivation directe refusée par Android, réouverture du sélecteur mémorisé:', err);
    }
    await openDirectoryPicker();
  }

  async function activateDirectoryHandle(dirHandle) {
    state.dirHandle = dirHandle;
    state.savedDirHandle = dirHandle;
    state.dirMode = 'fsa';
    state.folderName = dirHandle.name || 'Partitions';

    await dbPut('kv', 'dirHandle', dirHandle);
    $('btn-reconnect-folder').classList.add('hidden');
    $('folder-name-badge').textContent = `📁 ${state.folderName}`;
    $('folder-name-badge').classList.remove('hidden');

    await tryRestoreFromFolderBackup(dirHandle);
    await scanFsaDirectory(dirHandle);
  }

  async function scanFsaDirectory(rootHandle) {
    const progressWrap = $('scan-progress-bar');
    const progressFill = $('scan-progress-fill');
    const progressText = $('scan-progress-text');

    progressWrap.classList.remove('hidden');
    progressFill.style.width = '5%';
    progressText.textContent = 'Recherche des fichiers PDF…';

    const rawEntries = [];
    async function walk(dirH, prefix) {
      for await (const [name, entry] of dirH.entries()) {
        if (name.startsWith('.') || name === BACKUP_FILENAME) continue;
        if (entry.kind === 'directory') {
          await walk(entry, prefix ? `${prefix}/${name}` : name);
        } else if (entry.kind === 'file' && name.toLowerCase().endsWith('.pdf')) {
          rawEntries.push({
            handle: entry,
            fileName: name,
            folder: prefix || 'Racine',
            relPath: prefix ? `${prefix}/${name}` : name
          });
        }
      }
    }

    await walk(rootHandle, '');

    const total = rawEntries.length;
    const loadedScores = [];
    const BATCH = 25;

    for (let i = 0; i < total; i += BATCH) {
      const slice = rawEntries.slice(i, i + BATCH);
      const results = await Promise.all(slice.map(async (item) => {
        try {
          const file = await item.handle.getFile();
          return {
            id: item.relPath,
            name: item.fileName.replace(/\.pdf$/i, ''),
            fileName: item.fileName,
            folder: item.folder,
            handle: item.handle,
            fileObj: null,
            memoryBytes: null,
            lastModified: file.lastModified || 0,
            size: file.size || 0,
            pageCount: null
          };
        } catch (_) {
          return null;
        }
      }));
      for (const r of results) {
        if (r) loadedScores.push(r);
      }
      const pct = total > 0 ? Math.round((Math.min(i + BATCH, total) / total) * 100) : 100;
      progressFill.style.width = `${pct}%`;
      progressText.textContent = `Chargement : ${Math.min(i + BATCH, total)} / ${total} PDF`;
    }

    setTimeout(() => progressWrap.classList.add('hidden'), 320);

    state.scores = loadedScores;
    state.previewCache.clear();
    populateSubfolderSelect();
    applyFiltersAndRenderList(true);
    showToast(`${loadedScores.length} partition${loadedScores.length > 1 ? 's' : ''} chargée${loadedScores.length > 1 ? 's' : ''}`);
  }

  function handleFallbackDirectoryFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (files.length === 0) {
      showToast('Aucun fichier PDF trouvé dans ce dossier.');
      return;
    }
    state.dirMode = 'fallback';
    const firstRel = files[0].webkitRelativePath || '';
    const rootFolder = firstRel.includes('/') ? firstRel.split('/')[0] : 'Dossier importé';
    state.folderName = rootFolder;
    $('folder-name-badge').textContent = `📁 ${rootFolder}`;
    $('folder-name-badge').classList.remove('hidden');

    state.scores = files.map((file) => {
      const rel = file.webkitRelativePath || file.name;
      const parts = rel.split('/');
      const sub = parts.length > 2 ? parts.slice(1, -1).join('/') : 'Racine';
      const id = parts.length > 1 ? parts.slice(1).join('/') : file.name;
      return {
        id,
        name: file.name.replace(/\.pdf$/i, ''),
        fileName: file.name,
        folder: sub,
        handle: null,
        fileObj: file,
        memoryBytes: null,
        lastModified: file.lastModified || Date.now(),
        size: file.size || 0,
        pageCount: null
      };
    });

    state.previewCache.clear();
    populateSubfolderSelect();
    applyFiltersAndRenderList(true);
    showToast(`${state.scores.length} partitions chargées`);
  }

  /* -------------------- GÉNÉRATEUR DE 3 PARTITIONS DE DÉMONSTRATION -------------------- */
  async function loadDemoScores() {
    if (!window.PDFLib) {
      showToast('Moteur PDF en cours de chargement…');
      return;
    }
    const { PDFDocument, StandardFonts, rgb } = window.PDFLib;

    const demoSpecs = [
      {
        id: 'Chopin/Chopin - Nocturne Op. 9 No. 2 (Mi bémol majeur).pdf',
        name: 'Chopin - Nocturne Op. 9 No. 2 (Mi bémol majeur)',
        folder: 'Chopin',
        tempo: 'Andante (♩. = 54)',
        pages: 3,
        modifiedOffset: 1000 * 60 * 45
      },
      {
        id: 'Debussy/Debussy - Clair de Lune (Suite Bergamasque).pdf',
        name: 'Debussy - Clair de Lune (Suite Bergamasque)',
        folder: 'Debussy',
        tempo: 'Andante très expressif (9/8)',
        pages: 4,
        modifiedOffset: 1000 * 60 * 60 * 26
      },
      {
        id: 'Bach/Bach - Prélude en Do Majeur BWV 846.pdf',
        name: 'Bach - Prélude en Do Majeur BWV 846',
        folder: 'Bach',
        tempo: 'Moderato (4/4)',
        pages: 2,
        modifiedOffset: 1000 * 60 * 60 * 90
      }
    ];

    const created = [];
    for (const spec of demoSpecs) {
      const doc = await PDFDocument.create();
      const fontBold = await doc.embedFont(StandardFonts.TimesRomanBold);
      const fontItalic = await doc.embedFont(StandardFonts.TimesRomanItalic);

      for (let p = 1; p <= spec.pages; p++) {
        const page = doc.addPage([595.28, 841.89]); // Format A4
        const { width, height } = page.getSize();

        if (p === 1) {
          page.drawText(spec.name, {
            x: 52,
            y: height - 62,
            size: 17,
            font: fontBold,
            color: rgb(0.08, 0.08, 0.1)
          });
          page.drawText(spec.tempo, {
            x: 52,
            y: height - 86,
            size: 11.5,
            font: fontItalic,
            color: rgb(0.22, 0.22, 0.26)
          });
        } else {
          page.drawText(`${spec.name}  —  Page ${p}`, {
            x: 52,
            y: height - 46,
            size: 10.5,
            font: fontItalic,
            color: rgb(0.35, 0.35, 0.4)
          });
        }

        // Dessin de systèmes piano (double portée Sol + Fa) avec mesures et notes
        const topStart = p === 1 ? height - 135 : height - 95;
        const systemsCount = p === 1 ? 4 : 5;

        for (let s = 0; s < systemsCount; s++) {
          const baseTrebleY = topStart - s * 148;
          const baseBassY = baseTrebleY - 58;
          const leftX = 52;
          const rightX = width - 48;

          // Accolade verticale gauche
          page.drawLine({
            start: { x: leftX, y: baseTrebleY },
            end: { x: leftX, y: baseBassY - 32 },
            thickness: 1.8,
            color: rgb(0.1, 0.1, 0.12)
          });

          // 5 lignes main droite + 5 lignes main gauche
          for (let l = 0; l < 5; l++) {
            const yt = baseTrebleY - l * 8;
            const yb = baseBassY - l * 8;
            page.drawLine({ start: { x: leftX, y: yt }, end: { x: rightX, y: yt }, thickness: 0.7, color: rgb(0.18, 0.18, 0.22) });
            page.drawLine({ start: { x: leftX, y: yb }, end: { x: rightX, y: yb }, thickness: 0.7, color: rgb(0.18, 0.18, 0.22) });
          }

          // Barres de mesure
          const measures = 4;
          const sysW = rightX - leftX;
          for (let m = 1; m <= measures; m++) {
            const bx = leftX + (sysW / measures) * m;
            page.drawLine({
              start: { x: bx, y: baseTrebleY },
              end: { x: bx, y: baseBassY - 32 },
              thickness: m === measures ? 1.5 : 0.8,
              color: rgb(0.15, 0.15, 0.2)
            });
          }

          // Notes illustratives sur les deux portées
          for (let n = 0; n < 12; n++) {
            const nx = leftX + 26 + n * ((sysW - 42) / 12);
            const stepT = ((n * 3 + s * 2 + p) % 7) * 4;
            const stepB = ((n * 2 + s + p) % 6) * 4;
            const nyt = baseTrebleY - 28 + stepT;
            const nyb = baseBassY - 28 + stepB;

            page.drawEllipse({ x: nx, y: nyt, xScale: 4.3, yScale: 3.1, color: rgb(0.08, 0.08, 0.1) });
            page.drawLine({ start: { x: nx + 3.9, y: nyt }, end: { x: nx + 3.9, y: nyt + 23 }, thickness: 0.95, color: rgb(0.08, 0.08, 0.1) });

            page.drawEllipse({ x: nx, y: nyb, xScale: 4.3, yScale: 3.1, color: rgb(0.08, 0.08, 0.1) });
            page.drawLine({ start: { x: nx + 3.9, y: nyb }, end: { x: nx + 3.9, y: nyb + 21 }, thickness: 0.95, color: rgb(0.08, 0.08, 0.1) });
          }

          // Nuances musicales
          const nuances = ['p  dolce', 'mp  espressivo', 'cresc.', 'mf', 'dim.  pp'];
          page.drawText(nuances[(s + p) % nuances.length], {
            x: leftX + 22,
            y: baseTrebleY - 46,
            size: 10,
            font: fontItalic,
            color: rgb(0.2, 0.2, 0.25)
          });
        }
      }

      const bytes = await doc.save();
      created.push({
        id: spec.id,
        name: spec.name,
        fileName: spec.name + '.pdf',
        folder: spec.folder,
        handle: null,
        fileObj: null,
        memoryBytes: bytes,
        lastModified: Date.now() - spec.modifiedOffset,
        size: bytes.byteLength,
        pageCount: spec.pages
      });
    }

    state.dirMode = 'demo';
    state.folderName = 'Partitions de démo';
    $('folder-name-badge').textContent = '🎹 Mode Démo';
    $('folder-name-badge').classList.remove('hidden');

    state.scores = created;
    state.previewCache.clear();
    populateSubfolderSelect();
    applyFiltersAndRenderList(true);
    showToast('3 partitions de démonstration prêtes à tester au S Pen & à la pédale !');
  }

  /* -------------------- LECTURE DES OCTETS PDF (TOUJOURS COPIÉS .slice(0)) -------------------- */
  async function readRawDiskBytes(score) {
    if (score.memoryBytes) {
      return new Uint8Array(score.memoryBytes.slice(0));
    }
    if (score.handle) {
      const f = await score.handle.getFile();
      score.lastModified = f.lastModified;
      score.size = f.size;
      const buf = await f.arrayBuffer();
      return new Uint8Array(buf);
    }
    if (score.fileObj) {
      const buf = await score.fileObj.arrayBuffer();
      return new Uint8Array(buf);
    }
    throw new Error('Source PDF introuvable');
  }

  /* -------------------- FILTRES, TRI & LISTE DE GAUCHE -------------------- */
  function populateSubfolderSelect() {
    const sel = $('subfolder-select');
    const folders = Array.from(new Set(state.scores.map((s) => s.folder))).sort((a, b) =>
      a.localeCompare(b, 'fr', { numeric: true })
    );
    sel.innerHTML = '<option value="ALL">Tous les dossiers</option>';
    for (const f of folders) {
      const opt = document.createElement('option');
      opt.value = f;
      opt.textContent = f === 'Racine' ? '📁 Racine du dossier' : `📂 ${f}`;
      sel.appendChild(opt);
    }
    state.activeSubfolder = 'ALL';
  }

  function updateCountsUI() {
    const prof = getActiveProfile();
    $('count-all').textContent = state.scores.length;
    const favCount = state.scores.reduce((acc, s) => acc + (prof.favorites[s.id] ? 1 : 0), 0);
    $('count-fav').textContent = favCount;
  }

  function applyFiltersAndRenderList(autoSelectFirst = false) {
    updateCountsUI();
    const prof = getActiveProfile();
    const q = normalizeStr(state.searchQuery.trim());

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
        const hay = normalizeStr(`${s.name} ${s.folder} ${prof.memos[s.id] || ''}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // Mode de tri effectif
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
    $('results-summary').textContent =
      `${list.length} partition${list.length > 1 ? 's' : ''} affichée${list.length > 1 ? 's' : ''}`;

    const container = $('score-list');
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
        <h3>Aucune partition correspondante</h3>
        <p>Modifiez la recherche ou réinitialisez les filtres actifs.</p>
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
        <h3>Bienvenue sur votre Pupitre</h3>
        <p>Sélectionnez le dossier local contenant vos centaines de partitions PDF sur votre Samsung S7 FE, ou essayez le mode démonstration.</p>
        <div class="empty-actions">
          ${hasSaved ? `<button id="btn-dyn-reconnect" class="btn btn-warning">🔄 Réactiver "${state.savedDirHandle.name}"</button>` : ''}
          <button id="btn-dyn-open" class="btn btn-primary">📁 Choisir mon dossier de partitions</button>
          <button id="btn-dyn-demo" class="btn btn-ghost">🎹 Charger 3 partitions de démo</button>
        </div>
      </div>
    `;
    const btnRec = $('btn-dyn-reconnect');
    if (btnRec) btnRec.addEventListener('click', reconnectSavedDirectory);
    $('btn-dyn-open').addEventListener('click', openDirectoryPicker);
    $('btn-dyn-demo').addEventListener('click', loadDemoScores);
  }

  function renderNextScoreChunk() {
    const container = $('score-list');
    const list = state.filteredScores;
    if (state.renderedCount >= list.length) return;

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

      const folderHtml = s.folder && s.folder !== 'Racine'
        ? `<span class="badge-mini">📂 ${escapeHtml(s.folder)}</span>`
        : '';

      const inkHtml = isAnnotated
        ? '<span class="badge-mini badge-ink">✏️ Annotée</span>'
        : '';

      const dateInfo = state.activeTab === 'recent' && rec
        ? `Consulté ${formatRelativeTime(rec.ts)}`
        : `Modifié ${formatDateShort(s.lastModified)}`;

      row.innerHTML = `
        <button class="score-fav-btn ${isFav ? 'is-fav' : ''}" title="Favori">${isFav ? '★' : '☆'}</button>
        <div class="score-main">
          <div class="score-name">${escapeHtml(s.name)}</div>
          <div class="score-sub">
            ${folderHtml}
            ${statusHtml}
            ${inkHtml}
            <span>${dateInfo}</span>
          </div>
        </div>
        <button class="score-open-quick" title="Ouvrir en plein écran">Ouvrir ▸</button>
      `;

      // Clic étoile favori direct
      const favBtn = row.querySelector('.score-fav-btn');
      favBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleFavorite(s.id);
      });

      // Clic bouton Ouvrir rapide
      const openBtn = row.querySelector('.score-open-quick');
      openBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectScore(s.id);
        openReaderById(s.id);
      });

      // Simple clic = aperçu 1re page à droite ; Double clic = plein écran
      row.addEventListener('click', () => selectScore(s.id));
      row.addEventListener('dblclick', () => openReaderById(s.id));

      frag.appendChild(row);
    }

    container.appendChild(frag);
    state.renderedCount = limit;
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

  /* -------------------- APERÇU 1re PAGE À DROITE -------------------- */
  async function selectScore(scoreId) {
    const score = state.scores.find((s) => s.id === scoreId);
    if (!score) return;

    state.selectedScoreId = scoreId;

    // Mise à jour surbrillance dans la liste de gauche
    document.querySelectorAll('.score-item').forEach((el) => {
      el.classList.toggle('selected', el.dataset.id === scoreId);
    });

    $('preview-empty').classList.add('hidden');
    $('preview-content').classList.remove('hidden');

    updatePreviewMetadataUI(score);
    await renderFirstPagePreview(score);
  }

  function updatePreviewMetadataUI(score) {
    const prof = getActiveProfile();
    $('preview-title').textContent = score.name;
    $('preview-folder-tag').textContent = score.folder === 'Racine' ? '📁 Racine' : `📂 ${score.folder}`;
    $('preview-page-count').textContent = score.pageCount
      ? `📄 ${score.pageCount} page${score.pageCount > 1 ? 's' : ''}`
      : '📄 Calcul…';
    $('preview-file-date').textContent = `Modifié : ${formatDateShort(score.lastModified)}`;
    $('preview-annotated-tag').classList.toggle('hidden', !state.appData.annotatedIds[score.id]);

    const isFav = !!prof.favorites[score.id];
    const favBtn = $('btn-preview-fav');
    favBtn.textContent = isFav ? '★ Favori' : '☆ Favori';
    favBtn.classList.toggle('active', isFav);

    $('preview-profile-label').textContent = prof.name;
    $('preview-status-select').value = prof.status[score.id] || 'none';
    $('preview-memo-input').value = prof.memos[score.id] || '';
  }

  async function renderFirstPagePreview(score) {
    const token = ++state.previewTaskToken;
    const canvas = $('preview-canvas');
    const ctx = canvas.getContext('2d');
    const loader = $('preview-loading');

    // Vérifier le cache mémoire LRU
    if (state.previewCache.has(score.id)) {
      const cached = state.previewCache.get(score.id);
      // Rafraîchir ordre LRU
      state.previewCache.delete(score.id);
      state.previewCache.set(score.id, cached);

      score.pageCount = cached.pageCount;
      $('preview-page-count').textContent = `📄 ${cached.pageCount} page${cached.pageCount > 1 ? 's' : ''}`;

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

    loader.classList.remove('hidden');

    try {
      const rawBytes = await readRawDiskBytes(score);
      if (token !== state.previewTaskToken) return;

      const loadingTask = window.pdfjsLib.getDocument({ data: rawBytes.slice(0) });
      const pdfDoc = await loadingTask.promise;
      if (token !== state.previewTaskToken) {
        pdfDoc.destroy();
        return;
      }

      score.pageCount = pdfDoc.numPages;
      $('preview-page-count').textContent = `📄 ${pdfDoc.numPages} page${pdfDoc.numPages > 1 ? 's' : ''}`;

      const page1 = await pdfDoc.getPage(1);
      const unscaled = page1.getViewport({ scale: 1 });
      const targetWidth = 860;
      const scale = targetWidth / unscaled.width;
      const viewport = page1.getViewport({ scale });

      const off = document.createElement('canvas');
      off.width = Math.round(viewport.width);
      off.height = Math.round(viewport.height);
      const offCtx = off.getContext('2d');
      offCtx.fillStyle = '#ffffff';
      offCtx.fillRect(0, 0, off.width, off.height);

      await page1.render({ canvasContext: offCtx, viewport }).promise;
      pdfDoc.destroy();

      if (token !== state.previewTaskToken) return;

      canvas.width = off.width;
      canvas.height = off.height;
      ctx.drawImage(off, 0, 0);

      // Mise en cache LRU (max 45 aperçus)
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
      console.error('Erreur aperçu PDF:', err);
      if (token === state.previewTaskToken) {
        showToast('Impossible de prévisualiser ce fichier PDF');
      }
    } finally {
      if (token === state.previewTaskToken) {
        loader.classList.add('hidden');
      }
    }
  }

  /* -------------------- ACTIONS PROFIL SUR UNE PARTITION -------------------- */
  function toggleFavorite(scoreId) {
    const prof = getActiveProfile();
    if (prof.favorites[scoreId]) {
      delete prof.favorites[scoreId];
    } else {
      prof.favorites[scoreId] = true;
    }
    saveAppState(true);
    updateCountsUI();

    if (state.activeTab === 'favorites') {
      applyFiltersAndRenderList(false);
    } else {
      // Mise à jour légère de l'étoile dans le DOM
      document.querySelectorAll('.score-item').forEach((el) => {
        if (el.dataset.id === scoreId) {
          const btn = el.querySelector('.score-fav-btn');
          const fav = !!prof.favorites[scoreId];
          btn.classList.toggle('is-fav', fav);
          btn.textContent = fav ? '★' : '☆';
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

  /* -------------------- LECTEUR PLEIN ÉCRAN & WAKE LOCK -------------------- */
  async function acquireWakeLock() {
    if ('wakeLock' in navigator) {
      try {
        state.reader.wakeLock = await navigator.wakeLock.request('screen');
        $('wakelock-indicator').classList.remove('hidden');
      } catch (_) {
        $('wakelock-indicator').classList.add('hidden');
      }
    } else {
      $('wakelock-indicator').classList.add('hidden');
    }
  }

  async function releaseWakeLock() {
    if (state.reader.wakeLock) {
      try {
        await state.reader.wakeLock.release();
      } catch (_) {}
      state.reader.wakeLock = null;
    }
  }

  async function openReaderById(scoreId) {
    const score = state.scores.find((s) => s.id === scoreId);
    if (!score) return;

    try {
      // 1. Vérifier si nous avons une base PDF vierge + traits vectoriels éditables
      const savedStrokesRec = await dbGet('strokes', score.id);
      const savedCleanBytes = await dbGet('cleanPdfs', score.id);

      let pdfBytesToDisplay;
      let initialStrokes = {};

      if (savedCleanBytes && savedStrokesRec && savedStrokesRec.pages) {
        pdfBytesToDisplay = new Uint8Array(savedCleanBytes.slice(0));
        initialStrokes = cloneStrokesMap(savedStrokesRec.pages);
      } else {
        pdfBytesToDisplay = await readRawDiskBytes(score);
        initialStrokes = {};
      }

      const loadingTask = window.pdfjsLib.getDocument({ data: pdfBytesToDisplay.slice(0) });
      const pdfDoc = await loadingTask.promise;

      state.reader.score = score;
      state.reader.pdfDoc = pdfDoc;
      state.reader.baseBytes = pdfBytesToDisplay;
      state.reader.pageCount = pdfDoc.numPages;
      state.reader.pageNum = 1;
      state.reader.zoomFactor = 1.0;
      state.reader.strokesByPage = initialStrokes;
      state.reader.undoByPage = {};
      state.reader.redoByPage = {};
      state.reader.dirty = false;
      state.reader.pageBitmapCache.clear();
      state.reader.isOpen = true;

      score.pageCount = pdfDoc.numPages;

      // Enregistrer dans l'historique "Consultés récemment" du profil actif
      const prof = getActiveProfile();
      prof.recentOpened[score.id] = { ts: Date.now(), lastPage: 1 };
      saveAppState(true);

      // Basculer l'écran vers le lecteur
      $('library-view').classList.remove('active');
      $('reader-view').classList.add('active');

      $('reader-title').textContent = score.name;
      $('reader-page-total').textContent = pdfDoc.numPages;
      $('page-slider').max = pdfDoc.numPages;
      $('page-slider').value = 1;
      $('page-slider-val').textContent = '1';

      updateReaderFavUI();
      updateReaderToolUI();
      updateDirtyUI();
      setToolbarCollapsed(false);

      await acquireWakeLock();
      await renderCurrentReaderPage();
    } catch (err) {
      console.error('Erreur ouverture partition:', err);
      showToast("Erreur lors de l'ouverture du PDF");
    }
  }

  function updateReaderFavUI() {
    if (!state.reader.score) return;
    const prof = getActiveProfile();
    const isFav = !!prof.favorites[state.reader.score.id];
    const btn = $('btn-reader-fav');
    btn.textContent = isFav ? '★' : '☆';
    btn.style.color = isFav ? 'var(--gold)' : 'var(--text-main)';
  }

  function setToolbarCollapsed(collapsed) {
    state.reader.toolbarCollapsed = collapsed;
    $('reader-toolbar').classList.toggle('hidden', collapsed);
    $('floating-pupitre-pill').classList.toggle('hidden', !collapsed);
    $('ink-palette-popover').classList.add('hidden');
    $('page-jump-popover').classList.add('hidden');
    if (state.reader.isOpen) {
      renderCurrentReaderPage();
    }
  }

  async function requestCloseReader() {
    if (!state.reader.dirty) {
      return finalizeCloseReader();
    }
    if (state.appData.prefs.autoSaveOnExit) {
      const ok = await saveAnnotationsOverwrite();
      if (ok) return finalizeCloseReader();
      return;
    }
    $('modal-unsaved').classList.remove('hidden');
  }

  async function finalizeCloseReader() {
    $('modal-unsaved').classList.add('hidden');
    $('ink-palette-popover').classList.add('hidden');
    $('page-jump-popover').classList.add('hidden');

    if (state.reader.pdfDoc) {
      try { state.reader.pdfDoc.destroy(); } catch (_) {}
    }
    state.reader.pdfDoc = null;
    state.reader.pageBitmapCache.clear();
    state.reader.isOpen = false;
    await releaseWakeLock();

    $('reader-view').classList.remove('active');
    $('library-view').classList.add('active');

    applyFiltersAndRenderList(false);
    if (state.selectedScoreId) {
      const sc = state.scores.find((s) => s.id === state.selectedScoreId);
      if (sc) {
        updatePreviewMetadataUI(sc);
        renderFirstPagePreview(sc);
      }
    }
  }

  /* -------------------- RENDU DE PAGE SANS SCINTILLEMENT -------------------- */
  async function renderCurrentReaderPage() {
    if (!state.reader.isOpen || !state.reader.pdfDoc) return;
    const token = ++state.reader.renderToken;
    const pageNum = state.reader.pageNum;

    $('reader-page-num').textContent = pageNum;
    $('pill-page-text').textContent = `${pageNum} / ${state.reader.pageCount}`;
    $('page-slider').value = pageNum;
    $('page-slider-val').textContent = pageNum;
    $('btn-prev-page').disabled = pageNum <= 1;
    $('btn-next-page').disabled = pageNum >= state.reader.pageCount;

    const stage = $('reader-stage');
    const availW = Math.max(280, stage.clientWidth - 20);
    const availH = Math.max(280, stage.clientHeight - 20);

    const page = await state.reader.pdfDoc.getPage(pageNum);
    if (token !== state.reader.renderToken) return;

    const baseVp = page.getViewport({ scale: 1 });
    let fitScale;
    if (state.appData.prefs.fitMode === 'width') {
      fitScale = availW / baseVp.width;
    } else {
      fitScale = Math.min(availW / baseVp.width, availH / baseVp.height);
    }

    const cssScale = fitScale * state.reader.zoomFactor;
    const cssWidth = Math.round(baseVp.width * cssScale);
    const cssHeight = Math.round(baseVp.height * cssScale);

    const dpr = Math.min(window.devicePixelRatio || 1, 2.2);
    const renderVp = page.getViewport({ scale: cssScale * dpr });

    // Rendu hors-écran pour éviter tout flash blanc lors du passage de page à la pédale
    const off = document.createElement('canvas');
    off.width = Math.round(renderVp.width);
    off.height = Math.round(renderVp.height);
    const offCtx = off.getContext('2d');
    offCtx.fillStyle = '#ffffff';
    offCtx.fillRect(0, 0, off.width, off.height);

    await page.render({ canvasContext: offCtx, viewport: renderVp }).promise;
    if (token !== state.reader.renderToken) return;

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

    // Dimensionner les calques d'encre S Pen à la même résolution haute-densité
    for (const cid of ['ink-canvas', 'active-stroke-canvas']) {
      const c = $(cid);
      c.width = off.width;
      c.height = off.height;
      c.style.width = `${cssWidth}px`;
      c.style.height = `${cssHeight}px`;
    }

    $('zoom-label').textContent = `${Math.round(state.reader.zoomFactor * 100)}%`;
    redrawPageStrokes();
    updateUndoRedoButtons();

    // Remonter en haut de la page lors d'un tourne-page en mode ajusté largeur
    stage.scrollTop = 0;
  }

  function goToPage(targetPage, fromPedalSide = null) {
    if (!state.reader.isOpen || !state.reader.pdfDoc) return;
    const clamped = Math.max(1, Math.min(state.reader.pageCount, targetPage));
    if (clamped === state.reader.pageNum) return;

    state.reader.pageNum = clamped;
    const prof = getActiveProfile();
    if (state.reader.score && prof.recentOpened[state.reader.score.id]) {
      prof.recentOpened[state.reader.score.id].lastPage = clamped;
    }

    if (fromPedalSide) {
      triggerPedalFlash(fromPedalSide);
    }
    renderCurrentReaderPage();
  }

  function triggerPedalFlash(side) {
    const el = side === 'left' ? $('pedal-flash-left') : $('pedal-flash-right');
    el.classList.add('show');
    setTimeout(() => el.classList.remove('show'), 220);
  }

  /* -------------------- DESSIN S PEN, SURLIGNEUR & GOMME VECTORIELLE -------------------- */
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

  function renderStrokeListOntoCanvas(ctx, strokes, wPx, hPx) {
    ctx.clearRect(0, 0, wPx, hPx);
    if (!Array.isArray(strokes)) return;

    for (const st of strokes) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = st.color;
      ctx.lineWidth = Math.max(1, st.widthNorm * wPx);
      ctx.globalAlpha = st.opacity ?? (st.tool === 'highlighter' ? 0.36 : 1.0);
      drawSmoothStrokePath(ctx, st.points, wPx, hPx);
      ctx.stroke();
      ctx.restore();
    }
  }

  function redrawPageStrokes() {
    const inkCanvas = $('ink-canvas');
    const ctx = inkCanvas.getContext('2d');
    const list = state.reader.strokesByPage[state.reader.pageNum] || [];
    renderStrokeListOntoCanvas(ctx, list, inkCanvas.width, inkCanvas.height);

    const activeCanvas = $('active-stroke-canvas');
    activeCanvas.getContext('2d').clearRect(0, 0, activeCanvas.width, activeCanvas.height);
  }

  function pushUndoSnapshot(pageNum) {
    if (!state.reader.undoByPage[pageNum]) state.reader.undoByPage[pageNum] = [];
    const current = state.reader.strokesByPage[pageNum] || [];
    state.reader.undoByPage[pageNum].push(JSON.parse(JSON.stringify(current)));
    if (state.reader.undoByPage[pageNum].length > 40) {
      state.reader.undoByPage[pageNum].shift();
    }
    state.reader.redoByPage[pageNum] = [];
    updateUndoRedoButtons();
  }

  function undoStroke() {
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
    $('ink-palette-popover').classList.add('hidden');
    showToast('Annotations de la page effacées (Annuler possible)');
  }

  function updateUndoRedoButtons() {
    const p = state.reader.pageNum;
    $('btn-undo').disabled = !(state.reader.undoByPage[p] && state.reader.undoByPage[p].length > 0);
    $('btn-redo').disabled = !(state.reader.redoByPage[p] && state.reader.redoByPage[p].length > 0);
  }

  function markReaderDirty() {
    state.reader.dirty = true;
    updateDirtyUI();
  }

  function updateDirtyUI() {
    const d = state.reader.dirty;
    $('btn-save-pdf').classList.toggle('dirty', d);
    $('unsaved-dot').classList.toggle('hidden', !d);
    $('pill-unsaved').classList.toggle('hidden', !d);
  }

  /* Distance point -> segment en coordonnées normalisées [0..1] pour la Gomme */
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

    const eraserRadius = 0.014;
    const kept = [];
    let removedAny = false;

    for (const st of list) {
      const thresh = eraserRadius + (st.widthNorm || 0.003) * 0.55;
      const threshSq = thresh * thresh;
      let hit = false;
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
      if (hit) {
        removedAny = true;
      } else {
        kept.push(st);
      }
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

  function setupInkCanvasEvents() {
    const activeCanvas = $('active-stroke-canvas');

    function getNormCoords(ev, rect) {
      const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
      return [Number(x.toFixed(5)), Number(y.toFixed(5))];
    }

    activeCanvas.addEventListener('pointerdown', (e) => {
      if (!state.reader.isOpen) return;
      $('ink-palette-popover').classList.add('hidden');
      $('page-jump-popover').classList.add('hidden');

      const isPen = e.pointerType === 'pen';
      const isTouch = e.pointerType === 'touch';
      // Bouton latéral du S Pen ou pointe gomme
      const isSpenSideEraser = isPen && ((e.buttons & 32) !== 0 || e.button === 5);

      // Si "S Pen seul" est actif, le doigt (touch) ne dessine jamais : il tourne les pages ou défile !
      const shouldNavigate =
        (state.appData.prefs.sPenOnly && isTouch) ||
        (!isPen && state.reader.tool === 'nav') ||
        (!state.appData.prefs.sPenOnly && state.reader.tool === 'nav');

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
          moved: false
        };
        return;
      }

      e.preventDefault();
      const rect = activeCanvas.getBoundingClientRect();
      const pt = getNormCoords(e, rect);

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
        color: isHl ? state.appData.prefs.hlColor : state.appData.prefs.penColor,
        widthNorm: isHl ? state.appData.prefs.hlWidth : state.appData.prefs.penWidth,
        opacity: isHl ? 0.36 : 1.0,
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

      if (d.mode === 'gesture') {
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        if (Math.abs(dx) > 8 || Math.abs(dy) > 8) d.moved = true;
        // Défilement fluide au doigt quand la partition est zoomée ou ajustée en largeur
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
          if (distSq > 0.0000008) {
            pts.push(pt);
          }
        }
        renderActivePreviewStroke(d.stroke);
      }
    });

    function finishPointer(e) {
      const d = state.reader.drawing;
      if (!d || d.pointerId !== e.pointerId) return;
      state.reader.drawing = null;

      if (d.mode === 'gesture') {
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;

        // Balayage horizontal (Swipe gauche / droite au doigt) pour tourner la page
        if (state.reader.zoomFactor <= 1.05 && Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.35) {
          if (dx < 0) goToPage(state.reader.pageNum + 1, 'right');
          else goToPage(state.reader.pageNum - 1, 'left');
          return;
        }

        // Tap rapide sur les marges gauche/droite (14%) au doigt
        if (!d.moved && state.appData.pedal.tapMargins) {
          const vw = window.innerWidth;
          if (e.clientX < vw * 0.14) {
            goToPage(state.reader.pageNum - 1, 'left');
          } else if (e.clientX > vw * 0.86) {
            goToPage(state.reader.pageNum + 1, 'right');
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
  }

  function renderActivePreviewStroke(stroke) {
    const c = $('active-stroke-canvas');
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(1, stroke.widthNorm * c.width);
    ctx.globalAlpha = 1.0; // L'opacité uniforme est gérée par le style CSS du calque actif
    drawSmoothStrokePath(ctx, stroke.points, c.width, c.height);
    ctx.stroke();
    ctx.restore();
  }

  /* -------------------- ENREGISTREMENT & ÉCRASEMENT DU FICHIER PDF -------------------- */
  async function saveAnnotationsOverwrite() {
    const score = state.reader.score;
    if (!score || !window.PDFLib) return false;

    const saveBtn = $('btn-save-pdf');
    const origLabel = saveBtn.innerHTML;
    saveBtn.disabled = true;
    saveBtn.textContent = '⏳ Écriture PDF…';

    try {
      const { PDFDocument, degrees, BlendMode } = window.PDFLib;

      // 1. Conserver la base vierge dans IndexedDB lors de la toute première annotation
      //    afin que la gomme puisse toujours effacer des traits anciens sans toucher aux portées !
      let cleanBase = await dbGet('cleanPdfs', score.id);
      if (!cleanBase) {
        cleanBase = new Uint8Array(state.reader.baseBytes.slice(0));
        await dbPut('cleanPdfs', score.id, cleanBase);
      }

      const hasStrokes = hasAnyStrokesInMap(state.reader.strokesByPage);
      let finalPdfBytes;

      if (!hasStrokes) {
        // Si l'utilisateur a tout gommé, on restaure exactement le PDF d'origine immaculé !
        finalPdfBytes = new Uint8Array(cleanBase.slice(0));
        await dbDelete('strokes', score.id);
        delete state.appData.annotatedIds[score.id];
      } else {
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

          // Rendu vectoriel haute définition (2.2x) sur calque PNG transparent
          const exportScale = 2.2;
          const off = document.createElement('canvas');
          off.width = Math.max(1, Math.round(viewW * exportScale));
          off.height = Math.max(1, Math.round(viewH * exportScale));
          const offCtx = off.getContext('2d');

          renderStrokeListOntoCanvas(offCtx, strokes, off.width, off.height);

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
            Object.assign(drawOpts, {
              x: crop.x + crop.width,
              y: crop.y,
              width: crop.height,
              height: crop.width,
              rotate: degrees(90)
            });
          } else if (rot === 180) {
            Object.assign(drawOpts, {
              x: crop.x + crop.width,
              y: crop.y + crop.height,
              width: crop.width,
              height: crop.height,
              rotate: degrees(180)
            });
          } else if (rot === 270) {
            Object.assign(drawOpts, {
              x: crop.x,
              y: crop.y + crop.height,
              width: crop.height,
              height: crop.width,
              rotate: degrees(-90)
            });
          }

          pdfPage.drawImage(pngImg, drawOpts);
        }

        finalPdfBytes = await pdfDoc.save();
        await dbPut('strokes', score.id, {
          scoreId: score.id,
          updatedAt: Date.now(),
          pages: cloneStrokesMap(state.reader.strokesByPage)
        });
        state.appData.annotatedIds[score.id] = Date.now();
      }

      if (!finalPdfBytes || finalPdfBytes.byteLength < 100) {
        throw new Error('Flux PDF généré invalide — fichier original préservé');
      }

      // 2. Écrasement direct du fichier PDF original (aucun doublon créé)
      if (state.dirMode === 'fsa' && score.handle) {
        let perm = await score.handle.queryPermission({ mode: 'readwrite' });
        if (perm !== 'granted') {
          perm = await score.handle.requestPermission({ mode: 'readwrite' });
        }
        if (perm !== 'granted') {
          throw new Error('Permission d\'écriture refusée sur le fichier PDF');
        }
        const writable = await score.handle.createWritable();
        await writable.write(finalPdfBytes);
        await writable.close();

        const updatedFile = await score.handle.getFile();
        score.lastModified = updatedFile.lastModified;
        score.size = updatedFile.size;
        showToast('Enregistré en écrasant le fichier PDF original ✓');
      } else if (state.dirMode === 'demo') {
        score.memoryBytes = new Uint8Array(finalPdfBytes.slice(0));
        score.lastModified = Date.now();
        score.size = finalPdfBytes.byteLength;
        showToast('Partition de démo annotée et mise à jour ✓');
      } else {
        // Fallback navigateur sans showDirectoryPicker : mise à jour mémoire + téléchargement
        score.memoryBytes = new Uint8Array(finalPdfBytes.slice(0));
        score.lastModified = Date.now();
        const blob = new Blob([finalPdfBytes], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = score.fileName;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
        showToast('PDF annoté téléchargé (navigateur en mode lecture seule)');
      }

      state.previewCache.delete(score.id);
      state.reader.dirty = false;
      updateDirtyUI();
      await saveAppState(true);
      return true;
    } catch (err) {
      console.error('Erreur écrasement PDF:', err);
      showToast(`Erreur d'enregistrement : ${err.message || 'accès refusé'}`);
      return false;
    } finally {
      saveBtn.disabled = false;
      saveBtn.innerHTML = origLabel;
      updateDirtyUI();
    }
  }

  /* -------------------- BARRE D'OUTILS S PEN & COULEURS -------------------- */
  function updateReaderToolUI() {
    const prefs = state.appData.prefs;
    $('btn-spen-only').classList.toggle('active', prefs.sPenOnly);
    $('tool-nav').classList.toggle('hidden', prefs.sPenOnly);

    if (prefs.sPenOnly && state.reader.tool === 'nav') {
      state.reader.tool = 'pen';
    }

    document.querySelectorAll('.tool-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === state.reader.tool);
    });

    const isHl = state.reader.tool === 'highlighter';
    $('current-color-swatch').style.background = isHl ? prefs.hlColor : prefs.penColor;
    $('pen-options-section').classList.toggle('hidden', isHl);
    $('highlighter-options-section').classList.toggle('hidden', !isHl);

    $('btn-fit-mode').textContent = prefs.fitMode === 'height' ? '↕ Page entière' : '↔ Largeur';
    $('chk-autosave').checked = !!prefs.autoSaveOnExit;
  }

  /* -------------------- PÉDALE BLUETOOTH TOURNE-PAGE -------------------- */
  function renderPedalModalUI() {
    const renderChips = (containerId, keys) => {
      const box = $(containerId);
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
    $('chk-tap-margins').checked = !!state.appData.pedal.tapMargins;
  }

  function handleGlobalKeyDown(e) {
    // Ignorer si l'utilisateur tape du texte dans un champ recherche / mémo / profil
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    const keyName = e.key === ' ' ? 'Space' : e.key;
    const codeName = e.code;

    // Mode apprentissage dans la modale Pédale Bluetooth
    if (!$('modal-pedal').classList.contains('hidden')) {
      e.preventDefault();
      if (state.learningPedalSide === 'prev') {
        if (!state.appData.pedal.prevKeys.includes(keyName)) {
          state.appData.pedal.prevKeys.push(keyName);
        }
        state.learningPedalSide = null;
        $('btn-learn-prev').textContent = '🎯 Apprendre une touche';
        renderPedalModalUI();
        saveAppState(true);
        $('pedal-test-zone').textContent = `✓ Touche "${keyName}" enregistrée pour Page précédente !`;
        return;
      }
      if (state.learningPedalSide === 'next') {
        if (!state.appData.pedal.nextKeys.includes(keyName)) {
          state.appData.pedal.nextKeys.push(keyName);
        }
        state.learningPedalSide = null;
        $('btn-learn-next').textContent = '🎯 Apprendre une touche';
        renderPedalModalUI();
        saveAppState(true);
        $('pedal-test-zone').textContent = `✓ Touche "${keyName}" enregistrée pour Page suivante !`;
        return;
      }

      // Zone de test en direct
      const isPrev = state.appData.pedal.prevKeys.includes(e.key) || state.appData.pedal.prevKeys.includes(keyName) || state.appData.pedal.prevKeys.includes(codeName);
      const isNext = state.appData.pedal.nextKeys.includes(e.key) || state.appData.pedal.nextKeys.includes(keyName) || state.appData.pedal.nextKeys.includes(codeName);
      if (isPrev) {
        $('pedal-test-zone').textContent = `◀ Signal reçu (${keyName}) → Page précédente !`;
      } else if (isNext) {
        $('pedal-test-zone').textContent = `Page suivante ← Signal reçu (${keyName}) ▶`;
      } else {
        $('pedal-test-zone').textContent = `Touche reçue : "${keyName}" (utilisez "Apprendre une touche" pour l'associer)`;
      }
      return;
    }

    // En mode Lecteur : interception de la pédale Bluetooth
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

  /* -------------------- GESTION DES PROFILS UTILISATEURS -------------------- */
  function updateProfileHeaderUI() {
    const prof = getActiveProfile();
    const av = $('active-profile-avatar');
    av.textContent = (prof.name || 'P').trim().charAt(0).toUpperCase();
    av.style.background = prof.color || '#d97706';
    $('active-profile-name').textContent = prof.name;
  }

  function renderProfilesModal() {
    const listEl = $('profiles-list');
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
            <div style="font-weight:700;font-size:0.94rem">${escapeHtml(p.name)} ${isActive ? ' <span style="color:var(--gold);font-size:0.76rem">(Actif)</span>' : ''}</div>
            <div class="profile-row-meta">★ ${favCount} favori${favCount > 1 ? 's' : ''} · 🕒 ${recCount} consulté${recCount > 1 ? 's' : ''}</div>
          </div>
        </div>
        <div class="profile-row-actions">
          <button class="btn btn-ghost btn-sm btn-rename-prof">Renommer</button>
          ${state.appData.profiles.length > 1 ? '<button class="btn btn-danger-ghost btn-sm btn-del-prof">✕</button>' : ''}
        </div>
      `;

      row.querySelector('.profile-row-info').addEventListener('click', () => {
        state.appData.activeProfileId = p.id;
        saveAppState(true);
        updateProfileHeaderUI();
        renderProfilesModal();
        applyFiltersAndRenderList(false);
        if (state.selectedScoreId) {
          const sc = state.scores.find((s) => s.id === state.selectedScoreId);
          if (sc) updatePreviewMetadataUI(sc);
        }
        showToast(`Profil actif : ${p.name}`);
      });

      row.querySelector('.btn-rename-prof').addEventListener('click', () => {
        const nextName = prompt('Nouveau nom du profil :', p.name);
        if (nextName && nextName.trim()) {
          p.name = nextName.trim().slice(0, 28);
          saveAppState(true);
          updateProfileHeaderUI();
          renderProfilesModal();
          if (state.selectedScoreId) {
            const sc = state.scores.find((s) => s.id === state.selectedScoreId);
            if (sc) updatePreviewMetadataUI(sc);
          }
        }
      });

      const delBtn = row.querySelector('.btn-del-prof');
      if (delBtn) {
        delBtn.addEventListener('click', () => {
          if (!confirm(`Supprimer le profil "${p.name}" et ses favoris ?`)) return;
          state.appData.profiles = state.appData.profiles.filter((x) => x.id !== p.id);
          if (state.appData.activeProfileId === p.id) {
            state.appData.activeProfileId = state.appData.profiles[0].id;
          }
          saveAppState(true);
          updateProfileHeaderUI();
          renderProfilesModal();
          applyFiltersAndRenderList(false);
        });
      }

      listEl.appendChild(row);
    }
  }

  /* -------------------- LIAISON DES ÉVÉNEMENTS UI -------------------- */
  function bindUIEvents() {
    // Boutons d'ouverture dossier
    $('btn-open-folder').addEventListener('click', openDirectoryPicker);
    $('btn-reconnect-folder').addEventListener('click', reconnectSavedDirectory);
    const btnEmptyOpen = $('btn-empty-open-folder');
    if (btnEmptyOpen) btnEmptyOpen.addEventListener('click', openDirectoryPicker);
    const btnDemo = $('btn-load-demo');
    if (btnDemo) btnDemo.addEventListener('click', loadDemoScores);

    $('fallback-dir-input').addEventListener('change', (e) => {
      handleFallbackDirectoryFiles(e.target.files);
    });

    // Installation PWA Android
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      $('btn-install-pwa').classList.remove('hidden');
    });
    $('btn-install-pwa').addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      $('btn-install-pwa').classList.add('hidden');
    });

    // Recherche instantanée
    const searchInput = $('search-input');
    searchInput.addEventListener('input', () => {
      state.searchQuery = searchInput.value;
      $('btn-clear-search').classList.toggle('hidden', !state.searchQuery);
      applyFiltersAndRenderList(false);
    });
    $('btn-clear-search').addEventListener('click', () => {
      searchInput.value = '';
      state.searchQuery = '';
      $('btn-clear-search').classList.add('hidden');
      applyFiltersAndRenderList(false);
    });

    // Onglets de filtrage
    document.querySelectorAll('.filter-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.filter-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        state.activeTab = tab.dataset.tab;
        applyFiltersAndRenderList(false);
      });
    });

    // Pastilles Statut d'apprentissage
    document.querySelectorAll('.status-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('.status-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        state.activeStatus = pill.dataset.status;
        applyFiltersAndRenderList(false);
      });
    });

    // Sous-dossier & Tri
    $('subfolder-select').addEventListener('change', (e) => {
      state.activeSubfolder = e.target.value;
      applyFiltersAndRenderList(false);
    });
    $('sort-select').addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      // Si on était sur l'onglet Consultés ou Modifiés et qu'on force A->Z / Z->A, revenir sur Toutes ou Favoris si pertinent
      if ((state.activeTab === 'recent' || state.activeTab === 'modified') && (state.sortBy === 'az' || state.sortBy === 'za')) {
        state.activeTab = 'all';
        document.querySelectorAll('.filter-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === 'all'));
      }
      applyFiltersAndRenderList(false);
    });

    // Défilement infini rapide sur la liste de gauche (centaines/milliers de PDF)
    $('score-list').addEventListener('scroll', (e) => {
      const el = e.target;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 180) {
        renderNextScoreChunk();
      }
    });

    // Actions du panneau d'aperçu de droite
    $('btn-preview-fav').addEventListener('click', () => {
      if (state.selectedScoreId) toggleFavorite(state.selectedScoreId);
    });
    $('btn-open-reader').addEventListener('click', () => {
      if (state.selectedScoreId) openReaderById(state.selectedScoreId);
    });
    $('preview-stage').addEventListener('click', () => {
      if (state.selectedScoreId) openReaderById(state.selectedScoreId);
    });
    $('preview-status-select').addEventListener('change', (e) => {
      if (!state.selectedScoreId) return;
      const prof = getActiveProfile();
      const val = e.target.value;
      if (val === 'none') delete prof.status[state.selectedScoreId];
      else prof.status[state.selectedScoreId] = val;
      saveAppState(true);
      applyFiltersAndRenderList(false);
    });
    $('preview-memo-input').addEventListener('input', (e) => {
      if (!state.selectedScoreId) return;
      const prof = getActiveProfile();
      const val = e.target.value.trim();
      if (!val) delete prof.memos[state.selectedScoreId];
      else prof.memos[state.selectedScoreId] = e.target.value;
      saveAppState(true);
    });

    // Lecteur Plein Écran
    $('btn-reader-back').addEventListener('click', requestCloseReader);
    $('btn-reader-fav').addEventListener('click', () => {
      if (state.reader.score) toggleFavorite(state.reader.score.id);
    });
    $('btn-prev-page').addEventListener('click', () => goToPage(state.reader.pageNum - 1, 'left'));
    $('btn-next-page').addEventListener('click', () => goToPage(state.reader.pageNum + 1, 'right'));
    $('btn-pill-prev').addEventListener('click', () => goToPage(state.reader.pageNum - 1, 'left'));
    $('btn-pill-next').addEventListener('click', () => goToPage(state.reader.pageNum + 1, 'right'));

    $('btn-page-indicator').addEventListener('click', () => {
      $('ink-palette-popover').classList.add('hidden');
      $('page-jump-popover').classList.toggle('hidden');
    });
    $('page-slider').addEventListener('input', (e) => {
      $('page-slider-val').textContent = e.target.value;
    });
    $('page-slider').addEventListener('change', (e) => {
      goToPage(parseInt(e.target.value, 10));
    });

    // Zoom & Ajustement
    $('btn-fit-mode').addEventListener('click', () => {
      state.appData.prefs.fitMode = state.appData.prefs.fitMode === 'height' ? 'width' : 'height';
      state.reader.zoomFactor = 1.0;
      saveAppState(false);
      updateReaderToolUI();
      renderCurrentReaderPage();
    });
    $('btn-zoom-in').addEventListener('click', () => {
      state.reader.zoomFactor = Math.min(2.5, Number((state.reader.zoomFactor + 0.15).toFixed(2)));
      renderCurrentReaderPage();
    });
    $('btn-zoom-out').addEventListener('click', () => {
      state.reader.zoomFactor = Math.max(0.6, Number((state.reader.zoomFactor - 0.15).toFixed(2)));
      renderCurrentReaderPage();
    });

    // Outils S Pen
    $('btn-spen-only').addEventListener('click', () => {
      state.appData.prefs.sPenOnly = !state.appData.prefs.sPenOnly;
      saveAppState(false);
      updateReaderToolUI();
      showToast(
        state.appData.prefs.sPenOnly
          ? 'Mode S Pen seul activé : le doigt tourne les pages sans dessiner'
          : 'Dessin tactile activé : utilisez 👆 pour tourner les pages au doigt'
      );
    });

    document.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = btn.dataset.tool;
        if (state.reader.tool === chosen && (chosen === 'pen' || chosen === 'highlighter')) {
          $('ink-palette-popover').classList.toggle('hidden');
        } else {
          state.reader.tool = chosen;
          updateReaderToolUI();
        }
      });
    });

    $('btn-palette-toggle').addEventListener('click', () => {
      $('page-jump-popover').classList.add('hidden');
      $('ink-palette-popover').classList.toggle('hidden');
    });

    // Couleurs et épaisseurs Crayon
    $('pen-colors').querySelectorAll('.swatch').forEach((sw) => {
      sw.addEventListener('click', () => {
        $('pen-colors').querySelectorAll('.swatch').forEach((x) => x.classList.remove('active'));
        sw.classList.add('active');
        state.appData.prefs.penColor = sw.dataset.color;
        state.reader.tool = 'pen';
        saveAppState(false);
        updateReaderToolUI();
      });
    });
    $('pen-widths').querySelectorAll('.width-chip').forEach((ch) => {
      ch.addEventListener('click', () => {
        $('pen-widths').querySelectorAll('.width-chip').forEach((x) => x.classList.remove('active'));
        ch.classList.add('active');
        state.appData.prefs.penWidth = parseFloat(ch.dataset.width);
        saveAppState(false);
      });
    });

    // Couleurs et épaisseurs Surligneur
    $('highlighter-colors').querySelectorAll('.swatch').forEach((sw) => {
      sw.addEventListener('click', () => {
        $('highlighter-colors').querySelectorAll('.swatch').forEach((x) => x.classList.remove('active'));
        sw.classList.add('active');
        state.appData.prefs.hlColor = sw.dataset.color;
        state.reader.tool = 'highlighter';
        saveAppState(false);
        updateReaderToolUI();
      });
    });
    $('highlighter-widths').querySelectorAll('.width-chip').forEach((ch) => {
      ch.addEventListener('click', () => {
        $('highlighter-widths').querySelectorAll('.width-chip').forEach((x) => x.classList.remove('active'));
        ch.classList.add('active');
        state.appData.prefs.hlWidth = parseFloat(ch.dataset.width);
        saveAppState(false);
      });
    });

    $('chk-autosave').addEventListener('change', (e) => {
      state.appData.prefs.autoSaveOnExit = e.target.checked;
      saveAppState(false);
    });

    $('btn-clear-page-ink').addEventListener('click', clearCurrentPageAnnotations);
    $('btn-undo').addEventListener('click', undoStroke);
    $('btn-redo').addEventListener('click', redoStroke);
    $('btn-save-pdf').addEventListener('click', saveAnnotationsOverwrite);

    $('btn-collapse-toolbar').addEventListener('click', () => setToolbarCollapsed(true));
    $('btn-expand-toolbar').addEventListener('click', () => setToolbarCollapsed(false));

    // Modale modifications non enregistrées
    $('btn-unsaved-cancel').addEventListener('click', () => $('modal-unsaved').classList.add('hidden'));
    $('btn-unsaved-discard').addEventListener('click', finalizeCloseReader);
    $('btn-unsaved-save').addEventListener('click', async () => {
      const ok = await saveAnnotationsOverwrite();
      if (ok) finalizeCloseReader();
    });

    // Modale Profils
    $('btn-profile-switcher').addEventListener('click', () => {
      renderProfilesModal();
      $('modal-profiles').classList.remove('hidden');
    });

    let pickedAvatarColor = '#d97706';
    $('new-profile-colors').querySelectorAll('.color-pick').forEach((cp) => {
      cp.addEventListener('click', () => {
        $('new-profile-colors').querySelectorAll('.color-pick').forEach((x) => x.classList.remove('active'));
        cp.classList.add('active');
        pickedAvatarColor = cp.dataset.color;
      });
    });

    $('form-new-profile').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('new-profile-name');
      const name = input.value.trim();
      if (!name) return;
      const newProf = {
        id: 'p_' + Date.now(),
        name,
        color: pickedAvatarColor,
        favorites: {},
        recentOpened: {},
        status: {},
        memos: {}
      };
      state.appData.profiles.push(newProf);
      state.appData.activeProfileId = newProf.id;
      input.value = '';
      saveAppState(true);
      updateProfileHeaderUI();
      renderProfilesModal();
      applyFiltersAndRenderList(false);
      showToast(`Profil "${name}" créé et activé`);
    });

    // Export / Import JSON manuel
    $('btn-export-backup').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({ version: 1, exportedAt: Date.now(), appData: state.appData }, null, 2)], {
        type: 'application/json'
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sauvegarde_pupitre_piano.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2500);
    });
    $('btn-import-backup').addEventListener('click', () => $('input-import-backup').click());
    $('input-import-backup').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (parsed && parsed.appData && Array.isArray(parsed.appData.profiles)) {
          state.appData = Object.assign({}, state.appData, parsed.appData);
          await saveAppState(true);
          updateProfileHeaderUI();
          renderProfilesModal();
          applyFiltersAndRenderList(false);
          showToast('Profils et favoris importés ✓');
        }
      } catch (_) {
        showToast('Fichier de sauvegarde JSON invalide');
      }
    });

    // Modale Pédale Bluetooth
    $('btn-pedal-config').addEventListener('click', () => {
      state.learningPedalSide = null;
      renderPedalModalUI();
      $('pedal-test-zone').textContent = 'Appuyez sur votre pédale gauche ou droite maintenant pour la tester…';
      $('modal-pedal').classList.remove('hidden');
    });
    $('btn-learn-prev').addEventListener('click', () => {
      state.learningPedalSide = 'prev';
      $('btn-learn-prev').textContent = '⏳ Appuyez sur la pédale…';
      $('pedal-test-zone').textContent = 'En attente : appuyez sur la pédale GAUCHE…';
    });
    $('btn-learn-next').addEventListener('click', () => {
      state.learningPedalSide = 'next';
      $('btn-learn-next').textContent = '⏳ Appuyez sur la pédale…';
      $('pedal-test-zone').textContent = 'En attente : appuyez sur la pédale DROITE…';
    });
    $('chk-tap-margins').addEventListener('change', (e) => {
      state.appData.pedal.tapMargins = e.target.checked;
      saveAppState(true);
    });
    $('btn-reset-pedal').addEventListener('click', () => {
      state.appData.pedal.prevKeys = [...DEFAULT_PEDAL_PREV];
      state.appData.pedal.nextKeys = [...DEFAULT_PEDAL_NEXT];
      saveAppState(true);
      renderPedalModalUI();
      showToast('Touches de pédale réinitialisées');
    });

    // Fermeture modales
    document.querySelectorAll('.btn-close-modal').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.learningPedalSide = null;
        $(btn.dataset.close).classList.add('hidden');
      });
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd && bd.id !== 'modal-unsaved') {
          state.learningPedalSide = null;
          bd.classList.add('hidden');
        }
      });
    });

    // Écoute clavier globale (Pédale Bluetooth)
    window.addEventListener('keydown', handleGlobalKeyDown);

    // Rotation d'écran tablette (Portrait <-> Paysage sur Samsung S7 FE)
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (!state.reader.isOpen) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => renderCurrentReaderPage(), 140);
    });

    // Ré-acquisition du Wake Lock au retour sur l'application
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.reader.isOpen) {
        acquireWakeLock();
      }
    });

    setupInkCanvasEvents();
  }

  /* -------------------- DÉMARRAGE DE L'APPLICATION -------------------- */
  async function boot() {
    bindUIEvents();
    await initOfflineCapabilities();

    try {
      state.db = await openDatabase();
      const storedState = await dbGet('kv', 'appState');
      if (storedState && Array.isArray(storedState.profiles) && storedState.profiles.length > 0) {
        state.appData = Object.assign({}, state.appData, storedState);
        state.appData.prefs = Object.assign({
          sPenOnly: true,
          fitMode: 'height',
          autoSaveOnExit: false,
          penColor: '#111827',
          penWidth: 0.0030,
          hlColor: '#facc15',
          hlWidth: 0.018
        }, storedState.prefs || {});
        state.appData.pedal = Object.assign({
          prevKeys: [...DEFAULT_PEDAL_PREV],
          nextKeys: [...DEFAULT_PEDAL_NEXT],
          tapMargins: true
        }, storedState.pedal || {});
      }

      const savedDir = await dbGet('kv', 'dirHandle');
      if (savedDir) {
        state.savedDirHandle = savedDir;
        const btnRec = $('btn-reconnect-folder');
        btnRec.textContent = `🔄 Réactiver "${savedDir.name}"`;
        btnRec.classList.remove('hidden');
      }
    } catch (err) {
      console.warn('IndexedDB non disponible:', err);
    }

    updateProfileHeaderUI();
    applyFiltersAndRenderList(false);
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
