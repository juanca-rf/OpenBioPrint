import { apiFetch }                              from './api.js';
import { toast, escHtml, openModal, closeModal, updateIcons } from './utils.js';

let _editingId = null;

function _bedSnapshot(p) {
  if (!p) return null;
  return { bed_x: p.bed_x, bed_y: p.bed_y, bed_z: p.bed_z, bed_shape: p.bed_shape, bed_diameter: p.bed_diameter };
}

function _bedChanged(a, b) {
  if (!a || !b) return a !== b;
  return a.bed_x !== b.bed_x || a.bed_y !== b.bed_y || a.bed_z !== b.bed_z
      || a.bed_shape !== b.bed_shape || a.bed_diameter !== b.bed_diameter;
}

export async function initPrintersPanel() {
  document.getElementById('btn-add-printer')?.addEventListener('click', () => {
    _editingId = null;
    _resetModal();
    document.getElementById('modal-printer-title').textContent = 'Add Printer';
    document.getElementById('modal-printer-save').textContent  = 'Add Printer';
    openModal('modal-add-printer');
  });

  document.getElementById('modal-printer-cancel')?.addEventListener('click', () => closeModal('modal-add-printer'));
  document.getElementById('modal-printer-x')?.addEventListener('click',      () => closeModal('modal-add-printer'));
  document.getElementById('modal-printer-save')?.addEventListener('click', _handleSave);
  document.getElementById('modal-printer-bed-shape')?.addEventListener('change', _syncBedFields);
  document.getElementById('modal-printer-conn-type')?.addEventListener('change', _syncConnFields);
  document.getElementById('btn-printer-scan')?.addEventListener('click', _handleScan);
  document.getElementById('btn-printer-test')?.addEventListener('click', _handleTest);

  await loadPrinters();
}

export async function loadPrinters() {
  try {
    const printers = await apiFetch('/api/printers');
    const { active_id } = await apiFetch('/api/printers/active').catch(() => ({ active_id: null }));
    renderPrinters(printers, active_id);
    const prev = _bedSnapshot(window.App.activePrinter);
    const active = printers.find(p => p.id === active_id) ?? printers[0] ?? null;
    window.App.activePrinter = active;
    if (active) {
      window._biosprintViewer?.setBedDimensions?.(active);
      if (window.App.scaffoldId && _bedChanged(prev, _bedSnapshot(active))) {
        window._biosprintViewer?.recenterModelOnBed?.(active);
      }
    }
  } catch { /* server might not be up yet */ }
}

export function renderPrinters(printers, activeId) {
  const list = document.getElementById('printers-list');
  if (!list) return;

  if (!printers || printers.length === 0) {
    list.innerHTML = '<p class="text-xs text-slate-400 text-center py-3">No printers configured</p>';
    updateIcons();
    return;
  }

  list.innerHTML = printers.map(p => {
    const isActive = p.id === activeId;
    const bedLabel = p.bed_shape === 'circular'
      ? `Ø${p.bed_diameter} × ${p.bed_z} mm`
      : `${p.bed_x} × ${p.bed_y} × ${p.bed_z} mm`;
    return `
    <div class="printer-card rounded-lg border ${isActive ? 'border-[#0088CC] bg-blue-50' : 'border-slate-200 bg-white'} p-3 space-y-2 cursor-pointer hover:border-[#0088CC]/60 transition-colors"
         data-id="${p.id}">
      <div class="flex items-start justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <i data-lucide="printer" class="h-4 w-4 shrink-0 ${isActive ? 'text-[#0088CC]' : 'text-slate-400'}"></i>
          <span class="text-sm font-semibold truncate">${escHtml(p.name)}</span>
          ${isActive ? '<span class="shrink-0 text-[9px] font-bold uppercase tracking-wider bg-[#0088CC] text-white px-1.5 py-0.5 rounded-full">Active</span>' : ''}
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button class="btn-edit-printer p-1 text-slate-400 hover:text-slate-700" data-id="${p.id}" title="Edit">
            <i data-lucide="pencil" class="h-3.5 w-3.5 pointer-events-none"></i>
          </button>
          <button class="btn-delete-printer p-1 text-slate-400 hover:text-red-500" data-id="${p.id}" title="Delete">
            <i data-lucide="trash-2" class="h-3.5 w-3.5 pointer-events-none"></i>
          </button>
        </div>
      </div>
      <div class="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-slate-500">
        <span class="flex items-center gap-1"><i data-lucide="box" class="h-3 w-3"></i>${bedLabel}</span>
        <span class="flex items-center gap-1"><i data-lucide="cpu" class="h-3 w-3"></i>${escHtml(p.gcode_flavor)}</span>
        <span class="flex items-center gap-1"><i data-lucide="layers" class="h-3 w-3"></i>${p.extruder_count} ext.</span>
      </div>
    </div>`;
  }).join('');

  list.querySelectorAll('.printer-card').forEach(card => {
    card.addEventListener('click', async e => {
      if (e.target.closest('.btn-edit-printer') || e.target.closest('.btn-delete-printer')) return;
      try {
        const prev = _bedSnapshot(window.App.activePrinter);
        const { printer } = await apiFetch('/api/printers/active', {
          method: 'PUT',
          body: JSON.stringify({ printer_id: card.dataset.id }),
        });
        window.App.activePrinter = printer;
        window._biosprintViewer?.setBedDimensions?.(printer);
        if (window.App.scaffoldId && _bedChanged(prev, _bedSnapshot(printer))) {
          window._biosprintViewer?.recenterModelOnBed?.(printer);
        }
        await loadPrinters();
        toast(`Active: ${printer.name}`, 'success');
      } catch (err) { toast(`Failed: ${err.message}`, 'error'); }
    });
  });

  list.querySelectorAll('.btn-edit-printer').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        const p = await apiFetch(`/api/printers/${btn.dataset.id}`);
        _editingId = btn.dataset.id;
        _resetModal(p);
        document.getElementById('modal-printer-title').textContent = 'Edit Printer';
        document.getElementById('modal-printer-save').textContent  = 'Save Changes';
        openModal('modal-add-printer');
      } catch (err) { toast(`Failed: ${err.message}`, 'error'); }
    });
  });

  list.querySelectorAll('.btn-delete-printer').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this printer?')) return;
      try {
        await apiFetch(`/api/printers/${btn.dataset.id}`, { method: 'DELETE' });
        await loadPrinters();
        toast('Printer deleted', 'success');
      } catch (err) { toast(`Failed: ${err.message}`, 'error'); }
    });
  });

  updateIcons();
}

