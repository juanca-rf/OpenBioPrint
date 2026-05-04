import { apiFetch }                                                   from './modules/api.js';
import { toast, setStatus, escHtml, updateIcons, openModal, closeModal, clearModal } from './modules/utils.js';
import { SCAFFOLD_DEFAULTS }                                            from './modules/constants.js';
import {
  loadClosureState, initGroupsPanel, _saveAllGroupCards,
  loadGroups, _recalculateTotalLayers, _ensureDefaultGroup,
} from './modules/groups.js';
import { initSlice, initDownload, initPoreInjectionPanel, resetGcodePreview } from './modules/slice.js';
import { initViewer } from './modules/viewer.js';
import { initPrintersPanel } from './modules/printers.js';
import { initLivePanel } from './modules/live.js';

// ── App state (shared via window) ────────────────────────────────────────────
const App = window.App = {
  scaffoldId:    null,
  stlPath:       null,
  stlFilename:   null,
  scaffoldMode:  'basic',
  currentGroups: [],
  transforms: {
    pos_x: 0, pos_y: 0, pos_z: 0,
    rot_x: 0, rot_y: 0, rot_z: 0,
    scale: 1.0, scale_x: 1.0, scale_y: 1.0, scale_z: 1.0,
    activeTab: 'translate',
  },
};

// ── Module bridges ────────────────────────────────────────────────────────────
window._biosprintGroups = { saveAllCards: _saveAllGroupCards };

// ── Sidebar ───────────────────────────────────────────────────────────────────
function initSidebar() {
  const tabs   = document.querySelectorAll('.sidebar-tab');
  const panels = document.querySelectorAll('.panel');
  const title  = document.getElementById('panel-title');

  const labels = { printers: 'Printers', tools: 'Tools', materials: 'Material & Speeds', scaffold: 'Scaffold Config', live: 'Live Print' };

  const TAB_ACTIVE   = ['active', 'text-[#0088CC]', 'bg-blue-50', 'border-r-4', 'border-[#0088CC]'];
  const TAB_INACTIVE = ['text-slate-500'];
  let activeTab = document.querySelector('[data-tab="scaffold"]');
  activeTab?.classList.add(...TAB_ACTIVE);

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      activeTab?.classList.remove(...TAB_ACTIVE);
      activeTab?.classList.add(...TAB_INACTIVE);
      tab.classList.add(...TAB_ACTIVE);
      tab.classList.remove(...TAB_INACTIVE);
      activeTab = tab;
      panels.forEach(p => p.classList.add('hidden'));
      document.getElementById(`panel-${tab.dataset.tab}`)?.classList.remove('hidden');
      if (title) title.textContent = labels[tab.dataset.tab] || tab.dataset.tab;
    });
  });
}

// ── Config mode (Basic / Advanced / Expert) ───────────────────────────────────
function initConfigMode() {
  App.configMode = 'basic';

  const modeBtns = document.querySelectorAll('.mode-btn');
  let activeMode = null;

  modeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      App.configMode = mode;

      if (activeMode) {
        activeMode.classList.remove('bg-[#D6006A]', 'text-white');
        activeMode.classList.add('bg-white', 'text-slate-500');
      }
      btn.classList.add('bg-[#D6006A]', 'text-white');
      btn.classList.remove('bg-white', 'text-slate-500');
      activeMode = btn;

      const isAdvanced = mode === 'advanced' || mode === 'expert';
      const isExpert   = mode === 'expert';
      document.querySelectorAll('.advanced-only').forEach(el => el.classList.toggle('hidden', !isAdvanced));
      document.querySelectorAll('.expert-only').forEach(el => el.classList.toggle('hidden', !isExpert));
    });
  });

  document.querySelector('.mode-btn[data-mode="expert"]')?.click();
}

// ── STL upload / drag & drop ──────────────────────────────────────────────────
function initSTLUpload() {
  const fileInput  = document.getElementById('stl-input');
  const visualizer = document.getElementById('visualizer');
  const overlay    = document.getElementById('drop-overlay');

  fileInput?.addEventListener('change', e => {
    if (e.target.files[0]) handleSTLFile(e.target.files[0]);
    fileInput.value = '';
  });

  visualizer?.addEventListener('dragover',  e => { e.preventDefault(); overlay?.classList.add('drag-active'); });
  visualizer?.addEventListener('dragleave', ()  => overlay?.classList.remove('drag-active'));
  visualizer?.addEventListener('drop', e => {
    e.preventDefault();
    overlay?.classList.remove('drag-active');
    const file = e.dataTransfer.files[0];
    if (file?.name.toLowerCase().endsWith('.stl')) handleSTLFile(file);
    else if (file) toast('Only .stl files are accepted', 'warning');
  });

  document.getElementById('btn-remove-stl')?.addEventListener('click', e => { e.stopPropagation(); resetSTL(); });
  document.getElementById('load-cube')?.addEventListener('click',     () => loadPredefinedModel('Cube'));
  document.getElementById('load-cilinder')?.addEventListener('click', () => loadPredefinedModel('Cilinder'));
}

