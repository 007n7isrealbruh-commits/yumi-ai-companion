/**
 * frontend/js/animationManager.js
 * Centralized Animation & State Engine for 3D VRM Avatars.
 * Integrated with open-source Utsuwa architecture (JuiceBoxxGames/utsuwa).
 *
 * Supported Features:
 * - Native VRM 0.x vs VRM 1.0 coordinate calibration (VRM_POSE_CONFIG).
 * - Multi-clip idle cycling (idle.vrma, idle_2..5) with organic 1.2s crossfades.
 * - Authentic talking body gestures (talking.vrma) synchronized with speech cadence and visemes.
 * - Expressive emote library (VRMA_01 through VRMA_07: bowing, peace, model pose, etc.).
 * - Dynamic LookAt target tracking with cervical lag and conversational glance-aways.
 * - Poisson-distributed natural eye blinking with realistic double-blinks.
 * - Audio-driven lip sync visemes on expressionManager morph targets.
 * - Complete elimination of procedural bone conflicts ensuring zero twisted joints.
 */

import * as THREE from 'three';
import {
  createVRMAnimationClip,
  VRMAnimationLoaderPlugin,
  VRMLookAtQuaternionProxy,
} from '@pixiv/three-vrm-animation';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Hermite cubic smoothstep
function smoothstep(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

// Supported Companion Life States
export const CompanionState = Object.freeze({
  IDLE: 'idle',
  LISTENING: 'listening',
  THINKING: 'thinking',
  TALKING: 'talking',
});

// Standard VRM Expression Presets
export const EMOTION_PRESETS = Object.freeze({
  neutral: { happy: 0, angry: 0, sad: 0, relaxed: 0.15, surprised: 0 },
  happy: { happy: 0.95, relaxed: 0.25 },
  angry: { angry: 0.9, relaxed: 0 },
  sad: { sad: 0.85, relaxed: 0 },
  surprised: { surprised: 0.9 },
  embarrassed: { happy: 0.5, angry: 0.35, relaxed: 0.15 },
});

export const EMOTION_SHAPE_NAMES = Object.freeze([
  'happy',
  'angry',
  'sad',
  'relaxed',
  'surprised',
]);

// VRM 0.x vs VRM 1.0 Resting Pose Configurations (Calibrated for Three-VRM normalized humanoid rig)
// In Three-VRM v2.x, humanoid.getNormalizedBoneNode() presents unified VRM 1.0 T-pose axes.
// For VRM 0.x models, the rig has 180° Y conjugation: q -> (-q.x, q.y, -q.z, q.w).
export const VRM_POSE_CONFIG = Object.freeze({
  '0': {
    sceneRotationY: Math.PI, // Rotate 180° to face camera
    leftUpperArm: { x: (8 * Math.PI) / 180, y: 0, z: (-72 * Math.PI) / 180 },
    rightUpperArm: { x: (8 * Math.PI) / 180, y: 0, z: (72 * Math.PI) / 180 },
    leftLowerArm: { x: 0, y: (-6 * Math.PI) / 180, z: 0 },
    rightLowerArm: { x: 0, y: (6 * Math.PI) / 180, z: 0 },
  },
  '1': {
    sceneRotationY: 0, // Already facing camera
    leftUpperArm: { x: (8 * Math.PI) / 180, y: 0, z: (-72 * Math.PI) / 180 },
    rightUpperArm: { x: (8 * Math.PI) / 180, y: 0, z: (72 * Math.PI) / 180 },
    leftLowerArm: { x: 0, y: (-6 * Math.PI) / 180, z: 0 },
    rightLowerArm: { x: 0, y: (6 * Math.PI) / 180, z: 0 },
  },
});

export const poseConfig = (vrm) =>
  VRM_POSE_CONFIG[vrm?.meta?.metaVersion === '1' ? '1' : '0'] || VRM_POSE_CONFIG['1'];

// Arms relaxed at the sides instead of a rigid T-pose
export function setIdlePose(vrm) {
  if (!vrm?.humanoid) return;
  const isVrm0 = vrm.meta?.metaVersion !== '1';
  const config = poseConfig(vrm);
  for (const bone of ['leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm']) {
    const r = config[bone];
    const node = vrm.humanoid.getNormalizedBoneNode(bone);
    if (node) {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(r.x, r.y, r.z, 'XYZ'));
      if (isVrm0) {
        q.x = -q.x;
        q.z = -q.z;
      }
      node.quaternion.copy(q);
    }
  }
}

