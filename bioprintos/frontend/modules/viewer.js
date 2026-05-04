import * as THREE from 'three';
import { OrbitControls }     from 'three/addons/controls/OrbitControls.js';
import { STLLoader }         from 'three/addons/loaders/STLLoader.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

import { apiFetch } from './api.js';
import { toast, setStatus, setViewerLabel, openModal, closeModal, updateIcons } from './utils.js';
import { GROUP_COLORS, SCAFFOLD_DEFAULTS, GCODE_COLORS, TOOL_COLORS } from './constants.js';
import { parseGcode, getParam } from './gcode-parser.js';
import { renderGcodePreview } from './slice.js';

// ── Viewer state ──────────────────────────────────────────────────────────────
let renderer, scene, camera, controls;
let _transformControls = null;
let _selectedObject    = null;
let _hoveredObject     = null;
let _transformMode     = 'translate';
let gcodeLayerObjects  = [];
let _cameraInitialised = false;
let _printHead         = null;
let _gcodeOffset       = new THREE.Vector3();

// ── Playback state ────────────────────────────────────────────────────────────
let _playbackPlaying = false;
let _playbackCurrentStep = 0;
let _playbackTotalSteps = 0;
let _playbackSpeed = 1;
let _playbackTimer = null;
let _playbackGlobalSegments = [];
let _playbackLayerBounds = [];
let _playbackLayerTypeCumulative = []; // precomputed cumulative counts per layer/type
let _playbackOriginalMatrices = new Map(); // Store original matrices for hiding/showing
let _playbackLastHighlight = null;
let _playbackLastLineHighlighted = null;
let _playbackLastScrubbingState = false;
let _playbackManualReset = false;

// ── Render-on-demand ──────────────────────────────────────────────────────────
let _needsRender = true;

// ── Pre-allocated objects (avoid per-frame GC pressure) ───────────────────────
const _ZERO_MATRIX4 = new THREE.Matrix4().makeScale(0, 0, 0);
const _TMP_MATRIX4  = new THREE.Matrix4();
const _SCALE_VEC    = new THREE.Vector3();

// ── Cross-layer InstancedMesh batching (volume mode) ─────────────────────────
const _gcodeGlobalMeshes      = new Map(); // "type:toolIdx" → { meshSegs, meshJoints }
const _gcodeLayerTypeRange    = [];        // [layerIdx] → { key → { segStart, segCount, jointStart, jointCount } }
const _gcodeLayerVisState     = new Map(); // layerIdx → boolean (cached visibility state)

const _raycaster = new THREE.Raycaster();
const _pointer   = new THREE.Vector2();
_raycaster.params.Line.threshold = 0.5;

// ── G-code editor state ───────────────────────────────────────────────────────
const _instanceMetaMap   = new Map();
const _lineToInstance    = new Map();
let   _parsedLayers      = null;
let   _gcodeInteractEnabled = false;
let   _hoveredMesh       = null;
let   _hoveredInstanceId = null;
const _gcodeEdits        = new Map();
const _editUndoStack     = [];
const _editRedoStack     = [];
let   _segEditContext    = null;
let   _gcodeLines        = [];
let   _gcodeRawText      = null;
let   _gcodeThicknessMode = 'volume';
let   _gcodeColorMode    = 'type';

// ── Three.js init ─────────────────────────────────────────────────────────────
function _init() {
  const canvas = document.getElementById('three-canvas');
  if (!canvas) return;

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf4f6f8);

  camera = new THREE.PerspectiveCamera(45, 1, 0.01, 2000);
  camera.position.set(220, 180, 80);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance   = 5;
  controls.maxDistance   = 800;
  controls.target.set(100, 0, -100);
  controls.addEventListener('change', () => { _needsRender = true; });

  scene.add(new THREE.AmbientLight(0xffffff, 0.7));
  const sun = new THREE.DirectionalLight(0xffffff, 1.0);
  sun.position.set(150, 200, 100);
  scene.add(sun);

  _buildBed({ bed_shape: 'rectangular', bed_x: 200, bed_y: 200, bed_z: 200, bed_diameter: 200 });

  new ResizeObserver(_resizeToContainer).observe(canvas.parentElement);
  _resizeToContainer();
  _loadPrintHead();
  _initPlaybackControls();
  _animate();

  document.getElementById('chk-show-printhead')?.addEventListener('change', e => {
    if (_printHead) _printHead.visible = e.target.checked && _printHead.position.length() > 0;
  });
}

function _loadPrintHead() {
  const loader = new STLLoader();
  loader.load('/static/models/Needle.stl', geometry => {
    geometry.rotateX(-Math.PI / 2);
    // Recenter geometry so the tip (lowest point) is at 0,0,0
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    // We want the tip (min Y) to be at 0. 
    // And center X/Z.
    const offsetX = -(box.max.x + box.min.x) / 2;
    const offsetY = -box.min.y;
    const offsetZ = -(box.max.z + box.min.z) / 2;
    geometry.translate(offsetX, offsetY, offsetZ);

    const material = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0.1,
      roughness: 0.05,
      transmission: 0.95,
      ior: 1.45,
      thickness: 1.0,
      transparent: true,
      opacity: 1.0,
      side: THREE.DoubleSide
    });
    _printHead = new THREE.Mesh(geometry, material);
    _printHead.name = 'print-head';
    _printHead.visible = false;
    _printHead.renderOrder = 999; // Render on top
    scene.add(_printHead);
  }, undefined, err => console.error('[Viewer] Failed to load print head:', err));
}

function _resizeToContainer() {
  if (!renderer) return;
  const el = renderer.domElement.parentElement;
  renderer.setSize(el.clientWidth, el.clientHeight, false);
  camera.aspect = el.clientWidth / el.clientHeight;
  camera.updateProjectionMatrix();
  _needsRender = true;
}

function _animate() {
  requestAnimationFrame(_animate);
  if (controls.update()) _needsRender = true;
  if (_needsRender) {
    renderer.render(scene, camera);
    _needsRender = false;
  }
}

// ── Scene helpers ─────────────────────────────────────────────────────────────
function _clearModels() {
  _instanceMetaMap.clear();
  _lineToInstance.clear();
  _parsedLayers = null;
  _gcodeEdits.clear();
  _editUndoStack.length = 0;
  _editRedoStack.length = 0;

  scene.children
    .filter(c => c.name !== 'bed' && c.name !== 'transform-controls' && c.name !== 'print-head' && !c.isLight)
    .forEach(c => {
      c.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
      scene.remove(c);
    });
  gcodeLayerObjects = [];
  _playbackGlobalSegments = [];
  _playbackLayerBounds = [];
  _playbackLayerTypeCumulative = [];
  _playbackOriginalMatrices.clear();
  _gcodeGlobalMeshes.clear();
  _gcodeLayerTypeRange.length = 0;
  _gcodeLayerVisState.clear();
  _playbackLastHighlight = null;
  _playbackLastLineHighlighted = null;
  _playbackLastScrubbingState = false;
  _playbackCurrentStep = 0;
  _playbackPlaying = false;
  _updatePlaybackUI();
  if (_printHead) _printHead.visible = false;
}

function _fitCameraTo(object) {
  const box    = new THREE.Box3().setFromObject(object);
  const center = box.getCenter(new THREE.Vector3());
  const size   = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);
  const fov    = camera.fov * (Math.PI / 180);
  const dist   = Math.abs(maxDim / Math.sin(fov / 2)) * 0.8;

  camera.position.set(
    center.x + dist * 0.7,
    center.y + dist * 0.6,
    center.z + dist * 0.7,
  );
  controls.target.copy(center);
  controls.update();
  _cameraInitialised = true;
}

function _saveCameraState() {
  return { pos: camera.position.clone(), target: controls.target.clone() };
}

function _restoreCameraState(state) {
  camera.position.copy(state.pos);
  controls.target.copy(state.target);
  controls.update();
}

function _createPivotGroup(mesh) {
  mesh.geometry.computeBoundingBox();
  const center = new THREE.Vector3();
  mesh.geometry.boundingBox.getCenter(center);

  const pivot = new THREE.Group();
  pivot.name = 'model-pivot';
  pivot.position.copy(center);
  mesh.position.sub(center);
  pivot.add(mesh);
  return pivot;
}

// ── Shader-based STL coloring by layer group ──────────────────────────────────
export function recolorModelByGroups(groups) {
  if (!scene) return;
  const mesh = scene.getObjectByName('stl-model');
  if (!mesh) return;

  const MAX = 8;
  const sorted = groups && groups.length > 0
    ? [...groups].sort((a, b) => a.layer_range[0] - b.layer_range[0])
    : [];
  const numGroups = Math.min(sorted.length, MAX);

  const boundsArr = new Float32Array(MAX * 2);
  const colorsArr = [];
  for (let i = 0; i < MAX; i++) {
    if (i < numGroups) {
      const g  = sorted[i];
      const lh = g.config?.layer_height || 0.2;
      boundsArr[i * 2]     = (g.layer_range[0] - 1) * lh;
      boundsArr[i * 2 + 1] = g.layer_range[1] * lh;
      colorsArr.push(new THREE.Color(GROUP_COLORS[i % GROUP_COLORS.length]));
    } else {
      boundsArr[i * 2] = boundsArr[i * 2 + 1] = 0;
      colorsArr.push(new THREE.Color(0x0070F3));
    }
  }

  if (mesh.userData.groupUniforms) {
    const u = mesh.userData.groupUniforms;
    u.uNumGroups.value = numGroups;
    for (let i = 0; i < MAX; i++) {
      u.uGroupBounds.value[i * 2]     = boundsArr[i * 2];
      u.uGroupBounds.value[i * 2 + 1] = boundsArr[i * 2 + 1];
      u.uGroupColors.value[i].copy(colorsArr[i]);
    }
    _needsRender = true;
    return;
  }

  const mat = new THREE.MeshPhongMaterial({
    specular: 0x224466, shininess: 60, transparent: true, opacity: 0.82, side: THREE.DoubleSide,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGroupColors = { value: colorsArr };
    shader.uniforms.uGroupBounds = { value: boundsArr };
    shader.uniforms.uNumGroups   = { value: numGroups };
    mesh.userData.groupUniforms  = shader.uniforms;

    shader.vertexShader = `varying float vWorldY;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\n        vWorldY = (modelMatrix * vec4(position, 1.0)).y;`
      );

    shader.fragmentShader = `
      varying float vWorldY;
      uniform vec3  uGroupColors[8];
      uniform float uGroupBounds[16];
      uniform int   uNumGroups;
    ` + shader.fragmentShader.replace(
      'vec4 diffuseColor = vec4( diffuse, opacity );',
      `vec3 bandColor = (uNumGroups > 0) ? uGroupColors[0] : diffuse;
      for (int i = 0; i < 8; i++) {
        if (i >= uNumGroups) break;
        float zFrom = uGroupBounds[i * 2];
        float zTo   = uGroupBounds[i * 2 + 1];
        bool  isLast = (i == uNumGroups - 1);
        if (vWorldY >= zFrom && (isLast ? vWorldY <= zTo : vWorldY < zTo)) {
          bandColor = uGroupColors[i]; break;
        }
      }
      vec4 diffuseColor = vec4(bandColor, opacity);`
    );
  };

  mesh.material.dispose();
  mesh.material = mat;
}

