/**
 * frontend/js/avatarManager.js
 * Unified Avatar Abstraction Layer supporting 3D VRM and 2.5D Live2D avatars.
 */

import { VrmManager } from './vrmManager.js?v=27';
import { Live2DManager } from './live2dManager.js?v=27';

export class AvatarManager {
  constructor(vrmCanvas, live2dCanvas, live2dPixiCanvas = null, options = {}) {
    this.vrmCanvas = vrmCanvas;
    this.live2dCanvas = live2dCanvas;
    this.live2dPixiCanvas = live2dPixiCanvas || (typeof document !== 'undefined' ? document.getElementById('live2d-pixi-canvas') : null);
    this.options = options;

    this.vrm = new VrmManager(this.vrmCanvas);
    this.live2d = new Live2DManager(this.live2dCanvas, this.live2dPixiCanvas);

    this.currentType = 'vrm'; // Default to 3D VRM
    this.lipSync = null;
    this.isCustomVrm = false;
    this.customVrmName = null;
    this.isCustomLive2D = false;
    this.customLive2DName = null;

    // Check saved avatar choice
    try {
      const saved = localStorage.getItem('yumi_avatar_type');
      if (saved === 'live2d') {
        this.currentType = 'live2d';
      } else {
        this.currentType = 'vrm';
      }
    } catch (e) { /* ignore */ }

    // Restore saved framing and vertical offset
    try {
      const savedY = localStorage.getItem('yumi_avatar_offset_y');
      if (savedY !== null) {
        const parsedY = parseFloat(savedY);
        if (!isNaN(parsedY)) {
          this.setAvatarOffsetY(parsedY);
        }
      }
      const savedCam = localStorage.getItem('yumi_camera_preset');
      if (savedCam) {
        this.setCameraPreset(savedCam);
      }
    } catch (e) { /* ignore */ }

    this._applyTypeVisibility();

    // Check if custom VRM was saved to display friendly title on loader
    try {
      const hasCustomInit = typeof localStorage !== 'undefined' && localStorage.getItem('yumi_has_custom_vrm') === 'true';
      const customInitName = typeof localStorage !== 'undefined' ? localStorage.getItem('yumi_custom_vrm_name') : null;
      if (hasCustomInit && this.currentType === 'vrm') {
        const loaderTitle = document.getElementById('avatar-loader-title');
        const loaderDetail = document.getElementById('avatar-loader-detail');
        if (loaderTitle) loaderTitle.textContent = 'Awakening Custom Avatar...';
        if (loaderDetail) loaderDetail.textContent = customInitName || 'Restoring saved 3D model';
      }
    } catch (_) {}

    // Load initial avatar model (checks IndexedDB cache first, then default model)
    this.loadInitialAvatar((pct, loaded, total) => {
      if (typeof this.options.onProgress === 'function') {
        this.options.onProgress(pct, loaded, total);
      }
    }).then(() => {
      if (typeof this.options.onLoaded === 'function') {
        this.options.onLoaded(this);
      }
    }).catch((e) => {
      console.warn('[AvatarManager] Initial load notice:', e);
      if (typeof this.options.onError === 'function') {
        this.options.onError(e);
      }
    });

    // Safety watchdog 1: ensure loader overlay is dismissed once model is ready
    setTimeout(() => {
      const loader = document.getElementById('avatar-loader');
      if (loader && !loader.classList.contains('hidden') && (this.vrm?.currentVrm || this.currentType === 'live2d')) {
        loader.classList.add('hidden');
      }
    }, 2000);

    // Safety watchdog 2: if network takes longer than 4s, provide explicit retry and fallback buttons
    setTimeout(() => {
      const loader = document.getElementById('avatar-loader');
      const actions = document.getElementById('avatar-loader-actions');
      const detail = document.getElementById('avatar-loader-detail');
      if (loader && !loader.classList.contains('hidden') && !this.vrm?.currentVrm && this.currentType !== 'live2d') {
        if (actions) actions.classList.remove('hidden');
        if (detail) detail.textContent = 'Network is taking longer than usual. You can wait, retry, or switch to 2.5D Live2D.';
      }
    }, 4500);

    // Safety watchdog 3: unconditionally fade out loader after 7.5s so user is NEVER permanently stuck
    setTimeout(() => {
      const loader = document.getElementById('avatar-loader');
      if (loader && !loader.classList.contains('hidden')) {
        console.warn('[AvatarManager] Auto-dismissing avatar loader after 7.5s safety timeout');
        loader.classList.add('hidden');
      }
    }, 7500);
  }