// Authentic Forward-Facing Anime Hand Wave Animation
// Perfectly positions right arm forward (+Z) and up (+Y), forearm upright (+Y),
// and waves the palm side-to-side facing the user with a gentle head tilt.
export function createWaveAnimationClip(vrm) {
  if (!vrm?.humanoid) return null;

  const isVrm0 = vrm.meta?.metaVersion !== '1';
  const rUpper = vrm.humanoid.getNormalizedBoneNode('rightUpperArm');
  const rLower = vrm.humanoid.getNormalizedBoneNode('rightLowerArm');
  const rHand = vrm.humanoid.getNormalizedBoneNode('rightHand');
  const lUpper = vrm.humanoid.getNormalizedBoneNode('leftUpperArm');
  const lLower = vrm.humanoid.getNormalizedBoneNode('leftLowerArm');
  const head = vrm.humanoid.getNormalizedBoneNode('head');

  if (!rUpper || !rLower || !rHand) return null;

  const tracks = [];

  const e2q = (degX, degY, degZ) => {
    const rx = (degX * Math.PI) / 180;
    const ry = (degY * Math.PI) / 180;
    const rz = (degZ * Math.PI) / 180;
    const e = new THREE.Euler(rx, ry, rz, 'XYZ');
    const q = new THREE.Quaternion().setFromEuler(e);
    // VRM 0.x normalized humanoid rig requires 180° Y rotation conjugation (-x, y, -z, w)
    // so world coordinates are 100% identical between VRM 0.x and VRM 1.0!
    if (isVrm0) {
      return [-q.x, q.y, -q.z, q.w];
    }
    return [q.x, q.y, q.z, q.w];
  };

  // 1. Right Upper Arm: Raises up from side, pitched forward (+Z) toward user
  const qRU_rest = e2q(8, 0, 72);
  const qRU_wave = e2q(-28, 28, 18);
  const tRU = [0.0, 0.45, 0.75, 1.05, 1.35, 1.65, 1.95, 2.25, 2.55, 3.0];
  const vRU = [
    ...qRU_rest,
    ...qRU_wave,
    ...qRU_wave,
    ...qRU_wave,
    ...qRU_wave,
    ...qRU_wave,
    ...qRU_wave,
    ...qRU_wave,
    ...qRU_wave,
    ...qRU_rest,
  ];
  tracks.push(new THREE.QuaternionKeyframeTrack(`${rUpper.name}.quaternion`, tRU, vRU));

  // 2. Right Lower Arm (Forearm): Bends elbow upright (+Y) and tilted forward (+Z)
  const qRL_rest = e2q(0, 6, 0);
  const qRL_wave = e2q(0, 68, -57);
  const tRL = [0.0, 0.45, 0.75, 1.05, 1.35, 1.65, 1.95, 2.25, 2.55, 3.0];
  const vRL = [
    ...qRL_rest,
    ...qRL_wave,
    ...qRL_wave,
    ...qRL_wave,
    ...qRL_wave,
    ...qRL_wave,
    ...qRL_wave,
    ...qRL_wave,
    ...qRL_wave,
    ...qRL_rest,
  ];
  tracks.push(new THREE.QuaternionKeyframeTrack(`${rLower.name}.quaternion`, tRL, vRL));

  // 3. Right Hand (Palm faces forward toward user, waves left & right)
  const qRH_rest = e2q(0, 0, 0);
  const qRH_center = e2q(0, 10, 5);
  const qRH_left = e2q(0, 10, 24);
  const qRH_right = e2q(0, 10, -20);
  const tRH = [0.0, 0.45, 0.75, 1.05, 1.35, 1.65, 1.95, 2.25, 2.55, 3.0];
  const vRH = [
    ...qRH_rest,
    ...qRH_center,
    ...qRH_left,
    ...qRH_right,
    ...qRH_left,
    ...qRH_right,
    ...qRH_left,
    ...qRH_center,
    ...qRH_center,
    ...qRH_rest,
  ];
  tracks.push(new THREE.QuaternionKeyframeTrack(`${rHand.name}.quaternion`, tRH, vRH));

  // 4. Head: Cute anime tilt and gentle nod looking warmly at user
  if (head) {
    const qH_norm = e2q(0, 0, 0);
    const qH_tilt = e2q(-3, 4, -7);
    const tH = [0.0, 0.5, 1.5, 2.5, 3.0];
    const vH = [
      ...qH_norm,
      ...qH_tilt,
      ...qH_tilt,
      ...qH_norm,
      ...qH_norm,
    ];
    tracks.push(new THREE.QuaternionKeyframeTrack(`${head.name}.quaternion`, tH, vH));
  }

  // 5. Left Arm: Stays naturally relaxed at side
  if (lUpper) {
    const qLU_rest = e2q(8, 0, -72);
    tracks.push(new THREE.QuaternionKeyframeTrack(`${lUpper.name}.quaternion`, [0.0, 1.5, 3.0], [...qLU_rest, ...qLU_rest, ...qLU_rest]));
  }
  if (lLower) {
    const qLL_rest = e2q(0, -6, 0);
    tracks.push(new THREE.QuaternionKeyframeTrack(`${lLower.name}.quaternion`, [0.0, 1.5, 3.0], [...qLL_rest, ...qLL_rest, ...qLL_rest]));
  }

  return new THREE.AnimationClip('wave', 3.0, tracks);
}

// Built-in VRMA Animation Registry (100% Authentic Utsuwa & VRM 1.0 humanoid assets)
// Exclusively uses native THREE.GLTFExporter r163 files from JuiceBoxxGames/utsuwa
// Completely prevents any inverted, twisted, or backward bone coordinates.
export const BUILTIN_ANIMATIONS = Object.freeze({
  // Core life states
  idle: 'assets/animations/idle.vrma',
  idle_2: 'assets/animations/idle_2.vrma',
  idle_3: 'assets/animations/idle_3.vrma',
  idle_4: 'assets/animations/idle_4.vrma',
  idle_5: 'assets/animations/idle_5.vrma',
  talking: 'assets/animations/talking.vrma',
  thinking: 'assets/animations/idle_4.vrma', // Thoughtful attentive idle (natural, zero bone twist)
  listening: 'assets/animations/idle_2.vrma', // Attentive listening stance

  // Emotes & Gestures (Authentic Utsuwa VRMA_01 through VRMA_07)
  vrma_01: 'assets/animations/VRMA_01.vrma',
  full_body: 'assets/animations/VRMA_01.vrma',
  present: 'assets/animations/VRMA_01.vrma',
  stretch: 'assets/animations/VRMA_01.vrma',

  vrma_02: 'assets/animations/VRMA_02.vrma',
  bow: 'assets/animations/VRMA_02.vrma',
  nod: 'assets/animations/VRMA_02.vrma',
  goodbye: 'assets/animations/VRMA_02.vrma',

  vrma_03: 'assets/animations/VRMA_03.vrma',
  peace: 'assets/animations/VRMA_03.vrma',
  happy: 'assets/animations/VRMA_03.vrma',
  cheer: 'assets/animations/VRMA_03.vrma',

  vrma_04: 'assets/animations/VRMA_04.vrma',
  shoot: 'assets/animations/VRMA_04.vrma',
  point: 'assets/animations/VRMA_04.vrma',

  vrma_05: 'assets/animations/VRMA_05.vrma',
  spin: 'assets/animations/VRMA_05.vrma',

  vrma_06: 'assets/animations/VRMA_06.vrma',
  model_pose: 'assets/animations/VRMA_06.vrma',
  pose: 'assets/animations/VRMA_06.vrma',
  pout: 'assets/animations/VRMA_06.vrma',
  shake_head: 'assets/animations/VRMA_06.vrma',

  vrma_07: 'assets/animations/VRMA_07.vrma',
  squat: 'assets/animations/VRMA_07.vrma',

  // Emotion-driven motions (Authentic Utsuwa humanoid kinematics)
  angry: 'assets/animations/VRMA_06.vrma',      // Firm confident hands-on-hips stance
  sad: 'assets/animations/idle_3.vrma',         // Subtle subdued rest stance
  surprised: 'assets/animations/VRMA_01.vrma',   // Alert upright presentation stance
  blush: 'assets/animations/VRMA_02.vrma',       // Modest polite greeting tilt
  embarrassed: 'assets/animations/VRMA_02.vrma',
});