// ── Bed (build plate) ─────────────────────────────────────────────────────────
// Convención: para cama rectangular, la esquina (X=0, Y=0) de la impresora
// queda en el origen Three.js (0,0,0). Para cama circular, el centro del
// círculo coincide con el origen (convención PrusaSlicer).
// Mapeo de ejes: X_printer → X_three, Y_printer → -Z_three, Z_printer → Y_three.
function _buildBed(printer) {
  if (!scene) return;
  const old = scene.getObjectByName('bed');
  if (old) {
    old.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    scene.remove(old);
  }

  const bed = new THREE.Group();
  bed.name = 'bed';

  const isCircular = printer?.bed_shape === 'circular';
  const bedX = Math.max(1, printer?.bed_x ?? 200);
  const bedY = Math.max(1, printer?.bed_y ?? 200);
  const diameter = Math.max(1, printer?.bed_diameter ?? 200);

  const planeMat = new THREE.MeshBasicMaterial({
    color: 0xeef2f6, transparent: true, opacity: 0.6, side: THREE.DoubleSide,
  });

  if (isCircular) {
    const r = diameter / 2;
    const plane = new THREE.Mesh(new THREE.CircleGeometry(r, 64), planeMat);
    plane.rotation.x = -Math.PI / 2;
    plane.position.set(r, -0.01, -r);
    bed.add(plane);

    const grid = new THREE.PolarGridHelper(r, 8, 8, 64, 0xb0bec5, 0xdde3ec);
    grid.position.set(r, 0, -r);
    bed.add(grid);
  } else {
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(bedX, bedY), planeMat);
    plane.rotation.x = -Math.PI / 2;
    plane.position.set(bedX / 2, -0.01, -bedY / 2);
    bed.add(plane);

    const maxDim = Math.max(bedX, bedY);
    const divisions = Math.max(2, Math.round(maxDim / 10));
    const grid = new THREE.GridHelper(maxDim, divisions, 0xb0bec5, 0xdde3ec);
    grid.scale.x = bedX / maxDim;
    grid.scale.z = bedY / maxDim;
    grid.position.set(bedX / 2, 0, -bedY / 2);
    bed.add(grid);
  }

  // AxesHelper en el origen de la impresora. Rotar -90° en X para que el verde
  // apunte hacia +Y_printer (-Z_three) y el azul hacia +Z_printer (+Y_three).
  const axesSize = isCircular ? Math.min(50, diameter / 4) : Math.min(50, Math.min(bedX, bedY) / 4);
  const axes = new THREE.AxesHelper(axesSize);
  axes.rotation.x = -Math.PI / 2;
  bed.add(axes);

  scene.add(bed);
  _needsRender = true;
}

export function setBedDimensions(printer) {
  _buildBed(printer);
  applyTransformsToViewer();
  if (!_cameraInitialised) _fitCameraToBed(printer);
}

function _fitCameraToBed(printer) {
  if (!camera || !controls) return;
  const isCircular = printer?.bed_shape === 'circular';
  const bedX = Math.max(1, printer?.bed_x ?? 200);
  const bedY = Math.max(1, printer?.bed_y ?? 200);
  const diameter = Math.max(1, printer?.bed_diameter ?? 200);
  const cx = isCircular ? diameter / 2 : bedX / 2;
  const cz = isCircular ? -diameter / 2 : -bedY / 2;
  const maxDim = isCircular ? diameter : Math.max(bedX, bedY);
  const fov = camera.fov * (Math.PI / 180);
  const dist = Math.abs(maxDim / Math.sin(fov / 2)) * 0.6;
  camera.position.set(cx + dist * 0.7, dist * 0.6, cz + dist * 0.7);
  controls.target.set(cx, 0, cz);
  controls.update();
  _cameraInitialised = true;
  _needsRender = true;
}

export function recenterModelOnBed(printer) {
  if (!window.App) return;
  const isCircular = printer?.bed_shape === 'circular';
  const cx = isCircular ? (printer?.bed_diameter ?? 200) / 2 : (printer?.bed_x ?? 200) / 2;
  const cy = isCircular ? (printer?.bed_diameter ?? 200) / 2 : (printer?.bed_y ?? 200) / 2;
  const t = window.App.transforms || {};
  window.App.transforms = {
    ...t,
    pos_x: cx,
    pos_y: cy,
    pos_z: 0,
  };
  const inputX = document.getElementById('trans-pos-x');
  const inputY = document.getElementById('trans-pos-y');
  if (inputX) inputX.value = cx.toFixed(2);
  if (inputY) inputY.value = cy.toFixed(2);
  applyTransformsToViewer();
  _flushTransforms();
}