async function loadPredefinedModel(name) {
  setStatus('Loading predefined model…', 'slicing');
  toast(`Loading ${name}…`);
  try {
    const filename = `${name}.stl`;
    const res = await fetch(`/static/models/${filename}`);
    if (!res.ok) throw new Error(`Could not fetch ${filename}`);
    const blob = await res.blob();
    await handleSTLFile(new File([blob], filename, { type: 'model/stl' }));
  } catch (err) {
    toast(`Failed to load ${name}: ${err.message}`, 'error');
    setStatus('Error', 'error');
  }
}

async function handleSTLFile(file) {
  setStatus('Uploading…', 'slicing');
  toast(`Uploading ${file.name}…`);
  try {
    const formData = new FormData();
    formData.append('file', file);
    const uploadRes = await fetch('/api/scaffold/upload', { method: 'POST', body: formData });
    if (!uploadRes.ok) {
      const err = await uploadRes.json().catch(() => ({}));
      throw new Error(err.detail || 'Upload failed');
    }
    const { stl_path, filename } = await uploadRes.json();
    App.stlPath     = stl_path;
    App.stlFilename = filename;

    await createScaffold();
    showSTLLoaded(filename);
    setStatus('Ready', 'ready');
    toast(`${filename} loaded`, 'success');

    const printer = App.activePrinter;
    if (printer && App.scaffoldId) {
      const isCircular = printer.bed_shape === 'circular';
      const cx = isCircular ? (printer.bed_diameter ?? 200) / 2 : (printer.bed_x ?? 200) / 2;
      const cy = isCircular ? (printer.bed_diameter ?? 200) / 2 : (printer.bed_y ?? 200) / 2;
      try {
        await apiFetch(`/api/scaffold/${App.scaffoldId}/config`, {
          method: 'PATCH',
          body: JSON.stringify({ model_pos_x: cx, model_pos_y: cy, model_pos_z: 0 }),
        });
      } catch (err) { console.error('[Bootstrap] Failed to center model:', err); }
    }

    const full = await apiFetch(`/api/scaffold/${App.scaffoldId}`);
    window.dispatchEvent(new CustomEvent('bios:scaffold-loaded', { detail: { scaffoldId: App.scaffoldId, config: full.config } }));
    window.dispatchEvent(new CustomEvent('bios:stl-loaded',      { detail: { scaffoldId: App.scaffoldId } }));
  } catch (err) {
    toast(`Upload failed: ${err.message}`, 'error');
    setStatus('Error', 'error');
  }
}

async function createScaffold() {
  if (!App.stlPath) return;
  const name = document.getElementById('project-name')?.value || 'scaffold';
  const res  = await apiFetch('/api/scaffold/create', {
    method: 'POST',
    body: JSON.stringify({ stl_path: App.stlPath, name }),
  });
  App.scaffoldId = res.scaffold_id;
  updateScaffoldIdDisplay();
  const footerFilename = document.getElementById('footer-filename');
  if (footerFilename) footerFilename.textContent = App.stlFilename || name;
  App._needsDefaultGroup = true;
}

function _setModelUI(loaded) {
  document.getElementById('drop-overlay')?.classList.toggle('hidden', loaded);
  document.getElementById('model-view')?.classList.toggle('hidden', !loaded);
  document.getElementById('scaffold-no-model')?.classList.toggle('hidden', loaded);
  document.getElementById('scaffold-mode-selector')?.classList.toggle('hidden', !loaded);
}

function showSTLLoaded(filename) {
  _setModelUI(true);
  const chip     = document.getElementById('stl-chip');
  const chipName = document.getElementById('stl-chip-name');
  if (chip && chipName) {
    chipName.textContent = filename;
    chip.classList.remove('hidden');
    updateIcons();
  }
}

function resetSTL() {
  App.scaffoldId  = null;
  App.stlPath     = null;
  App.stlFilename = null;
  App.totalLayers = null;

  _setModelUI(false);
  document.getElementById('stl-chip')?.classList.add('hidden');
  App.scaffoldMode = 'basic';
  document.getElementById('footer-filename').textContent = 'No project loaded';
  document.getElementById('stat-scaffold-id').textContent = '—';
  document.getElementById('scaffold-id-badge')?.classList.add('hidden');
  document.getElementById('btn-download')?.classList.add('hidden');
  document.getElementById('btn-download')?.classList.remove('inline-flex');
  document.getElementById('slice-result')?.classList.add('hidden');
  document.getElementById('gcode-legend')?.classList.add('hidden');
  setStatus('Ready', 'ready');
  resetGcodePreview();
  window.dispatchEvent(new CustomEvent('bios:reset'));
}

