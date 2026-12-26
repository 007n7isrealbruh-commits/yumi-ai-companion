/**
 * frontend/js/live2dManager.js
 * High-performance 2.5D parametric anime avatar engine.
 *
 * Implements:
 * - Natural biological breathing & multi-harmonic idle sway
 * - Eye gaze tracking with vestibulo-ocular inertia
 * - Expressive emotional states (happy, angry, sad, surprised, embarrassed, neutral)
 * - Coordinated lip-sync mouth visemes and talking head gestures
 * - Organic eye blinking with Hermite cubic interpolation
 * - Interactive head pat & touch reactions
 * - Clean snapshot capture
 */

function smoothstep(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export class Live2DManager {
  constructor(canvas, pixiCanvas = null) {
    this.canvas = canvas;
    this.ctx = this.canvas.getContext('2d');
    this.pixiCanvas = pixiCanvas || (typeof document !== 'undefined' ? document.getElementById('live2d-pixi-canvas') : null);
    this.lipSync = null;

    // Feature toggles
    this.blinkEnabled = true;
    this.lookAtEnabled = true;

    // Kinematics & Tracking
    this.pointerNormalized = { x: 0, y: 0 };
    this.currentGaze = { x: 0, y: 0 };
    this.currentHeadAngle = { yaw: 0, pitch: 0, roll: 0 };

    // Idle Respiration & Sway
    this.clockTime = 0;
    this.breathTime = 0;

    // Blinking
    this.blinkTimer = 0;
    this.nextBlinkAt = 3.0;
    this.isBlinking = false;
    this.blinkProgress = 0;
    this.blinkDuration = 0.15;

    // Emotions & Expressions
    this.currentEmotion = 'neutral';
    this.blushIntensity = 0.15;
    this.targetBlush = 0.15;

    // Talking & Lip Sync
    this.status = 'idle';
    this.mouthOpen = 0;
    this.talkingNod = 0;
    this.talkingWeight = 0;

    // Touch
    this.onTouchReaction = null;

    // Active visibility
    this.active = false;

    // PixiJS Custom Live2D Model State
    this.pixiApp = null;
    this.pixiModel = null;
    this.isCustomModel = false;
    this.motionsList = [];
    this._autoMotionInterval = null;

    // Camera Framing Preset (Portrait / Waist / Full)
    this.cameraPreset = 'waist';
    this.targetCamScale = 1.0;
    this.currentCamScale = 1.0;
    this.targetCamOffsetY = 0;
    this.currentCamOffsetY = 0;
    const savedY = typeof localStorage !== 'undefined' ? localStorage.getItem('yumi_vrm_y_offset') : null;
    this.avatarOffsetY = savedY !== null ? parseFloat(savedY) || 0 : 0;

    this._initListeners();
    this._onResize();
  }

  setCameraPreset(name) {
    this.cameraPreset = name;
    if (name === 'portrait') {
      this.targetCamScale = 1.38;
      this.targetCamOffsetY = 85;
    } else if (name === 'full') {
      this.targetCamScale = 0.78;
      this.targetCamOffsetY = -50;
    } else {
      // 'waist' default
      this.targetCamScale = 1.0;
      this.targetCamOffsetY = 0;
    }
    if (this.isCustomModel) {
      this._layoutPixiModel();
    }
  }

  attachLipSync(lipSync) {
    this.lipSync = lipSync;
  }

  start() {
    this.active = true;
    if (this.isCustomModel) {
      if (this.pixiCanvas) this.pixiCanvas.style.display = 'block';
      if (this.canvas) this.canvas.style.display = 'none';
      this._layoutPixiModel();
    } else {
      if (this.canvas) this.canvas.style.display = 'block';
      if (this.pixiCanvas) this.pixiCanvas.style.display = 'none';
    }
    this._animate();
  }

  stop() {
    this.active = false;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (this.pixiCanvas) this.pixiCanvas.style.display = 'none';
  }

  // --- Custom Live2D Archive (.zip) Loader ---

  _ensurePixiApp() {
    if (!this.pixiCanvas) {
      this.pixiCanvas = document.getElementById('live2d-pixi-canvas') || this.canvas;
    }
    if (!this.pixiApp && this.pixiCanvas) {
      const dpr = Math.max(window.devicePixelRatio || 1, 2);
      this.pixiApp = new window.PIXI.Application({
        view: this.pixiCanvas,
        autoStart: true,
        backgroundAlpha: 0,
        resizeTo: window,
        resolution: dpr,
        autoDensity: true,
        antialias: true,
        powerPreference: 'high-performance',
      });
    }
    return this.pixiApp;
  }

  _setupZipLoader() {
    if (!window.PIXI || !window.PIXI.live2d || !window.JSZip) return;
    const { ZipLoader, Live2DFactory } = window.PIXI.live2d;
    if (ZipLoader._configuredWithJSZip) return;

    const normalizeArchivePath = (p) => {
      if (!p) return '';
      return p.replace(/\\/g, '/').replace(/^\.?\//, '').trim();
    };

    const isJunkArchivePath = (p) => {
      const norm = normalizeArchivePath(p).toLowerCase();
      return (
        norm.startsWith('__macosx/') ||
        norm.includes('/._') ||
        norm.startsWith('._') ||
        norm.endsWith('.ds_store') ||
        norm.endsWith('thumbs.db') ||
        norm.endsWith('desktop.ini')
      );
    };

    const findArchiveEntry = (reader, targetPath) => {
      const cleanTarget = normalizeArchivePath(targetPath);
      // 1. Direct lookup
      let f = reader.file(cleanTarget);
      if (f) return { entry: f, path: cleanTarget };

      // 2. Lookup with Windows backslashes
      f = reader.file(cleanTarget.replace(/\//g, '\\'));
      if (f) return { entry: f, path: cleanTarget };

      // 3. URL-decoded lookup
      try {
        const decoded = decodeURIComponent(cleanTarget);
        f = reader.file(decoded) || reader.file(decoded.replace(/\//g, '\\'));
        if (f) return { entry: f, path: cleanTarget };
      } catch (e) {}

      // 4. Case-insensitive & normalized search across all entries
      const targetLower = cleanTarget.toLowerCase();
      const targetBase = targetLower.split('/').pop();
      let candidateByBase = null;

      for (const entryName in reader.files) {
        const entry = reader.files[entryName];
        if (entry.dir) continue;
        const norm = normalizeArchivePath(entryName);
        if (isJunkArchivePath(norm)) continue;

        if (norm.toLowerCase() === targetLower) {
          return { entry, path: norm };
        }
        if (!candidateByBase && (norm.toLowerCase().endsWith('/' + targetBase) || norm.toLowerCase() === targetBase)) {
          candidateByBase = { entry, path: norm };
        }
      }
      return candidateByBase;
    };

    ZipLoader.zipReader = async (data) => {
      const zip = new window.JSZip();
      return await zip.loadAsync(data);
    };

    ZipLoader.getFilePaths = async (reader) => {
      const paths = [];
      reader.forEach((relPath, file) => {
        if (!file.dir) {
          const norm = normalizeArchivePath(relPath);
          if (!isJunkArchivePath(norm)) {
            paths.push(norm);
          }
        }
      });
      return paths;
    };

    ZipLoader.readText = async (reader, path) => {
      const found = findArchiveEntry(reader, path);
      if (!found || !found.entry) {
        throw new Error(`Settings file not found in archive: ${path}`);
      }
      let text = await found.entry.async('text');
      if (text.charCodeAt(0) === 0xFEFF) {
        text = text.slice(1);
      }
      return text;
    };

    ZipLoader.getFiles = async (reader, paths) => {
      return Promise.all(
        paths.map(async (p) => {
          const found = findArchiveEntry(reader, p);
          const f = found ? found.entry : null;
          if (!f) {
            console.warn('[ZipLoader] File not found in zip archive:', p);
          }
          const blob = f ? await f.async('blob') : new Blob([]);
          const fileName = p.split('/').pop() || 'file';
          const file = new File([blob], fileName);
          Object.defineProperty(file, 'webkitRelativePath', {
            value: p,
            writable: true,
            configurable: true,
          });
          return file;
        })
      );
    };

    // Override ZipLoader.createSettings with smart schema repair and loose asset synthesis
    ZipLoader.createSettings = async (reader) => {
      const filePaths = await ZipLoader.getFilePaths(reader);
      const res = await this._findOrSynthesizeSettings(reader, filePaths);
      if (!res || !res.settingsJSON) {
        throw new Error('Could not find or synthesize a valid Live2D model settings file from the archive.');
      }
      const runtime = Live2DFactory.findRuntime(res.settingsJSON);
      if (!runtime) {
        throw new Error('Live2D runtime cannot parse settings JSON (not a valid Cubism 2 or Cubism 4 model).');
      }
      return runtime.createModelSettings(res.settingsJSON);
    };

    // Override ZipLoader.unzip with fuzzy path resolution so case/subfolder differences never cause missing file errors
    ZipLoader.unzip = async (reader, settings) => {
      const definedFiles = settings.getDefinedFiles();
      const files = [];

      for (const definedFile of definedFiles) {
        const resolved = window.PIXI.utils.url.resolve(settings.url, definedFile);
        const actualPath = normalizeArchivePath(decodeURI(resolved));
        const cleanDefined = normalizeArchivePath(decodeURI(definedFile));

        const found = findArchiveEntry(reader, actualPath) || findArchiveEntry(reader, cleanDefined);
        if (found && found.entry) {
          const blob = await found.entry.async('blob');
          const fileName = actualPath.split('/').pop() || 'file';
          const file = new File([blob], fileName);
          // Set webkitRelativePath to the exact actualPath expected by FileLoader
          Object.defineProperty(file, 'webkitRelativePath', {
            value: actualPath,
            writable: true,
            configurable: true,
          });
          files.push(file);
        } else {
          console.warn('[ZipLoader] Defined file in settings not found in archive (optional?):', definedFile, '->', actualPath);
        }
      }

      return files;
    };

    ZipLoader.releaseReader = () => {};
    ZipLoader._configuredWithJSZip = true;
  }

  async _findOrSynthesizeSettings(reader, filePaths) {
    const { Live2DFactory } = window.PIXI.live2d;
    const allPaths = filePaths.slice();

    const normalizeArchivePath = (p) => {
      if (!p) return '';
      return p.replace(/\\/g, '/').replace(/^\.?\//, '').trim();
    };

    const isJunkArchivePath = (p) => {
      const norm = normalizeArchivePath(p).toLowerCase();
      return (
        norm.startsWith('__macosx/') ||
        norm.includes('/._') ||
        norm.startsWith('._') ||
        norm.endsWith('.ds_store') ||
        norm.endsWith('thumbs.db') ||
        norm.endsWith('desktop.ini')
      );
    };

    const findArchiveEntry = (r, targetPath) => {
      const cleanTarget = normalizeArchivePath(targetPath);
      let f = r.file(cleanTarget);
      if (f) return { entry: f, path: cleanTarget };
      f = r.file(cleanTarget.replace(/\//g, '\\'));
      if (f) return { entry: f, path: cleanTarget };
      try {
        const decoded = decodeURIComponent(cleanTarget);
        f = r.file(decoded) || r.file(decoded.replace(/\//g, '\\'));
        if (f) return { entry: f, path: cleanTarget };
      } catch (e) {}

      const targetLower = cleanTarget.toLowerCase();
      const targetBase = targetLower.split('/').pop();
      let candidateByBase = null;

      for (const entryName in r.files) {
        const entry = r.files[entryName];
        if (entry.dir) continue;
        const norm = normalizeArchivePath(entryName);
        if (isJunkArchivePath(norm)) continue;
        if (norm.toLowerCase() === targetLower) return { entry, path: norm };
        if (!candidateByBase && (norm.toLowerCase().endsWith('/' + targetBase) || norm.toLowerCase() === targetBase)) {
          candidateByBase = { entry, path: norm };
        }
      }
      return candidateByBase;
    };

    // Candidate JSON settings files
    const candidates = allPaths.filter(p => {
      const l = p.toLowerCase();
      return (
        l.endsWith('.model3.json') ||
        l.endsWith('.model.json') ||
        (l.endsWith('.json') &&
          !l.endsWith('.physics3.json') &&
          !l.endsWith('.pose3.json') &&
          !l.endsWith('.motion3.json') &&
          !l.endsWith('.cdi3.json') &&
          !l.endsWith('.exp3.json') &&
          !l.endsWith('.userdata3.json'))
      );
    }).sort((a, b) => {
      const aM = a.toLowerCase().endsWith('.model3.json') || a.toLowerCase().endsWith('.model.json');
      const bM = b.toLowerCase().endsWith('.model3.json') || b.toLowerCase().endsWith('.model.json');
      if (aM && !bM) return -1;
      if (!aM && bM) return 1;
      return a.split('/').length - b.split('/').length;
    });

    for (const candidatePath of candidates) {
      try {
        const found = findArchiveEntry(reader, candidatePath);
        if (!found || !found.entry) continue;
        let text = await found.entry.async('text');
        if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object') continue;

        const settingsDir = candidatePath.includes('/') ? candidatePath.slice(0, candidatePath.lastIndexOf('/') + 1) : '';

        // 1. Repair / Validate Cubism 4 Schema
        const fr = parsed.FileReferences || parsed.fileReferences || parsed.file_references || {};
        let moc = fr.Moc || fr.moc || parsed.Moc || parsed.moc;
        let textures = fr.Textures || fr.textures || parsed.Textures || parsed.textures;

        if (moc || textures || parsed.Version === 3 || parsed.version === 3) {
          if (typeof moc !== 'string') {
            const mocs = allPaths.filter(p => p.toLowerCase().endsWith('.moc3') && !isJunkArchivePath(p));
            const match = mocs.find(p => p.startsWith(settingsDir)) || mocs[0];
            if (match) moc = match.startsWith(settingsDir) ? match.slice(settingsDir.length) : match;
          }
          if (Array.isArray(textures)) {
            textures = textures.map(item => {
              if (typeof item === 'string') return item;
              if (item && typeof item === 'object') return item.File || item.file || item.Path || item.path || item.url || '';
              return '';
            }).filter(Boolean);
          }
          if (!Array.isArray(textures) || textures.length === 0) {
            const pngs = allPaths.filter(p => p.toLowerCase().endsWith('.png') && !isJunkArchivePath(p) && !p.toLowerCase().includes('icon'));
            const inDir = pngs.filter(p => p.startsWith(settingsDir));
            textures = (inDir.length > 0 ? inDir : pngs).map(p => p.startsWith(settingsDir) ? p.slice(settingsDir.length) : p);
          }

          if (typeof moc === 'string' && Array.isArray(textures) && textures.length > 0) {
            parsed.Version = parsed.Version || parsed.version || 3;
            parsed.FileReferences = {
              ...fr,
              Moc: moc.replace(/\\/g, '/'),
              Textures: textures.map(t => String(t).replace(/\\/g, '/')),
            };
            if (fr.physics || fr.Physics) parsed.FileReferences.Physics = (fr.Physics || fr.physics).replace(/\\/g, '/');
            if (fr.pose || fr.Pose) parsed.FileReferences.Pose = (fr.Pose || fr.pose).replace(/\\/g, '/');
            if (fr.displayInfo || fr.DisplayInfo) parsed.FileReferences.DisplayInfo = (fr.DisplayInfo || fr.displayInfo).replace(/\\/g, '/');

            // Normalize motion file paths
            if (fr.Motions || fr.motions) {
              const motions = fr.Motions || fr.motions;
              if (typeof motions === 'object' && motions !== null) {
                for (const grp in motions) {
                  if (Array.isArray(motions[grp])) {
                    motions[grp].forEach(m => {
                      if (m && typeof m.File === 'string') m.File = m.File.replace(/\\/g, '/');
                      if (m && typeof m.file === 'string') {
                        m.File = m.file.replace(/\\/g, '/');
                        delete m.file;
                      }
                    });
                  }
                }
                parsed.FileReferences.Motions = motions;
              }
            }

            // Normalize expression file paths
            if (fr.Expressions || fr.expressions) {
              const exps = fr.Expressions || fr.expressions;
              if (Array.isArray(exps)) {
                exps.forEach(exp => {
                  if (exp && typeof exp.File === 'string') exp.File = exp.File.replace(/\\/g, '/');
                  if (exp && typeof exp.file === 'string') {
                    exp.File = exp.file.replace(/\\/g, '/');
                    delete exp.file;
                  }
                });
                parsed.FileReferences.Expressions = exps;
              }
            }

            parsed.url = candidatePath;
            if (Live2DFactory.findRuntime(parsed)) {
              console.log('[Live2D] Discovered and validated Cubism 4 settings:', candidatePath);
              return { settingsJSON: parsed, path: candidatePath };
            }
          }
        }

        // 2. Repair / Validate Cubism 2 Schema
        let model2 = parsed.model || parsed.Model;
        let textures2 = parsed.textures || parsed.Textures;
        if (model2 || textures2 || parsed.model_path) {
          if (typeof model2 !== 'string') {
            const mocs = allPaths.filter(p => p.toLowerCase().endsWith('.moc') && !p.toLowerCase().endsWith('.moc3') && !isJunkArchivePath(p));
            const match = mocs.find(p => p.startsWith(settingsDir)) || mocs[0];
            if (match) model2 = match.startsWith(settingsDir) ? match.slice(settingsDir.length) : match;
          }
          if (Array.isArray(textures2)) {
            textures2 = textures2.map(item => {
              if (typeof item === 'string') return item;
              if (item && typeof item === 'object') return item.File || item.file || '';
              return '';
            }).filter(Boolean);
          }
          if (!Array.isArray(textures2) || textures2.length === 0) {
            const pngs = allPaths.filter(p => p.toLowerCase().endsWith('.png') && !isJunkArchivePath(p));
            const inDir = pngs.filter(p => p.startsWith(settingsDir));
            textures2 = (inDir.length > 0 ? inDir : pngs).map(p => p.startsWith(settingsDir) ? p.slice(settingsDir.length) : p);
          }
          if (typeof model2 === 'string' && Array.isArray(textures2) && textures2.length > 0) {
            parsed.model = model2.replace(/\\/g, '/');
            parsed.textures = textures2.map(t => String(t).replace(/\\/g, '/'));
            parsed.url = candidatePath;
            if (Live2DFactory.findRuntime(parsed)) {
              console.log('[Live2D] Discovered and validated Cubism 2 settings:', candidatePath);
              return { settingsJSON: parsed, path: candidatePath };
            }
          }
        }
      } catch (err) {
        console.warn('[Live2D] Candidate inspection notice for', candidatePath, err);
      }
    }

    // 3. Auto-Synthesize Settings if Only Loose Assets (.moc3 / .moc + .png) Exist
    const moc3 = allPaths.find(p => p.toLowerCase().endsWith('.moc3') && !isJunkArchivePath(p));
    if (moc3) {
      const dir = moc3.includes('/') ? moc3.slice(0, moc3.lastIndexOf('/') + 1) : '';
      const pngs = allPaths.filter(p => p.toLowerCase().endsWith('.png') && !isJunkArchivePath(p) && !p.toLowerCase().includes('icon'));
      if (pngs.length > 0) {
        const relMoc = moc3.slice(dir.length);
        const relPngs = pngs.map(p => p.startsWith(dir) ? p.slice(dir.length) : p);
        const synthJSON = {
          Version: 3,
          FileReferences: {
            Moc: relMoc.replace(/\\/g, '/'),
            Textures: relPngs.map(p => p.replace(/\\/g, '/')),
          },
          url: dir + 'model.model3.json',
        };
        const phys = allPaths.find(p => p.toLowerCase().endsWith('.physics3.json') && !isJunkArchivePath(p));
        if (phys) synthJSON.FileReferences.Physics = phys.startsWith(dir) ? phys.slice(dir.length) : phys;
        const pose = allPaths.find(p => p.toLowerCase().endsWith('.pose3.json') && !isJunkArchivePath(p));
        if (pose) synthJSON.FileReferences.Pose = pose.startsWith(dir) ? pose.slice(dir.length) : pose;

        if (Live2DFactory.findRuntime(synthJSON)) {
          console.log('[Live2D] Auto-synthesized Cubism 4 settings from loose assets:', synthJSON);
          return { settingsJSON: synthJSON, path: synthJSON.url, synthesized: true };
        }
      }
    }

    const moc2 = allPaths.find(p => p.toLowerCase().endsWith('.moc') && !p.toLowerCase().endsWith('.moc3') && !isJunkArchivePath(p));
    if (moc2) {
      const dir = moc2.includes('/') ? moc2.slice(0, moc2.lastIndexOf('/') + 1) : '';
      const pngs = allPaths.filter(p => p.toLowerCase().endsWith('.png') && !isJunkArchivePath(p));
      if (pngs.length > 0) {
        const relMoc = moc2.slice(dir.length);
        const relPngs = pngs.map(p => p.startsWith(dir) ? p.slice(dir.length) : p);
        const synthJSON = {
          model: relMoc.replace(/\\/g, '/'),
          textures: relPngs.map(p => p.replace(/\\/g, '/')),
          url: dir + 'model.model.json',
        };
        if (Live2DFactory.findRuntime(synthJSON)) {
          console.log('[Live2D] Auto-synthesized Cubism 2 settings from loose assets:', synthJSON);
          return { settingsJSON: synthJSON, path: synthJSON.url, synthesized: true };
        }
      }
    }

    return null;
  }

  async loadModelFromZip(zipFile) {
    if (!window.PIXI || !window.PIXI.live2d || !window.JSZip) {
      throw new Error('Live2D runtime libraries (PixiJS / JSZip) not loaded yet. Check internet connection.');
    }

    this._setupZipLoader();
    const { Live2DFactory, Live2DModel, ZipLoader } = window.PIXI.live2d;

    // Prepare File object ensuring lowercase .zip extension as required by pixi-live2d-display
    let fileObj = zipFile;
    if (!(fileObj instanceof File)) {
      fileObj = new File([zipFile], 'custom_avatar.zip', { type: 'application/zip' });
    } else if (!fileObj.name.toLowerCase().endsWith('.zip')) {
      fileObj = new File([fileObj], fileObj.name + '.zip', { type: 'application/zip' });
    } else if (!fileObj.name.endsWith('.zip')) {
      fileObj = new File([fileObj], fileObj.name.replace(/\.zip$/i, '.zip'), { type: 'application/zip' });
    }

    // Inspect archive contents with JSZip to detect or synthesize model settings
    const jszip = new window.JSZip();
    const archive = await jszip.loadAsync(fileObj);
    const archivePaths = await ZipLoader.getFilePaths(archive);

    const detected = await this._findOrSynthesizeSettings(archive, archivePaths);
    if (!detected || !detected.settingsJSON) {
      const hasEditorFiles = archivePaths.some(p => p.toLowerCase().endsWith('.cmo3') || p.toLowerCase().endsWith('.can3'));
      const hasMoc = archivePaths.some(p => p.toLowerCase().endsWith('.moc3') || p.toLowerCase().endsWith('.moc'));
      if (hasEditorFiles && !hasMoc) {
        throw new Error(
          'This zip contains Live2D Cubism Editor project files (.cmo3/.can3), not runtime model files. In Cubism Editor, choose "File > Export for Runtime > Export moc3 file" to create the required .model3.json runtime package.'
        );
      }
      throw new Error(
        'Could not find a valid Live2D model settings file (.model3.json / .model.json) or valid loose model assets (.moc3/.moc and textures) in this archive. Please ensure your zip includes runtime files.'
      );
    }

    const runtime = Live2DFactory.findRuntime(detected.settingsJSON);
    if (!runtime) {
      throw new Error('Live2D runtime cannot process this model schema. Please ensure the model was exported for Cubism 2.1 or Cubism 3/4.');
    }

    // Pre-create settings and attach directly to the file array
    const settings = runtime.createModelSettings(detected.settingsJSON);
    const fileSource = [fileObj];
    fileSource.settings = settings;

    this._ensurePixiApp();

    if (this.pixiModel && this.pixiApp) {
      this.pixiApp.stage.removeChild(this.pixiModel);
      try { this.pixiModel.destroy(); } catch (e) {}
      this.pixiModel = null;
    }

    console.log('[Live2D] Loading model archive:', fileObj.name, 'Settings path:', detected.path, 'Synthesized:', !!detected.synthesized);
    // pixi-live2d-display ZipLoader strictly requires an Array with a single File: [fileObj]
    const model = await Live2DModel.from(fileSource, { autoInteract: true });
    return this._attachPixiModel(model);
  }

  async loadModelFromUrl(url) {
    if (!window.PIXI || !window.PIXI.live2d) {
      throw new Error('Live2D runtime libraries (PixiJS) not loaded yet. Check internet connection.');
    }

    const { Live2DModel } = window.PIXI.live2d;

    this._ensurePixiApp();

    console.log('[Live2D] Loading model from URL:', url);
    const model = await Live2DModel.from(url, { autoInteract: true });
    return this._attachPixiModel(model);
  }

  _attachPixiModel(model) {
    if (this.pixiModel && this.pixiApp) {
      this.pixiApp.stage.removeChild(this.pixiModel);
      try { this.pixiModel.destroy(); } catch (e) {}
      this.pixiModel = null;
    }

    this.pixiModel = model;
    this.pixiApp.stage.addChild(model);
    this.isCustomModel = true;

    // Enable hit reactions
    model.interactive = true;
    try {
      model.on('hit', (hitAreas) => {
        const isHead = Array.isArray(hitAreas) && hitAreas.some(h => /head|face/i.test(h));
        if (isHead) {
          this.triggerHeadReaction();
        } else {
          this.triggerBodyReaction();
        }
      });
    } catch (e) {}

    // Hook parameter updates into beforeModelUpdate so motions do not overwrite them
    if (model.internalModel) {
      try {
        model.internalModel.on('beforeModelUpdate', () => {
          this._applyCustomModelParameters();
        });
      } catch (e) {}
    }

    this._layoutPixiModel();

    // Discover motion definitions inside model
    this.motionsList = [];
    const motionDefs = model.internalModel?.motionManager?.definitions || {};
    for (const group of Object.keys(motionDefs)) {
      const list = motionDefs[group];
      if (Array.isArray(list)) {
        list.forEach((_, idx) => this.motionsList.push({ group, index: idx }));
      }
    }

    // Play initial motion & setup cyclic idle gestures
    this.playRandomMotion();
    this._startAutoMotionLoop();

    if (this.pixiCanvas) this.pixiCanvas.style.display = 'block';
    if (this.canvas) this.canvas.style.display = 'none';

    return { model, motions: this.motionsList };
  }

  resetToProcedural() {
    if (this.pixiModel && this.pixiApp) {
      this.pixiApp.stage.removeChild(this.pixiModel);
      try { this.pixiModel.destroy(); } catch (e) {}
      this.pixiModel = null;
    }
    this.isCustomModel = false;
    this.motionsList = [];
    clearInterval(this._autoMotionInterval);
    if (this.pixiCanvas) this.pixiCanvas.style.display = 'none';
    if (this.canvas) this.canvas.style.display = 'block';
  }

  playMotion(group, index = 0) {
    if (!this.pixiModel) return;
    try {
      this.pixiModel.motion(group, index);
    } catch (e) {
      console.warn('[Live2D] Motion playback warning:', e);
    }
  }

  playRandomMotion() {
    if (!this.pixiModel || this.motionsList.length === 0) return;
    const randomMotion = this.motionsList[Math.floor(Math.random() * this.motionsList.length)];
    this.playMotion(randomMotion.group, randomMotion.index);
  }

  _startAutoMotionLoop() {
    clearInterval(this._autoMotionInterval);
    this._autoMotionInterval = setInterval(() => {
      if (this.active && this.isCustomModel && this.pixiModel && this.status === 'idle') {
        const idleMotion = this.motionsList.find(m => m.group.toLowerCase().includes('idle'));
        if (idleMotion) {
          this.playMotion(idleMotion.group, idleMotion.index);
        } else if (Math.random() < 0.35) {
          this.playRandomMotion();
        }
      }
    }, 6500);
  }

  _layoutPixiModel() {
    if (!this.pixiModel || !this.pixiApp) return;
    const w = window.innerWidth;
    const h = window.innerHeight;

    // Base Live2D Cubism model dimensions (Hiyori canvas is 2048x2048)
    const baseH = 2048;
    const baseW = 2048;

    let scale = 1.0;
    let anchorY = 0.28;
    let screenY = h * 0.38;

    if (this.cameraPreset === 'portrait') {
      // Close up: focus on face and upper chest
      anchorY = 0.20;
      screenY = h * 0.42;
      scale = (h / baseH) * 1.55;
    } else if (this.cameraPreset === 'full') {
      // Full body: shows full model from head to shoes
      anchorY = 0.48;
      screenY = h * 0.50;
      scale = Math.min((w / baseW) * 0.95, (h / baseH) * 0.88);
    } else {
      // 'waist' default: upper body, head to waist, beautifully framed
      anchorY = 0.28;
      screenY = h * 0.38;
      scale = (h / baseH) * 1.15;
    }

    // Apply manual Y offset if user adjusted slider in settings
    screenY -= (this.avatarOffsetY * 250);

    if (this.pixiModel.anchor?.set) {
      this.pixiModel.anchor.set(0.5, anchorY);
    }
    this.pixiModel.scale.set(scale);
    this.pixiModel.x = w * 0.5;
    this.pixiModel.y = screenY;
  }

  setAvatarOffsetY(val) {
    this.avatarOffsetY = parseFloat(val) || 0;
    if (this.pixiModel) {
      this._layoutPixiModel();
    }
  }

  _initListeners() {
    window.addEventListener('resize', () => this._onResize());

    window.addEventListener('mousemove', (e) => {
      this.pointerNormalized.x = (e.clientX / window.innerWidth) * 2 - 1;
      this.pointerNormalized.y = -(e.clientY / window.innerHeight) * 2 + 1;
    });

    window.addEventListener('touchmove', (e) => {
      if (e.touches.length > 0) {
        const t = e.touches[0];
        this.pointerNormalized.x = (t.clientX / window.innerWidth) * 2 - 1;
        this.pointerNormalized.y = -(t.clientY / window.innerHeight) * 2 + 1;
      }
    }, { passive: true });

    const handleTouchOrClick = (clientX, clientY) => {
      if (!this.active) return;
      const coords = { clientX, clientY };
      const clickY = clientY / window.innerHeight;
      if (clickY < 0.45) {
        this.triggerHeadReaction(coords);
      } else {
        this.triggerBodyReaction(coords);
      }
    };

    this.canvas.addEventListener('click', (e) => handleTouchOrClick(e.clientX, e.clientY));

    if (this.pixiCanvas) {
      this.pixiCanvas.addEventListener('click', (e) => handleTouchOrClick(e.clientX, e.clientY));
      this.pixiCanvas.addEventListener('touchend', (e) => {
        if (e.changedTouches && e.changedTouches.length > 0) {
          const t = e.changedTouches[0];
          handleTouchOrClick(t.clientX, t.clientY);
        }
      });
    }
  }

  triggerHeadReaction(coords = null) {
    this.targetBlush = 0.95;
    this.currentEmotion = 'embarrassed';
    if (this.onTouchReaction) this.onTouchReaction('head', coords);
    const headMotion = this.motionsList.find((m) => /tap.*body|tap|flick/i.test(m.group));
    if (headMotion) {
      this.playMotion(headMotion.group, headMotion.index);
    } else {
      this.playRandomMotion();
    }
  }

  triggerBodyReaction(coords = null) {
    if (this.onTouchReaction) this.onTouchReaction('body', coords);
    const bodyMotion = this.motionsList.find((m) => /body|tap/i.test(m.group));
    if (bodyMotion) {
      this.playMotion(bodyMotion.group, bodyMotion.index);
    } else {
      this.playRandomMotion();
    }
  }

  _onResize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = window.innerWidth * dpr;
    this.canvas.height = window.innerHeight * dpr;
    this.ctx.scale(dpr, dpr);
    if (this.isCustomModel) {
      this._layoutPixiModel();
    }
  }

  setEmotion(emotion) {
    this.currentEmotion = emotion;
    if (this.isCustomModel && this.pixiModel) {
      try {
        this.pixiModel.expression(emotion);
      } catch (e) {}
      const matched = this.motionsList.find((m) => m.group.toLowerCase().includes(emotion.toLowerCase()));
      if (matched) {
        this.playMotion(matched.group, matched.index);
      }
    }
    if (emotion === 'embarrassed' || emotion === 'flustered') {
      this.targetBlush = 0.95;
    } else if (emotion === 'happy') {
      this.targetBlush = 0.55;
    } else if (emotion === 'angry') {
      this.targetBlush = 0.4;
    } else {
      this.targetBlush = 0.15;
    }
  }

  setStatus(status) {
    this.status = status;
    if (this.isCustomModel && this.pixiModel) {
      if (status === 'talking') {
        const talkMotion = this.motionsList.find((m) => m.group.toLowerCase().includes('tap') || m.group.toLowerCase().includes('talk'));
        if (talkMotion) this.playMotion(talkMotion.group, talkMotion.index);
      }
    }
  }

  setExpressionValue(name, value) {
    if (name === 'blink') {
      this.blinkProgress = value;
    } else if (name === 'aa' || name === 'ih' || name === 'ou' || name === 'ee' || name === 'oh') {
      if (this.isCustomModel && this.pixiModel) {
        const core = this.pixiModel.internalModel?.coreModel;
        if (core) {
          const val = Math.min(1.0, value * 1.5);
          try {
            if (typeof core.setParamFloat === 'function') core.setParamFloat('ParamMouthOpenY', val);
            else if (typeof core.setParameterValueById === 'function') core.setParameterValueById('ParamMouthOpenY', val);
          } catch (e) {}
        }
      }
    }
  }

  captureSnapshot(format = 'image/png') {
    try {
      if (this.isCustomModel && this.pixiApp) {
        return this.pixiApp.renderer.extract.canvas(this.pixiApp.stage).toDataURL(format);
      }
      return this.canvas.toDataURL(format);
    } catch (e) {
      console.error('Failed to capture Live2D snapshot:', e);
      return null;
    }
  }

  // --- Animation loop ---
  _animate() {
    if (!this.active) return;
    requestAnimationFrame(() => this._animate());

    const delta = 0.016; // ~60fps step
    this.clockTime += delta;
    this.breathTime += delta;

    // Critical: Update LipSync engine in lockstep so speech volume and telemetry are calculated
    if (this.lipSync) {
      this.lipSync.update(delta);
    }

    this._update(delta);
    this._render();
  }

  _update(delta) {
    // 1. Respiration
    let breathRate = 1.6;
    if (this.currentEmotion === 'angry') breathRate = 2.4;
    else if (this.currentEmotion === 'sad') breathRate = 1.1;

    // 2. Gaze & Head angle interpolation
    const targetGazeX = this.pointerNormalized.x * 0.45;
    const targetGazeY = this.pointerNormalized.y * 0.35;
    const gazeDecay = 1 - Math.exp(-8.0 * delta);
    this.currentGaze.x += (targetGazeX - this.currentGaze.x) * gazeDecay;
    this.currentGaze.y += (targetGazeY - this.currentGaze.y) * gazeDecay;

    // Head yaw/pitch follows gaze with damping
    const headTargetYaw = this.currentGaze.x * 0.65;
    let headTargetPitch = -this.currentGaze.y * 0.45;
    let headTargetRoll = this.currentGaze.x * 0.18;

    if (this.currentEmotion === 'embarrassed' || this.currentEmotion === 'flustered') {
      headTargetYaw += 0.22; // Turned shyly away
      headTargetPitch += 0.08;
    } else if (this.currentEmotion === 'sad') {
      headTargetPitch += 0.18; // Downcast
    } else if (this.currentEmotion === 'surprised') {
      headTargetPitch -= 0.12; // Raised chin
    }

    const headDecay = 1 - Math.exp(-4.5 * delta);
    this.currentHeadAngle.yaw += (headTargetYaw - this.currentHeadAngle.yaw) * headDecay;
    this.currentHeadAngle.pitch += (headTargetPitch - this.currentHeadAngle.pitch) * headDecay;
    this.currentHeadAngle.roll += (headTargetRoll - this.currentHeadAngle.roll) * headDecay;

    // 3. Procedural Blinking
    if (!this.isBlinking) {
      this.blinkTimer += delta;
      if (this.blinkTimer >= this.nextBlinkAt) {
        this.isBlinking = true;
        this.blinkProgress = 0;
        this.blinkTimer = 0;
        this.nextBlinkAt = 2.5 + Math.random() * 3.5;
      }
    } else {
      this.blinkProgress += delta / this.blinkDuration;
      if (this.blinkProgress >= 1.0) {
        this.isBlinking = false;
        this.blinkProgress = 0;
      }
    }

    // 4. Talking & Lip Sync
    const isSpeaking = (this.lipSync && this.lipSync.isSpeaking) || this.status === 'talking';
    const talkTarget = isSpeaking ? 1.0 : 0.0;
    this.talkingWeight += (talkTarget - this.talkingWeight) * (1 - Math.exp(-8.0 * delta));

    if (this.lipSync && this.lipSync.isSpeaking) {
      this.mouthOpen = Math.min(1.0, this.lipSync.currentVolume * 3.8);
      this.talkingNod = Math.sin(this.clockTime * 8.0) * this.lipSync.currentVolume * 0.08;
    } else if (this.status === 'talking') {
      this.mouthOpen = (Math.sin(this.clockTime * 12.0) * 0.5 + 0.5) * 0.7;
      this.talkingNod = Math.sin(this.clockTime * 6.0) * 0.03;
    } else {
      this.mouthOpen *= (1 - Math.exp(-12.0 * delta));
      this.talkingNod *= (1 - Math.exp(-8.0 * delta));
    }

    // 5. Blush decay
    const blushDecay = 1 - Math.exp(-2.2 * delta);
    this.blushIntensity += (this.targetBlush - this.blushIntensity) * blushDecay;

    // 6. Camera Framing Interpolation
    const camDecay = 1 - Math.exp(-5.5 * delta);
    this.currentCamScale += (this.targetCamScale - this.currentCamScale) * camDecay;
    this.currentCamOffsetY += (this.targetCamOffsetY - this.currentCamOffsetY) * camDecay;

    // 7. If Custom Pixi Model is active, drive its parameters!
    if (this.isCustomModel && this.pixiModel) {
      if (typeof this.pixiModel.focus === 'function') {
        this.pixiModel.focus(this.pointerNormalized.x, this.pointerNormalized.y);
      }
      this._applyCustomModelParameters();
    }
  }

  _applyCustomModelParameters() {
    if (!this.isCustomModel || !this.pixiModel) return;
    const internal = this.pixiModel.internalModel;
    const core = internal?.coreModel;
    if (!core) return;

    const setParam = (id, val) => {
      try {
        if (typeof core.setParamFloat === 'function') {
          core.setParamFloat(id, val);
        } else if (typeof core.setParameterValueById === 'function') {
          core.setParameterValueById(id, val);
        }
      } catch (e) {}
    };

    // 1. Respiration / Breathing
    const breath = 0.5 + 0.5 * Math.sin(this.breathTime * 2.2);
    setParam('ParamBreath', breath);
    setParam('PARAM_BREATH', breath);

    // 2. Gaze tracking (EyeBall X/Y) and Head Angles (Angle X/Y/Z)
    setParam('ParamEyeBallX', this.currentGaze.x);
    setParam('ParamEyeBallY', this.currentGaze.y);
    setParam('ParamAngleX', this.currentHeadAngle.yaw * 30);
    setParam('ParamAngleY', this.currentHeadAngle.pitch * 30);
    setParam('ParamAngleZ', this.currentHeadAngle.roll * 20);
    setParam('ParamBodyAngleX', this.currentHeadAngle.yaw * 10);
    setParam('ParamBodyAngleZ', this.currentHeadAngle.roll * 8);

    // 3. Eye Blinking & Squinting
    let eyeL = 1.0;
    let eyeR = 1.0;
    let eyeSmile = 0.0;
    if (this.isBlinking) {
      const bNorm = Math.sin(this.blinkProgress * Math.PI);
      eyeL = Math.max(0, 1.0 - bNorm);
      eyeR = eyeL;
    }

    // 4. Emotion parameter injection
    let mouthForm = 0.2; // default subtle cute smile
    let browForm = 0.0;
    let cheek = this.blushIntensity;

    switch (this.currentEmotion) {
      case 'happy':
        mouthForm = 1.0;
        eyeSmile = 0.85;
        browForm = 0.5;
        cheek = Math.max(cheek, 0.55);
        break;
      case 'embarrassed':
      case 'flustered':
        mouthForm = 0.3;
        browForm = -0.3;
        cheek = Math.max(cheek, 0.95);
        eyeL = Math.min(eyeL, 0.85);
        eyeR = Math.min(eyeR, 0.85);
        break;
      case 'angry':
        mouthForm = -0.8;
        browForm = -0.9;
        cheek = Math.max(cheek, 0.35);
        eyeL = Math.min(eyeL, 0.75);
        eyeR = Math.min(eyeR, 0.75);
        break;
      case 'sad':
        mouthForm = -0.9;
        browForm = -0.6;
        cheek = Math.max(cheek, 0.1);
        eyeL = Math.min(eyeL, 0.7);
        eyeR = Math.min(eyeR, 0.7);
        break;
      case 'surprised':
        mouthForm = 0.0;
        browForm = 0.9;
        eyeL = Math.max(eyeL, 1.35);
        eyeR = Math.max(eyeR, 1.35);
        break;
      default: // neutral
        mouthForm = 0.15;
        browForm = 0.0;
        break;
    }

    setParam('ParamEyeLOpen', eyeL);
    setParam('ParamEyeROpen', eyeR);
    setParam('ParamEyeLSmile', eyeSmile);
    setParam('ParamEyeRSmile', eyeSmile);
    setParam('ParamBrowLForm', browForm);
    setParam('ParamBrowRForm', browForm);
    setParam('ParamBrowLY', browForm * 0.8);
    setParam('ParamBrowRY', browForm * 0.8);
    setParam('ParamMouthForm', mouthForm);
    setParam('ParamCheek', cheek);

    // 5. Lip-Sync
    let mouthOpen = 0;
    if (this.lipSync && (this.lipSync.isSpeaking || this.lipSync.currentVolume > 0.02)) {
      mouthOpen = Math.min(1.0, Math.pow(this.lipSync.currentVolume * 3.4, 1.1));
    } else if (this.status === 'talking') {
      mouthOpen = (Math.sin(this.clockTime * 14.0) * 0.5 + 0.5) * 0.65;
    } else if (this.currentEmotion === 'surprised') {
      mouthOpen = 0.4;
    }
    setParam('ParamMouthOpenY', mouthOpen);
    setParam('PARAM_MOUTH_OPEN_Y', mouthOpen);
  }

  _render() {
    if (this.isCustomModel) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.ctx.clearRect(0, 0, w, h);

    const centerX = w * 0.5;
    const centerY = h * 0.52;
    const baseScale = Math.min(w / 640, h / 800) * 1.05;
    const scale = baseScale * this.currentCamScale;
    const camOffsetY = this.currentCamOffsetY * baseScale;

    // Respiration breathing offset
    const breath = Math.sin(this.breathTime * 1.6) * 4.5 * scale;
    const swayX = Math.sin(this.breathTime * 0.8) * 3.0 * scale;

    this.ctx.save();
    this.ctx.translate(centerX + swayX, centerY + breath + camOffsetY);
    this.ctx.scale(scale, scale);

    // 1. Torso / Clothes
    this._drawTorso();

    // 2. Neck
    this._drawNeck();

    // 3. Head Layer (with Yaw, Pitch, Roll transform)
    this.ctx.save();
    const headX = this.currentHeadAngle.yaw * 35;
    const headY = this.currentHeadAngle.pitch * 25 + this.talkingNod * 50;
    this.ctx.translate(headX, headY - 140);
    this.ctx.rotate(this.currentHeadAngle.roll);

    this._drawHairBack();
    this._drawFace();
    this._drawBlush();
    this._drawEyes();
    this._drawEyebrows();
    this._drawNose();
    this._drawMouth();
    this._drawHairFront();
    this._drawRibbon();

    this.ctx.restore();
    this.ctx.restore();
  }

  _drawTorso() {
    const ctx = this.ctx;
    // Shoulders & Chest
    ctx.save();
    ctx.fillStyle = '#1e2238';
    ctx.beginPath();
    ctx.moveTo(-110, 70);
    ctx.quadraticCurveTo(0, 45, 110, 70);
    ctx.lineTo(135, 340);
    ctx.lineTo(-135, 340);
    ctx.closePath();
    ctx.fill();

    // Sailor Collar
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(-90, 68);
    ctx.lineTo(0, 155);
    ctx.lineTo(90, 68);
    ctx.lineTo(105, 115);
    ctx.lineTo(0, 210);
    ctx.lineTo(-105, 115);
    ctx.closePath();
    ctx.fill();

    // Red Bowtie
    ctx.fillStyle = '#f43f5e';
    ctx.beginPath();
    ctx.moveTo(-35, 155);
    ctx.lineTo(0, 175);
    ctx.lineTo(35, 155);
    ctx.lineTo(45, 205);
    ctx.lineTo(0, 185);
    ctx.lineTo(-45, 205);
    ctx.closePath();
    ctx.fill();

    // Knot
    ctx.fillStyle = '#be123c';
    ctx.beginPath();
    ctx.arc(0, 175, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawNeck() {
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = '#fcd3b6';
    ctx.beginPath();
    ctx.moveTo(-28, -60);
    ctx.lineTo(-24, 75);
    ctx.lineTo(24, 75);
    ctx.lineTo(28, -60);
    ctx.closePath();
    ctx.fill();

    // Neck shadow under chin
    ctx.fillStyle = 'rgba(217, 130, 95, 0.28)';
    ctx.beginPath();
    ctx.moveTo(-28, -45);
    ctx.quadraticCurveTo(0, -10, 28, -45);
    ctx.lineTo(24, 15);
    ctx.quadraticCurveTo(0, 35, -24, 15);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  _drawHairBack() {
    const ctx = this.ctx;
    ctx.save();
    // Twin tails / Back hair
    ctx.fillStyle = '#f472b6';
    const sway = Math.sin(this.clockTime * 2.2) * 8;

    // Left Twin-tail
    ctx.beginPath();
    ctx.moveTo(-95, -70);
    ctx.quadraticCurveTo(-170 + sway, 40, -145 + sway * 1.5, 260);
    ctx.quadraticCurveTo(-110 + sway, 160, -75, 20);
    ctx.closePath();
    ctx.fill();

    // Right Twin-tail
    ctx.beginPath();
    ctx.moveTo(95, -70);
    ctx.quadraticCurveTo(170 - sway, 40, 145 - sway * 1.5, 260);
    ctx.quadraticCurveTo(110 - sway, 160, 75, 20);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  _drawFace() {
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = '#ffedd5'; // Anime skin tone
    ctx.strokeStyle = '#e29d78';
    ctx.lineWidth = 2.2;

    ctx.beginPath();
    ctx.moveTo(-88, -70);
    ctx.quadraticCurveTo(-90, 45, 0, 98); // Chin
    ctx.quadraticCurveTo(90, 45, 88, -70);
    ctx.quadraticCurveTo(0, -125, -88, -70);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  _drawBlush() {
    const ctx = this.ctx;
    if (this.blushIntensity <= 0.05) return;
    ctx.save();
    ctx.fillStyle = `rgba(244, 63, 94, ${this.blushIntensity * 0.48})`;

    // Left Cheek
    ctx.beginPath();
    ctx.ellipse(-52, 28, 22, 11, -0.1, 0, Math.PI * 2);
    ctx.fill();

    // Right Cheek
    ctx.beginPath();
    ctx.ellipse(52, 28, 22, 11, 0.1, 0, Math.PI * 2);
    ctx.fill();

    // Tsundere blush lines
    if (this.blushIntensity > 0.5) {
      ctx.strokeStyle = `rgba(225, 29, 72, ${this.blushIntensity * 0.6})`;
      ctx.lineWidth = 1.8;
      [-60, -52, -44].forEach((x) => {
        ctx.beginPath();
        ctx.moveTo(x, 22);
        ctx.lineTo(x + 5, 34);
        ctx.stroke();
      });
      [44, 52, 60].forEach((x) => {
        ctx.beginPath();
        ctx.moveTo(x, 22);
        ctx.lineTo(x + 5, 34);
        ctx.stroke();
      });
    }
    ctx.restore();
  }

  _drawEyes() {
    const ctx = this.ctx;
    const isBlinking = this.blinkProgress > 0.01;
    const blinkVal = isBlinking ? smoothstep(Math.sin(this.blinkProgress * Math.PI)) : 0;
    const eyeOpen = Math.max(0.04, 1 - blinkVal);

    [-46, 46].forEach((eyeX, idx) => {
      ctx.save();
      ctx.translate(eyeX, 5);

      if (this.currentEmotion === 'happy') {
        // Closed happy arched eyes ^^
        ctx.strokeStyle = '#3b2024';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(0, 0, 16, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      } else {
        // Eye Sclera (White)
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(0, 0, 20, 22 * eyeOpen, 0, 0, Math.PI * 2);
        ctx.fill();

        // Iris
        const gazeOffsetX = this.currentGaze.x * 6;
        const gazeOffsetY = this.currentGaze.y * 5;

        const irisGrad = ctx.createRadialGradient(gazeOffsetX, gazeOffsetY + 2, 2, gazeOffsetX, gazeOffsetY, 15);
        irisGrad.addColorStop(0, '#f43f5e'); // Crimson/Magenta anime eyes
        irisGrad.addColorStop(0.7, '#9f1239');
        irisGrad.addColorStop(1, '#4c0519');

        ctx.save();
        ctx.beginPath();
        ctx.ellipse(0, 0, 20, 22 * eyeOpen, 0, 0, Math.PI * 2);
        ctx.clip();

        ctx.fillStyle = irisGrad;
        ctx.beginPath();
        ctx.arc(gazeOffsetX, gazeOffsetY, 13 * eyeOpen, 0, Math.PI * 2);
        ctx.fill();

        // Pupil
        ctx.fillStyle = '#1e050c';
        ctx.beginPath();
        ctx.arc(gazeOffsetX, gazeOffsetY, 5.5 * eyeOpen, 0, Math.PI * 2);
        ctx.fill();

        // Highlights (Anime sparkles)
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.beginPath();
        ctx.arc(gazeOffsetX - 4, gazeOffsetY - 4 * eyeOpen, 3.8 * eyeOpen, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(gazeOffsetX + 4, gazeOffsetY + 3 * eyeOpen, 2.0 * eyeOpen, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();

        // Upper Eyelash / Lid
        ctx.strokeStyle = '#2d181c';
        ctx.lineWidth = 3.8;
        ctx.beginPath();
        ctx.arc(0, -2 * (1 - eyeOpen), 21, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      }
      ctx.restore();
    });
  }

  _drawEyebrows() {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = '#be185d';
    ctx.lineWidth = 2.8;
    ctx.lineCap = 'round';

    let leftAngle = 0;
    let rightAngle = 0;
    let browY = -22;

    if (this.currentEmotion === 'angry') {
      leftAngle = 0.28;
      rightAngle = -0.28;
      browY = -18;
    } else if (this.currentEmotion === 'sad') {
      leftAngle = -0.22;
      rightAngle = 0.22;
      browY = -24;
    } else if (this.currentEmotion === 'surprised') {
      browY = -30;
    }

    // Left Brow
    ctx.beginPath();
    ctx.moveTo(-62, browY + 6 * leftAngle);
    ctx.quadraticCurveTo(-46, browY - 4, -30, browY - 6 * leftAngle);
    ctx.stroke();

    // Right Brow
    ctx.beginPath();
    ctx.moveTo(30, browY - 6 * rightAngle);
    ctx.quadraticCurveTo(46, browY - 4, 62, browY + 6 * rightAngle);
    ctx.stroke();

    ctx.restore();
  }

  _drawNose() {
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = '#e28864';
    ctx.beginPath();
    ctx.arc(0, 36, 1.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawMouth() {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(0, 56);

    const open = Math.max(0, this.mouthOpen);

    if (open > 0.08) {
      // Articulated talking mouth
      ctx.fillStyle = '#9f1239';
      ctx.strokeStyle = '#4c0519';
      ctx.lineWidth = 2.0;

      ctx.beginPath();
      ctx.moveTo(-16, 0);
      ctx.quadraticCurveTo(0, -5 * open, 16, 0);
      ctx.quadraticCurveTo(0, 24 * open, -16, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Tongue
      ctx.fillStyle = '#f43f5e';
      ctx.beginPath();
      ctx.arc(0, 14 * open, 9 * open, Math.PI, 0);
      ctx.fill();
    } else {
      // Resting / Emotional Closed Mouth
      ctx.strokeStyle = '#4c0519';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';

      ctx.beginPath();
      if (this.currentEmotion === 'happy') {
        ctx.arc(0, -6, 14, Math.PI * 0.2, Math.PI * 0.8);
      } else if (this.currentEmotion === 'angry') {
        ctx.moveTo(-12, 4);
        ctx.quadraticCurveTo(0, -2, 12, 4); // Pouting frown
      } else if (this.currentEmotion === 'sad') {
        ctx.arc(0, 8, 12, Math.PI * 1.25, Math.PI * 1.75);
      } else if (this.currentEmotion === 'embarrassed') {
        ctx.moveTo(-8, 2);
        ctx.lineTo(8, -1); // Small nervous line
      } else {
        ctx.arc(0, -3, 11, Math.PI * 0.25, Math.PI * 0.75); // Subtle smile
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawHairFront() {
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = '#f472b6'; // Vibrant anime pink

    // Bangs (Forehead hair strands)
    ctx.beginPath();
    ctx.moveTo(-92, -65);
    ctx.quadraticCurveTo(-60, 10, -42, 8);
    ctx.quadraticCurveTo(-38, -15, -28, 14);
    ctx.quadraticCurveTo(-15, -20, 0, 16);
    ctx.quadraticCurveTo(15, -20, 28, 14);
    ctx.quadraticCurveTo(38, -15, 42, 8);
    ctx.quadraticCurveTo(60, 10, 92, -65);
    ctx.quadraticCurveTo(0, -145, -92, -65);
    ctx.closePath();
    ctx.fill();

    // Side Locks framing the cheeks
    ctx.beginPath();
    ctx.moveTo(-90, -45);
    ctx.quadraticCurveTo(-98, 40, -82, 95);
    ctx.quadraticCurveTo(-75, 50, -78, -35);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(90, -45);
    ctx.quadraticCurveTo(98, 40, 82, 95);
    ctx.quadraticCurveTo(75, 50, 78, -35);
    ctx.closePath();
    ctx.fill();

    // Ahoge (hair antenna / cowlick that bobs cutely)
    const ahogeSway = Math.sin(this.clockTime * 3.5) * 8;
    ctx.strokeStyle = '#f472b6';
    ctx.lineWidth = 4.0;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -118);
    ctx.quadraticCurveTo(20 + ahogeSway, -155, 35 + ahogeSway * 1.5, -140);
    ctx.stroke();

    ctx.restore();
  }

  _drawRibbon() {
    const ctx = this.ctx;
    ctx.save();
    // Hair clips / ribbons
    ctx.fillStyle = '#0ea5e9';
    [-85, 85].forEach((rx) => {
      ctx.beginPath();
      ctx.arc(rx, -65, 8, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();
  }
}