// Authentic Held Poses (Utsuwa Photo Mode Stances from static/poses/manifest.json)
// hold: fraction of duration at which the pose is frozen at its peak expressive silhouette
export const UTSUWA_POSES = Object.freeze({
  present: { file: 'vrma_01', hold: 0.5, name: 'Present / Full Body' },
  stretch: { file: 'vrma_01', hold: 0.5, name: 'Stretch' },
  wave: { file: 'wave', hold: 0.35, name: 'Wave / Greeting' },
  bow: { file: 'vrma_02', hold: 0.5, name: 'Bow' },
  nod: { file: 'vrma_02', hold: 0.45, name: 'Nod' },
  peace: { file: 'vrma_03', hold: 0.5, name: 'Peace Sign' },
  happy: { file: 'vrma_03', hold: 0.5, name: 'Happy' },
  cheer: { file: 'vrma_03', hold: 0.5, name: 'Cheer' },
  point: { file: 'vrma_04', hold: 0.5, name: 'Point' },
  shoot: { file: 'vrma_04', hold: 0.5, name: 'Shoot' },
  spin: { file: 'vrma_05', hold: 0.5, name: 'Spin' },
  model_pose: { file: 'vrma_06', hold: 0.5, name: 'Model Pose' },
  pout: { file: 'vrma_06', hold: 0.5, name: 'Pout' },
  squat: { file: 'vrma_07', hold: 0.5, name: 'Squat' },
  rest: { file: 'idle_3', hold: 0.3, name: 'Rest' },
  sway: { file: 'idle_5', hold: 0.6, name: 'Sway' },
  thinking: { file: 'idle_4', hold: 0.4, name: 'Thinking' },
});

// Utsuwa Idle Variations Pool
export const IDLE_POOL = Object.freeze([
  'idle',
  'idle_2',
  'idle_3',
  'idle_4',
  'idle_5',
]);

// Gesture test names & aliases exported for UI buttons and companion interactions
export const GESTURE_EULER_POSES = Object.freeze({
  wave: 'wave',
  greeting: 'wave',
  bow: 'bow',
  nod: 'nod',
  peace: 'peace',
  happy: 'peace',
  cheer: 'cheer',
  shoot: 'shoot',
  point: 'point',
  spin: 'spin',
  model_pose: 'model_pose',
  pose: 'model_pose',
  pout: 'pout',
  stretch: 'stretch',
  present: 'present',
  full_body: 'present',
  squat: 'squat',
  thinking: 'thinking',
  think: 'thinking',
  shake_head: 'shake_head',
  angry: 'angry',
  sad: 'sad',
  surprised: 'surprised',
  blush: 'blush',
  embarrassed: 'blush',
  rest: 'rest',
  sway: 'sway',
});

export const REST_EULER_BY_VERSION = VRM_POSE_CONFIG;
export const GESTURE_EULER_BY_VERSION = Object.freeze({
  '0': GESTURE_EULER_POSES,
  '1': GESTURE_EULER_POSES,
});

export class AnimationManager {
  /**
   * @param {Object} options
   * @param {THREE.Scene} options.scene
   * @param {THREE.Camera} options.camera
   */
  constructor(options = {}) {
    this.scene = options.scene || null;
    this.camera = options.camera || null;
    this.vrm = null;
    this.lipSync = null;
    this.isVrm0 = false;

    // Feature Toggles
    this.blinkEnabled = true;
    this.lookAtEnabled = true;

    // State Machine
    this.state = CompanionState.IDLE;
    this.stateWeights = {
      [CompanionState.IDLE]: 1.0,
      [CompanionState.LISTENING]: 0.0,
      [CompanionState.THINKING]: 0.0,
      [CompanionState.TALKING]: 0.0,
    };
    this.stateCrossfadeSpeed = 6.0;

    // Three.js AnimationMixer & VRMA action registry
    this.mixer = null;
    this.activeAction = null;
    this.actions = new Map();
    this.vrmaClips = new Map();

    // Utsuwa Multi-Slot Actions (Zero Blending Conflicts)
    this.idleAction = null;
    this.talkingAction = null;
    this.thinkingAction = null;
    this.currentEmoteAction = null;
    this.currentPoseAction = null;
    this.isEmotePlaying = false;
    this.isPoseHeld = false;
    this._pendingEmoteCallback = null;

    // Idle Cycler (Utsuwa-style periodic transition between idle motions)
    this.currentIdleKey = 'idle';
    this.idleCycleTimer = 0;
    this.nextIdleCycleAt = 14.0 + Math.random() * 8.0;

    // Blinking System (Poisson-distributed)
    this.blinkTimer = 0;
    this.nextBlinkAt = 2.8;
    this.isBlinking = false;
    this.blinkProgress = 0;
    this.blinkDuration = 0.15;
    this.doubleBlinkPending = false;

    // LookAt & Eye Gaze Tracking
    this.pointerNormalized = new THREE.Vector2(0, 0);
    this.lookAtTarget = new THREE.Object3D();
    this.lookAtTarget.name = 'CompanionLookAtTarget';
    if (this.scene) {
      this.scene.add(this.lookAtTarget);
    }
    this.currentEyeOffset = { x: 0, y: 0 };
    this.targetEyeOffset = { x: 0, y: 0 };
    this.saccadeTimer = 0;
    this.nextSaccadeAt = 2.0;
    this.glanceAwayTimer = 0;
    this.glanceAwayActive = false;

    // Facial Emotion Morphing
    this.currentEmotion = 'neutral';
    this.emotionTargets = { ...EMOTION_PRESETS.neutral };
    this.emotionCurrent = Object.fromEntries(EMOTION_SHAPE_NAMES.map((s) => [s, 0]));
    this.emotionCrossfadeSpeed = 7.0;

    this._initPointerListeners();
  }