function updateScaffoldIdDisplay() {
  const badge = document.getElementById('scaffold-id-badge');
  const stat  = document.getElementById('stat-scaffold-id');
  if (App.scaffoldId) {
    const short = App.scaffoldId.slice(0, 8) + '…';
    if (badge) { badge.textContent = short; badge.classList.remove('hidden'); }
    if (stat)  stat.textContent = short;
  }
}

// ── Tools panel ───────────────────────────────────────────────────────────────
let _editingToolId = null;

function initToolsPanel() {
  document.getElementById('btn-add-tool')?.addEventListener('click', () => {
    _editingToolId = null;
    _resetToolModal(null);
    document.getElementById('modal-tool-title').textContent = 'Add Tool';
    document.getElementById('modal-tool-save').textContent  = 'Add Tool';
    openModal('modal-add-tool');
  });
  document.getElementById('modal-tool-cancel')?.addEventListener('click', _closeToolModal);
  document.getElementById('modal-tool-save')?.addEventListener('click', _handleToolSave);
  loadTools();
}

function _closeToolModal() {
  _editingToolId = null;
  closeModal('modal-add-tool');
}

function _readToolModal() {
  return {
    name:               document.getElementById('modal-tool-name').value.trim(),
    firmware_index:     parseInt(document.getElementById('modal-tool-index').value) || 0,
    nozzle_diameter:    parseFloat(document.getElementById('modal-tool-nozzle').value) || 0.4,
    type:               document.getElementById('modal-tool-type').value,
    temperature:        parseFloat(document.getElementById('modal-tool-temperature').value) || 0,
    offset_x:           parseFloat(document.getElementById('modal-tool-offset-x').value) || 0,
    offset_y:           parseFloat(document.getElementById('modal-tool-offset-y').value) || 0,
    offset_z:           parseFloat(document.getElementById('modal-tool-offset-z').value) || 0,
    toolchange_macro:   document.getElementById('modal-tool-activation-gcode').value,
    deactivation_gcode: document.getElementById('modal-tool-deactivation-gcode').value,
    roles: [],
  };
}

function _resetToolModal(data) {
  const d = data || {};
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val ?? ''; };
  set('modal-tool-name',              d.name             ?? '');
  set('modal-tool-index',             d.firmware_index   ?? 0);
  set('modal-tool-nozzle',            d.nozzle_diameter  ?? 0.4);
  set('modal-tool-type',              d.type             ?? 'syringe_pump');
  set('modal-tool-temperature',       d.temperature      ?? 0);
  set('modal-tool-offset-x',          d.offset_x         ?? 0);
  set('modal-tool-offset-y',          d.offset_y         ?? 0);
  set('modal-tool-offset-z',          d.offset_z         ?? 0);
  set('modal-tool-activation-gcode',  d.toolchange_macro ?? '');
  set('modal-tool-deactivation-gcode',d.deactivation_gcode ?? '');
}

async function _handleToolSave() {
  const data = _readToolModal();
  if (!data.name) { toast('Name is required', 'warning'); return; }
  try {
    if (_editingToolId) {
      const existing = (window._cachedTools || []).find(t => t.id === _editingToolId);
      if (existing) data.roles = existing.roles;
      await apiFetch(`/api/tools/${_editingToolId}`, { method: 'PATCH', body: JSON.stringify(data) });
    } else {
      await apiFetch('/api/tools/', { method: 'POST', body: JSON.stringify(data) });
    }
    const label = _editingToolId ? 'updated' : 'added';
    _closeToolModal();
    await loadTools();
    toast(`Tool "${data.name}" ${label}`, 'success');
  } catch (err) {
    toast(`Failed: ${err.message}`, 'error');
  }
}

async function openEditTool(id) {
  try {
    const tool = await apiFetch(`/api/tools/${id}`);
    _editingToolId = id;
    _resetToolModal(tool);
    document.getElementById('modal-tool-title').textContent = 'Edit Tool';
    document.getElementById('modal-tool-save').textContent  = 'Save Changes';
    openModal('modal-add-tool');
  } catch (err) {
    toast(`Failed to load tool: ${err.message}`, 'error');
  }
}