// ── STL loader ────────────────────────────────────────────────────────────────
async function _loadSTL(scaffoldId) {
  setViewerLabel('Loading STL...');
  const savedCamera = _cameraInitialised ? _saveCameraState() : null;
  _clearModels();
  _hideLayerSlider();

  const loader = new STLLoader();
  loader.load(
    `/api/scaffold/${scaffoldId}/stl`,
    geometry => {
      geometry.rotateX(-Math.PI / 2);
      geometry.computeVertexNormals();

      const material = new THREE.MeshPhongMaterial({
        color: 0x0070F3, specular: 0x224466, shininess: 60,
        transparent: true, opacity: 0.82, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name  = 'stl-model';

      const box = new THREE.Box3().setFromObject(mesh);
      if (window.App) {
        window.App.modelHeight = box.max.y - box.min.y;
        window.dispatchEvent(new CustomEvent('bios:model-height-ready'));
      }

      const pivot = _createPivotGroup(mesh);
      scene.add(pivot);

      applyTransformsToViewer();

      _selectedObject = pivot;
      if (_transformControls) {
        _transformControls.attach(pivot);
        _transformControls.setMode(_transformMode || 'translate');
      }

      recolorModelByGroups(window.App?.currentGroups ?? []);

      if (_printHead) _printHead.visible = false;

      if (savedCamera) _restoreCameraState(savedCamera);
      else             _fitCameraTo(mesh);

      setViewerLabel('');
      _needsRender = true;
    },
    undefined,
    err => {
      console.error('[Viewer] STL load error:', err);
      setViewerLabel('STL load failed');
    },
  );
}

// ── G-code loader ─────────────────────────────────────────────────────────────
async function _loadGcode(scaffoldId) {
  setViewerLabel('Loading G-code...');
  const savedCamera = _cameraInitialised ? _saveCameraState() : null;
  _clearModels();
  _hideLayerSlider();

  _gcodeColorMode = 'type';
  _resetColorModeToggle();

  try {
    const res = await fetch(`/api/pipeline/download/${scaffoldId}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    _gcodeRawText = text;
    _gcodeLines   = text.split('\n');

    _gcodeThicknessMode = 'volume';
    _resetThicknessModeToggle();

    _buildGcodeScene(text, savedCamera);
    renderGcodePreview(_gcodeLines);
    _showPlaybackControls();
    setViewerLabel('');
  } catch (err) {
    console.error('[Viewer] G-code load error:', err);
    setViewerLabel('G-code load failed');
  }
}

function _resetColorModeToggle() {
  const btn   = document.getElementById('btn-gcode-color-mode');
  const thumb = btn?.querySelector('span');
  if (!btn) return;
  btn.setAttribute('aria-checked', 'false');
  btn.classList.remove('bg-[#0088CC]');
  btn.classList.add('bg-slate-200');
  thumb?.classList.remove('translate-x-4');
}

function _resetThicknessModeToggle() {
  const btn   = document.getElementById('btn-gcode-thickness-mode');
  const thumb = btn?.querySelector('span');
  if (!btn) return;
  btn.setAttribute('aria-checked', 'false');
  btn.classList.remove('bg-[#0088CC]');
  btn.classList.add('bg-slate-200');
  thumb?.classList.remove('translate-x-4');
}

// ── G-code scene builder ──────────────────────────────────────────────────────
function _getConfigAtZ(z) {
  const sorted = window.App?.currentGroups?.length > 0
    ? [...window.App.currentGroups].sort((a, b) => a.layer_range[0] - b.layer_range[0])
    : [];
  for (let i = 0; i < sorted.length; i++) {
    const g      = sorted[i];
    const lh     = g.config?.layer_height || 0.2;
    const zFrom  = (g.layer_range[0] - 1) * lh;
    const zTo    = g.layer_range[1] * lh;
    const isLast = i === sorted.length - 1;
    if (z >= zFrom && (isLast ? z <= zTo : z < zTo)) return g.config;
  }
  return SCAFFOLD_DEFAULTS;
}

function _createPhotocuringGeometry(width = 0.5, height = 0.15) {
  const geometry = new THREE.CylinderGeometry(width / 2, width / 2, 0.01, 8);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

function _buildGcodeScene(text, savedCamera = null) {
  const layers = parseGcode(text);
  if (!layers.length) { setViewerLabel('No moves found'); return; }

  _parsedLayers = layers;
  _playbackGlobalSegments = [];
  _playbackLayerBounds = [];

  const cylinderGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 6);
  cylinderGeo.rotateX(Math.PI / 2);
  const sphereGeo = new THREE.SphereGeometry(0.5, 6, 4);

  const v1  = new THREE.Vector3();
  const v2  = new THREE.Vector3();
  const up  = new THREE.Vector3(0, 1, 0);
  const mat4 = new THREE.Matrix4();
  const mat4Joint = new THREE.Matrix4();

  // ── Pass 1: collect per-layer segment data ────────────────────────────────
  const perLayerData = layers.map((layer, i) => {
    const cfg = _getConfigAtZ(layer.z);
    const layerHeight    = cfg.layer_height    || 0.2;
    const extrusionWidth = cfg.extrusion_width || 0.45;
    const groupedSegs = {};
    Object.entries(layer.segs).forEach(([type, pts]) => {
      const metaArray = layer.segMeta[type];
      if (!metaArray || metaArray.length === 0) return;
      for (let s = 0; s < metaArray.length; s++) {
        const toolIdx = metaArray[s]?.toolIndex ?? 0;
        const key = `${type}:${toolIdx}`;
        if (!groupedSegs[key]) groupedSegs[key] = { type, toolIdx, pts: [], meta: [] };
        groupedSegs[key].pts.push(pts[s*6], pts[s*6+1], pts[s*6+2], pts[s*6+3], pts[s*6+4], pts[s*6+5]);
        groupedSegs[key].meta.push(metaArray[s]);
      }
    });
    return { layer, layerHeight, extrusionWidth, groupedSegs };
  });

  // ── Playback: shared by both modes ────────────────────────────────────────
  const _buildPlaybackForLayer = (layer, i) => {
    const allLayerSegs = [];
    Object.keys(layer.segMeta).forEach(type => {
      layer.segMeta[type].forEach((meta, idx) => allLayerSegs.push({ ...meta, type, idx }));
    });
    allLayerSegs.sort((a, b) => a.lineNumber - b.lineNumber);
    const segCount = allLayerSegs.length;
    const cum = {};
    allLayerSegs.forEach(seg => { if (!cum[seg.type]) cum[seg.type] = new Int32Array(segCount + 1); });
    allLayerSegs.forEach((seg, idx) => {
      for (const t of Object.keys(cum)) cum[t][idx + 1] = cum[t][idx] + (seg.type === t ? 1 : 0);
    });
    _playbackLayerTypeCumulative.push(cum);
    _playbackLayerBounds.push({ startStep: _playbackGlobalSegments.length, count: allLayerSegs.length });
    _playbackGlobalSegments.push(...allLayerSegs);
  };

  if (_gcodeThicknessMode === 'volume') {
    // ── Volume mode: one global InstancedMesh per (type:toolIdx) ─────────────

    // Count total instances per key
    const totals = {};
    perLayerData.forEach(({ groupedSegs }) => {
      Object.entries(groupedSegs).forEach(([key, { type, toolIdx, meta }]) => {
        if (!totals[key]) totals[key] = { type, toolIdx, segs: 0, joints: 0 };
        totals[key].segs   += meta.length;
        totals[key].joints += meta.length + 1;
      });
    });

    // Create one global InstancedMesh per key
    Object.entries(totals).forEach(([key, { type, toolIdx, segs, joints }]) => {
      const isTravel     = type === 'travel';
      const isPhotocuring = type === 'photocuring';
      const mat = new THREE.MeshPhongMaterial({
        color: GCODE_COLORS[type] ?? 0x888888,
        transparent: isTravel || isPhotocuring,
        opacity: isTravel ? 0.15 : (isPhotocuring ? 0.25 : 1.0),
        shininess: isPhotocuring ? 10 : 30,
        depthWrite: !isPhotocuring,
      });
      mat.userData.segType = type;
      if (isPhotocuring) {
        mat.emissive = new THREE.Color(0xA8DAFF);
        mat.emissiveIntensity = 0.2;
        mat.side = THREE.DoubleSide;
      }
      const meshSegs   = new THREE.InstancedMesh(cylinderGeo, mat, segs);
      const meshJoints = new THREE.InstancedMesh(sphereGeo, mat, joints);
      meshSegs.frustumCulled   = false;
      meshJoints.frustumCulled = false;
      meshSegs.userData.segType    = type;
      meshSegs.userData.toolIndex  = toolIdx;
      meshSegs.userData.isSegments = true;
      meshJoints.userData.segType  = type;
      meshJoints.userData.toolIndex = toolIdx;
      scene.add(meshSegs);
      scene.add(meshJoints);
      _gcodeGlobalMeshes.set(key, { meshSegs, meshJoints });
    });

    // Fill matrices per layer, record ranges
    const offsets = {};
    Object.keys(totals).forEach(k => { offsets[k] = { segs: 0, joints: 0 }; });
    const globalMetaArrays = {};
    Object.keys(totals).forEach(k => { globalMetaArrays[k] = new Array(totals[k].segs); });

    perLayerData.forEach(({ layer, layerHeight, extrusionWidth, groupedSegs }, i) => {
      const group = new THREE.Group();
      group.name = `gcode-layer-${i}`;
      group.userData.layerZ = layer.z;
      gcodeLayerObjects.push(group);

      const layerRanges = {};
      _gcodeLayerTypeRange[i] = layerRanges;

      Object.entries(groupedSegs).forEach(([key, { type, toolIdx, pts, meta: metaArray }]) => {
        const numSegs = metaArray.length;
        if (numSegs === 0) return;
        const isTravel     = type === 'travel';
        const isPhotocuring = type === 'photocuring';
        const w = isTravel ? 0.1 : (isPhotocuring ? 1.0 : extrusionWidth);
        const h = isTravel ? 0.1 : layerHeight;

        const { meshSegs, meshJoints } = _gcodeGlobalMeshes.get(key);
        const segStart   = offsets[key].segs;
        const jointStart = offsets[key].joints;

        for (let s = 0; s < numSegs; s++) {
          const globalSegIdx = segStart + s;
          const meta = metaArray[s];
          if (meta) {
            _lineToInstance.set(meta.lineNumber, { mesh: meshSegs, instanceId: globalSegIdx, localIdx: s, meta });
            globalMetaArrays[key][globalSegIdx] = meta;
          }
          const x1 = pts[s*6], y1 = pts[s*6+1], z1 = pts[s*6+2];
          const x2 = pts[s*6+3], y2 = pts[s*6+4], z2 = pts[s*6+5];
          v1.set(x1, y1, z1); v2.set(x2, y2, z2);
          const dist = v1.distanceTo(v2);
          if (dist < 0.0001) {
            mat4.makeScale(0, 0, 0);
          } else {
            const mid = v1.clone().add(v2).multiplyScalar(0.5);
            mat4.lookAt(v1, v2, up);
            mat4.setPosition(mid);
            mat4.scale(new THREE.Vector3(w, h, dist));
          }
          meshSegs.setMatrixAt(globalSegIdx, mat4);

          const gJoint = jointStart + s;
          mat4Joint.makeScale(w, h, w);
          mat4Joint.setPosition(x1, y1, z1);
          meshJoints.setMatrixAt(gJoint, mat4Joint);
          if (s === numSegs - 1) {
            mat4Joint.makeScale(w, h, w);
            mat4Joint.setPosition(x2, y2, z2);
            meshJoints.setMatrixAt(gJoint + 1, mat4Joint);
          }
        }
        layerRanges[key] = { segStart, segCount: numSegs, jointStart, jointCount: numSegs + 1 };
        offsets[key].segs   += numSegs;
        offsets[key].joints += numSegs + 1;
      });

      _buildPlaybackForLayer(layer, i);
    });

    // Register meta maps and mark matrices dirty
    Object.entries(globalMetaArrays).forEach(([key, arr]) => {
      const data = _gcodeGlobalMeshes.get(key);
      if (data) _instanceMetaMap.set(data.meshSegs.uuid, arr);
    });
    _gcodeGlobalMeshes.forEach(({ meshSegs, meshJoints }) => {
      meshSegs.instanceMatrix.needsUpdate = true;
      meshJoints.instanceMatrix.needsUpdate = true;
    });

  } else {
    // ── Lines mode: per-layer groups (unchanged) ──────────────────────────────
    perLayerData.forEach(({ layer, layerHeight, extrusionWidth, groupedSegs }, i) => {
      const group = new THREE.Group();
      group.name  = `gcode-layer-${i}`;
      group.userData.layerZ = layer.z;

      Object.entries(groupedSegs).forEach(([key, { type, toolIdx, pts, meta: metaArray }]) => {
        const numSegs = metaArray.length;
        if (numSegs === 0) return;
        const isTravel     = type === 'travel';
        const isPhotocuring = type === 'photocuring';
        const matParams = {
          color: GCODE_COLORS[type] ?? 0x888888,
          transparent: isTravel || isPhotocuring,
          opacity: isTravel ? 0.15 : (isPhotocuring ? 0.25 : 1.0),
        };
        const mat = new THREE.LineBasicMaterial(matParams);
        mat.userData.segType = type;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        const lines = new THREE.LineSegments(geometry, mat);
        lines.userData.segMeta    = layer.segMeta[type];
        lines.userData.segType    = type;
        lines.userData.layerIndex = i;
        for (let s = 0; s < metaArray.length; s++) {
          _lineToInstance.set(metaArray[s].lineNumber, { mesh: lines, instanceId: s, localIdx: s, meta: metaArray[s] });
        }
        group.add(lines);
        if (type === 'pore_injection' || type === 'pore_fill') {
          const pMat = new THREE.PointsMaterial({ color: matParams.color, size: 4, sizeAttenuation: false, transparent: matParams.transparent, opacity: matParams.opacity });
          group.add(new THREE.Points(geometry, pMat));
        }
      });

      _buildPlaybackForLayer(layer, i);
      gcodeLayerObjects.push(group);
      scene.add(group);
    });
  }

  _playbackTotalSteps = _playbackGlobalSegments.length;
  _updatePlaybackUI();

  if (_gcodeColorMode === 'group') _applyGcodeColorMode('group');

  // Compute bounding box for centering
  const gcodeBox = new THREE.Box3();
  const tmpV = new THREE.Vector3();
  layers.forEach(layer => {
    Object.values(layer.segs).forEach(pts => {
      for (let j = 0; j < pts.length; j += 6) {
        gcodeBox.expandByPoint(tmpV.set(pts[j], pts[j+1], pts[j+2]));
        gcodeBox.expandByPoint(tmpV.set(pts[j+3], pts[j+4], pts[j+5]));
      }
    });
  });

  if (gcodeBox.isEmpty()) { setViewerLabel('Empty G-code'); return; }

  const gcodeCenter = gcodeBox.getCenter(new THREE.Vector3());
  _gcodeOffset.set(0, -gcodeBox.min.y, 0);

  if (_gcodeThicknessMode === 'volume') {
    _gcodeGlobalMeshes.forEach(({ meshSegs, meshJoints }) => {
      meshSegs.position.add(_gcodeOffset);
      meshJoints.position.add(_gcodeOffset);
    });
  } else {
    gcodeLayerObjects.forEach(g => g.position.add(_gcodeOffset));
  }

  if (savedCamera) {
    _restoreCameraState(savedCamera);
  } else {
    const gcodeSize = gcodeBox.getSize(new THREE.Vector3());
    const maxDim = Math.max(gcodeSize.x, gcodeSize.y, gcodeSize.z) || 100;
    const center = gcodeCenter.clone().add(_gcodeOffset);
    camera.position.set(center.x + maxDim, center.y + maxDim * 0.8, center.z + maxDim);
    controls.target.copy(center);
    controls.update();
    _cameraInitialised = true;
  }

  _showLayerSlider(layers.length);
  _needsRender = true;
}

// ── Layer slider ──────────────────────────────────────────────────────────────
function _showLayerSlider(total) {
  const container  = document.getElementById('layer-slider-container');
  const sliderFrom = document.getElementById('layer-slider-from');
  const sliderTo   = document.getElementById('layer-slider-to');
  const label      = document.getElementById('layer-label');
  if (!container || !sliderFrom || !sliderTo) return;

  sliderFrom.max = sliderTo.max = total - 1;
  sliderFrom.value = 0;
  sliderTo.value   = total - 1;
  if (label) label.textContent = `Layer 1 – ${total} / ${total}`;
  container.classList.remove('hidden');

  const newFrom = sliderFrom.cloneNode(true);
  const newTo   = sliderTo.cloneNode(true);
  sliderFrom.replaceWith(newFrom);
  sliderTo.replaceWith(newTo);

  const updateLayer = (fromEvent = false) => {
    const f = parseInt(newFrom.value);
    const t = parseInt(newTo.value);
    if (label) label.textContent = f === t ? `Layer ${f + 1} / ${total}` : `Layers ${f + 1} – ${t + 1} / ${total}`;
    
    if (fromEvent && _playbackLayerBounds[t]) {
      // User manually moved vertical slider -> reset playback step to end of this layer
      _playbackCurrentStep = _playbackLayerBounds[t].startStep + _playbackLayerBounds[t].count;
      _playbackManualReset = true;
      _updatePlaybackUI();
    }
    
    // We delegate segment visibility to playback controller if active
    if (_playbackCurrentStep > 0) {
      _updateGcodeVisibility();
    } else {
      if (_gcodeThicknessMode === 'volume' && _gcodeGlobalMeshes.size > 0) {
        gcodeLayerObjects.forEach((g, i) => { _setLayerVisible(i, i >= f && i <= t); });
      } else {
        gcodeLayerObjects.forEach((g, i) => { g.visible = (i >= f && i <= t); });
      }
      _updatePrintHead(t);
    }
    _needsRender = true;
  };

  newFrom.addEventListener('input', () => {
    if (parseInt(newFrom.value) > parseInt(newTo.value)) newTo.value = newFrom.value;
    updateLayer(true);
  });
  newTo.addEventListener('input', () => {
    if (parseInt(newTo.value) < parseInt(newFrom.value)) newFrom.value = newTo.value;
    updateLayer(true);
  });

  const handleWheel = (e, slider) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -1 : 1;
    let nextVal = Math.max(0, Math.min(parseInt(slider.max), parseInt(slider.value) + delta));
    if (nextVal !== parseInt(slider.value)) { slider.value = nextVal; slider.dispatchEvent(new Event('input')); }
  };
  newFrom.addEventListener('wheel', e => handleWheel(e, newFrom), { passive: false });
  newTo.addEventListener('wheel',   e => handleWheel(e, newTo),   { passive: false });

  updateLayer();
}

function _updatePrintHead(layerIdx) {
  if (!_printHead || !_parsedLayers || layerIdx < 0 || layerIdx >= _parsedLayers.length) {
    if (_printHead) _printHead.visible = false;
    return;
  }

  const layer = _parsedLayers[layerIdx];
  const types = ['travel', 'support', 'pore_fill', 'pore_injection', 'infill', 'perimeter'];
  let lastPos = null;

  for (let i = types.length - 1; i >= 0; i--) {
    const pts = layer.segs[types[i]];
    if (pts && pts.length >= 6) {
      lastPos = {
        x: pts[pts.length - 3],
        y: pts[pts.length - 2],
        z: pts[pts.length - 1]
      };
      break;
    }
  }

  const showHead = document.getElementById('chk-show-printhead')?.checked ?? true;
  if (lastPos && showHead) {
    // Coordinate mapping (printer → Three.js):
    // gcode X → Three.js X
    // gcode Y → Three.js Z
    // gcode Z → Three.js Y
    _printHead.position.set(lastPos.x, lastPos.y, lastPos.z);
    _printHead.position.add(_gcodeOffset);
    _printHead.visible = true;
  } else {
    _printHead.visible = false;
  }
}

function _hideLayerSlider() {
  document.getElementById('layer-slider-container')?.classList.add('hidden');
}

// ── G-code color / thickness modes ───────────────────────────────────────────
function _applyGcodeThicknessMode(mode) {
  _gcodeThicknessMode = mode;
  if (!_gcodeRawText) return;
  const cam = _saveCameraState();
  _clearModels();
  _buildGcodeScene(_gcodeRawText, cam);
  const btn   = document.getElementById('btn-gcode-thickness-mode');
  const thumb = btn?.querySelector('span');
  if (btn) {
    btn.setAttribute('aria-checked', mode === 'lines' ? 'true' : 'false');
    btn.classList.toggle('bg-[#0088CC]', mode === 'lines');
    btn.classList.toggle('bg-slate-200',  mode === 'volume');
    thumb?.classList.toggle('translate-x-4', mode === 'lines');
  }
}

function _applyGcodeColorMode(mode, highlightLayerIdx = null, poreLayerIdx = null) {
  _gcodeColorMode = mode;
  const sorted = window.App?.currentGroups?.length > 0
    ? [...window.App.currentGroups].sort((a, b) => a.layer_range[0] - b.layer_range[0])
    : [];

  // ── Volume mode: use instanceColor on global meshes ───────────────────────
  if (_gcodeThicknessMode === 'volume' && _gcodeGlobalMeshes.size > 0) {
    const needsPerInstance = mode === 'group' || highlightLayerIdx !== null;

    _gcodeGlobalMeshes.forEach(({ meshSegs, meshJoints }, key) => {
      const [segType, toolIdxStr] = key.split(':');
      const toolIdx = parseInt(toolIdxStr);
      const isTravel     = segType === 'travel';
      const isPhotocuring = segType === 'photocuring';

      if (!needsPerInstance) {
        // Uniform color per key — just set material, clear instanceColor
        let baseColor;
        if (mode === 'type') {
          baseColor = new THREE.Color(GCODE_COLORS[segType] ?? 0x888888);
        } else {
          baseColor = isTravel ? new THREE.Color(0xCBD5E1) : new THREE.Color(TOOL_COLORS[toolIdx % TOOL_COLORS.length]);
        }
        meshSegs.material.color.copy(baseColor);
        meshSegs.material.opacity = mode === 'type'
          ? (isTravel ? 0.15 : (isPhotocuring ? 0.25 : 1.0))
          : (isTravel ? 0.08 : (isPhotocuring ? 0.25 : 1.0));
        meshSegs.material.transparent = isTravel || isPhotocuring;
        meshSegs.material.needsUpdate = true;
        if (meshSegs.instanceColor) { meshSegs.instanceColor = null; }
        if (meshJoints.instanceColor) { meshJoints.instanceColor = null; }
        return;
      }

      // Per-instance colors: material.color = white, instanceColor = effective color
      meshSegs.material.color.set(0xffffff);
      meshSegs.material.needsUpdate = true;

      const totalSegs   = meshSegs.count;
      const totalJoints = meshJoints.count;
      if (!meshSegs.instanceColor || meshSegs.instanceColor.count !== totalSegs) {
        meshSegs.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(totalSegs * 3), 3);
      }
      if (!meshJoints.instanceColor || meshJoints.instanceColor.count !== totalJoints) {
        meshJoints.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(totalJoints * 3), 3);
      }
      const segsCol   = meshSegs.instanceColor.array;
      const jointsCol = meshJoints.instanceColor.array;

      _gcodeLayerTypeRange.forEach((ranges, layerIdx) => {
        if (!ranges || !ranges[key]) return;
        const { segStart, segCount, jointStart, jointCount } = ranges[key];
        const layerZ = gcodeLayerObjects[layerIdx]?.userData?.layerZ ?? 0;

        let groupColor = new THREE.Color(0x0070F3);
        if (mode === 'group' && sorted.length > 0) {
          for (let j = 0; j < sorted.length; j++) {
            const g = sorted[j];
            const lh    = g.config?.layer_height || 0.2;
            const zFrom = (g.layer_range[0] - 1) * lh;
            const zTo   = g.layer_range[1] * lh;
            if (layerZ >= zFrom && (j === sorted.length - 1 ? layerZ <= zTo : layerZ < zTo)) {
              groupColor = new THREE.Color(GROUP_COLORS[j % GROUP_COLORS.length]);
              break;
            }
          }
        }

        const isDimmed     = highlightLayerIdx !== null && layerIdx < highlightLayerIdx;
        const exemptFromDim = isDimmed && layerIdx === poreLayerIdx && segType === 'pore_injection';
        const effectiveDim  = isDimmed && !exemptFromDim;

        let baseColor;
        if (mode === 'type') {
          baseColor = new THREE.Color(GCODE_COLORS[segType] ?? 0x888888);
        } else if (mode === 'tool') {
          baseColor = isTravel ? new THREE.Color(0xCBD5E1) : new THREE.Color(TOOL_COLORS[toolIdx % TOOL_COLORS.length]);
        } else {
          baseColor = isTravel ? new THREE.Color(0xCBD5E1) : groupColor;
        }

        const fc = effectiveDim ? baseColor.clone().lerp(new THREE.Color(0), 0.75) : baseColor;
        for (let s = 0; s < segCount; s++) {
          const idx = (segStart + s) * 3;
          segsCol[idx] = fc.r; segsCol[idx+1] = fc.g; segsCol[idx+2] = fc.b;
        }
        for (let s = 0; s < jointCount; s++) {
          const idx = (jointStart + s) * 3;
          jointsCol[idx] = fc.r; jointsCol[idx+1] = fc.g; jointsCol[idx+2] = fc.b;
        }
      });

      meshSegs.instanceColor.needsUpdate   = true;
      meshJoints.instanceColor.needsUpdate = true;
    });

    if (highlightLayerIdx === null) {
      _updateGcodeLegend(mode, sorted);
      const btnType  = document.getElementById('btn-color-type');
      const btnTool  = document.getElementById('btn-color-tool');
      const btnGroup = document.getElementById('btn-color-group');
      if (btnType || btnTool || btnGroup) {
        Object.entries({ type: btnType, tool: btnTool, group: btnGroup }).forEach(([modeKey, btn]) => {
          if (!btn) return;
          const isActive = mode === modeKey;
          btn.classList.toggle('bg-white', isActive);
          btn.classList.toggle('border', isActive);
          btn.classList.toggle('border-slate-200', isActive);
          btn.classList.toggle('text-slate-900', isActive);
          btn.classList.toggle('text-slate-600', !isActive);
          btn.classList.toggle('hover:bg-slate-50', !isActive);
          btn.classList.toggle('bg-slate-100', !isActive);
        });
      }
    }
    _needsRender = true;
    return;
  }

  // ── Lines mode / fallback: per-layer group approach ───────────────────────
  gcodeLayerObjects.forEach((layerGroup, i) => {
    const layerZ = layerGroup.userData.layerZ ?? 0;
    let groupColor = new THREE.Color(0x0070F3);
    if (mode === 'group' && sorted.length > 0) {
      for (let j = 0; j < sorted.length; j++) {
        const g      = sorted[j];
        const lh     = g.config?.layer_height || 0.2;
        const zFrom  = (g.layer_range[0] - 1) * lh;
        const zTo    = g.layer_range[1] * lh;
        const isLast = j === sorted.length - 1;
        if (layerZ >= zFrom && (isLast ? layerZ <= zTo : layerZ < zTo)) {
          groupColor = new THREE.Color(GROUP_COLORS[j % GROUP_COLORS.length]);
          break;
        }
      }
    }

    const isDimmed = highlightLayerIdx !== null && i < highlightLayerIdx;

    layerGroup.children.forEach(obj => {
      if (!obj.isInstancedMesh && !obj.isLine && !obj.isPoints) return;
      const segType = obj.material.userData?.segType || obj.userData?.segType || 'infill';
      const toolIndex = obj.userData?.toolIndex ?? 0;
      if (i === 0 && mode === 'tool') console.log(`[ColorMode] Layer ${i}, segType=${segType}, toolIndex=${toolIndex}`);

      // When pore injection is active, exempt pore_injection geometry in the base layer from dimming
      const exemptFromDim = isDimmed && i === poreLayerIdx && segType === 'pore_injection';
      const effectiveDim  = isDimmed && !exemptFromDim;

      let baseColor;
      if (mode === 'type') {
        baseColor = new THREE.Color(GCODE_COLORS[segType] ?? 0x888888);
      } else if (mode === 'tool') {
        baseColor = (segType === 'travel') ? new THREE.Color(0xCBD5E1) : new THREE.Color(TOOL_COLORS[toolIndex % TOOL_COLORS.length]);
      } else {
        baseColor = (segType === 'travel') ? new THREE.Color(0xCBD5E1) : groupColor.clone();
      }

      if (effectiveDim) {
        if (segType === 'travel') {
          obj.material.color.set(0x000000);
          obj.material.opacity = 0.0;
          obj.material.transparent = true;
        } else {
          obj.material.color.copy(baseColor).lerp(new THREE.Color(0x000000), 0.75);
          obj.material.opacity = 1.0;
          obj.material.transparent = false;
        }
      } else {
        obj.material.color.copy(baseColor);
        if (mode === 'type') {
          if (segType === 'travel') {
            obj.material.opacity = 0.15;
          } else if (segType === 'photocuring') {
            obj.material.opacity = 0.25;
          } else {
            obj.material.opacity = 1.0;
          }
        } else if (mode === 'tool') {
          if (segType === 'travel') {
            obj.material.opacity = 0.08;
          } else if (segType === 'photocuring') {
            obj.material.opacity = 0.25;
          } else {
            obj.material.opacity = 1.0;
          }
        } else {
          obj.material.opacity = segType === 'travel' ? 0.08 : 1.0;
        }
        obj.material.transparent = segType === 'travel' || segType === 'photocuring';
      }
      obj.material.needsUpdate = true;
    });
  });

  if (highlightLayerIdx === null) {
    _updateGcodeLegend(mode, sorted);

    // Update button states
    const btnType = document.getElementById('btn-color-type');
    const btnTool = document.getElementById('btn-color-tool');
    const btnGroup = document.getElementById('btn-color-group');

    if (btnType || btnTool || btnGroup) {
      const modes = { type: btnType, tool: btnTool, group: btnGroup };
      Object.entries(modes).forEach(([modeKey, btn]) => {
        if (btn) {
          const isActive = mode === modeKey;
          btn.classList.toggle('bg-white', isActive);
          btn.classList.toggle('border', isActive);
          btn.classList.toggle('border-slate-200', isActive);
          btn.classList.toggle('text-slate-900', isActive);
          btn.classList.toggle('text-slate-600', !isActive);
          btn.classList.toggle('hover:bg-slate-50', !isActive);
          btn.classList.toggle('bg-slate-100', !isActive);
        }
      });
    }
  }
  _needsRender = true;
}

function _updateGcodeLegend(mode, sortedGroups) {
  const items = document.getElementById('gcode-legend-items');
  if (!items) return;
  if (mode === 'type') {
    items.innerHTML = `
      <span class="flex items-center gap-1"><span class="w-3 h-0.5 bg-[#D6006A] inline-block rounded"></span>Perimeter</span>
      <span class="flex items-center gap-1"><span class="w-3 h-0.5 bg-[#0070F3] inline-block rounded"></span>Infill</span>
      <span class="flex items-center gap-1"><span class="w-3 h-0.5 bg-[#F59E0B] inline-block rounded"></span>Support</span>
      <span class="flex items-center gap-1"><span class="w-3 h-0.5 bg-[#00E5FF] inline-block rounded"></span>Pore Injection</span>`;
  } else if (mode === 'tool') {
    const tools = window._cachedTools || [];
    items.innerHTML = tools.map((tool, idx) => {
      const col = TOOL_COLORS[idx % TOOL_COLORS.length];
      return `<span class="flex items-center gap-1"><span class="w-3 h-0.5 inline-block rounded" style="background:#${col.toString(16).padStart(6, '0')}"></span>T${idx} (${tool.name})</span>`;
    }).join('');
  } else {
    items.innerHTML = sortedGroups.map((g, i) => {
      const col = GROUP_COLORS[i % GROUP_COLORS.length];
      return `<span class="flex items-center gap-1"><span class="w-3 h-0.5 inline-block rounded" style="background:${col}"></span>${g.name}</span>`;
    }).join('');
  }
}

// ── G-code segment editor ─────────────────────────────────────────────────────
function _highlightInstance(mesh, instanceId) {
  if (!mesh.instanceColor) {
    const base = mesh.material.color;
    const buf = new Float32Array(mesh.count * 3);
    for (let i = 0; i < mesh.count; i++) { buf[i*3] = base.r; buf[i*3+1] = base.g; buf[i*3+2] = base.b; }
    mesh.instanceColor = new THREE.InstancedBufferAttribute(buf, 3);
    mesh.material.instanceColor = mesh.instanceColor;
  }
  const orig = new THREE.Color();
  mesh.getColorAt(instanceId, orig);
  if (!mesh.userData._prevColor) mesh.userData._prevColor = {};
  mesh.userData._prevColor[instanceId] = orig.clone();
  mesh.setColorAt(instanceId, orig.clone().lerp(new THREE.Color(0xffffff), 0.45));
  mesh.instanceColor.needsUpdate = true;
  _needsRender = true;
}

function _unhighlightInstance(mesh, instanceId) {
  const prev = mesh.userData._prevColor?.[instanceId];
  if (prev && mesh.instanceColor) {
    mesh.setColorAt(instanceId, prev);
    mesh.instanceColor.needsUpdate = true;
    _needsRender = true;
  }
}

function _openSegmentEditModal(meta, mesh, instanceId) {
  const current = { ...meta, ...(_gcodeEdits.get(meta.lineNumber) ?? {}) };
  document.getElementById('seg-edit-role-badge').textContent = current.role;
  document.getElementById('seg-edit-x').value     = current.x ?? '';
  document.getElementById('seg-edit-y').value     = current.y ?? '';
  document.getElementById('seg-edit-z').value     = current.z ?? '';
  document.getElementById('seg-edit-speed').value = current.speed ?? '';
  document.getElementById('seg-edit-e').value     = current.extrusion ?? '';
  document.getElementById('seg-edit-raw').value   = current.rawLine ?? '';
  document.getElementById('seg-edit-line-number').textContent = `line ${current.lineNumber + 1}`;
  document.getElementById('seg-edit-role').value  = current.role;

  _onSegEditRoleChange(current.role);
  _populateToolSelect(current.toolIndex);
  _updateSpeedBar(current.speed);

  _segEditContext = { meta, mesh, instanceId };
  openModal('modal-segment-edit');
  updateIcons();
}

function _onSegEditRoleChange(role) {
  const poreSection = document.getElementById('seg-edit-pore-section');
  poreSection?.classList.toggle('hidden', role !== 'pore_injection');
}

function _populateToolSelect(toolIndex) {
  const select = document.getElementById('seg-edit-tool');
  if (!select || !window._cachedTools) return;
  select.innerHTML = '';
  window._cachedTools.forEach((tool, idx) => {
    const opt = document.createElement('option');
    opt.value = idx;
    opt.textContent = `T${idx} (${tool.name})`;
    select.appendChild(opt);
  });
  select.value = toolIndex ?? 0;
}

function _updateSpeedBar(speed) {
  const bar = document.getElementById('seg-edit-speed-bar');
  const pct = document.getElementById('seg-edit-speed-pct');
  if (!bar || !pct || !_parsedLayers) {
    if (bar) bar.style.width = '0%';
    if (pct) pct.textContent = '0%';
    return;
  }
  const allSpeeds = [];
  _parsedLayers.forEach(layer => {
    Object.values(layer.segMeta).forEach(arr => arr.forEach(m => { if (m.speed) allSpeeds.push(m.speed); }));
  });
  const maxSpeed = Math.max(...allSpeeds, speed || 0);
  const percents = maxSpeed > 0 ? Math.round((speed || 0) / maxSpeed * 100) : 0;
  bar.style.width   = percents + '%';
  pct.textContent   = percents + '%';
}

function _applySegmentEdit() {
  const ctx = _segEditContext;
  if (!ctx) return;

  const rawOverride = document.getElementById('seg-edit-raw').value.trim();
  const originalRaw = (ctx.meta.rawLine || '').trim();
  const edits = rawOverride !== originalRaw
    ? { rawLine: rawOverride }
    : {
        x:         document.getElementById('seg-edit-x').value     !== '' ? parseFloat(document.getElementById('seg-edit-x').value)     : null,
        y:         document.getElementById('seg-edit-y').value     !== '' ? parseFloat(document.getElementById('seg-edit-y').value)     : null,
        z:         document.getElementById('seg-edit-z').value     !== '' ? parseFloat(document.getElementById('seg-edit-z').value)     : null,
        speed:     document.getElementById('seg-edit-speed').value !== '' ? parseFloat(document.getElementById('seg-edit-speed').value) : null,
        extrusion: document.getElementById('seg-edit-e').value     !== '' ? parseFloat(document.getElementById('seg-edit-e').value)     : null,
        role:      document.getElementById('seg-edit-role').value,
        toolIndex: parseInt(document.getElementById('seg-edit-tool').value),
      };

  const before = _gcodeEdits.get(ctx.meta.lineNumber) ?? {};
  _editUndoStack.push({ lineNumber: ctx.meta.lineNumber, before, after: edits });
  if (_editUndoStack.length > 50) _editUndoStack.shift();
  _editRedoStack.length = 0;

  _gcodeEdits.set(ctx.meta.lineNumber, edits);
  Object.assign(ctx.meta, edits);

  const newLine = _reconstructGcodeLine(ctx.meta, edits);
  _gcodeLines[ctx.meta.lineNumber] = newLine;
  _gcodeRawText = _gcodeLines.join('\n');
  renderGcodePreview(_gcodeLines);

  const layer = _parsedLayers[ctx.meta.layerIndex];
  if (layer) {
    const pts = layer.segs[ctx.meta.role];
    if (pts) {
      const s = ctx.instanceId;
      if (edits.x !== null) pts[s*6+3] = edits.x;
      if (edits.z !== null) pts[s*6+4] = edits.z;
      if (edits.y !== null) pts[s*6+5] = edits.y;
      if ((s + 1) * 6 < pts.length) {
        pts[(s+1)*6]   = pts[s*6+3];
        pts[(s+1)*6+1] = pts[s*6+4];
        pts[(s+1)*6+2] = pts[s*6+5];
        _reRenderSingleSegment(ctx.mesh, s + 1, layer.segMeta[ctx.meta.role][s+1], {});
      }
    }
  }

  _reRenderSingleSegment(ctx.mesh, ctx.instanceId, ctx.meta, edits);
  closeModal('modal-segment-edit');
  toast('Segmento actualizado', 'success');
  _updateSaveEditsButton();
}

function _reconstructGcodeLine(meta, edits) {
  if (edits.rawLine) return edits.rawLine;
  const original = meta.rawLine || '';
  const cmdPart  = original.split(';')[0].trim();
  const comment  = original.includes(';') ? ' ;' + original.split(';', 2)[1].trimEnd() : '';
  const parts    = cmdPart.split(/\s+/);
  const cmd      = parts[0] || 'G1';
  const newParts = [cmd];

  const x = edits.x       !== undefined && edits.x       !== null ? edits.x       : meta.x;
  const y = edits.y       !== undefined && edits.y       !== null ? edits.y       : meta.y;
  const z = edits.z       !== undefined && edits.z       !== null ? edits.z       : meta.z;
  const s = edits.speed   !== undefined && edits.speed   !== null ? edits.speed   : meta.speed;
  const e = edits.extrusion !== undefined && edits.extrusion !== null ? edits.extrusion : meta.extrusion;

  if (x !== null) newParts.push(`X${x.toFixed(4)}`);
  if (y !== null) newParts.push(`Y${y.toFixed(4)}`);
  if (z !== null) newParts.push(`Z${z.toFixed(4)}`);
  if (s !== null) newParts.push(`F${s.toFixed(0)}`);
  if (e !== null) newParts.push(`E${e.toFixed(5)}`);

  return newParts.join(' ') + comment;
}

function _reRenderSingleSegment(mesh, instanceId, meta, edits, localIdx) {
  if (!_parsedLayers) return;
  const layer = _parsedLayers[meta.layerIndex];
  if (!layer) return;
  const pts = layer.segs[meta.role];
  if (!pts) return;

  const s = localIdx !== undefined ? localIdx : instanceId;
  const x1 = pts[s*6], y1 = pts[s*6+1], z1 = pts[s*6+2];
  const x2 = edits.x !== undefined && edits.x !== null ? edits.x : meta.x;
  const y2 = edits.y !== undefined && edits.y !== null ? edits.y : meta.y;
  const z2 = edits.z !== undefined && edits.z !== null ? edits.z : meta.z;
  if (x2 === null || y2 === null || z2 === null) return;

  const v1   = new THREE.Vector3(x1, y1, z1);
  const v2   = new THREE.Vector3(x2, z2, y2);
  const dist = v1.distanceTo(v2);

  if (mesh.isInstancedMesh) {
    const cfg = _getConfigAtZ(meta.z);
    const w   = cfg.extrusion_width || 0.45;
    const h   = cfg.layer_height    || 0.2;
    const up  = new THREE.Vector3(0, 1, 0);
    const m4  = new THREE.Matrix4();
    if (dist > 0.0001) {
      const mid = v1.clone().add(v2).multiplyScalar(0.5);
      m4.lookAt(v1, v2, up); m4.setPosition(mid); m4.scale(new THREE.Vector3(w, h, dist));
    } else { m4.makeScale(0, 0, 0); }
    mesh.setMatrixAt(instanceId, m4);
    if (mesh.instanceMatrix) mesh.instanceMatrix.needsUpdate = true;
    if (edits.role && edits.role !== meta.role) {
      mesh.setColorAt(instanceId, new THREE.Color(GCODE_COLORS[edits.role] ?? 0x888888));
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  } else if (mesh.isLine) {
    const pos = mesh.geometry.attributes.position;
    pos.setXYZ(instanceId * 2, x1, y1, z1);
    pos.setXYZ(instanceId * 2 + 1, x2, z2, y2);
    pos.needsUpdate = true;
    if (edits.role && edits.role !== meta.role) {
      mesh.material.color.set(GCODE_COLORS[edits.role] ?? 0x888888);
      mesh.material.needsUpdate = true;
    }
  }
}

function _undoLastEdit() {
  if (!_editUndoStack.length) return;
  const { lineNumber, before } = _editUndoStack.pop();
  const after = _gcodeEdits.get(lineNumber);
  _editRedoStack.push({ lineNumber, before: after, after: before });
  if (Object.keys(before).length === 0) _gcodeEdits.delete(lineNumber);
  else _gcodeEdits.set(lineNumber, before);
  _syncGcodeTextByLineNumber(lineNumber);
  _reRenderSegmentByLineNumber(lineNumber);
  _updateSaveEditsButton();
  toast('Deshacer', 'info');
}

function _redoEdit() {
  if (!_editRedoStack.length) return;
  const { lineNumber, after } = _editRedoStack.pop();
  _editUndoStack.push({ lineNumber, before: _gcodeEdits.get(lineNumber), after });
  _gcodeEdits.set(lineNumber, after);
  _syncGcodeTextByLineNumber(lineNumber);
  _reRenderSegmentByLineNumber(lineNumber);
  _updateSaveEditsButton();
  toast('Rehacer', 'info');
}

function _syncGcodeTextByLineNumber(lineNumber) {
  const info = _lineToInstance.get(lineNumber);
  if (!info) return;
  const edits  = _gcodeEdits.get(lineNumber) || {};
  const newLine = _reconstructGcodeLine(info.meta, edits);
  _gcodeLines[lineNumber] = newLine;
  _gcodeRawText = _gcodeLines.join('\n');
  renderGcodePreview(_gcodeLines);
}

function _reRenderSegmentByLineNumber(lineNumber) {
  const info = _lineToInstance.get(lineNumber);
  if (!info) return;
  const edits = _gcodeEdits.get(lineNumber);
  if (edits) _reRenderSingleSegment(info.mesh, info.instanceId, info.meta, edits, info.localIdx);
}

function _updateSaveEditsButton() {
  document.getElementById('btn-gcode-save-edits')?.classList.toggle('hidden', _gcodeEdits.size === 0);
}

async function _saveGcodeEdits() {
  if (!window.App?.scaffoldId || !_gcodeEdits.size) return;
  const edits = [..._gcodeEdits.entries()].map(([lineNumber, e]) => ({ line_number: lineNumber, ...e }));
  try {
    await apiFetch(`/api/pipeline/segments/${window.App.scaffoldId}`, {
      method: 'PATCH',
      body: JSON.stringify({ scaffold_id: window.App.scaffoldId, edits }),
    });
    _gcodeEdits.clear();
    toast(`${edits.length} edición(es) guardada(s)`, 'success');
    _updateSaveEditsButton();
  } catch (err) {
    toast(`Error guardando: ${err.message}`, 'error');
  }
}

// ── Transform panel ───────────────────────────────────────────────────────────
export function validateTransform(transform) {
  const v = { ...transform };
  v.scale   = Math.max(0.1,  Math.min(10.0, v.scale   || 1.0));
  v.scale_x = Math.max(0.01, Math.min(10.0, v.scale_x ?? v.scale));
  v.scale_y = Math.max(0.01, Math.min(10.0, v.scale_y ?? v.scale));
  v.scale_z = Math.max(0.01, Math.min(10.0, v.scale_z ?? v.scale));
  v.rot_x   = ((v.rot_x || 0) % 360 + 360) % 360;
  v.rot_y   = ((v.rot_y || 0) % 360 + 360) % 360;
  v.rot_z   = ((v.rot_z || 0) % 360 + 360) % 360;
  v.pos_x   = v.pos_x || 0;
  v.pos_y   = v.pos_y || 0;
  v.pos_z   = v.pos_z || 0;
  return v;
}

export function applyTransformsToViewer() {
  const pivot = scene?.getObjectByName('model-pivot');
  if (!pivot) return;
  const mesh = pivot.getObjectByName('stl-model');
  if (!mesh || !mesh.geometry.boundingBox) return;

  const t = validateTransform(window.App?.transforms ?? {});

  pivot.scale.set(t.scale_x, t.scale_y, t.scale_z);
  pivot.rotation.x =  t.rot_x * Math.PI / 180;
  pivot.rotation.y =  t.rot_z * Math.PI / 180;
  pivot.rotation.z = -t.rot_y * Math.PI / 180;

  const geomBox = mesh.geometry.boundingBox.clone();
  geomBox.min.add(mesh.position);
  geomBox.max.add(mesh.position);
  const m = new THREE.Matrix4().compose(new THREE.Vector3(0, 0, 0), pivot.quaternion, pivot.scale);
  geomBox.applyMatrix4(m);

  const minY = geomBox.min.y;
  const currentHeight = geomBox.max.y - geomBox.min.y;

  if (window.App && Math.abs(window.App.modelHeight - currentHeight) > 0.01) {
    window.App.modelHeight = currentHeight;
    window.dispatchEvent(new CustomEvent('bios:recalc-layers'));
  }

  pivot.position.x = t.pos_x;
  pivot.position.y = -minY + t.pos_z;
  pivot.position.z = -t.pos_y;

  if (_transformControls && _transformControls.object === pivot) {
    _transformControls.updateMatrixWorld();
  }
}

export async function _flushTransforms() {
  if (!window.App?.scaffoldId || !window.App?.transforms) return;
  const t = window.App.transforms;
  try {
    await apiFetch(`/api/scaffold/${window.App.scaffoldId}/config`, {
      method: 'PATCH',
      body: JSON.stringify({
        model_pos_x: t.pos_x, model_pos_y: t.pos_y, model_pos_z: t.pos_z,
        model_rot_x: t.rot_x, model_rot_y: t.rot_y, model_rot_z: t.rot_z,
        model_scale: t.scale,
        model_scale_x: t.scale_x, model_scale_y: t.scale_y, model_scale_z: t.scale_z,
      }),
    });
  } catch (err) {
    console.error('[Transforms] Sync error:', err);
  }
}

function _initTransformPanel() {
  const panel  = document.getElementById('panel-transformations');
  const tabs   = document.querySelectorAll('.transform-tab');
  const tContents = document.querySelectorAll('.transform-tab-content');
  const inp = {
    posX  : document.getElementById('trans-pos-x'),
    posY  : document.getElementById('trans-pos-y'),
    rotX  : document.getElementById('trans-rot-x'),
    rotY  : document.getElementById('trans-rot-y'),
    rotZ  : document.getElementById('trans-rot-z'),
    scale : document.getElementById('trans-scale'),
    scaleN: document.getElementById('trans-scale-num'),
    scaleX: document.getElementById('trans-scale-x'),
    scaleY: document.getElementById('trans-scale-y'),
    scaleZ: document.getElementById('trans-scale-z'),
    reset : document.getElementById('btn-reset-transforms'),
  };
  const scaleLabel = document.getElementById('trans-scale-val');

  if (!_transformControls && scene && camera && renderer) {
    _transformControls = new TransformControls(camera, renderer.domElement);
    _transformControls.name = 'transform-controls';
    _transformControls.addEventListener('change', () => {
      if (_transformControls.object) _syncTransformsFromGizmo();
      _needsRender = true;
    });
    _transformControls.addEventListener('dragging-changed', event => {
      controls.enabled = !event.value;
      if (!event.value) {
        if (window.App?.transforms) window.App.transforms.pos_z = 0;
        applyTransformsToViewer();
        debounceSync();
      }
    });
    scene.add(_transformControls);
  }

  const _applyToUI = (data) => {
    const s = data.model_scale || 1.0;
    const raw = {
      pos_x: data.model_pos_x || 0, pos_y: data.model_pos_y || 0, pos_z: 0,
      rot_x: data.model_rot_x || 0, rot_y: data.model_rot_y || 0, rot_z: data.model_rot_z || 0,
      scale: s, scale_x: data.model_scale_x ?? s, scale_y: data.model_scale_y ?? s, scale_z: data.model_scale_z ?? s,
    };
    const t = validateTransform(raw);
    inp.posX.value = t.pos_x; inp.posY.value = t.pos_y;
    inp.rotX.value = t.rot_x; inp.rotY.value = t.rot_y; inp.rotZ.value = t.rot_z;
    inp.scale.value = t.scale; inp.scaleN.value = t.scale;
    if (scaleLabel) scaleLabel.textContent = `${t.scale.toFixed(2)}x`;
    if (inp.scaleX) inp.scaleX.value = t.scale_x.toFixed(3);
    if (inp.scaleY) inp.scaleY.value = t.scale_y.toFixed(3);
    if (inp.scaleZ) inp.scaleZ.value = t.scale_z.toFixed(3);
    if (window.App) window.App.transforms = t;
    applyTransformsToViewer();
  };

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const mode = tab.dataset.transformTab;
      _transformMode = mode;
      tabs.forEach(t => { t.classList.remove('active', 'border-[#0088CC]', 'text-[#0088CC]'); t.classList.add('text-slate-400'); });
      tab.classList.add('active', 'border-[#0088CC]', 'text-[#0088CC]'); tab.classList.remove('text-slate-400');
      tContents.forEach(c => c.classList.add('hidden'));
      document.getElementById(`tab-content-${mode}`)?.classList.remove('hidden');
      if (_transformControls && _selectedObject) _transformControls.setMode(mode);
    });
  });

  window.addEventListener('bios:scaffold-loaded', e => _applyToUI(e.detail.config));

  const _onInput = () => {
    const s = parseFloat(inp.scale.value) || 1.0;
    const raw = {
      pos_x: parseFloat(inp.posX.value) || 0, pos_y: parseFloat(inp.posY.value) || 0, pos_z: 0,
      rot_x: parseFloat(inp.rotX.value) || 0, rot_y: parseFloat(inp.rotY.value) || 0, rot_z: parseFloat(inp.rotZ.value) || 0,
      scale: s, scale_x: s, scale_y: s, scale_z: s,
    };
    const t = validateTransform(raw);
    inp.posX.value = t.pos_x.toFixed(2); inp.posY.value = t.pos_y.toFixed(2);
    inp.rotX.value = t.rot_x.toFixed(1); inp.rotY.value = t.rot_y.toFixed(1); inp.rotZ.value = t.rot_z.toFixed(1);
    inp.scale.value = t.scale.toFixed(2); inp.scaleN.value = t.scale.toFixed(2);
    if (scaleLabel) scaleLabel.textContent = `${t.scale.toFixed(2)}x`;
    if (inp.scaleX) inp.scaleX.value = t.scale_x.toFixed(3);
    if (inp.scaleY) inp.scaleY.value = t.scale_y.toFixed(3);
    if (inp.scaleZ) inp.scaleZ.value = t.scale_z.toFixed(3);
    if (window.App) window.App.transforms = t;
    applyTransformsToViewer();
    debounceSync();
  };

  const _onAxisScaleInput = () => {
    const sx = parseFloat(inp.scaleX?.value) || 1.0;
    const sy = parseFloat(inp.scaleY?.value) || 1.0;
    const sz = parseFloat(inp.scaleZ?.value) || 1.0;
    const raw = {
      pos_x: parseFloat(inp.posX.value) || 0, pos_y: parseFloat(inp.posY.value) || 0, pos_z: 0,
      rot_x: parseFloat(inp.rotX.value) || 0, rot_y: parseFloat(inp.rotY.value) || 0, rot_z: parseFloat(inp.rotZ.value) || 0,
      scale: Math.cbrt(sx * sy * sz), scale_x: sx, scale_y: sy, scale_z: sz,
    };
    const t = validateTransform(raw);
    inp.scale.value = t.scale.toFixed(2); inp.scaleN.value = t.scale.toFixed(2);
    if (scaleLabel) scaleLabel.textContent = `${t.scale.toFixed(2)}x`;
    if (window.App) window.App.transforms = t;
    applyTransformsToViewer();
    debounceSync();
  };

  inp.scale.addEventListener('input', _onInput);
  inp.scaleN.addEventListener('input', () => { inp.scale.value = inp.scaleN.value; _onInput(); });
  [inp.scaleX, inp.scaleY, inp.scaleZ].forEach(el => el?.addEventListener('input', _onAxisScaleInput));
  [inp.posX, inp.posY, inp.rotX, inp.rotY, inp.rotZ].forEach(el => el.addEventListener('input', _onInput));
  inp.reset.addEventListener('click', () => {
    _applyToUI({ model_scale: 1.0, model_pos_x: 0, model_pos_y: 0, model_rot_x: 0, model_rot_y: 0, model_rot_z: 0 });
    debounceSync();
  });
  document.getElementById('btn-center-on-bed')?.addEventListener('click', () => {
    if (window.App?.activePrinter) recenterModelOnBed(window.App.activePrinter);
  });

  renderer.domElement.addEventListener('pointermove', e => {
    const rect = renderer.domElement.getBoundingClientRect();
    _pointer.x =  ((e.clientX - rect.left) / rect.width)  * 2 - 1;
    _pointer.y = -((e.clientY - rect.top)  / rect.height) * 2 + 1;
    _raycaster.setFromCamera(_pointer, camera);
    const stlCandidates = scene.children.filter(c => c.name === 'model-pivot');
    const intersects = _raycaster.intersectObjects(stlCandidates, true);
    const hit = intersects[0] ?? null;
    if (hit) {
      let m = hit.object;
      while (m && m.name !== 'model-pivot') m = m.parent;
      if (_hoveredObject !== m) {
        if (_hoveredObject) _setEmissive(_hoveredObject, 0);
        _hoveredObject = m;
        _setEmissive(m, 0x333333);
        renderer.domElement.style.cursor = 'pointer';
      }
    } else if (_hoveredObject) {
      _setEmissive(_hoveredObject, 0);
      _hoveredObject = null;
      renderer.domElement.style.cursor = 'default';
    }
  });

  renderer.domElement.addEventListener('pointerdown', () => {
    if (_hoveredObject) _selectObject(_hoveredObject);
    else if (_transformControls && !_transformControls.dragging) _selectObject(null);
  });

  const updateVisibility = () => {
    const isModel = document.getElementById('btn-view-model')?.classList.contains('active-view-btn');
    if (isModel && window.App?.scaffoldId) panel.classList.remove('hidden');
    else {
      panel.classList.add('hidden');
      if (_transformControls) _transformControls.detach();
      _selectedObject = null;
    }
    if (isModel) {
      document.getElementById('playback-controls')?.classList.add('hidden');
      _stopPlayback();
    }
  };
  window.addEventListener('bios:view-changed', updateVisibility);
  window.addEventListener('bios:scaffold-loaded', updateVisibility);
  updateVisibility();

  let _timeout = null;
  function debounceSync() {
    clearTimeout(_timeout);
    _timeout = setTimeout(() => _flushTransforms(), 800);
  }

  function _syncTransformsFromGizmo() {
    if (!_selectedObject) return;
    const pivot = _selectedObject;
    const scaleX = pivot.scale.x, scaleY = pivot.scale.y, scaleZ = pivot.scale.z;
    const t = validateTransform({
      pos_x: pivot.position.x, pos_y: -(pivot.position.z), pos_z: 0,
      rot_x:  pivot.rotation.x * 180 / Math.PI,
      rot_y: -pivot.rotation.z * 180 / Math.PI,
      rot_z:  pivot.rotation.y * 180 / Math.PI,
      scale: Math.cbrt(scaleX * scaleY * scaleZ), scale_x: scaleX, scale_y: scaleY, scale_z: scaleZ,
    });
    inp.posX.value = t.pos_x.toFixed(2); inp.posY.value = t.pos_y.toFixed(2);
    inp.rotX.value = t.rot_x.toFixed(1); inp.rotY.value = t.rot_y.toFixed(1); inp.rotZ.value = t.rot_z.toFixed(1);
    inp.scale.value = t.scale.toFixed(2); inp.scaleN.value = t.scale.toFixed(2);
    if (scaleLabel) scaleLabel.textContent = `${t.scale.toFixed(2)}x`;
    if (inp.scaleX) inp.scaleX.value = t.scale_x.toFixed(3);
    if (inp.scaleY) inp.scaleY.value = t.scale_y.toFixed(3);
    if (inp.scaleZ) inp.scaleZ.value = t.scale_z.toFixed(3);
    if (window.App) window.App.transforms = t;
  }
}

function _setEmissive(obj, color) {
  obj.traverse(child => { if (child.isMesh && child.material?.emissive) child.material.emissive.setHex(color); });
}

function _selectObject(obj) {
  let target = obj;
  if (obj?.name === 'stl-model' && obj.parent?.name === 'model-pivot') target = obj.parent;
  if (target && target.name !== 'model-pivot') return;
  if (_selectedObject === target) return;
  _selectedObject = target;
  if (_selectedObject && _transformControls) {
    _transformControls.attach(_selectedObject);
    _transformControls.setMode(_transformMode);
  } else if (_transformControls) {
    _transformControls.detach();
  }
}

// ── Viewer init (view buttons, raycaster, gcode editor wiring) ────────────────
export function initViewer() {
  _init();
  _initTransformPanel();

  const btnModel = document.getElementById('btn-view-model');
  const btnGcode = document.getElementById('btn-view-gcode');

  btnModel?.addEventListener('click', () => {
    const id = window.App?.scaffoldId;
    if (id) _loadSTL(id);
    btnModel.classList.add('active-view-btn');
    btnGcode?.classList.remove('active-view-btn');
    window.dispatchEvent(new CustomEvent('bios:view-changed', { detail: { view: 'model' } }));
  });

  btnGcode?.addEventListener('click', () => {
    const id = window.App?.scaffoldId;
    if (id) _loadGcode(id);
    btnGcode.classList.add('active-view-btn');
    btnModel?.classList.remove('active-view-btn');
    window.dispatchEvent(new CustomEvent('bios:view-changed', { detail: { view: 'gcode' } }));
  });

  document.getElementById('btn-color-type')?.addEventListener('click', () => _applyGcodeColorMode('type'));
  document.getElementById('btn-color-tool')?.addEventListener('click', () => _applyGcodeColorMode('tool'));
  document.getElementById('btn-color-group')?.addEventListener('click', () => _applyGcodeColorMode('group'));
  document.getElementById('btn-gcode-thickness-mode')?.addEventListener('click', () => {
    _applyGcodeThicknessMode(_gcodeThicknessMode === 'volume' ? 'lines' : 'volume');
  });

  renderer.domElement.addEventListener('pointermove', e => {
    if (!_gcodeInteractEnabled) return;
    const rect = renderer.domElement.getBoundingClientRect();
    _pointer.x  =  ((e.clientX - rect.left) / rect.width)  * 2 - 1;
    _pointer.y  = -((e.clientY - rect.top)  / rect.height) * 2 + 1;
    _raycaster.setFromCamera(_pointer, camera);

    const candidates = [];
    if (_gcodeThicknessMode === 'volume' && _gcodeGlobalMeshes.size > 0) {
      _gcodeGlobalMeshes.forEach(({ meshSegs }) => { candidates.push(meshSegs); });
    } else {
      gcodeLayerObjects.forEach(g => { if (g.visible) g.children.forEach(c => candidates.push(c)); });
    }
    const hits = _raycaster.intersectObjects(candidates, false);

    if (_hoveredMesh && _hoveredInstanceId !== null) {
      _unhighlightInstance(_hoveredMesh, _hoveredInstanceId);
      _hoveredMesh = null; _hoveredInstanceId = null;
    }
    if (!hits.length) { renderer.domElement.style.cursor = 'default'; return; }

    const hit = hits[0];
    const obj = hit.object;
    if (obj.isInstancedMesh && obj.userData.isSegments) {
      _hoveredMesh = obj; _hoveredInstanceId = hit.instanceId;
      _highlightInstance(obj, hit.instanceId);
      renderer.domElement.style.cursor = 'pointer';
    } else if (obj.isLine) {
      _hoveredMesh = obj; _hoveredInstanceId = Math.floor(hit.faceIndex / 2);
      renderer.domElement.style.cursor = 'pointer';
    }
  });

  renderer.domElement.addEventListener('click', () => {
    if (!_gcodeInteractEnabled || !_hoveredMesh || _hoveredInstanceId === null) return;
    const meta = _hoveredMesh.isInstancedMesh
      ? _instanceMetaMap.get(_hoveredMesh.uuid)?.[_hoveredInstanceId]
      : _hoveredMesh.userData.segMeta?.[_hoveredInstanceId];
    if (meta) _openSegmentEditModal(meta, _hoveredMesh, _hoveredInstanceId);
  });

  document.getElementById('btn-gcode-edit-mode')?.addEventListener('click', () => {
    _gcodeInteractEnabled = !_gcodeInteractEnabled;
    const btn = document.getElementById('btn-gcode-edit-mode');
    btn?.classList.toggle('opacity-60', !_gcodeInteractEnabled);
    btn?.classList.toggle('ring-2', _gcodeInteractEnabled);
    btn?.classList.toggle('ring-yellow-400', _gcodeInteractEnabled);
  });

  document.getElementById('btn-gcode-save-edits')?.addEventListener('click', _saveGcodeEdits);
  document.getElementById('seg-edit-apply')?.addEventListener('click', _applySegmentEdit);
  document.getElementById('seg-edit-revert')?.addEventListener('click', () => {
    if (!_segEditContext) return;
    _gcodeEdits.delete(_segEditContext.meta.lineNumber);
    _reRenderSegmentByLineNumber(_segEditContext.meta.lineNumber);
    closeModal('modal-segment-edit');
    toast('Cambios revertidos', 'info');
    _updateSaveEditsButton();
  });
  document.getElementById('seg-edit-speed')?.addEventListener('input', e => _updateSpeedBar(parseFloat(e.target.value)));
  document.getElementById('seg-edit-role')?.addEventListener('change', e => _onSegEditRoleChange(e.target.value));

  document.addEventListener('keydown', e => {
    if (!_gcodeInteractEnabled) return;
    if (e.ctrlKey && e.key === 'z') { e.preventDefault(); _undoLastEdit(); }
    if (e.ctrlKey && e.key === 'y') { e.preventDefault(); _redoEdit(); }
  });

  window.addEventListener('bios:stl-loaded',  e => _loadSTL(e.detail.scaffoldId));
  window.addEventListener('bios:gcode-ready', e => _loadGcode(e.detail.scaffoldId));
  window.addEventListener('bios:reset', () => {
    _clearModels();
    _hideLayerSlider();
    _cameraInitialised = false;
  });

  // Expose bridge for cross-module calls
  window._biosprintViewer = {
    recolorModel:        recolorModelByGroups,
    flushTransforms:     _flushTransforms,
    applyTransforms:     applyTransformsToViewer,
    setBedDimensions:    setBedDimensions,
    recenterModelOnBed:  recenterModelOnBed,
    setLiveStep: (rawLine) => {
      // rawLine = current_line from backend = index of NEXT line to execute (already incremented)
      // Binary search: find last segment with lineNumber < rawLine
      let lo = 0, hi = _playbackGlobalSegments.length - 1, found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (_playbackGlobalSegments[mid].lineNumber < rawLine) { found = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      _playbackCurrentStep = found + 1;  // 0 = nothing shown
      _updatePlaybackUI();
      _updateGcodeVisibility();
      if (window.App?.liveAutoFollow) _followPrintHead();
    },
    stopPlayback:    _stopPlayback
  };
}

// ── Playback Functions ────────────────────────────────────────────────────────
function _initPlaybackControls() {
  const btnPlay = document.getElementById('btn-playback-play');
  const btnStop = document.getElementById('btn-playback-stop');
  const slider = document.getElementById('playback-slider');
  const speedBtns = document.querySelectorAll('.speed-btn');
  const btnPrev = document.getElementById('btn-playback-step-prev');
  const btnNext = document.getElementById('btn-playback-step-next');

  btnPlay?.addEventListener('click', _togglePlayback);
  btnStop?.addEventListener('click', _stopPlayback);
  slider?.addEventListener('input', () => {
    const layerIdx = parseInt(document.getElementById('layer-slider-to')?.value) || 0;
    const bounds = _playbackLayerBounds[layerIdx];
    if (bounds) {
      const val = parseInt(slider.value);
      _playbackManualReset = (val === bounds.count + 1);
      _playbackCurrentStep = bounds.startStep + Math.min(val, bounds.count);
      _updatePlaybackUI();
      _updateGcodeVisibility();
    }
  });

  slider?.addEventListener('wheel', (e) => {
    e.preventDefault();
    const jump = Math.max(1, Math.floor(_playbackSpeed * 2));
    const delta = e.deltaY > 0 ? -jump : jump;
    const layerIdx = parseInt(document.getElementById('layer-slider-to')?.value) || 0;
    const bounds = _playbackLayerBounds[layerIdx];
    if (bounds) {
      const currentStepInLayer = _playbackCurrentStep - bounds.startStep;
      // Handle the extra reset point in the wheel as well
      const currentVal = _playbackManualReset ? bounds.count + 1 : currentStepInLayer;
      const newVal = Math.max(0, Math.min(bounds.count + 1, currentVal + delta));

      _playbackManualReset = (newVal === bounds.count + 1);
      _playbackCurrentStep = bounds.startStep + Math.min(newVal, bounds.count);
      _updatePlaybackUI();
      _updateGcodeVisibility();
    }
  }, { passive: false });

  speedBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      _playbackSpeed = parseFloat(btn.dataset.speed);
      speedBtns.forEach(b => b.classList.remove('bg-white', 'text-[#0088CC]', 'shadow-sm', 'active'));
      btn.classList.add('bg-white', 'text-[#0088CC]', 'shadow-sm', 'active');
    });
  });

  btnPrev?.addEventListener('click', () => {
    const layerIdx = parseInt(document.getElementById('layer-slider-to')?.value) || 0;
    const bounds = _playbackLayerBounds[layerIdx];
    if (bounds) {
      const currentStepInLayer = _playbackCurrentStep - bounds.startStep;
      const currentVal = _playbackManualReset ? bounds.count + 1 : currentStepInLayer;
      const jump = Math.max(1, Math.floor(_playbackSpeed));
      const newVal = Math.max(0, currentVal - jump);
      
      _playbackManualReset = false; // Prev always moves back from reset
      _playbackCurrentStep = bounds.startStep + Math.min(newVal, bounds.count);
      _updatePlaybackUI();
      _updateGcodeVisibility();
    }
  });

  btnNext?.addEventListener('click', () => {
    const layerIdx = parseInt(document.getElementById('layer-slider-to')?.value) || 0;
    const bounds = _playbackLayerBounds[layerIdx];
    if (bounds) {
      const currentStepInLayer = _playbackCurrentStep - bounds.startStep;
      const currentVal = _playbackManualReset ? bounds.count + 1 : currentStepInLayer;
      const jump = Math.max(1, Math.floor(_playbackSpeed));
      const newVal = Math.min(bounds.count + 1, currentVal + jump);
      
      _playbackManualReset = (newVal === bounds.count + 1);
      _playbackCurrentStep = bounds.startStep + Math.min(newVal, bounds.count);
      _updatePlaybackUI();
      _updateGcodeVisibility();
    }
  });
}

function _showPlaybackControls() {
  document.getElementById('playback-controls')?.classList.remove('hidden');
}

function _updatePlaybackUI() {
  const slider = document.getElementById('playback-slider');
  const label = document.getElementById('playback-step-label');
  const layerLabel = document.getElementById('playback-layer-label');
  const btnPlay = document.getElementById('btn-playback-play');
  const icon = document.getElementById('icon-playback-play');
  const sliderTo = document.getElementById('layer-slider-to');
  const sliderFrom = document.getElementById('layer-slider-from');

  let currentLayerIdx = 0;
  if (_playbackCurrentStep > 0 && _playbackGlobalSegments.length > 0) {
    currentLayerIdx = _playbackGlobalSegments[_playbackCurrentStep - 1].layerIndex;
  } else if (sliderTo) {
    currentLayerIdx = parseInt(sliderTo.value) || 0;
  }

  // Update vertical slider to keep playback in view
  if (sliderTo && parseInt(sliderTo.value) !== currentLayerIdx) {
    sliderTo.value = currentLayerIdx;
    if (sliderFrom && parseInt(sliderFrom.value) > currentLayerIdx) {
      sliderFrom.value = currentLayerIdx;
    }
    const labelVertical = document.getElementById('layer-label');
    if (labelVertical && sliderFrom && _parsedLayers) {
      const f = parseInt(sliderFrom.value);
      const t = parseInt(sliderTo.value);
      const total = _parsedLayers.length;
      labelVertical.textContent = f === t ? `Layer ${f + 1} / ${total}` : `Layers ${f + 1} – ${t + 1} / ${total}`;
    }
  }

  const bounds = _playbackLayerBounds[currentLayerIdx] || { startStep: 0, count: 0 };
  const stepInLayer = Math.max(0, Math.min(bounds.count, _playbackCurrentStep - bounds.startStep));

  if (slider) {
    slider.max = bounds.count + 1;
    slider.value = _playbackManualReset ? bounds.count + 1 : stepInLayer;
  }
  if (label) label.textContent = `Step ${stepInLayer} / ${bounds.count}`;
  if (layerLabel) layerLabel.textContent = `Layer ${currentLayerIdx + 1}`;

  if (icon) {
    icon.setAttribute('data-lucide', _playbackPlaying ? 'pause' : 'play');
    if (window.lucide) window.lucide.createIcons();
  }
}

function _togglePlayback() {
  _playbackPlaying = !_playbackPlaying;
  if (_playbackPlaying) _playbackManualReset = false; // Disable reset when starting playback
  _updatePlaybackUI();
  if (_playbackPlaying) {
    if (_playbackCurrentStep >= _playbackTotalSteps) _playbackCurrentStep = 0;
    _startPlaybackLoop();
  } else {
    _stopPlaybackLoop();
  }
}

function _stopPlayback() {
  _playbackPlaying = false;
  _playbackCurrentStep = 0;
  _playbackManualReset = false;
  _stopPlaybackLoop();

  const sliderFrom = document.getElementById('layer-slider-from');
  const sliderTo   = document.getElementById('layer-slider-to');
  const f = sliderFrom ? parseInt(sliderFrom.value) : 0;
  const t = sliderTo   ? parseInt(sliderTo.value)   : (gcodeLayerObjects.length - 1);

  if (_gcodeThicknessMode === 'volume' && _gcodeGlobalMeshes.size > 0) {
    _gcodeLayerVisState.clear();
    gcodeLayerObjects.forEach((g, i) => { _setLayerVisible(i, i >= f && i <= t); });
  } else {
    gcodeLayerObjects.forEach(layerGroup => {
      layerGroup.children.forEach(obj => _setMeshInstanceRange(obj, -1));
    });
    gcodeLayerObjects.forEach((g, i) => { g.visible = (i >= f && i <= t); });
  }

  // Restore normal colors (remove highlight dimming)
  if (_playbackLastHighlight !== null) {
    _playbackLastHighlight = null;
    _applyGcodeColorMode(_gcodeColorMode, null);
  }

  if (_printHead) _printHead.visible = false;
  _highlightGcodeLine(null, false);
  _updatePlaybackUI();
}

function _startPlaybackLoop() {
  if (_playbackTimer) return;
  const loop = () => {
    if (!_playbackPlaying) return;
    
    // Advance steps based on speed. Adjust steps per frame to match speed.
    // Base speed is 1 step per frame (~60 steps/sec).
    const stepsPerFrame = Math.max(1, Math.floor(_playbackSpeed)); 
    _playbackCurrentStep = Math.min(_playbackTotalSteps, _playbackCurrentStep + stepsPerFrame);
    
    _updatePlaybackUI();
    _updateGcodeVisibility();

    if (_playbackCurrentStep >= _playbackTotalSteps) {
      _playbackPlaying = false;
      _playbackManualReset = true; // Auto-reset at the end of playback
      _updatePlaybackUI();
      _stopPlaybackLoop();
      _updateGcodeVisibility(); // Ensure visibility is updated with reset flag
    } else {
      _playbackTimer = requestAnimationFrame(loop);
    }
  };
  _playbackTimer = requestAnimationFrame(loop);
}

function _stopPlaybackLoop() {
  if (_playbackTimer) {
    cancelAnimationFrame(_playbackTimer);
    _playbackTimer = null;
  }
}

function _updateGcodeVisibility() {
  if (!_parsedLayers) return;

  const currentStep = _playbackCurrentStep;
  let currentLayerIdx = 0;
  if (currentStep > 0) {
    currentLayerIdx = _playbackGlobalSegments[currentStep - 1].layerIndex;
  }

  const sliderFrom = document.getElementById('layer-slider-from');
  const fromLayer = sliderFrom ? parseInt(sliderFrom.value) : 0;

  if (_gcodeThicknessMode === 'volume' && _gcodeGlobalMeshes.size > 0) {
    gcodeLayerObjects.forEach((layerGroup, i) => {
      if (i < fromLayer || i > currentLayerIdx) {
        _setLayerVisible(i, false);
      } else if (i < currentLayerIdx) {
        _setLayerVisible(i, true);
      } else {
        // Current layer: partial visibility based on playback step
        _gcodeLayerVisState.delete(i); // invalidate so next full-show works
        const ranges = _gcodeLayerTypeRange[i];
        if (ranges) {
          const bounds = _playbackLayerBounds[i];
          const stepInLayer = Math.min(currentStep - bounds.startStep, bounds.count);
          Object.entries(ranges).forEach(([key, { segStart, segCount, jointStart, jointCount }]) => {
            const data = _gcodeGlobalMeshes.get(key);
            if (!data) return;
            const [segType] = key.split(':');
            const visibleCount = _playbackLayerTypeCumulative[i]?.[segType]?.[stepInLayer] ?? 0;
            _setGlobalMeshSegmentRange(data.meshSegs, segStart, segCount, visibleCount);
            _setGlobalMeshSegmentRange(data.meshJoints, jointStart, jointCount, visibleCount);
          });
        }
      }
    });
  } else {
    gcodeLayerObjects.forEach((layerGroup, i) => {
      if (i < fromLayer) {
        layerGroup.visible = false;
      } else if (i < currentLayerIdx) {
        layerGroup.visible = true;
        layerGroup.children.forEach(obj => _setMeshInstanceRange(obj, -1));
      } else if (i === currentLayerIdx) {
        layerGroup.visible = true;
        layerGroup.children.forEach(obj => {
          const segType = obj.material?.userData?.segType || obj.userData?.segType;
          if (!segType) return;
          const bounds = _playbackLayerBounds[i];
          const stepInLayer = Math.min(currentStep - bounds.startStep, bounds.count);
          const layerCum = _playbackLayerTypeCumulative[i];
          const visibleCount = layerCum?.[segType]?.[stepInLayer] ?? 0;
          _setMeshInstanceRange(obj, visibleCount);
        });
      } else {
        layerGroup.visible = false;
      }
    });
  }

  const isPoreStep = currentStep > 0 && !!_playbackGlobalSegments[currentStep - 1]?.poreInjection;

  let targetHighlight = null;
  let poreLayerIdx    = null;
  if (!_playbackManualReset && currentStep > 0 && currentLayerIdx >= 0) {
    const bounds = _playbackLayerBounds[currentLayerIdx];
    if (bounds) {
      const stepInLayer = currentStep - bounds.startStep;
      if (stepInLayer > 0 && stepInLayer <= bounds.count) {
        if (isPoreStep) {
          targetHighlight = currentLayerIdx + 1;
          poreLayerIdx    = currentLayerIdx;
        } else {
          targetHighlight = currentLayerIdx;
        }
      }
    }
  }

  if (_playbackLastHighlight !== targetHighlight) {
    _playbackLastHighlight = targetHighlight;
    _applyGcodeColorMode(_gcodeColorMode, targetHighlight, poreLayerIdx);
  }

  const showHead = document.getElementById('chk-show-printhead')?.checked ?? true;
  if (currentStep > 0) {
    const seg = _playbackGlobalSegments[currentStep - 1];
    _printHead.position.set(seg.x, seg.z, -seg.y);
    _printHead.position.add(_gcodeOffset);
    _printHead.visible = showHead;
    _highlightGcodeLine(seg.lineNumber, targetHighlight !== null);
  } else {
    _printHead.visible = false;
    _highlightGcodeLine(null, false);
  }
  _needsRender = true;
}

function _highlightGcodeLine(lineNumber, isScrubbing) {
  if (_playbackLastLineHighlighted === lineNumber && _playbackLastScrubbingState === isScrubbing) return;

  if (_playbackLastLineHighlighted !== null) {
    const oldEl = document.getElementById(`gcode-line-${_playbackLastLineHighlighted}`);
    if (oldEl) {
      oldEl.classList.remove('outline', 'outline-1', 'outline-[#F97316]', 'shadow-sm');
    }
  }

  _playbackLastLineHighlighted = lineNumber;
  _playbackLastScrubbingState = isScrubbing;

  if (lineNumber !== null) {
    const newEl = document.getElementById(`gcode-line-${lineNumber}`);
    if (newEl) {
      if (isScrubbing) {
        newEl.classList.add('outline', 'outline-1', 'outline-[#F97316]', 'shadow-sm');
      }

      const container = document.getElementById('gcode-preview');
      if (container) {
        // newEl.offsetTop is relative to the container because of relative positioning
        const topPos = newEl.offsetTop;
        const visibleTop = container.scrollTop;
        const visibleBottom = visibleTop + container.clientHeight;

        if (topPos < visibleTop + 20 || topPos > visibleBottom - 40) {
          container.scrollTo({ top: topPos - container.clientHeight / 2, behavior: 'smooth' });
        }
      }
    }
  }
}

function _setMeshInstanceRange(mesh, count) {
  if (!mesh.isInstancedMesh) {
    if (mesh.isLine || mesh.isPoints) {
      if (count === -1) mesh.geometry.setDrawRange(0, Infinity);
      else              mesh.geometry.setDrawRange(0, count * 2);
    }
    return;
  }

  const total = mesh.count;
  if (count === -1) count = total;
  if (mesh.userData._lastVisibleCount === count) return;

  const prev = mesh.userData._lastVisibleCount ?? total;
  mesh.userData._lastVisibleCount = count;

  const uuid = mesh.uuid;
  if (count > prev) {
    // Restore newly visible instances [prev, count)
    for (let i = prev; i < count; i++) {
      const key = `${uuid}_${i}`;
      const orig = _playbackOriginalMatrices.get(key);
      if (orig) { mesh.setMatrixAt(i, orig); _playbackOriginalMatrices.delete(key); }
    }
  } else {
    // Hide instances [count, prev)
    for (let i = count; i < prev; i++) {
      const key = `${uuid}_${i}`;
      if (!_playbackOriginalMatrices.has(key)) {
        mesh.getMatrixAt(i, _TMP_MATRIX4);
        const e = _TMP_MATRIX4.elements;
        if (e[0] !== 0 || e[5] !== 0 || e[10] !== 0) {
          _playbackOriginalMatrices.set(key, _TMP_MATRIX4.clone());
          mesh.setMatrixAt(i, _ZERO_MATRIX4);
        }
      }
    }
  }
  mesh.instanceMatrix.needsUpdate = true;
}

function _setGlobalMeshSegmentRange(mesh, segStart, segCount, showCount) {
  if (!mesh?.isInstancedMesh) return;
  const uuid = mesh.uuid;
  let changed = false;
  for (let i = 0; i < segCount; i++) {
    const globalIdx = segStart + i;
    const key = `${uuid}_${globalIdx}`;
    if (i < showCount) {
      const orig = _playbackOriginalMatrices.get(key);
      if (orig) { mesh.setMatrixAt(globalIdx, orig); _playbackOriginalMatrices.delete(key); changed = true; }
    } else {
      if (!_playbackOriginalMatrices.has(key)) {
        mesh.getMatrixAt(globalIdx, _TMP_MATRIX4);
        const e = _TMP_MATRIX4.elements;
        if (e[0] !== 0 || e[5] !== 0 || e[10] !== 0) {
          _playbackOriginalMatrices.set(key, _TMP_MATRIX4.clone());
          mesh.setMatrixAt(globalIdx, _ZERO_MATRIX4);
          changed = true;
        }
      }
    }
  }
  if (changed) mesh.instanceMatrix.needsUpdate = true;
}

function _setLayerVisible(layerIdx, visible) {
  if (_gcodeLayerVisState.get(layerIdx) === visible) return;
  _gcodeLayerVisState.set(layerIdx, visible);
  const ranges = _gcodeLayerTypeRange[layerIdx];
  if (!ranges) return;
  Object.entries(ranges).forEach(([key, { segStart, segCount, jointStart, jointCount }]) => {
    const data = _gcodeGlobalMeshes.get(key);
    if (!data) return;
    _setGlobalMeshSegmentRange(data.meshSegs, segStart, segCount, visible ? segCount : 0);
    if (data.meshJoints) _setGlobalMeshSegmentRange(data.meshJoints, jointStart, jointCount, visible ? jointCount : 0);
  });
}

function _followPrintHead() {
  if (!_printHead || !_printHead.visible) return;
  const target = _printHead.position.clone();
  
  // Smoothly move controls target towards print head
  if (controls) {
    controls.target.lerp(target, 0.1);
    controls.update();
  }
}
