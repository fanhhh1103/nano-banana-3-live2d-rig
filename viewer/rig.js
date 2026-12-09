import { Live2DEngine, Spring1D } from './engine.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Expression target presets (tuned for natural, charming Japanese anime Live2D emotions!)
const EXPRESSIONS = {
  normal: {
    eyeL: 1.0, eyeR: 1.0, brow: 0.0, browAng: 0.0, browArch: 0.0, browAsym: 0.0,
    mouth: 0.0, blush: 0.16,
    headX: 0, headY: 0, headZ: 0, gazeX: 0, gazeY: 0,
    earDrop: 0.0, mouthPout: 0.0, mouthSurp: 0.0, pupilScale: 1.0
  },
  pout: {
    eyeL: 0.85, eyeR: 0.85, brow: -0.58, browAng: -0.82, browArch: -0.35, browAsym: 0.0,
    mouth: 0.0, blush: 0.48,
    headX: 6.5, headY: -2.5, headZ: -6.5, gazeX: -0.28, gazeY: 0.04,
    earDrop: -0.45, mouthPout: 1.0, mouthSurp: 0.0, pupilScale: 0.98
  },
  blush: {
    eyeL: 0.90, eyeR: 0.90, brow: 0.18, browAng: 0.72, browArch: 0.45, browAsym: 0.0,
    mouth: 0.0, blush: 0.92,
    headX: -5.5, headY: -4.5, headZ: 7.5, gazeX: 0.28, gazeY: -0.10,
    earDrop: -0.30, mouthPout: 0.0, mouthSurp: 0.0, pupilScale: 1.03
  },
  wink: {
    eyeL: 1.0, eyeR: 0.0, brow: 0.35, browAng: 0.0, browArch: 0.35, browAsym: 0.0,
    mouth: 0.95, blush: 0.36,
    headX: 5.5, headY: 2.0, headZ: 8.5, gazeX: -0.06, gazeY: 0.02,
    earDrop: 0.28, mouthPout: 0.0, mouthSurp: 0.0, pupilScale: 1.02
  },
  surprised: {
    eyeL: 1.07, eyeR: 1.07, brow: 0.92, browAng: 0.06, browArch: 0.85, browAsym: 0.0,
    mouth: 0.95, blush: 0.22,
    headX: 0.0, headY: 5.5, headZ: -1.8, gazeX: 0.0, gazeY: 0.03,
    earDrop: 0.65, mouthPout: 0.0, mouthSurp: 1.0, pupilScale: 0.91
  },
  sleepy: {
    eyeL: 0.0, eyeR: 0.0, brow: -0.18, browAng: 0.32, browArch: 0.22, browAsym: 0.0,
    mouth: 0.0, blush: 0.30,
    headX: -2.0, headY: -5.5, headZ: 9.0, gazeX: 0.0, gazeY: -0.08,
    earDrop: -0.55, mouthPout: 0.0, mouthSurp: 0.0, pupilScale: 1.0
  },
  thinking: {
    eyeL: 0.88, eyeR: 0.95, brow: -0.18, browAng: -0.32, browArch: -0.10, browAsym: 0.45,
    mouth: 0.0, blush: 0.14,
    headX: 8.5, headY: 5.0, headZ: -7.5, gazeX: 0.34, gazeY: 0.15,
    earDrop: -0.22, mouthPout: 1.0, mouthSurp: 0.0, pupilScale: 0.97
  }
};

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load ' + url));
    img.src = url;
  });
}

function rotateAround(x, y, px, py, rad) {
  const dx = x - px;
  const dy = y - py;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [px + dx * c - dy * s, py + dx * s + dy * c];
}