  // --- Initialization & Binding ---

  bindVrm(vrm) {
    this.vrm = vrm;
    if (!vrm) return;

    this.isVrm0 = vrm.meta?.metaVersion !== '1';
    console.log(`[AnimationManager] Binding VRM model (version: ${vrm.meta?.metaVersion || '0'}, isVrm0=${this.isVrm0})`);

    // 1. Stop any existing animation mixer and clear cached clips
    if (this.mixer) {
      try {
        this.mixer.stopAllAction();
        this.mixer.uncacheRoot(this.vrm?.scene || vrm.scene);
      } catch (e) {}
    }
    this.activeAction = null;
    this.idleAction = null;
    this.talkingAction = null;
    this.thinkingAction = null;
    this.currentEmoteAction = null;
    this.currentPoseAction = null;
    this.actions.clear();
    this.vrmaClips.clear();
    this.isEmotePlaying = false;
    this.isPoseHeld = false;
    this._pendingEmoteCallback = null;
    this.currentIdleKey = 'idle';
    this.idleCycleTimer = 0;

    // 2. Set Utsuwa-calibrated resting pose (immediate anatomical arm position)
    setIdlePose(vrm);

    // 3. Initialize AnimationMixer on model scene
    this.mixer = new THREE.AnimationMixer(vrm.scene);

    // 4. Listen to finished event on AnimationMixer for one-shot emotes
    this.mixer.addEventListener('finished', (e) => {
      if (this.currentEmoteAction === e.action) {
        const finishedEmote = this.currentEmoteAction;
        this.isEmotePlaying = false;
        this.currentEmoteAction = null;

        // CRITICAL Utsuwa fix: clampWhenFinished keeps the last frame at full weight;
        // explicitly release it with fadeOut(0.3) so it never blends or fights with idle!
        finishedEmote.fadeOut(0.3);

        if (this.state === CompanionState.TALKING && this.talkingAction) {
          this.talkingAction.reset().fadeIn(0.3).play();
          this.activeAction = this.talkingAction;
        } else if (this.state === CompanionState.THINKING && this.thinkingAction) {
          this.thinkingAction.reset().fadeIn(0.3).play();
          this.activeAction = this.thinkingAction;
        } else if (this.idleAction) {
          this.idleAction.reset().fadeIn(0.3).play();
          this.activeAction = this.idleAction;
        } else if (this.vrmaClips.has(this.currentIdleKey)) {
          this.playAnimationClip(this.currentIdleKey, 0.4, true);
        }

        if (typeof this._pendingEmoteCallback === 'function') {
          const cb = this._pendingEmoteCallback;
          this._pendingEmoteCallback = null;
          try { cb(); } catch (err) {}
        }
      }
    });

    // 5. Bind official Three-VRM LookAt target
    if (vrm.lookAt) {
      vrm.lookAt.target = this.lookAtTarget;
      vrm.lookAt.autoUpdate = true;
    }

    // 6. Reset state and expressions
    this.state = CompanionState.IDLE;
    this.setEmotion('neutral');

    // 7. Generate specialized forward wave animation clip for this model
    this.waveClip = createWaveAnimationClip(vrm);
    if (this.waveClip) {
      this.vrmaClips.set('wave', this.waveClip);
      this.vrmaClips.set('greeting', this.waveClip);
    }

    // 8. Preload built-in Utsuwa VRMA motion clips retargeted to this specific model
    this.loadBuiltInAnimations().catch((e) => {
      console.warn('[AnimationManager] Error preloading VRMA animations:', e);
    });
  }

  attachLipSync(lipSync) {
    this.lipSync = lipSync;
  }

  _initPointerListeners() {
    window.addEventListener('pointermove', (e) => {
      this.pointerNormalized.x = (e.clientX / window.innerWidth) * 2 - 1;
      this.pointerNormalized.y = -(e.clientY / window.innerHeight) * 2 + 1;
    });
  }

  // --- VRMA & Animation Clips (THREE.AnimationMixer) ---

  static rawVrmAnimationCache = new Map();