async function _handleSave() {
  const data = _readModal();
  if (!data.name) { toast('Name is required', 'warning'); return; }
  try {
    const editingActive = _editingId && _editingId === window.App.activePrinter?.id;
    const prev = editingActive ? _bedSnapshot(window.App.activePrinter) : null;
    if (_editingId) {
      await apiFetch(`/api/printers/${_editingId}`, { method: 'PATCH', body: JSON.stringify(data) });
    } else {
      await apiFetch('/api/printers', { method: 'POST', body: JSON.stringify(data) });
    }
    closeModal('modal-add-printer');
    await loadPrinters();
    if (editingActive) {
      const next = _bedSnapshot(window.App.activePrinter);
      if (_bedChanged(prev, next)) {
        window._biosprintViewer?.setBedDimensions?.(window.App.activePrinter);
        if (window.App.scaffoldId) {
          window._biosprintViewer?.recenterModelOnBed?.(window.App.activePrinter);
        }
      }
    }
    toast(`Printer "${data.name}" ${_editingId ? 'updated' : 'added'}`, 'success');
  } catch (err) { toast(`Failed: ${err.message}`, 'error'); }
}

function _resetModal(data = null) {
  const d = data ?? {};
  _setField('modal-printer-name',            d.name            ?? 'New Printer');
  _setField('modal-printer-manufacturer',    d.manufacturer    ?? '');
  _setField('modal-printer-gcode-flavor',    d.gcode_flavor    ?? 'klipper');
  _setField('modal-printer-extruder-count',  d.extruder_count  ?? 3);
  _setField('modal-printer-bed-shape',       d.bed_shape       ?? 'rectangular');
  _setField('modal-printer-bed-x',           d.bed_x           ?? 200);
  _setField('modal-printer-bed-y',           d.bed_y           ?? 200);
  _setField('modal-printer-bed-diameter',    d.bed_diameter    ?? 200);
  _setField('modal-printer-bed-z',           d.bed_z           ?? 200);
  _setField('modal-printer-max-speed',       d.max_print_speed  ?? 200);
  _setField('modal-printer-max-travel',      d.max_travel_speed ?? 250);
  _setField('modal-printer-max-bed-temp',    d.max_bed_temp    ?? 110);
  _setField('modal-printer-start-gcode',     d.start_gcode     ?? '');
  _setField('modal-printer-end-gcode',       d.end_gcode       ?? '');

  const conn = d.connection ?? {};
  _setField('modal-printer-conn-type',   conn.type     ?? 'mock');
  _setField('modal-printer-conn-port',   conn.port     ?? '');
  _setField('modal-printer-conn-baud',   conn.baudrate ?? 115200);
  _setField('modal-printer-conn-host',   conn.host     ?? '');
  _setField('modal-printer-conn-apikey', conn.api_key  ?? '');
  _setField('modal-printer-conn-mode',   conn.mode     ?? 'upload');

  const result = document.getElementById('printer-test-result');
  if (result) { result.textContent = ''; result.className = 'text-[11px] text-slate-400'; }

  _syncBedFields();
  _syncConnFields();
}