async function main() {
  const canvas = document.getElementById('gl-canvas');
  const engine = new Live2DEngine(canvas);

  const manifestRes = await fetch('../assets/parts/rig_manifest.json?v=' + Date.now());
  const manifest = await manifestRes.json();

  const aspect = manifest.canvasW / manifest.canvasH;
  const toModelX = (u) => (u * 2.0 - 1.0) * aspect;
  const toModelY = (v) => 1.0 - v * 2.0;

  // Load all extracted Nano Banana 3 PNG layers
  const loadedLayers = [];
  for (const def of manifest.layers) {
    const img = await loadImage('../assets/parts/' + def.file + '?v=' + Date.now());
    const layer = engine.addLayer({
      ...def,
      canvasW: manifest.canvasW,
      canvasH: manifest.canvasH,
    }, img);
    loadedLayers.push({ def, layer });
  }

  // Build right-sidebar Part Layers list (topmost layers first, just like Live2D)
  const layerListEl = document.getElementById('layer-list');
  const uiLayers = [...loadedLayers].filter(x => !x.def.hideInList).reverse();
  for (const { def, layer } of uiLayers) {
    const row = document.createElement('label');
    row.className = 'layer-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = layer.visible;
    cb.addEventListener('change', () => {
      layer.visible = cb.checked;
      // Sync paired closed/mask sublayers if toggled
      if (def.linkedIds) {
        for (const lid of def.linkedIds) {
          const linked = engine.layerMap.get(lid);
          if (linked) linked.visible = cb.checked;
        }
      }
    });
    const thumb = document.createElement('img');
    thumb.className = 'layer-thumb';
    thumb.src = '../assets/parts/' + def.file;
    const nameSpan = document.createElement('span');
    nameSpan.className = 'layer-name';
    nameSpan.textContent = def.label;
    const gridSpan = document.createElement('span');
    gridSpan.className = 'layer-grid';
    gridSpan.textContent = `${def.cols}×${def.rows}`;
    row.append(cb, thumb, nameSpan, gridSpan);
    layerListEl.appendChild(row);
  }

  // Key anatomical anchors in model space
  const A = manifest.anchors;
  const neckPivot = [toModelX(A.neck[0]), toModelY(A.neck[1])];
  const headCenter = [toModelX(A.headCenter[0]), toModelY(A.headCenter[1])];
  const eyeLCenter = [toModelX(A.eyeL[0]), toModelY(A.eyeL[1])];
  const eyeRCenter = [toModelX(A.eyeR[0]), toModelY(A.eyeR[1])];
  const browLCenter = A.browL ? [toModelX(A.browL[0]), toModelY(A.browL[1])] : [eyeLCenter[0], eyeLCenter[1] + 0.055];
  const browRCenter = A.browR ? [toModelX(A.browR[0]), toModelY(A.browR[1])] : [eyeRCenter[0], eyeRCenter[1] + 0.055];
  const eyeLLashDrop = A.eyeLLashDrop || 0.014;
  const eyeRLashDrop = A.eyeRLashDrop || 0.016;
  const mouthCenter = [toModelX(A.mouth[0]), toModelY(A.mouth[1])];
  const earLPivot = [toModelX(A.earL[0]), toModelY(A.earL[1])];
  const earRPivot = [toModelX(A.earR[0]), toModelY(A.earR[1])];
  const ahogePivot = [toModelX(A.ahoge[0]), toModelY(A.ahoge[1])];
  const tailPivot = [toModelX(A.tailRoot[0]), toModelY(A.tailRoot[1])];
  const waistPivot = [toModelX(A.waist[0]), toModelY(A.waist[1])];
  const faceW = A.faceRadius[0] * 2 * aspect;
  const faceH = A.faceRadius[1] * 2;

  // Live rig parameter state
  const state = {
    headX: 0, headY: 0, headZ: 0,
    eyeL: 1, eyeR: 1,
    gazeX: 0, gazeY: 0,
    brow: 0, mouth: 0, blush: 0.16,
    bodyX: 0, bodyZ: 0,
    breath: 0.45,
    physScale: 1.0,
    hairSway: 0.70,
    tailWag: 0.55,
    wind: 0.0,
    // Internal smooth states
    earDrop: 0, mouthPout: 0, mouthSurp: 0, browAng: 0, browArch: 0, browAsym: 0, pupilScale: 1.0,
    bounceY: 0,
    explodeTarget: 0
  };

  // User / preset targets
  const target = { ...state };
  const toggles = {
    dragGaze: true,
    autoBlink: true,
    breathing: true,
    physics: true,
    showMesh: false,
    layerSplit: false,
  };
  let activeExpr = 'normal';
  let activeMotion = null;
  let motionTime = 0;
  let manualOverride = false;
  let thinkingTimer = 487.0;
  let thoughtAlpha = 0.0;
  let splitBannerAlpha = 0.0;
  let camTarget = { zoom: 1.72, panX: -0.05, panY: -0.60 };
  let camSmooth = false;

  // Second-order spring-damper physics chains
  const sp = {
    bangsX: new Spring1D(135, 11.5),
    bangsY: new Spring1D(160, 13.0),
    sideHairL: new Spring1D(92, 8.2),
    sideHairR: new Spring1D(88, 8.0),
    backHair: new Spring1D(52, 5.8),
    backHairTip: new Spring1D(34, 4.4),
    ahoge: new Spring1D(115, 5.2),      // bouncy underdamped ahoge!
    earL: new Spring1D(105, 8.5),
    earR: new Spring1D(105, 8.5),
    tailBase: new Spring1D(44, 4.8),
    tailTip: new Spring1D(28, 3.6),
    chestY: new Spring1D(140, 10.0),
    hopY: new Spring1D(180, 12.5),
  };

  let prevHeadX = 0, prevHeadY = 0, prevHeadZ = 0, prevBodyX = 0;

  // Auto-blink state machine
  let blinkCountdown = 2.4;
  let blinkPhase = 0; // 0 = idle, >0 = closing/opening
  let blinkValue = 1.0;

  // Bind sliders
  const sliderIds = [
    'headX', 'headY', 'headZ',
    'eyeL', 'eyeR', 'gazeX', 'gazeY', 'brow', 'mouth', 'blush',
    'bodyX', 'bodyZ', 'breath', 'physScale', 'hairSway', 'tailWag', 'wind'
  ];
  const sliders = {};
  const valLabels = {};
  for (const k of sliderIds) {
    sliders[k] = document.getElementById('p-' + k);
    valLabels[k] = document.getElementById('v-' + k);
    sliders[k].addEventListener('input', () => {
      const v = parseFloat(sliders[k].value);
      target[k] = v;
      state[k] = v;
      if (k === 'brow') {
        target.browAng = v < 0 ? v * 0.85 : 0.0;
        target.browArch = v * 0.70;
        state.browAng = target.browAng;
        state.browArch = target.browArch;
      }
      if (k === 'headX' || k === 'headY' || k === 'headZ' || k === 'eyeL' || k === 'eyeR' || k === 'mouth' || k === 'brow') {
        manualOverride = true;
      }
    });
  }

  function syncSlidersUI() {
    for (const k of sliderIds) {
      const v = state[k];
      if (document.activeElement !== sliders[k]) {
        sliders[k].value = v;
      }
      const decimals = (k === 'headX' || k === 'headY' || k === 'headZ' || k === 'bodyX' || k === 'bodyZ') ? 1 : 2;
      valLabels[k].textContent = v.toFixed(decimals);
    }
  }

  // Expression buttons
  const exprButtons = document.querySelectorAll('#expr-buttons .action-btn');
  const thoughtBubble = document.getElementById('thought-bubble');
  const thinkSecEl = document.getElementById('think-sec');

  function setExpression(name) {
    if (!EXPRESSIONS[name]) return;
    activeExpr = name;
    manualOverride = false;
    const preset = EXPRESSIONS[name];
    for (const [k, v] of Object.entries(preset)) {
      target[k] = v;
    }
    // Kick physics slightly on expression change for lively reaction!
    sp.ahoge.v += (name === 'surprised' ? 14 : name === 'pout' ? -9 : 5);
    sp.earL.v += (name === 'surprised' ? 8 : -3);
    sp.earR.v += (name === 'surprised' ? 8 : -3);

    exprButtons.forEach(b => b.classList.toggle('active', b.dataset.expr === name));
  }

  exprButtons.forEach(btn => {
    btn.addEventListener('click', () => setExpression(btn.dataset.expr));
  });

  // Motion buttons
  const motionButtons = document.querySelectorAll('#motion-buttons .action-btn');
  function triggerMotion(name) {
    if (activeMotion === name && (name === 'talk' || name === 'breeze' || name === 'tailwag')) {
      activeMotion = null;
      motionButtons.forEach(b => b.classList.remove('motion-active'));
      return;
    }
    activeMotion = name;
    motionTime = 0;
    if (name === 'bounce') {
      sp.hopY.v = 1.95;
      sp.chestY.v = -1.1;
      sp.ahoge.v += 16;
      sp.tailBase.v += 8;
    }
    motionButtons.forEach(b => b.classList.toggle('motion-active', b.dataset.motion === name));
  }
  motionButtons.forEach(btn => {
    btn.addEventListener('click', () => triggerMotion(btn.dataset.motion));
  });

  // Top toolbar toggles
  const bindToggle = (id, key, onChange) => {
    const btn = document.getElementById(id);
    btn.addEventListener('click', () => {
      toggles[key] = !toggles[key];
      btn.classList.toggle('active', toggles[key]);
      if (onChange) onChange(toggles[key]);
    });
    return btn;
  };
  bindToggle('btn-gaze', 'dragGaze');
  bindToggle('btn-blink', 'autoBlink');
  bindToggle('btn-breath', 'breathing');
  bindToggle('btn-physics', 'physics');
  const btnMesh = bindToggle('btn-mesh', 'showMesh', (v) => { engine.showMesh = v; });
  const splitBanner = document.getElementById('split-banner');
  const btnSplit = bindToggle('btn-split', 'layerSplit', (v) => {
    state.explodeTarget = v ? 1.0 : 0.0;
  });

  // Background cycler
  const bgThemes = [
    { cls: 'bg-deepsea', label: 'BG: Deep Sea' },
    { cls: 'bg-dark', label: 'BG: Dark' },
    { cls: 'bg-cream', label: 'BG: Studio' },
    { cls: 'bg-green', label: 'BG: Chroma' },
  ];
  let bgIdx = 0;
  const stageBg = document.getElementById('stage-bg');
  const btnBg = document.getElementById('btn-bg');
  btnBg.addEventListener('click', () => {
    bgIdx = (bgIdx + 1) % bgThemes.length;
    stageBg.className = bgThemes[bgIdx].cls;
    btnBg.textContent = bgThemes[bgIdx].label;
  });

  function resetView() {
    camSmooth = false;
    engine.zoom = 1.72;
    engine.panX = -0.05;
    engine.panY = -0.60;
  }
  resetView();

  document.getElementById('btn-reset-view').addEventListener('click', resetView);
  document.getElementById('btn-reset-params').addEventListener('click', () => {
    activeMotion = null;
    motionButtons.forEach(b => b.classList.remove('motion-active'));
    target.wind = 0; state.wind = 0;
    target.bodyX = 0; target.bodyZ = 0;
    setExpression('normal');
  });

  // Pointer interaction (left-drag = gaze/head, click = hop, right-drag = pan, wheel = zoom)
  let dragging = false;
  let rightDragging = false;
  let dragStart = [0, 0];
  let dragMoved = false;
  let pointerTarget = null;

  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    dragStart = [e.clientX, e.clientY];
    dragMoved = false;
    if (e.button === 2) {
      rightDragging = true;
    } else {
      dragging = true;
      updateGazeFromPointer(e);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const dx = e.clientX - dragStart[0];
    const dy = e.clientY - dragStart[1];
    if (Math.hypot(dx, dy) > 4) dragMoved = true;

    if (rightDragging) {
      engine.panX += (e.movementX / canvas.clientHeight) * 2.2 / engine.zoom;
      engine.panY -= (e.movementY / canvas.clientHeight) * 2.2 / engine.zoom;
    } else if (dragging && toggles.dragGaze) {
      updateGazeFromPointer(e);
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    if (dragging && !dragMoved) {
      triggerMotion('bounce');
    }
    dragging = false;
    rightDragging = false;
    pointerTarget = null;
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 0.92 : 1.08;
    engine.zoom = clamp(engine.zoom * factor, 0.55, 2.8);
  }, { passive: false });

  function updateGazeFromPointer(e) {
    const rect = canvas.getBoundingClientRect();
    const nx = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    const ny = clamp(1 - ((e.clientY - rect.top) / rect.height) * 2, -1, 1);
    pointerTarget = {
      headX: nx * 20,
      headY: ny * 15,
      headZ: -nx * 6,
      gazeX: clamp(nx * 0.82, -0.82, 0.82),
      gazeY: clamp(ny * 0.78, -0.78, 0.78),
      bodyX: nx * 5.0,
      bodyZ: -nx * 3.0
    };
  }

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === 'r') resetView();
    if (k === 'm') btnMesh.click();
    if (k === 'e') btnSplit.click();
  });

  // ---------------------------------------------------------------------------
  // Core Deformation & Frame Update
  // ---------------------------------------------------------------------------
  let simTime = 0;

  function stepSimulation(dt) {
    simTime += dt;

    // Smoothly approach explode target & camera target (deterministic on simTime!)
    engine.explodeT = lerp(engine.explodeT, state.explodeTarget, 1 - Math.exp(-dt * 5.2));
    if (Math.abs(engine.explodeT - state.explodeTarget) < 0.001) {
      engine.explodeT = state.explodeTarget;
    }
    if (camSmooth) {
      const cr = 1 - Math.exp(-dt * 4.8);
      engine.zoom = lerp(engine.zoom, camTarget.zoom, cr);
      engine.panX = lerp(engine.panX, camTarget.panX, cr);
      engine.panY = lerp(engine.panY, camTarget.panY, cr);
    }

    // Drive HUD overlays deterministically on simTime (zero CSS transition lag!)
    const dstThought = activeExpr === 'thinking' ? 1.0 : 0.0;
    thoughtAlpha = lerp(thoughtAlpha, dstThought, 1 - Math.exp(-dt * 12));
    thoughtBubble.style.opacity = thoughtAlpha < 0.01 ? '0' : thoughtAlpha.toFixed(3);
    thoughtBubble.style.transform = `translateY(${((1 - thoughtAlpha) * 8).toFixed(1)}px) scale(${(0.95 + 0.05 * thoughtAlpha).toFixed(3)})`;

    const dstSplit = engine.explodeT > 0.15 ? smoothstep(0.15, 0.55, engine.explodeT) : 0.0;
    splitBannerAlpha = lerp(splitBannerAlpha, dstSplit, 1 - Math.exp(-dt * 12));
    splitBanner.style.opacity = splitBannerAlpha < 0.01 ? '0' : splitBannerAlpha.toFixed(3);
    splitBanner.style.transform = `translateX(-50%) translateY(${((1 - splitBannerAlpha) * 14).toFixed(1)}px)`;

    // Idle micro life motion (subtle organic drift)
    const idleHeadX = Math.sin(simTime * 0.72) * 1.6 + Math.sin(simTime * 0.31) * 0.9;
    const idleHeadY = Math.sin(simTime * 0.53 + 1.1) * 1.1;
    const idleHeadZ = Math.sin(simTime * 0.61 + 0.5) * 1.2;
    const breathPhase = toggles.breathing ? (0.5 + 0.5 * Math.sin(simTime * 2.15)) : state.breath;
    if (toggles.breathing) {
      state.breath = breathPhase;
    }

    // Motion overrides
    let mHeadX = 0, mHeadY = 0, mHeadZ = 0, mMouth = 0, mWind = 0, mBodyX = 0, mBodyZ = 0, mTailBoost = 0;
    if (activeMotion) {
      motionTime += dt;
      if (activeMotion === 'nod') {
        const env = smoothstep(0, 0.12, motionTime) * (1 - smoothstep(1.3, 1.8, motionTime));
        mHeadY = -Math.sin(motionTime * 9.5) * 14 * env;
        if (motionTime > 1.85) { activeMotion = null; motionButtons.forEach(b => b.classList.remove('motion-active')); }
      } else if (activeMotion === 'tilt') {
        const env = smoothstep(0, 0.25, motionTime) * (1 - smoothstep(2.0, 2.5, motionTime));
        mHeadZ = 18.5 * env;
        mHeadX = -6.0 * env;
        mHeadY = 4.0 * env;
        mBodyZ = 4.2 * env;
        if (motionTime > 2.6) { activeMotion = null; motionButtons.forEach(b => b.classList.remove('motion-active')); }
      } else if (activeMotion === 'talk') {
        const syll = Math.max(0, Math.sin(motionTime * 11.5) * 0.55 + Math.sin(motionTime * 19.3) * 0.32 + 0.28);
        mMouth = clamp(syll * 0.92, 0, 1);
        mHeadY = Math.sin(motionTime * 4.8) * 3.8;
        mHeadZ = Math.sin(motionTime * 2.7) * 3.2;
        mHeadX = Math.sin(motionTime * 1.9) * 3.5;
      } else if (activeMotion === 'breeze') {
        mWind = 0.72 + 0.28 * Math.sin(motionTime * 2.4);
        mHeadZ = Math.sin(motionTime * 1.8) * 2.2;
      } else if (activeMotion === 'bounce') {
        if (motionTime > 1.05) { activeMotion = null; motionButtons.forEach(b => b.classList.remove('motion-active')); }
      } else if (activeMotion === 'tailwag') {
        mTailBoost = 1.0;
        mBodyZ = Math.sin(motionTime * 5.2) * 2.4;
        mHeadZ = -Math.sin(motionTime * 5.2) * 3.0;
      }
    }

    // Thinking 487s Easter egg gentle eye drift + ahoge twitch
    let thinkGazeX = 0, thinkGazeY = 0, thinkAhoge = 0;
    if (activeExpr === 'thinking') {
      thinkingTimer += dt;
      thinkSecEl.textContent = Math.floor(thinkingTimer).toString();
      thinkGazeX = Math.sin(simTime * 1.4) * 0.22;
      thinkGazeY = Math.cos(simTime * 0.9) * 0.14;
      thinkAhoge = Math.sin(simTime * 9.0) * 0.22;
    }

    // Auto blink (crisp asymmetric anime blink: brisk shut, gentle smooth open!)
    if (toggles.autoBlink && activeExpr !== 'sleepy') {
      blinkCountdown -= dt;
      if (blinkCountdown <= 0 && blinkPhase === 0) {
        blinkPhase = 0.001;
      }
      if (blinkPhase > 0) {
        blinkPhase += dt;
        const dur = 0.165;
        if (blinkPhase < dur * 0.36) {
          blinkValue = 1.0 - smoothstep(0, dur * 0.36, blinkPhase);
        } else if (blinkPhase < dur) {
          blinkValue = smoothstep(dur * 0.36, dur, blinkPhase);
        } else {
          blinkPhase = 0;
          blinkValue = 1.0;
          blinkCountdown = 2.6 + Math.random() * 2.4;
        }
      } else {
        blinkValue = 1.0;
      }
    } else {
      blinkValue = 1.0;
    }

    // Interpolate state toward targets (pointer or expression + motion)
    const rate = 1 - Math.exp(-dt * 9.0);
    if (!manualOverride) {
      const dstHeadX = (pointerTarget ? pointerTarget.headX : target.headX) + idleHeadX + mHeadX;
      const dstHeadY = (pointerTarget ? pointerTarget.headY : target.headY) + idleHeadY + mHeadY;
      const dstHeadZ = (pointerTarget ? pointerTarget.headZ : target.headZ) + idleHeadZ + mHeadZ;
      const dstGazeX = (pointerTarget ? pointerTarget.gazeX : target.gazeX) + thinkGazeX;
      const dstGazeY = (pointerTarget ? pointerTarget.gazeY : target.gazeY) + thinkGazeY;
      const dstBodyX = (pointerTarget ? pointerTarget.bodyX : target.bodyX) + mBodyX + dstHeadX * 0.16;
      const dstBodyZ = (pointerTarget ? pointerTarget.bodyZ : target.bodyZ) + mBodyZ + dstHeadZ * 0.22;

      state.headX = lerp(state.headX, clamp(dstHeadX, -30, 30), rate);
      state.headY = lerp(state.headY, clamp(dstHeadY, -30, 30), rate);
      state.headZ = lerp(state.headZ, clamp(dstHeadZ, -25, 25), rate);
      state.gazeX = lerp(state.gazeX, clamp(dstGazeX, -1, 1), 1 - Math.exp(-dt * 14.0));
      state.gazeY = lerp(state.gazeY, clamp(dstGazeY, -1, 1), 1 - Math.exp(-dt * 14.0));
      state.bodyX = lerp(state.bodyX, clamp(dstBodyX, -15, 15), rate * 0.7);
      state.bodyZ = lerp(state.bodyZ, clamp(dstBodyZ, -12, 12), rate * 0.7);
      state.brow = lerp(state.brow, target.brow, rate);
      state.blush = lerp(state.blush, target.blush, rate);
      state.mouth = lerp(state.mouth, Math.max(target.mouth, mMouth), 1 - Math.exp(-dt * 18));
      // Tight responsive eye tracking during blink so mid-blink crossfade never ghosts!
      const eyeTrack = 1 - Math.exp(-dt * (blinkPhase > 0 ? 44 : 18));
      state.eyeL = lerp(state.eyeL, target.eyeL * blinkValue, eyeTrack);
      state.eyeR = lerp(state.eyeR, target.eyeR * (activeExpr === 'wink' ? 1.0 : blinkValue), eyeTrack);
      state.earDrop = lerp(state.earDrop, target.earDrop, rate);
      state.mouthPout = lerp(state.mouthPout, target.mouthPout, rate * 1.4);
      state.mouthSurp = lerp(state.mouthSurp, target.mouthSurp, rate * 1.4);
      state.browAng = lerp(state.browAng, target.browAng, rate);
      state.browArch = lerp(state.browArch, target.browArch, rate);
      state.browAsym = lerp(state.browAsym, target.browAsym, rate);
      state.pupilScale = lerp(state.pupilScale, target.pupilScale, rate);
    }

    const effWind = clamp(state.wind + mWind, -1.2, 1.2);

    // Compute head angular/linear velocities to excite real spring-damper physics
    const dHX = (state.headX - prevHeadX) / Math.max(dt, 0.004);
    const dHY = (state.headY - prevHeadY) / Math.max(dt, 0.004);
    const dHZ = (state.headZ - prevHeadZ) / Math.max(dt, 0.004);
    const dBX = (state.bodyX - prevBodyX) / Math.max(dt, 0.004);
    prevHeadX = state.headX; prevHeadY = state.headY; prevHeadZ = state.headZ; prevBodyX = state.bodyX;

    const pScale = toggles.physics ? state.physScale : 0.0;
    const hSway = state.hairSway * pScale;
    const tWag = state.tailWag * pScale;

    const windGust = effWind * (0.85 + 0.25 * Math.sin(simTime * 5.2));
    const swayIdle = Math.sin(simTime * 1.9) * 0.012;

    const hop = sp.hopY.step(0, dt);
    const chestBounce = sp.chestY.step(0, dt, -hop * 6.5);
    const bangsSX = sp.bangsX.step(windGust * 0.055 + swayIdle, dt, (-dHX * 0.015 - dHZ * 0.022) * hSway);
    const bangsSY = sp.bangsY.step(0, dt, (-dHY * 0.012 - hop * 2.2) * hSway);
    const sideL = sp.sideHairL.step(windGust * 0.095 + swayIdle * 1.5, dt, (-dHX * 0.022 - dHZ * 0.032 - dBX * 0.02) * hSway);
    const sideR = sp.sideHairR.step(windGust * 0.095 - swayIdle * 1.3, dt, (-dHX * 0.020 - dHZ * 0.030 - dBX * 0.02) * hSway);
    const backS = sp.backHair.step(windGust * 0.13 + Math.sin(simTime * 1.45) * 0.018, dt, (-dHX * 0.025 - dHZ * 0.038 - dBX * 0.03) * hSway);
    const backTip = sp.backHairTip.step(backS * 1.45 + Math.sin(simTime * 2.3 + 0.8) * 0.016, dt, 0);
    const ahogeAngle = sp.ahoge.step(windGust * 0.35 + thinkAhoge + Math.sin(simTime * 2.5) * 0.04, dt, (-dHZ * 0.06 - dHX * 0.035 - hop * 9.0) * pScale);
    const earLSpring = sp.earL.step(state.earDrop * 0.22 + Math.sin(simTime * 1.8) * 0.015, dt, (-dHY * 0.012 - hop * 4.0) * pScale);
    const earRSpring = sp.earR.step(state.earDrop * 0.22 + Math.sin(simTime * 1.8 + 0.4) * 0.015, dt, (-dHY * 0.012 - hop * 4.0) * pScale);

    // Whale tail sinuous aquatic wave (gentle wag continuously + extra boost on tailwag!)
    const wagFreq = mTailBoost > 0.5 ? 6.2 : 2.1;
    const wagAmp = (mTailBoost > 0.5 ? 0.28 : 0.085) * tWag;
    const tailTarget = Math.sin(simTime * wagFreq) * wagAmp + windGust * 0.08;
    const tailBaseA = sp.tailBase.step(tailTarget, dt, (-dBX * 0.025 - dHZ * 0.015) * tWag);
    const tailTipA = sp.tailTip.step(tailBaseA * 1.55 + Math.sin(simTime * wagFreq - 1.15) * wagAmp * 0.9, dt, 0);

    // -------------------------------------------------------------------------
    // Compute Live2D Transforms & Deform Every Mesh Layer
    // -------------------------------------------------------------------------
    const ax = state.headX * Math.PI / 180; // yaw rad
    const ay = state.headY * Math.PI / 180; // pitch rad
    const az = state.headZ * Math.PI / 180; // roll rad
    const bxRad = state.bodyX * Math.PI / 180;
    const bzRad = state.bodyZ * Math.PI / 180;

    const sinX = Math.sin(ax);
    const sinY = Math.sin(ay);
    const breathShift = (state.breath - 0.5) * 0.018;
    const hopOffset = hop * 0.10;
    const bodyShiftX = sinX * 0.028 + Math.sin(bxRad) * 0.09;
    const bodyShiftY = breathShift * 0.65 + hopOffset;

    // Shared body-to-head kinematic transform helper
    function transformBody(x, y) {
      let [rx, ry] = rotateAround(x, y, waistPivot[0], waistPivot[1], bzRad * 0.72);
      rx += bodyShiftX;
      ry += bodyShiftY;
      return [rx, ry];
    }

    function transformHead(x, y, zDepth = 0) {
      // First apply subtle neck-base offset from body breathing/tilt
      const [npX, npY] = transformBody(neckPivot[0], neckPivot[1]);
      // Offset relative to neck pivot
      let lx = x - neckPivot[0];
      let ly = y - neckPivot[1];
      // 2.5D spherical head parallax shift proportional to zDepth
      lx += sinX * (0.068 * zDepth);
      ly += sinY * (0.052 * zDepth) + breathShift * 0.45;
      // Rotate around neck pivot by head roll Z
      const c = Math.cos(az), s = Math.sin(az);
      const rx = npX + lx * c - ly * s;
      const ry = npY + lx * s + ly * c;
      return [rx, ry];
    }

    // 1. Whale Tail (behind everything, sinuous 2-segment aquatic bend!)
    const tailLayer = engine.layerMap.get('whale_tail');
    if (tailLayer) {
      tailLayer.deform((bx, by, lu, lv, cx, cy, out) => {
        // Distance outward along tail from root pivot (toward viewer right/up)
        const dx = bx - tailPivot[0];
        const dy = by - tailPivot[1];
        const dist = clamp(Math.hypot(dx, dy) / 0.58, 0, 1.3);
        const angle = tailBaseA * dist + tailTipA * dist * dist * 0.65;
        let [tx, ty] = rotateAround(bx, by, tailPivot[0], tailPivot[1], angle);
        // Subtle counter-parallax behind body
        tx -= sinX * 0.022;
        [tx, ty] = transformBody(tx, ty);
        out[0] = tx; out[1] = ty;
      });
    }

    // 2. Back Hair (counter-parallax depth + graceful S-wave pendulum sway)
    const backHairLayer = engine.layerMap.get('back_hair');
    if (backHairLayer) {
      backHairLayer.deform((bx, by, lu, lv, cx, cy, out) => {
        // Weight increases downward from crown (lv=0) to hair tips (lv=1)
        const w1 = lv * lv;
        const w2 = lv * lv * lv;
        const wave = Math.sin(lv * 4.2 - simTime * 2.6) * 0.008 * Math.abs(effWind) * lv;
        let x = bx + (backS * w1 + (backTip - backS) * w2 + wave) * 0.42;
        let y = by + Math.abs(backS) * w1 * 0.04;
        // Follow head roll gently at top, lag toward bottom
        const topFollow = clamp(1.0 - lv * 0.72, 0.15, 1.0);
        let [hx, hy] = transformHead(x, y, -1.25 * topFollow);
        // Blend bottom tips slightly toward body transform so hair stays anchored nicely
        const [btx, bty] = transformBody(x - sinX * 0.045, y);
        out[0] = lerp(btx, hx, topFollow);
        out[1] = lerp(bty, hy, topFollow);
      });
    }

    // 3. Body (Maid Dress + Neck + Apron + Sleeves — breathing expansion + chest/skirt bounce)
    const bodyLayer = engine.layerMap.get('body');
    if (bodyLayer) {
      bodyLayer.deform((bx, by, lu, lv, cx, cy, out) => {
        // Breathing expands upper chest/shoulders subtly
        const chestBand = Math.exp(-Math.pow((lv - 0.34) / 0.22, 2));
        const skirtWeight = smoothstep(0.45, 1.0, lv);
        let x = bx;
        let y = by;
        // Chest vertical lift + subtle outward puff on inhale
        y += chestBand * (breathShift * 1.25 + chestBounce * 0.022);
        x += (lu - 0.5) * chestBand * (breathShift * 0.6);
        // Slight 2.5D torso twist with Body X
        x += sinX * 0.015 * (1 - skirtWeight);
        // Skirt soft pendulum sway from body motion + wind
        x += skirtWeight * skirtWeight * (backS * 0.14 + effWind * 0.025);
        // Neck top stretches gently to stay seamlessly under moving chin
        const neckBand = 1.0 - smoothstep(0.0, 0.16, lv);
        x += neckBand * sinX * 0.016;
        const [tx, ty] = transformBody(x, y);
        out[0] = tx; out[1] = ty;
      });
    }

    // 4. Whale-Fin Ears (Left & Right — independent pivot droop/perk + 2.5D foreshortening!)
    const earL = engine.layerMap.get('ear_left');
    if (earL) {
      earL.deform((bx, by, lu, lv, cx, cy, out) => {
        const dist = clamp(Math.hypot(bx - earLPivot[0], by - earLPivot[1]) / 0.22, 0, 1.2);
        // Positive earDrop perks ear up (rotates clockwise on left = -angle), negative droops down
        const ang = -earLSpring * (0.7 + 0.5 * dist);
        let [ex, ey] = rotateAround(bx, by, earLPivot[0], earLPivot[1], ang);
        // Foreshorten left ear slightly when turning left, extend when turning right
        const scaleX = 1.0 + sinX * 0.22;
        ex = earLPivot[0] + (ex - earLPivot[0]) * scaleX;
        const [hx, hy] = transformHead(ex, ey, -0.30);
        out[0] = hx; out[1] = hy;
      });
    }
    const earR = engine.layerMap.get('ear_right');
    if (earR) {
      earR.deform((bx, by, lu, lv, cx, cy, out) => {
        const dist = clamp(Math.hypot(bx - earRPivot[0], by - earRPivot[1]) / 0.22, 0, 1.2);
        const ang = earRSpring * (0.7 + 0.5 * dist);
        let [ex, ey] = rotateAround(bx, by, earRPivot[0], earRPivot[1], ang);
        const scaleX = 1.0 - sinX * 0.22;
        ex = earRPivot[0] + (ex - earRPivot[0]) * scaleX;
        const [hx, hy] = transformHead(ex, ey, -0.30);
        out[0] = hx; out[1] = hy;
      });
    }

    // 5. Maid Headdress + Bow
    const headdress = engine.layerMap.get('maid_headdress');
    if (headdress) {
      headdress.deform((bx, by, lu, lv, cx, cy, out) => {
        let x = bx + bangsSX * 0.08 * (1 - lv);
        let y = by + bangsSY * 0.04;
        const [hx, hy] = transformHead(x, y, 0.22);
        out[0] = hx; out[1] = hy;
      });
    }

    // Helper: 2.5D cylindrical face surface warp (center shifts more than outer cheeks!)
    function faceSurfaceOffset(bx, by) {
      const nu = clamp((bx - headCenter[0]) / (faceW * 0.52), -1.2, 1.2);
      const nv = clamp((by - headCenter[1]) / (faceH * 0.52), -1.2, 1.2);
      const cosU = Math.cos(clamp(nu, -1, 1) * Math.PI * 0.5);
      const cosV = Math.cos(clamp(nv, -1, 1) * Math.PI * 0.5);
      // Keep the skin's depth gradient shallow at the silhouette; yaw and
      // pitch gradients add together at the diagonal extremes.
      const depth = lerp(0.35, cosU * cosV, 0.45);
      // Cylindrical 3D surface turn!
      const dx = sinX * (0.048 * depth + 0.012);
      const dy = sinY * (0.038 * depth + 0.008) - Math.abs(sinX) * 0.005 * (1 - cosU);
      // Slight jaw/cheek squeeze on far side
      const farCompress = 1.0 - 0.06 * sinX * nu;
      return [
        headCenter[0] + (bx - headCenter[0]) * farCompress + dx,
        by + dy
      ];
    }

    function featureProjection(center, depth) {
      const [surfaceX, surfaceY] = faceSurfaceOffset(center[0], center[1]);
      const dx = surfaceX - center[0], dy = surfaceY - center[1];
      return (x, y) => transformHead(x + dx, y + dy, depth);
    }

    // 6. Face Base (Clean skin head with subtle cheek puff on Pout + blush shader!)
    const faceBase = engine.layerMap.get('face_base');
    if (faceBase) {
      faceBase.deform((bx, by, lu, lv, cx, cy, out) => {
        let px = bx, py = by;
        // Subtle adorable cheek puff when pouting!
        if (state.mouthPout > 0.01) {
          const cheekY = Math.exp(-Math.pow((lv - 0.74) / 0.15, 2));
          const sideOut = (lu - 0.5) * 2.0;
          px += sideOut * cheekY * state.mouthPout * 0.007;
        }
        const [fx, fy] = faceSurfaceOffset(px, py);
        const [hx, hy] = transformHead(fx, fy, 0.12);
        out[0] = hx; out[1] = hy;
      });
    }

    // Helper for eyes (Left = viewer's left, Right = viewer's right)
    // Project each socket once. Bending the iris over the cheek's depth
    // gradient stretches one pupil and pinches the other during yaw.
    function deformEyeGroup(side, center, openAmt, lashDropExact) {
      const sideSign = side === 'L' ? -1 : 1; // -1 = viewer left, +1 = viewer right
      // Far eye foreshortens subtly when head turns!
      const eyeScaleX = 1.0 - clamp(sideSign * sinX, -0.5, 0.5) * 0.08;
      const projectEye = featureProjection(center, 0.19);
      const squashY = clamp(openAmt, 0.06, 1.12);
      // Lower eyelid stays anchored; upper eyelid descends smoothly to meet eye_closed at openAmt ≈ 0.14!
      const lowerAnchorY = center[1] - 0.017;
      // Subtle gaze-to-eyelid coupling (looking up nudges lid up, looking down relaxes lid slightly!)
      const gazeLidShift = clamp(state.gazeY, -1, 1) * 0.0022 * smoothstep(0.25, 0.90, squashY);
      // Calibrated pixel-exact descent so eye_lash lands squarely on top of eye_closed during blink/wink!
      const closeFrac = clamp((1.0 - squashY) / 0.84, 0.0, 1.08);
      const widenLift = Math.max(0.0, squashY - 1.0) * 0.024;
      const upperDrop = closeFrac * (lashDropExact + 0.0055) - widenLift - gazeLidShift;

      const sclera = engine.layerMap.get(side === 'L' ? 'eye_left_sclera' : 'eye_right_sclera');
      if (sclera) {
        const scY = squashY <= 1.0 ? lerp(0.08, 1.0, clamp((squashY - 0.12) / 0.88, 0, 1)) : squashY;
        sclera.deform((bx, by, lu, lv, cx, cy, out) => {
          let ex = center[0] + (bx - center[0]) * eyeScaleX;
          let ey = lowerAnchorY + (by - lowerAnchorY) * scY + gazeLidShift * (1.0 - lv) * 0.6;
          const [hx, hy] = projectEye(ex, ey);
          out[0] = hx; out[1] = hy;
        });
      }

      const iris = engine.layerMap.get(side === 'L' ? 'eye_left_iris' : 'eye_right_iris');
      if (iris) {
        // Comfortable anatomical gaze range (never clips harshly against corner stencil!)
        const gx = state.gazeX * 0.0075;
        const gy = state.gazeY * 0.0072;
        const pScale = state.pupilScale;
        iris.deform((bx, by, lu, lv, cx, cy, out) => {
          let ex = center[0] + (bx - center[0]) * eyeScaleX * pScale + gx;
          let ey = center[1] + (by - center[1]) * pScale + gy;
          // Gentle downward follow only when eyelid presses down on iris
          if (squashY < 0.95) ey -= (0.95 - squashY) * 0.004;
          const [hx, hy] = projectEye(ex, ey);
          out[0] = hx; out[1] = hy;
        });
      }

      // Smooth curved skin-matched upper eyelid cover glued right above upper lash
      const lidSkin = engine.layerMap.get(side === 'L' ? 'eye_left_lid' : 'eye_right_lid');
      if (lidSkin) {
        lidSkin.deform((bx, by, lu, lv, cx, cy, out) => {
          let ex = center[0] + (bx - center[0]) * eyeScaleX;
          let ey = by - upperDrop;
          const [hx, hy] = projectEye(ex, ey);
          out[0] = hx; out[1] = hy;
        });
      }

      const lashOpen = engine.layerMap.get(side === 'L' ? 'eye_left_lash' : 'eye_right_lash');
      if (lashOpen) {
        lashOpen.deform((bx, by, lu, lv, cx, cy, out) => {
          let ex = center[0] + (bx - center[0]) * eyeScaleX;
          // Subtle arch softening on half-lidded expressions
          const flatten = clamp(1.0 - squashY, 0, 0.45) * Math.sin(lu * Math.PI) * 0.0035;
          let ey = by - upperDrop - flatten;
          const [hx, hy] = projectEye(ex, ey);
          out[0] = hx; out[1] = hy;
        });
      }

      const eyeClosed = engine.layerMap.get(side === 'L' ? 'eye_left_closed' : 'eye_right_closed');
      if (eyeClosed) {
        // Tiny gentle settle when eye reaches full shut so smile-closed eyes feel soft & alive
        const shutSettle = (1.0 - clamp(openAmt / 0.16, 0.0, 1.0)) * 0.0016;
        eyeClosed.deform((bx, by, lu, lv, cx, cy, out) => {
          let ex = center[0] + (bx - center[0]) * eyeScaleX;
          let ey = by - shutSettle;
          const [hx, hy] = projectEye(ex, ey);
          out[0] = hx; out[1] = hy;
        });
      }
    }

    deformEyeGroup('L', eyeLCenter, state.eyeL, eyeLLashDrop);
    deformEyeGroup('R', eyeRCenter, state.eyeR, eyeRLashDrop);

    // Eyebrows (Left & Right — true Live2D 3-param height/angle/arch + skull-locked zDepth = 0.22!)
    for (const [id, sign] of [['brow_left', -1], ['brow_right', 1]]) {
      const browLayer = engine.layerMap.get(id);
      if (!browLayer) continue;
      const bCenter = sign < 0 ? browLCenter : browRCenter;
      const projectBrow = featureProjection(bCenter, 0.22);
      const cx0 = bCenter[0];
      const cy0 = bCenter[1];
      const myEye = sign < 0 ? state.eyeL : state.eyeR;
      // Foreshorten far eyebrow in sync with far eye on head turns!
      const browScaleX = 1.0 - clamp(sign * sinX, -0.5, 0.5) * 0.14;
      // Gentle thinking skepticism asymmetry (subtle & cute, never crashing into lash!)
      const asymShift = state.browAsym * (sign < 0 ? -0.0045 : 0.0065);
      const asymTilt = state.browAsym * (sign < 0 ? -0.065 : 0.055);
      // Natural eyelid-to-brow coupling on blink / wink / sleepy!
      const blinkFollow = -(1.0 - clamp(myEye, 0.0, 1.0)) * 0.0034;
      const winkRelax = (sign > 0 && state.eyeR < 0.3 && state.eyeL > 0.7) ? -0.0030 : 0.0;

      const yOff = state.brow * 0.0115 + asymShift + blinkFollow + winkRelax;
      // WebGL +Y UP: -sign * browAng gives angry `\ /` when browAng < 0, shy `/ \` when browAng > 0, and stays level on surprised/wink!
      const ang = -sign * state.browAng * 0.155 + asymTilt;
      const archAmp = state.browArch * 0.0065 + state.browAsym * (sign < 0 ? -0.0018 : 0.0024);

      browLayer.deform((bx, by, lu, lv, cx, cy, out) => {
        // Organic curved eyebrow bending along lu (real Live2D ParamBrowForm!)
        const arch = Math.sin(lu * Math.PI) * archAmp;
        const sx = cx0 + (bx - cx0) * browScaleX;
        const sy = by + yOff + arch;
        let [px, py] = rotateAround(sx, sy, cx0, cy0 + yOff, ang);
        const [hx, hy] = projectBrow(px, py);
        out[0] = hx; out[1] = hy;
      });
    }

    // Mouths: Normal Closed Smile, Tsundere Pout ('へ'), Happy Open Talk/Wink, Surprised 'o'!
    const mouthClosed = engine.layerMap.get('mouth_closed');
    if (mouthClosed) {
      mouthClosed.deform((bx, by, lu, lv, cx, cy, out) => {
        const [fx, fy] = faceSurfaceOffset(bx, by);
        const [hx, hy] = transformHead(fx, fy, 0.22);
        out[0] = hx; out[1] = hy;
      });
    }
    const mouthPoutLayer = engine.layerMap.get('mouth_pout');
    if (mouthPoutLayer) {
      mouthPoutLayer.deform((bx, by, lu, lv, cx, cy, out) => {
        const [fx, fy] = faceSurfaceOffset(bx, by);
        const [hx, hy] = transformHead(fx, fy, 0.22);
        out[0] = hx; out[1] = hy;
      });
    }
    const mouthOpen = engine.layerMap.get('mouth_open');
    if (mouthOpen) {
      const mScaleY = 0.28 + state.mouth * 0.78;
      const mScaleX = 0.86 + state.mouth * 0.18;
      mouthOpen.deform((bx, by, lu, lv, cx, cy, out) => {
        let mx = mouthCenter[0] + (bx - mouthCenter[0]) * mScaleX;
        let my = mouthCenter[1] + (by - mouthCenter[1]) * mScaleY;
        const [fx, fy] = faceSurfaceOffset(mx, my);
        const [hx, hy] = transformHead(fx, fy, 0.23);
        out[0] = hx; out[1] = hy;
      });
    }
    const mouthSurpLayer = engine.layerMap.get('mouth_surprised');
    if (mouthSurpLayer) {
      const sScale = 0.72 + state.mouth * 0.32;
      mouthSurpLayer.deform((bx, by, lu, lv, cx, cy, out) => {
        let mx = mouthCenter[0] + (bx - mouthCenter[0]) * sScale;
        let my = mouthCenter[1] + (by - mouthCenter[1]) * sScale;
        const [fx, fy] = faceSurfaceOffset(mx, my);
        const [hx, hy] = transformHead(fx, fy, 0.23);
        out[0] = hx; out[1] = hy;
      });
    }

    // 7. Front Hair Bangs & Side Locks (Balanced 2.5D parallax OVER face + pendulum hair sway!)
    const frontHair = engine.layerMap.get('front_hair');
    if (frontHair) {
      frontHair.deform((bx, by, lu, lv, cx, cy, out) => {
        const isLeft = smoothstep(0.42, 0.12, lu);
        const isRight = smoothstep(0.58, 0.88, lu);
        const centerMask = clamp(1.0 - isLeft - isRight, 0, 1);

        const wBangs = lv * lv;
        const wSide = lv * lv;
        const flutter = Math.sin(lv * 6.5 - simTime * 4.2 + lu * 5.0) * 0.005 * Math.abs(effWind) * lv;
        const dx =
          centerMask * (bangsSX * 0.34 * wBangs) +
          isLeft * (sideL * 0.44 * wSide) +
          isRight * (sideR * 0.44 * wSide) +
          flutter;
        const dy = bangsSY * 0.16 * wBangs;

        let x = bx + dx;
        let y = by + dy;
        // Balanced bangs depth over skull (0.56 center / 0.34 sides) for crisp natural parallax without detaching!
        const zDepth = 0.56 * centerMask + 0.34 * (1 - centerMask);
        const [hx, hy] = transformHead(x, y, zDepth);
        out[0] = hx; out[1] = hy;
      });
    }

    // 8. Curved Ahoge (Topmost crown spring bounce — adorable DeepSeek signature!)
    const ahoge = engine.layerMap.get('ahoge');
    if (ahoge) {
      ahoge.deform((bx, by, lu, lv, cx, cy, out) => {
        const dist = clamp(Math.hypot(bx - ahogePivot[0], by - ahogePivot[1]) / 0.22, 0, 1.3);
        const ang = ahogeAngle * (0.55 + 0.65 * dist);
        let [axp, ayp] = rotateAround(bx, by, ahogePivot[0], ahogePivot[1], ang);
        const [hx, hy] = transformHead(axp, ayp, 0.30);
        out[0] = hx; out[1] = hy;
      });
    }

    // Build ordered draw list with crisp zero-ghost blink, mouth & delicate over-bangs anime brows!
    const eyeLOpenA = smoothstep(0.10, 0.22, state.eyeL);
    const eyeLClosedA = 1.0 - smoothstep(0.08, 0.19, state.eyeL);
    const eyeROpenA = smoothstep(0.10, 0.22, state.eyeR);
    const eyeRClosedA = 1.0 - smoothstep(0.08, 0.19, state.eyeR);

    // Lid skin cover only active when eye narrows slightly (< 0.97)
    const lidLA = eyeLOpenA * smoothstep(0.97, 0.86, state.eyeL);
    const lidRA = eyeROpenA * smoothstep(0.97, 0.86, state.eyeR);

    // Tight zero-ghost mouth selection across 4 genuine mouth states
    const openTotal = smoothstep(0.10, 0.24, state.mouth);
    const closedTotal = 1.0 - openTotal;
    const poutW = smoothstep(0.15, 0.75, state.mouthPout);
    const surpW = smoothstep(0.15, 0.75, state.mouthSurp);

    const mouthClosedA = closedTotal * (1.0 - poutW);
    const mouthPoutA   = closedTotal * poutW;
    const mouthOpenA   = openTotal * (1.0 - surpW);
    const mouthSurpA   = openTotal * surpW;

    const drawList = [
      { id: 'whale_tail', alpha: 1.0 },
      { id: 'back_hair', alpha: 1.0 },
      { id: 'body', alpha: 1.0 },
      { id: 'ear_left', alpha: 1.0 },
      { id: 'ear_right', alpha: 1.0 },
      { id: 'maid_headdress', alpha: 1.0 },
      { id: 'face_base', alpha: 1.0, applyBlush: true, blushAmount: state.blush },
      // Left eye (stencil-clipped iris + skin-matched upper eyelid cover + crisp upper lash!)
      { id: 'eye_left_sclera', alpha: eyeLOpenA, writeStencil: true, noBorder: true, hideWire: true },
      { id: 'eye_left_iris', alpha: eyeLOpenA, useStencil: true, noBorder: true, hideWire: true },
      { id: 'eye_left_lid', alpha: lidLA, noBorder: true, hideWire: true },
      { id: 'eye_left_lash', alpha: eyeLOpenA, noBorder: true, hideWire: true },
      { id: 'eye_left_closed', alpha: eyeLClosedA, noBorder: true, hideWire: true },
      // Right eye (stencil-clipped iris + skin-matched upper eyelid cover + crisp upper lash!)
      { id: 'eye_right_sclera', alpha: eyeROpenA, writeStencil: true, noBorder: true, hideWire: true },
      { id: 'eye_right_iris', alpha: eyeROpenA, useStencil: true, noBorder: true, hideWire: true },
      { id: 'eye_right_lid', alpha: lidRA, noBorder: true, hideWire: true },
      { id: 'eye_right_lash', alpha: eyeROpenA, noBorder: true, hideWire: true },
      { id: 'eye_right_closed', alpha: eyeRClosedA, noBorder: true, hideWire: true },
      // 4 Crisp Mouth States
      { id: 'mouth_closed', alpha: mouthClosedA, noBorder: true, hideWire: true },
      { id: 'mouth_pout', alpha: mouthPoutA, noBorder: true, hideWire: true },
      { id: 'mouth_open', alpha: mouthOpenA, noBorder: true, hideWire: true },
      { id: 'mouth_surprised', alpha: mouthSurpA, noBorder: true, hideWire: true },
      // Front Hair
      { id: 'front_hair', alpha: 1.0 },
      // Anime Eyebrows rendered softly OVER front bangs (classic Japanese VTuber Live2D readability!)
      { id: 'brow_left', alpha: 0.68, noBorder: true, hideWire: true },
      { id: 'brow_right', alpha: 0.68, noBorder: true, hideWire: true },
      // Ahoge
      { id: 'ahoge', alpha: 1.0 },
    ];

    engine.render(drawList, manifest.blushUV);
    syncSlidersUI();
  }

  // Expose deterministic API for QA & 60fps video choreography capture!
  window.__B27_RIG__ = {
    engine, state, target, toggles,
    setExpression, triggerMotion, resetView,
    stopMotion: () => {
      activeMotion = null;
      motionButtons.forEach(b => b.classList.remove('motion-active'));
    },
    setCameraTarget: (zoom, panX, panY, immediate = false) => {
      camTarget = { zoom, panX, panY };
      camSmooth = !immediate;
      if (immediate) {
        engine.zoom = zoom; engine.panX = panX; engine.panY = panY;
      }
    },
    setMesh: (v) => { toggles.showMesh = v; engine.showMesh = v; btnMesh.classList.toggle('active', v); },
    setSplit: (v) => { toggles.layerSplit = v; state.explodeTarget = v ? 1 : 0; btnSplit.classList.toggle('active', v); },
    setPointerGaze: (nx, ny) => {
      if (nx === null) { pointerTarget = null; return; }
      pointerTarget = {
        headX: nx * 20, headY: ny * 15, headZ: -nx * 6,
        gazeX: clamp(nx * 0.82, -0.82, 0.82), gazeY: clamp(ny * 0.78, -0.78, 0.78),
        bodyX: nx * 5.0, bodyZ: -nx * 3.0
      };
    },
    setManualParams: (obj) => {
      manualOverride = true;
      Object.assign(state, obj);
      Object.assign(target, obj);
    },
    stepFixed: (dt) => stepSimulation(dt),
    pauseLoop: (paused) => { loopPaused = paused; },
    setBg: (idx) => { bgIdx = idx % bgThemes.length; stageBg.className = bgThemes[bgIdx].cls; btnBg.textContent = bgThemes[bgIdx].label; },
    setFpsDisplay: (fps) => { fpsValEl.textContent = String(fps); }
  };

  // Main real-time RAF loop
  let loopPaused = false;
  let lastTs = performance.now();
  let fpsAccum = 0, fpsFrames = 0;
  const fpsValEl = document.getElementById('fps-val');

  document.getElementById('loading').classList.add('hidden');

  function frame(ts) {
    requestAnimationFrame(frame);
    if (loopPaused) return;
    const dt = clamp((ts - lastTs) / 1000, 0.001, 0.05);
    lastTs = ts;
    fpsAccum += dt;
    fpsFrames++;
    if (fpsAccum >= 0.35) {
      fpsValEl.textContent = String(Math.round(fpsFrames / fpsAccum));
      fpsAccum = 0; fpsFrames = 0;
    }
    stepSimulation(dt);
  }
  requestAnimationFrame(frame);
}

main().catch(err => {
  console.error(err);
  const el = document.getElementById('loading');
  if (el) el.textContent = 'Error: ' + err.message;
});