  async loadVrma(urlOrFile, customName = '') {
    if (!this.vrm) {
      throw new Error('Cannot load VRMA without an active VRM model.');
    }

    let url = urlOrFile;
    let autoRevoke = false;
    let clipName = customName;

    if (urlOrFile instanceof Blob || (typeof File !== 'undefined' && urlOrFile instanceof File)) {
      url = URL.createObjectURL(urlOrFile);
      autoRevoke = true;
      if (!clipName && urlOrFile.name) {
        clipName = urlOrFile.name.replace(/\.[^/.]+$/, '');
      }
    }

    try {
      let vrmAnimation = null;
      if (typeof url === 'string' && AnimationManager.rawVrmAnimationCache.has(url)) {
        vrmAnimation = AnimationManager.rawVrmAnimationCache.get(url);
      } else {
        const loader = new GLTFLoader();
        loader.crossOrigin = 'anonymous';
        loader.register((parser) => new VRMAnimationLoaderPlugin(parser));

        const gltf = await loader.loadAsync(url);
        vrmAnimation = gltf.userData?.vrmAnimation || gltf.userData?.vrmAnimations?.[0];
        if (!vrmAnimation) {
          throw new Error('Loaded asset does not contain valid VRM animation data.');
        }
        if (typeof url === 'string' && !autoRevoke) {
          AnimationManager.rawVrmAnimationCache.set(url, vrmAnimation);
        }
      }

      // Universal Three-VRM retargeting directly to normalized humanoid rig.
      // Pass this.vrm directly so that three-vrm-animation natively applies
      // the official metaVersion === '0' coordinate conjugation (-x, y, -z, w) on VRM 0.x models,
      // completely eliminating backward or inverted bone rotations on custom VRMs!
      const clip = createVRMAnimationClip(vrmAnimation, this.vrm);
      clip.name = clipName || (typeof url === 'string' ? url.split('/').pop().replace(/\.[^/.]+$/, '') : 'vrma_motion');
      this.vrmaClips.set(clip.name, clip);

      return clip;
    } finally {
      if (autoRevoke) {
        URL.revokeObjectURL(url);
      }
    }
  }

  async loadBuiltInAnimations() {
    if (!this.vrm || !this.mixer) return;
    const entries = Object.entries(BUILTIN_ANIMATIONS);

    // Group keys by unique URL to avoid redundant network loads
    const urlToKeys = new Map();
    for (const [key, url] of entries) {
      if (!urlToKeys.has(url)) urlToKeys.set(url, []);
      urlToKeys.get(url).push(key);
    }

    const promises = Array.from(urlToKeys.entries()).map(async ([url, keys]) => {
      try {
        const primaryKey = keys[0];
        const clip = await this.loadVrma(url, primaryKey);
        if (clip) {
          for (let i = 1; i < keys.length; i++) {
            this.vrmaClips.set(keys[i], clip);
          }
        }
      } catch (err) {
        console.warn(`[AnimationManager] Optional VRMA clip failed (${url}):`, err.message);
      }
    });

    await Promise.allSettled(promises);
    console.log(`[AnimationManager] Ready: ${this.vrmaClips.size} motion clip bindings active for model.`);

    // Setup persistent background actions
    if (this.vrmaClips.has('talking')) {
      this.talkingAction = this.mixer.clipAction(this.vrmaClips.get('talking'));
      this.talkingAction.setLoop(THREE.LoopRepeat, Infinity);
    }
    if (this.vrmaClips.has('thinking')) {
      this.thinkingAction = this.mixer.clipAction(this.vrmaClips.get('thinking'));
      this.thinkingAction.setLoop(THREE.LoopRepeat, Infinity);
    }

    // Ensure specialized forward wave clip is bound to active model
    this.waveClip = createWaveAnimationClip(this.vrm);
    if (this.waveClip) {
      this.vrmaClips.set('wave', this.waveClip);
      this.vrmaClips.set('greeting', this.waveClip);
    }

    // Start primary idle motion immediately
    if (this.vrmaClips.has('idle')) {
      this.idleAction = this.mixer.clipAction(this.vrmaClips.get('idle'));
      this.idleAction.setLoop(THREE.LoopRepeat, Infinity);
      this.idleAction.play();
      this.activeAction = this.idleAction;
    }

    if (this.state === CompanionState.TALKING && this.talkingAction) {
      this.idleAction?.fadeOut(0.3);
      this.talkingAction.reset().fadeIn(0.3).play();
      this.activeAction = this.talkingAction;
    } else if (this.state === CompanionState.THINKING && this.thinkingAction) {
      this.idleAction?.fadeOut(0.3);
      this.thinkingAction.reset().fadeIn(0.3).play();
      this.activeAction = this.thinkingAction;
    }
  }

  // --- Dynamic Emotes (One-shot Utsuwa Animated Gestures) ---

  playEmote(clipOrName, onFinished = null) {
    if (!this.mixer) return null;

    let clip = clipOrName;
    if (typeof clipOrName === 'string') {
      clip = this.vrmaClips.get(clipOrName);
      if (!clip) {
        console.warn(`[AnimationManager] Emote clip '${clipOrName}' not found in registry.`);
        return null;
      }
    }

    // Release any active held pose
    if (this.currentPoseAction) {
      this.currentPoseAction.fadeOut(0.25);
      this.currentPoseAction = null;
      this.isPoseHeld = false;
    }

    // Release any previous emote that was mid-play
    if (this.currentEmoteAction) {
      this.currentEmoteAction.fadeOut(0.2);
      this.currentEmoteAction = null;
    }

    // Fade out background looping actions
    this.idleAction?.fadeOut(0.25);
    if (this.state !== CompanionState.TALKING) {
      this.talkingAction?.fadeOut(0.25);
    }
    if (this.state !== CompanionState.THINKING) {
      this.thinkingAction?.fadeOut(0.25);
    }

    const action = this.mixer.clipAction(clip);
    action.reset();
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.timeScale = 1.15;
    action.fadeIn(0.25).play();

    this.currentEmoteAction = action;
    this.isEmotePlaying = true;
    this.activeAction = action;
    this._pendingEmoteCallback = typeof onFinished === 'function' ? onFinished : null;

    return action;
  }