async function loadTools() {
  try {
    let tools = await apiFetch('/api/tools/');
    if (!tools || tools.length === 0) {
      const defaultTools = [
        { name: 'Jeringa (Bioink)', firmware_index: 0, nozzle_diameter: 0.4, type: 'syringe_pump', roles: ['perimeter', 'infill', 'pore_fill'] },
        { name: 'Extrusor FDM', firmware_index: 1, nozzle_diameter: 0.4, type: 'thermoplastic_extruder', roles: ['perimeter', 'infill', 'support'] },
        { name: 'Lámpara UV', firmware_index: 2, nozzle_diameter: 0.0, type: 'custom', roles: ['photocuring'] },
      ];
      for (const tool of defaultTools) {
        try {
          await apiFetch('/api/tools/', {
            method: 'POST',
            body: JSON.stringify(tool),
          });
        } catch (e) { console.error('Failed to create default tool:', e); }
      }
      tools = await apiFetch('/api/tools/');
    }
    renderTools(tools);
    window._cachedTools = tools;
  } catch { /* server might not be up yet */ }
}

function renderTools(tools) {
  const list = document.getElementById('tools-list');
  if (!list) return;

  window._cachedTools = tools;

  if (tools.length === 0) {
    list.innerHTML = '<p class="text-xs text-slate-400 text-center py-3">No tools configured</p>';
    return;
  }

  const typeColors = {
    extruder:         { bg: 'bg-blue-100',  text: 'text-blue-700',  dot: 'bg-[#0088CC]' },
    bioink_dispenser: { bg: 'bg-pink-100',  text: 'text-pink-700',  dot: 'bg-pink-500'  },
    support:          { bg: 'bg-slate-100', text: 'text-slate-600', dot: 'bg-slate-400' },
  };

  list.innerHTML = tools.map(t => {
    const c     = typeColors[t.type] || typeColors.support;
    const label = t.type.replace('_', ' ').toUpperCase();
    return `
    <div class="flex items-center gap-2 p-2 border border-slate-200 rounded-md bg-white">
      <div class="w-3 h-3 rounded-full shrink-0 ${c.dot}"></div>
      <span class="text-xs font-mono font-bold text-slate-600">T${t.firmware_index}</span>
      <span class="text-xs px-2 py-0.5 rounded-full ${c.bg} ${c.text} font-semibold">${label}</span>
      <span class="text-sm flex-1 truncate">${escHtml(t.name)}</span>
      <button class="btn-edit-tool text-slate-400 hover:text-slate-700 p-1" data-id="${t.id}" title="Edit">
        <i data-lucide="pencil" class="h-3.5 w-3.5 pointer-events-none"></i>
      </button>
      <button class="btn-delete-tool text-slate-400 hover:text-red-500 p-1" data-id="${t.id}" title="Delete">
        <i data-lucide="trash-2" class="h-3.5 w-3.5 pointer-events-none"></i>
      </button>
    </div>`;
  }).join('');

  list.querySelectorAll('.btn-edit-tool').forEach(btn => {
    btn.addEventListener('click', () => openEditTool(btn.dataset.id));
  });

  list.querySelectorAll('.btn-delete-tool').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      if (!confirm('Delete this tool?')) return;
      try {
        await apiFetch(`/api/tools/${id}`, { method: 'DELETE' });
        await loadTools();
        toast('Tool deleted', 'success');
      } catch (err) {
        toast(`Failed: ${err.message}`, 'error');
      }
    });
  });

  updateIcons();
}

// ── Health check ──────────────────────────────────────────────────────────────
async function checkHealth() {
  try {
    await apiFetch('/api/health');
    document.getElementById('conn-dot')?.setAttribute('class', 'w-2 h-2 rounded-full bg-green-500');
    const label = document.getElementById('conn-label');
    if (label) label.textContent = 'Connected';
  } catch { /* remains "Disconnected" */ }
}

// ── model-height-ready: trigger default group or recalc ───────────────────────
window.addEventListener('bios:model-height-ready', async () => {
  if (App._needsDefaultGroup) {
    App._needsDefaultGroup = false;
    await _ensureDefaultGroup();
  } else {
    _recalculateTotalLayers();
  }
});

// ── scaffold-loaded: populate closure fields ──────────────────────────────────
window.addEventListener('bios:scaffold-loaded', e => {
  if (e.detail?.config) loadClosureState(e.detail.config);
});

// ── App init ──────────────────────────────────────────────────────────────────
function _initApp() {
  updateIcons();
  initSidebar();
  initConfigMode();
  initSTLUpload();
  initViewer();
  initGroupsPanel();
  initPrintersPanel();
  initToolsPanel();
  initPoreInjectionPanel();
  initSlice();
  initDownload();
  initLivePanel();
  checkHealth();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _initApp);
} else {
  _initApp();
}