function _setField(id, value) {
  const el = document.getElementById(id);
  if (el) el.value = value ?? '';
}

function _syncBedFields() {
  const isCircular = document.getElementById('modal-printer-bed-shape')?.value === 'circular';
  document.getElementById('bed-fields-rect')?.classList.toggle('hidden', isCircular);
  document.getElementById('bed-fields-circular')?.classList.toggle('hidden', !isCircular);
}

function _syncConnFields() {
  const type = document.getElementById('modal-printer-conn-type')?.value;
  document.getElementById('conn-fields-serial')?.classList.toggle('hidden', type !== 'serial');
  document.getElementById('conn-fields-network')?.classList.toggle('hidden', type !== 'network');
}

function _readModal() {
  return {
    name:             document.getElementById('modal-printer-name').value.trim(),
    manufacturer:     document.getElementById('modal-printer-manufacturer').value.trim(),
    gcode_flavor:     document.getElementById('modal-printer-gcode-flavor').value,
    extruder_count:   parseInt(document.getElementById('modal-printer-extruder-count').value) || 1,
    bed_shape:        document.getElementById('modal-printer-bed-shape').value,
    bed_x:            parseFloat(document.getElementById('modal-printer-bed-x').value) || 200,
    bed_y:            parseFloat(document.getElementById('modal-printer-bed-y').value) || 200,
    bed_diameter:     parseFloat(document.getElementById('modal-printer-bed-diameter').value) || 200,
    bed_z:            parseFloat(document.getElementById('modal-printer-bed-z').value) || 200,
    max_print_speed:  parseFloat(document.getElementById('modal-printer-max-speed').value) || 200,
    max_travel_speed: parseFloat(document.getElementById('modal-printer-max-travel').value) || 250,
    max_bed_temp:     parseFloat(document.getElementById('modal-printer-max-bed-temp').value) || 110,
    start_gcode:      document.getElementById('modal-printer-start-gcode').value,
    end_gcode:        document.getElementById('modal-printer-end-gcode').value,
    connection: {
      type:     document.getElementById('modal-printer-conn-type').value,
      port:     document.getElementById('modal-printer-conn-port').value.trim(),
      baudrate: parseInt(document.getElementById('modal-printer-conn-baud').value) || 115200,
      host:     document.getElementById('modal-printer-conn-host').value.trim(),
      api_key:  document.getElementById('modal-printer-conn-apikey').value.trim(),
      mode:     document.getElementById('modal-printer-conn-mode')?.value || 'upload',
    }
  };
}

async function _handleScan() {
  const btn = document.getElementById('btn-printer-scan');
  const original = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<i data-lucide="loader" class="h-3 w-3 animate-spin"></i> Scanning...'; updateIcons(); }
  try {
    const res = await apiFetch('/api/printers/scan');
    const portsList = document.getElementById('datalist-serial-ports');
    const hostsList = document.getElementById('datalist-klipper-hosts');
    if (portsList) {
      portsList.innerHTML = (res.serial_ports || []).map(p =>
        `<option value="${escHtml(p.port)}">${escHtml(p.description || p.port)}</option>`
      ).join('');
    }
    if (hostsList) {
      hostsList.innerHTML = (res.klipper_hosts || []).map(h =>
        `<option value="${escHtml(h.host)}">${escHtml(h.name || h.host)}</option>`
      ).join('');
    }
    const type = document.getElementById('modal-printer-conn-type')?.value;
    const n = type === 'serial' ? (res.serial_ports || []).length : (res.klipper_hosts || []).length;
    toast(n > 0 ? `Found ${n} candidate(s)` : 'No printers found', n > 0 ? 'success' : 'warning');
  } catch (err) {
    toast(`Scan failed: ${err.message}`, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = original; updateIcons(); }
  }
}

async function _handleTest() {
  const data = _readModal();
  const result = document.getElementById('printer-test-result');
  if (!result) return;
  result.textContent = 'Testing...';
  result.className = 'text-[11px] text-slate-500';
  try {
    const res = await apiFetch('/api/printers/test', {
      method: 'POST',
      body: JSON.stringify(data.connection),
    });
    if (res.ok) {
      const stateLabel = res.klipper_state ? ` · Klipper: ${res.klipper_state}` : '';
      result.textContent = `✓ ${res.message || 'Connected'}${stateLabel}`;
      result.className = 'text-[11px] text-emerald-600 font-medium';
    } else {
      result.textContent = `✗ ${res.message || 'Failed'}`;
      result.className = 'text-[11px] text-rose-600 font-medium';
    }
  } catch (err) {
    result.textContent = `✗ ${err.message}`;
    result.className = 'text-[11px] text-rose-600 font-medium';
  }
}