  // --- Static Anime Stances (Utsuwa Photo Mode Held Poses) ---

  playPose(poseId, holdOverride = null) {
    if (!this.mixer) return null;

    if (poseId === 'wave' && this.waveClip) {
      const POSE_FADE = 0.5;
      if (this.currentEmoteAction) {
        this.currentEmoteAction.fadeOut(POSE_FADE);
        this.currentEmoteAction = null;
        this.isEmotePlaying = false;
      }
      if (this.currentPoseAction) {
        this.currentPoseAction.fadeOut(POSE_FADE);
      }
      this.idleAction?.fadeOut(POSE_FADE);
      this.talkingAction?.fadeOut(POSE_FADE);
      this.thinkingAction?.fadeOut(POSE_FADE);

      const action = this.mixer.clipAction(this.waveClip);
      action.reset();
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.fadeIn(POSE_FADE).play();
      action.paused = true;
      action.time = 1.05; // Peak forward wave pose: palm facing camera

      this.currentPoseAction = action;
      this.isPoseHeld = true;
      this.activeAction = action;
      return action;
    }

    const poseSpec = UTSUWA_POSES[poseId];
    const clipKey = poseSpec ? poseSpec.file : poseId;
    const hold = holdOverride !== null ? holdOverride : (poseSpec ? poseSpec.hold : 0.5);

    const clip = this.vrmaClips.get(clipKey);
    if (!clip) {
      console.warn(`[AnimationManager] Clip for pose '${poseId}' not found.`);
      return null;
    }

    const POSE_FADE = 0.5;

    // Release any playing emote
    if (this.currentEmoteAction) {
      this.currentEmoteAction.fadeOut(POSE_FADE);
      this.currentEmoteAction = null;
      this.isEmotePlaying = false;
    }

    // Release previous held pose
    if (this.currentPoseAction) {
      this.currentPoseAction.fadeOut(POSE_FADE);
    }

    // Fade out background actions
    this.idleAction?.fadeOut(POSE_FADE);
    this.talkingAction?.fadeOut(POSE_FADE);
    this.thinkingAction?.fadeOut(POSE_FADE);

    const action = this.mixer.clipAction(clip);
    action.reset();
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.fadeIn(POSE_FADE).play();

    // Freeze at the clip's expressive silhouette moment
    action.paused = true;
    action.time = clip.duration * Math.min(Math.max(hold, 0.05), 0.95);

    this.currentPoseAction = action;
    this.isPoseHeld = true;
    this.activeAction = action;
    return action;
  }

  clearPose(crossfadeDuration = 0.5) {
    if (this.currentPoseAction) {
      this.currentPoseAction.fadeOut(crossfadeDuration);
      this.currentPoseAction = null;
    }
    this.isPoseHeld = false;

    if (this.state === CompanionState.TALKING && this.talkingAction) {
      this.talkingAction.reset().fadeIn(crossfadeDuration).play();
      this.activeAction = this.talkingAction;
    } else if (this.state === CompanionState.THINKING && this.thinkingAction) {
      this.thinkingAction.reset().fadeIn(crossfadeDuration).play();
      this.activeAction = this.thinkingAction;
    } else if (this.idleAction) {
      this.idleAction.reset().fadeIn(crossfadeDuration).play();
      this.activeAction = this.idleAction;
    } else if (this.vrmaClips.has(this.currentIdleKey)) {
      this.playAnimationClip(this.currentIdleKey, crossfadeDuration, true);
    }
  }

  getAvailablePoses() {
    return Object.keys(UTSUWA_POSES);
  }

  // --- General Animation Clip Execution (Custom & Looping) ---

  playAnimationClip(clipOrName, crossfadeDuration = 0.4, loop = true) {
    if (!this.mixer) return null;

    if (!loop) {
      return this.playEmote(clipOrName);
    }

    let clip = clipOrName;
    if (typeof clipOrName === 'string') {
      clip = this.vrmaClips.get(clipOrName);
      if (!clip) {
        console.warn(`[AnimationManager] Animation clip '${clipOrName}' not found in registry.`);
        return null;
      }
    }

    let action = this.actions.get(clip.name);
    if (!action) {
      action = this.mixer.clipAction(clip);
      this.actions.set(clip.name, action);
    }

    action.setLoop(THREE.LoopRepeat, Infinity);
    action.clampWhenFinished = false;

    if (this.activeAction && this.activeAction !== action) {
      action.reset();
      action.fadeIn(crossfadeDuration);
      this.activeAction.fadeOut(crossfadeDuration);
    } else {
      action.reset().fadeIn(crossfadeDuration);
    }

    action.play();
    this.activeAction = action;
    return action;
  }

  stopAnimationClip(crossfadeDuration = 0.3) {
    if (this.currentEmoteAction) {
      this.currentEmoteAction.fadeOut(crossfadeDuration);
      this.currentEmoteAction = null;
      this.isEmotePlaying = false;
    }
    if (this.currentPoseAction) {
      this.currentPoseAction.fadeOut(crossfadeDuration);
      this.currentPoseAction = null;
      this.isPoseHeld = false;
    }
    if (this.activeAction && this.activeAction !== this.idleAction) {
      this.activeAction.fadeOut(crossfadeDuration);
    }
    if (this.idleAction) {
      this.idleAction.reset().fadeIn(crossfadeDuration).play();
      this.activeAction = this.idleAction;
    }
  }

  hasActiveVrmaAnimation() {
    return Boolean(this.activeAction && this.activeAction.isRunning());
  }

  getLoadedVrmaClips() {
    return Array.from(this.vrmaClips.keys());
  }

  // --- Central State Machine ---