  // --- IndexedDB Caching for Large Models (VRM & Live2D) with Strict Timeouts & Auto-Close ---
  async getIdbCustomVrm() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      let settled = false;
      const done = (val, db = null) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeoutId);
          if (db) { try { db.close(); } catch (_) {} }
          resolve(val);
        }
      };
      // Give IDB sufficient time to fetch large model blobs from disk (12 seconds)
      const timeoutId = setTimeout(() => {
        console.warn('[AvatarManager] getIdbCustomVrm timed out after 12s');
        done(null);
      }, 12000);

      try {
        const req = indexedDB.open('yumi_assets_db', 1);
        req.onblocked = () => done(null);
        req.onerror = () => done(null);
        req.onupgradeneeded = (e) => {
          try {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('settings')) {
              db.createObjectStore('settings');
            }
          } catch (_) { done(null); }
        };
        req.onsuccess = (e) => {
          const db = e.target.result;
          try {
            if (!db.objectStoreNames.contains('settings')) return done(null, db);
            const tx = db.transaction('settings', 'readonly');
            tx.onabort = () => done(null, db);
            tx.onerror = () => done(null, db);
            const store = tx.objectStore('settings');
            const getBlob = store.get('custom_vrm_blob');
            const getName = store.get('custom_vrm_name');
            let blob = null;
            let name = '';
            let blobDone = false;
            let nameDone = false;
            const check = () => {
              if (blobDone && nameDone) {
                if (blob) done({ blob, name: name || 'custom.vrm' }, db);
                else done(null, db);
              }
            };
            getBlob.onsuccess = () => { blob = getBlob.result; blobDone = true; check(); };
            getBlob.onerror = () => { blobDone = true; check(); };
            getName.onsuccess = () => { name = getName.result || 'custom.vrm'; nameDone = true; check(); };
            getName.onerror = () => { nameDone = true; check(); };
            tx.oncomplete = () => {
              if (blob) done({ blob, name: name || 'custom.vrm' }, db);
              else done(null, db);
            };
          } catch (err) {
            done(null, db);
          }
        };
      } catch (e) {
        done(null);
      }
    });
  }

  async setIdbCustomVrm(blob, name) {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(false);
      let settled = false;
      const done = (val, db = null) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeoutId);
          if (db) { try { db.close(); } catch (_) {} }
          resolve(val);
        }
      };
      // Allow up to 30s to write large VRM files to disk
      const timeoutId = setTimeout(() => {
        console.warn('[AvatarManager] setIdbCustomVrm timed out after 30s');
        done(false);
      }, 30000);

      try {
        const req = indexedDB.open('yumi_assets_db', 1);
        req.onblocked = () => done(false);
        req.onerror = () => done(false);
        req.onupgradeneeded = (e) => {
          try {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('settings')) {
              db.createObjectStore('settings');
            }
          } catch (_) { done(false); }
        };
        req.onsuccess = (e) => {
          const db = e.target.result;
          try {
            const tx = db.transaction('settings', 'readwrite');
            tx.onabort = () => done(false, db);
            tx.onerror = () => done(false, db);
            const store = tx.objectStore('settings');
            store.put(blob, 'custom_vrm_blob');
            store.put(name, 'custom_vrm_name');
            tx.oncomplete = () => done(true, db);
          } catch (err) {
            done(false, db);
          }
        };
      } catch (e) {
        done(false);
      }
    });
  }

  async clearIdbCustomVrm() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(false);
      let settled = false;
      const done = (val, db = null) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeoutId);
          if (db) { try { db.close(); } catch (_) {} }
          resolve(val);
        }
      };
      const timeoutId = setTimeout(() => done(false), 1500);

      try {
        const req = indexedDB.open('yumi_assets_db', 1);
        req.onblocked = () => done(false);
        req.onerror = () => done(false);
        req.onsuccess = (e) => {
          const db = e.target.result;
          try {
            if (!db.objectStoreNames.contains('settings')) return done(true, db);
            const tx = db.transaction('settings', 'readwrite');
            tx.onabort = () => done(false, db);
            tx.onerror = () => done(false, db);
            const store = tx.objectStore('settings');
            store.delete('custom_vrm_blob');
            store.delete('custom_vrm_name');
            tx.oncomplete = () => done(true, db);
          } catch (err) {
            done(false, db);
          }
        };
      } catch (e) {
        done(false);
      }
    });
  }

  async getIdbCustomLive2DZip() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      let settled = false;
      const done = (val, db = null) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeoutId);
          if (db) { try { db.close(); } catch (_) {} }
          resolve(val);
        }
      };
      // Allow up to 12s on mobile devices for reading large model zip archives from disk
      const timeoutId = setTimeout(() => done(null), 12000);

      try {
        const req = indexedDB.open('yumi_assets_db', 1);
        req.onblocked = () => done(null);
        req.onerror = () => done(null);
        req.onsuccess = (e) => {
          const db = e.target.result;
          try {
            if (!db.objectStoreNames.contains('settings')) return done(null, db);
            const tx = db.transaction('settings', 'readonly');
            tx.onabort = () => done(null, db);
            tx.onerror = () => done(null, db);
            const store = tx.objectStore('settings');
            const getBlob = store.get('custom_live2d_zip_blob');
            const getName = store.get('custom_live2d_zip_name');
            let blob = null;
            let name = '';
            let blobDone = false;
            let nameDone = false;
            const check = () => {
              if (blobDone && nameDone) {
                if (blob) done({ blob, name: name || 'model.zip' }, db);
                else done(null, db);
              }
            };
            getBlob.onsuccess = () => { blob = getBlob.result; blobDone = true; check(); };
            getBlob.onerror = () => { blobDone = true; check(); };
            getName.onsuccess = () => { name = getName.result || 'model.zip'; nameDone = true; check(); };
            getName.onerror = () => { nameDone = true; check(); };
            tx.oncomplete = () => {
              if (blob) done({ blob, name: name || 'model.zip' }, db);
              else done(null, db);
            };
          } catch (err) {
            done(null, db);
          }
        };
      } catch (e) {
        done(null);
      }
    });
  }

  async setIdbCustomLive2DZip(blob, name) {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(false);
      let settled = false;
      const done = (val, db = null) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeoutId);
          if (db) { try { db.close(); } catch (_) {} }
          resolve(val);
        }
      };
      // Allow up to 30s to write large VRM files to disk
      const timeoutId = setTimeout(() => {
        console.warn('[AvatarManager] setIdbCustomVrm timed out after 30s');
        done(false);
      }, 30000);

      try {
        const req = indexedDB.open('yumi_assets_db', 1);
        req.onblocked = () => done(false);
        req.onerror = () => done(false);
        req.onsuccess = (e) => {
          const db = e.target.result;
          try {
            const tx = db.transaction('settings', 'readwrite');
            tx.onabort = () => done(false, db);
            tx.onerror = () => done(false, db);
            const store = tx.objectStore('settings');
            store.put(blob, 'custom_live2d_zip_blob');
            store.put(name, 'custom_live2d_zip_name');
            tx.oncomplete = () => done(true, db);
          } catch (err) {
            done(false, db);
          }
        };
      } catch (e) {
        done(false);
      }
    });
  }

  async clearIdbCustomLive2DZip() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(false);
      let settled = false;
      const done = (val, db = null) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeoutId);
          if (db) { try { db.close(); } catch (_) {} }
          resolve(val);
        }
      };
      const timeoutId = setTimeout(() => done(false), 1500);

      try {
        const req = indexedDB.open('yumi_assets_db', 1);
        req.onblocked = () => done(false);
        req.onerror = () => done(false);
        req.onsuccess = (e) => {
          const db = e.target.result;
          try {
            if (!db.objectStoreNames.contains('settings')) return done(true, db);
            const tx = db.transaction('settings', 'readwrite');
            tx.onabort = () => done(false, db);
            tx.onerror = () => done(false, db);
            const store = tx.objectStore('settings');
            store.delete('custom_live2d_zip_blob');
            store.delete('custom_live2d_zip_name');
            tx.oncomplete = () => done(true, db);
          } catch (err) {
            done(false, db);
          }
        };
      } catch (e) {
        done(false);
      }
    });
  }

  async loadInitialAvatar(onProgress = null) {
    const hasCustomStorage = typeof localStorage !== 'undefined' && localStorage.getItem('yumi_has_custom_vrm') === 'true';
    const savedCustomName = typeof localStorage !== 'undefined' ? localStorage.getItem('yumi_custom_vrm_name') : null;

    // 1. Check if user cached a custom VRM model in IndexedDB
    try {
      const cachedVrm = await this.getIdbCustomVrm();
      if (cachedVrm && cachedVrm.blob) {
        console.log('[AvatarManager] Loading persistent cached VRM from IndexedDB:', cachedVrm.name);
        try {
          const blobUrl = URL.createObjectURL(cachedVrm.blob);
          await this.vrm.loadVrmFromUrl(blobUrl, onProgress);
          this.isCustomVrm = true;
          this.customVrmName = cachedVrm.name;
          try {
            localStorage.setItem('yumi_has_custom_vrm', 'true');
            localStorage.setItem('yumi_custom_vrm_name', cachedVrm.name);
          } catch (_) {}
          if (this.currentType === 'vrm') {
            this.setAvatarType('vrm');
          }
          return { type: 'vrm', custom: true, name: cachedVrm.name };
        } catch (err) {
          console.warn('[AvatarManager] Cached custom VRM failed to load from blob, falling back to server/default:', err);
        }
      }
    } catch (e) {
      console.warn('[AvatarManager] IDB check error:', e);
    }

    // 2. Check if server has custom_avatar.vrm
    try {
      const serverCheck = await fetch('assets/models/custom_avatar.vrm', { method: 'HEAD' });
      if (serverCheck.ok) {
        console.log('[AvatarManager] Found custom avatar on server, loading assets/models/custom_avatar.vrm');
        await this.vrm.loadVrmFromUrl('assets/models/custom_avatar.vrm', onProgress);
        this.isCustomVrm = true;
        this.customVrmName = savedCustomName || 'custom_avatar.vrm';
        try {
          localStorage.setItem('yumi_has_custom_vrm', 'true');
          localStorage.setItem('yumi_custom_vrm_name', this.customVrmName);
        } catch (_) {}
        if (this.currentType === 'vrm') {
          this.setAvatarType('vrm');
        }
        // Cache to IDB asynchronously for instant subsequent boots
        fetch('assets/models/custom_avatar.vrm')
          .then(res => res.blob())
          .then(blob => this.setIdbCustomVrm(blob, this.customVrmName))
          .catch(() => {});
        return { type: 'vrm', custom: true, name: this.customVrmName };
      }
    } catch (_) {}

    // 3. Otherwise load default sample VRM
    try {
      localStorage.removeItem('yumi_has_custom_vrm');
      localStorage.removeItem('yumi_custom_vrm_name');
    } catch (_) {}
    await this.loadDefaultModel(onProgress);
    return { type: 'vrm', custom: false };
  }

  async loadDefaultModel(onProgress = null) {
    const defaultUrls = [
      'assets/models/avatar.vrm',
      'assets/models/4365276823721452582.vrm',
      'https://pixiv.github.io/three-vrm/packages/three-vrm/examples/models/VRM1_Constraint_Twist_Sample.vrm',
      'https://cdn.jsdelivr.net/gh/vrm-c/vrm-specification@master/samples/VRM1_Constraint_Twist_Sample.vrm'
    ];
    let loaded = false;
    let lastErr = null;
    for (const url of defaultUrls) {
      try {
        await this.loadVrmFromUrl(url, onProgress);
        console.log('[VRM] Successfully loaded avatar model from:', url);
        loaded = true;
        this.isCustomVrm = false;
        this.customVrmName = null;
        if (this.currentType === 'vrm') {
          this.setAvatarType('vrm');
        }
        break;
      } catch (e) {
        lastErr = e;
        console.warn('[VRM] Could not load VRM from:', url, e.message);
      }
    }
    if (!loaded) {
      throw lastErr || new Error('All default VRM model sources failed to load');
    }
  }

  async loadCustomVrm(file, onProgress = null) {
    if (!file) return;
    const blobUrl = URL.createObjectURL(file);
    const vrm = await this.vrm.loadVrmFromUrl(blobUrl, onProgress);
    try {
      await this.setIdbCustomVrm(file, file.name);
    } catch (e) {
      console.warn('[AvatarManager] IDB cache write notice:', e);
    }
    try {
      localStorage.setItem('yumi_has_custom_vrm', 'true');
      localStorage.setItem('yumi_custom_vrm_name', file.name);
    } catch (_) {}
    this.isCustomVrm = true;
    this.customVrmName = file.name;
    this.setAvatarType('vrm');
    return vrm;
  }

  async resetToDefaultVrm(onProgress = null) {
    try {
      await this.clearIdbCustomVrm();
    } catch (_) {}
    try {
      localStorage.removeItem('yumi_has_custom_vrm');
      localStorage.removeItem('yumi_custom_vrm_name');
    } catch (_) {}
    this.isCustomVrm = false;
    this.customVrmName = null;
    await this.loadDefaultModel(onProgress);
  }

  attachLipSync(lipSync) {
    this.lipSync = lipSync;
    this.vrm.attachLipSync(lipSync);
    this.live2d.attachLipSync(lipSync);
  }

  setAvatarType(type) {
    if (type !== 'vrm' && type !== 'live2d') return;
    this.currentType = type;
    try {
      localStorage.setItem('yumi_avatar_type', type);
    } catch (e) { /* ignore */ }

    this._applyTypeVisibility();
  }

  getAvatarType() {
    return this.currentType;
  }

  _applyTypeVisibility() {
    if (this.currentType === 'live2d') {
      this.vrmCanvas.style.display = 'none';
      if (this.live2d.isCustomModel && this.live2d.pixiCanvas) {
        this.live2d.pixiCanvas.style.display = 'block';
        this.live2dCanvas.style.display = 'none';
      } else {
        this.live2dCanvas.style.display = 'block';
        if (this.live2d.pixiCanvas) this.live2d.pixiCanvas.style.display = 'none';
      }
      this.live2d.start();
    } else {
      // VRM mode: display 3D canvas and stop 2D render loop
      this.vrmCanvas.style.display = 'block';
      this.live2dCanvas.style.display = 'none';
      if (this.live2d.pixiCanvas) this.live2d.pixiCanvas.style.display = 'none';
      this.live2d.stop();
      this.vrm._onResize();
    }
  }

  async loadLive2DFromZip(zipFile) {
    const res = await this.live2d.loadModelFromZip(zipFile);
    this.setAvatarType('live2d');
    return res;
  }

  async loadLive2DFromUrl(url) {
    const res = await this.live2d.loadModelFromUrl(url);
    this.setAvatarType('live2d');
    return res;
  }

  resetLive2DToProcedural() {
    this.live2d.resetToProcedural();
    this.setAvatarType('live2d');
  }

  setEmotion(emotion) {
    this.vrm.setEmotion(emotion);
    this.live2d.setEmotion(emotion);
  }

  setStatus(status) {
    this.vrm.setStatus(status);
    this.live2d.setStatus(status);
  }

  setState(status) {
    this.setStatus(status);
  }

  setExpressionValue(name, value) {
    this.vrm.setExpressionValue(name, value);
    this.live2d.setExpressionValue(name, value);
  }

  setCameraPreset(name) {
    this.vrm.setCameraPreset(name);
    this.live2d.setCameraPreset(name);
    try {
      localStorage.setItem('yumi_camera_preset', name);
    } catch (e) {}
  }

  setAvatarOffsetY(val) {
    this.vrm.setAvatarOffsetY(val);
    if (this.live2d) {
      this.live2d.setAvatarOffsetY(val);
    }
    try {
      localStorage.setItem('yumi_avatar_offset_y', String(val));
    } catch (e) {}
  }

  getAvatarOffsetY() {
    return this.vrm.getAvatarOffsetY();
  }

  async loadVrmFromUrl(url, onProgress = null) {
    const vrm = await this.vrm.loadVrmFromUrl(url, onProgress);
    this.setAvatarType('vrm');
    return vrm;
  }

  captureSnapshot(format = 'image/png') {
    if (this.currentType === 'live2d') {
      return this.live2d.captureSnapshot(format);
    }
    return this.vrm.captureSnapshot(format);
  }

  set onTouchReaction(cb) {
    this.vrm.onTouchReaction = cb;
    this.live2d.onTouchReaction = cb;
  }

  playGesture(name) {
    if (this.currentType === 'vrm') {
      this.vrm.playGesture(name);
    } else {
      this.live2d.setEmotion(name);
    }
  }

  get blinkEnabled() {
    return this.vrm.blinkEnabled;
  }

  set blinkEnabled(v) {
    this.vrm.blinkEnabled = Boolean(v);
  }

  get lookAtEnabled() {
    return this.vrm.lookAtEnabled;
  }

  set lookAtEnabled(v) {
    this.vrm.lookAtEnabled = Boolean(v);
  }

  get controls() {
    return this.vrm.controls;
  }

  testEmotion(name) {
    this.setEmotion(name);
  }

  testExpression(name, val = 1.0) {
    this.setExpressionValue(name, val);
  }

  testGesture(name) {
    this.playGesture(name);
  }

  playPose(poseId, hold = null) {
    if (this.currentType === 'vrm' && this.vrm) {
      return this.vrm.playPose(poseId, hold);
    }
    return null;
  }

  clearPose(duration = 0.5) {
    if (this.currentType === 'vrm' && this.vrm) {
      this.vrm.clearPose(duration);
    }
  }

  getAvailablePoses() {
    if (this.currentType === 'vrm' && this.vrm) {
      return this.vrm.getAvailablePoses();
    }
    return [];
  }

  get animationManager() {
    return this.vrm?.animationManager;
  }

  async loadVrma(urlOrFile, customName = '') {
    if (this.currentType === 'vrm' && this.vrm) {
      return await this.vrm.loadVrma(urlOrFile, customName);
    }
    return null;
  }

  playAnimationClip(clipOrName, duration = 0.5) {
    if (this.currentType === 'vrm' && this.vrm) {
      return this.vrm.playAnimationClip(clipOrName, duration);
    }
    return null;
  }

  stopAnimationClip(duration = 0.4) {
    if (this.currentType === 'vrm' && this.vrm) {
      this.vrm.stopAnimationClip(duration);
    }
  }

  getAvailableEmotions() {
    return this.vrm.getAvailableEmotions();
  }

  getAvailableGestures() {
    return this.vrm.getAvailableGestures();
  }

  getLoadedVrmaClips() {
    return this.vrm?.getLoadedVrmaClips() || [];
  }
}