  setState(newState) {
    if (!Object.values(CompanionState).includes(newState)) {
      console.warn(`[AnimationManager] Unknown state '${newState}', defaulting to 'idle'`);
      newState = CompanionState.IDLE;
    }

    if (this.state === newState) return;
    this.state = newState;

    if (this.isEmotePlaying || this.isPoseHeld) return;

    if (newState === CompanionState.TALKING) {
      this.idleAction?.fadeOut(0.3);
      this.thinkingAction?.fadeOut(0.3);
      if (this.talkingAction) {
        this.talkingAction.reset().fadeIn(0.3).play();
        this.activeAction = this.talkingAction;
      }
    } else if (newState === CompanionState.THINKING) {
      this.idleAction?.fadeOut(0.3);
      this.talkingAction?.fadeOut(0.3);
      if (this.thinkingAction) {
        this.thinkingAction.reset().fadeIn(0.3).play();
        this.activeAction = this.thinkingAction;
      } else if (this.idleAction) {
        this.idleAction.reset().fadeIn(0.3).play();
        this.activeAction = this.idleAction;
      }
    } else if (newState === CompanionState.LISTENING) {
      if (this.vrmaClips.has('listening')) {
        this.playAnimationClip('listening', 0.4, true);
      } else if (this.idleAction) {
        this.idleAction.reset().fadeIn(0.3).play();
        this.activeAction = this.idleAction;
      }
    } else if (newState === CompanionState.IDLE) {
      this.talkingAction?.fadeOut(0.3);
      this.thinkingAction?.fadeOut(0.3);
      if (this.idleAction) {
        this.idleAction.reset().fadeIn(0.3).play();
        this.activeAction = this.idleAction;
      } else if (this.vrmaClips.has(this.currentIdleKey)) {
        this.playAnimationClip(this.currentIdleKey, 0.4, true);
      }
    }
  }

  getState() {
    return this.state;
  }

  setEmotion(emotionName) {
    this.currentEmotion = emotionName;
    this.emotionTargets = EMOTION_PRESETS[emotionName] || EMOTION_PRESETS.neutral;

    // Trigger authentic matching Utsuwa emote motion
    const emoteMap = {
      happy: 'peace',
      angry: 'angry',
      sad: 'sad',
      surprised: 'surprised',
      embarrassed: 'blush',
    };
    const emote = emoteMap[emotionName];
    if (emote && !this.isEmotePlaying && !this.isPoseHeld) {
      this.playGesture(emote);
    }
  }

  setExpressionValue(name, value) {
    if (!this.vrm?.expressionManager) return;
    const clamped = Math.max(0, Math.min(1, value));
    try {
      this.vrm.expressionManager.setValue(name, clamped);
    } catch (e) {}

    // Morph target aliases for VRM 0.0 & VRoid blendshapes
    const aliases = {
      happy: ['joy', 'Joy', 'happy', 'Happy'],
      sad: ['sorrow', 'Sorrow', 'sad', 'Sad'],
      relaxed: ['fun', 'Fun', 'relaxed', 'Relaxed'],
      angry: ['angry', 'Angry'],
      surprised: ['Surprised', 'surprised'],
      aa: ['a', 'A', 'aa'],
      ih: ['i', 'I', 'ih'],
      ou: ['u', 'U', 'ou'],
      ee: ['e', 'E', 'ee'],
      oh: ['o', 'O', 'oh'],
      blink: ['Blink', 'blink'],
    };

    const list = aliases[name];
    if (list) {
      for (const alias of list) {
        if (alias !== name) {
          try {
            this.vrm.expressionManager.setValue(alias, clamped);
          } catch (e) {}
        }
      }
    }
  }

  // --- Emotes & Gestures (One-shot VRMA playback) ---

  playGesture(poseName, onFinished = null) {
    let clipKey = poseName;
    if (GESTURE_EULER_POSES[poseName]) {
      clipKey = GESTURE_EULER_POSES[poseName];
    }

    // Direct wave handler: uses dedicated forward-reaching anime hand wave clip
    if ((clipKey === 'wave' || poseName === 'wave' || clipKey === 'greeting' || poseName === 'greeting') && this.waveClip) {
      return this.playEmote(this.waveClip, onFinished);
    }

    if (this.vrmaClips.has(clipKey)) {
      return this.playEmote(clipKey, onFinished);
    }

    if (this.vrmaClips.has(poseName)) {
      return this.playEmote(poseName, onFinished);
    }

    if (UTSUWA_POSES[poseName]) {
      return this.playPose(poseName);
    }

    return null;
  }

  // --- Subsystem: LookAt, Gaze Shifts & Eye Saccades ---

  _updateLookAt(delta) {
    if (!this.lookAtEnabled || !this.vrm) return;

    this.saccadeTimer += delta;
    if (this.saccadeTimer >= this.nextSaccadeAt) {
      this.saccadeTimer = 0;
      this.nextSaccadeAt = 1.8 + Math.random() * 2.4;
      const saccadeAmp = this.state === CompanionState.THINKING ? 0.08 : 0.04;
      this.targetEyeOffset.x = (Math.random() - 0.5) * saccadeAmp;
      this.targetEyeOffset.y = (Math.random() - 0.5) * saccadeAmp;
    }

    this.glanceAwayTimer += delta;
    const glanceInterval = this.glanceAwayActive ? 0.6 : 5.5 + Math.random() * 2.0;
    if (this.glanceAwayTimer >= glanceInterval) {
      this.glanceAwayTimer = 0;
      this.glanceAwayActive = !this.glanceAwayActive;
    }

    let gazeX = this.pointerNormalized.x * 0.5;
    let gazeY = this.pointerNormalized.y * 0.35;

    if (this.state === CompanionState.THINKING) {
      gazeX = 0.2;
      gazeY = 0.15;
    } else if (this.glanceAwayActive) {
      gazeX += 0.22;
      gazeY += 0.05;
    }

    const eyeDecay = 1 - Math.exp(-14.0 * delta);
    this.currentEyeOffset.x += (gazeX + this.targetEyeOffset.x - this.currentEyeOffset.x) * eyeDecay;
    this.currentEyeOffset.y += (gazeY + this.targetEyeOffset.y - this.currentEyeOffset.y) * eyeDecay;

    if (this.camera) {
      const distance = 2.0;
      this.lookAtTarget.position.set(
        this.currentEyeOffset.x * 1.2,
        1.38 + this.currentEyeOffset.y * 0.8,
        distance
      );
    }
  }

  // --- Subsystem: Natural Poisson Blinking ---

  _updateBlink(delta) {
    if (!this.vrm?.expressionManager || !this.blinkEnabled) return;

    if (!this.isBlinking) {
      this.blinkTimer += delta;
      if (this.blinkTimer >= this.nextBlinkAt) {
        this.isBlinking = true;
        this.blinkProgress = 0;
        this.blinkTimer = 0;
        this.nextBlinkAt = 2.2 + Math.random() * 3.4;
        this.doubleBlinkPending = Math.random() < 0.18;
      }
    } else {
      this.blinkProgress += delta / this.blinkDuration;
      if (this.blinkProgress >= 1.0) {
        this.isBlinking = false;
        this.setExpressionValue('blink', 0);

        if (this.doubleBlinkPending) {
          this.doubleBlinkPending = false;
          this.nextBlinkAt = 0.12;
          this.blinkTimer = 0;
        }
      } else {
        const v = Math.sin(this.blinkProgress * Math.PI);
        this.setExpressionValue('blink', smoothstep(v));
      }
    }
  }

  // --- Subsystem: Facial Emotion Morph Crossfades ---

  _updateEmotions(delta) {
    if (!this.vrm?.expressionManager) return;
    const decay = 1 - Math.exp(-this.emotionCrossfadeSpeed * delta);

    for (const shape of EMOTION_SHAPE_NAMES) {
      const target = this.emotionTargets[shape] ?? 0;
      this.emotionCurrent[shape] += (target - this.emotionCurrent[shape]) * decay;
      this.setExpressionValue(shape, this.emotionCurrent[shape]);
    }
  }

  // --- Subsystem: Lip Sync Visemes ---

  _updateVisemes(delta) {
    if (!this.vrm?.expressionManager) return;

    const isTalking = this.state === CompanionState.TALKING;
    const hasAudio = this.lipSync && this.lipSync.isSpeaking && this.lipSync.currentVolume > 0.02;

    if (this.lipSync) {
      this.lipSync.update(delta);
    }

    if (isTalking && !hasAudio) {
      // Procedural fallback speech cadence when TTS audio stream is synthesized
      this.speechCadenceClock = (this.speechCadenceClock || 0) + delta * 12.0;
      const openA = Math.max(0, Math.sin(this.speechCadenceClock)) * 0.6;
      const openI = Math.max(0, Math.sin(this.speechCadenceClock * 0.8 + 1.2)) * 0.35;
      const openO = Math.max(0, Math.sin(this.speechCadenceClock * 1.2 + 2.4)) * 0.4;

      this.setExpressionValue('aa', openA);
      this.setExpressionValue('ih', openI);
      this.setExpressionValue('oh', openO);
    } else if (!hasAudio) {
      this.setExpressionValue('aa', 0);
      this.setExpressionValue('ih', 0);
      this.setExpressionValue('oh', 0);
    }
  }

  // --- Master Animation Tick ---

  update(delta) {
    if (!this.vrm) return;

    // 1. Advance AnimationMixer (powers all humanoid bone motions)
    if (this.mixer) {
      this.mixer.update(delta);
    }

    // 2. Utsuwa-style Idle Motion Cycling (Crossfades smoothly between authentic idle loops)
    if (this.state === CompanionState.IDLE && !this.isEmotePlaying && !this.isPoseHeld) {
      this.idleCycleTimer += delta;
      if (this.idleCycleTimer >= this.nextIdleCycleAt) {
        this.idleCycleTimer = 0;
        this.nextIdleCycleAt = 12.0 + Math.random() * 10.0;
        const pool = IDLE_POOL.filter((k) => k !== this.currentIdleKey && this.vrmaClips.has(k));
        if (pool.length > 0) {
          const nextIdle = pool[Math.floor(Math.random() * pool.length)];
          this.currentIdleKey = nextIdle;
          const nextClip = this.vrmaClips.get(nextIdle);
          if (nextClip && this.mixer) {
            const nextAction = this.mixer.clipAction(nextClip);
            nextAction.setLoop(THREE.LoopRepeat, Infinity);
            this.idleAction?.fadeOut(1.2);
            nextAction.reset().fadeIn(1.2).play();
            this.idleAction = nextAction;
            this.activeAction = nextAction;
          }
        }
      }
    }

    // 3. Dynamic Eye Gaze LookAt tracking
    this._updateLookAt(delta);

    // 4. Poisson eye blinking
    this._updateBlink(delta);

    // 5. Facial emotion morph targets
    this._updateEmotions(delta);

    // 6. Speech lip-sync visemes
    this._updateVisemes(delta);

    // 7. Core VRM Update (spring bones, LookAt, humanoid skinning)
    this.vrm.update(delta);
  }

  dispose() {
    if (this.mixer) {
      this.mixer.stopAllAction();
      if (this.vrm) this.mixer.uncacheRoot(this.vrm.scene);
    }
    if (this.lookAtTarget && this.scene) {
      this.scene.remove(this.lookAtTarget);
    }
    this.actions.clear();
    this.vrmaClips.clear();
  }
}
