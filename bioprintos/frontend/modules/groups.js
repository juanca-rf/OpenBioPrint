import { apiFetch } from './api.js';
import { toast, escHtml, updateIcons } from './utils.js';
import { GROUP_COLORS, SCAFFOLD_DEFAULTS, PORE_COMPATIBLE } from './constants.js';

const _expandedGroups = new Set();

function _isBaseGroup(g) {
  return g.name === 'Group 0';
}

function getLayerZ(layerStart, layerEnd, layerHeight) {
  return {
    zFrom: ((layerStart - 1) * layerHeight).toFixed(2),
    zTo:   (layerEnd * layerHeight).toFixed(2),
  };
}

async function _saveClosure() {
  if (!window.App?.scaffoldId) return;
  const el = id => document.getElementById(id);
  const bottomLayers     = parseInt(el('closure-bottom-layers')?.value) || 0;
  const topLayers        = parseInt(el('closure-top-layers')?.value)    || 0;
  const firstLayerHeight = parseFloat(el('closure-first-layer-height')?.value) || 0.20;
  const solidPattern     = el('closure-solid-fill-pattern')?.value || 'rectilinear';
  try {
    await apiFetch(`/api/scaffold/${window.App.scaffoldId}/config`, {
      method: 'PATCH',
      body: JSON.stringify({
        closure_layers_bottom: bottomLayers,
        closure_layers_top:    topLayers,
        first_layer_height:    firstLayerHeight,
        solid_fill_pattern:    solidPattern,
      }),
    });
  } catch { /* ignore */ }
}

export function loadClosureState(config) {
  const el = id => document.getElementById(id);
  if (el('closure-bottom-layers'))      el('closure-bottom-layers').value      = config.closure_layers_bottom ?? 0;
  if (el('closure-top-layers'))         el('closure-top-layers').value         = config.closure_layers_top    ?? 0;
  if (el('closure-first-layer-height')) el('closure-first-layer-height').value = config.first_layer_height    ?? 0.20;
  if (el('closure-solid-fill-pattern')) el('closure-solid-fill-pattern').value = config.solid_fill_pattern    ?? 'rectilinear';
}

function _applyStepperDelta(card, btn, fieldPrefix, parseFn, defaultMin) {
  const field    = btn.dataset.target;
  const delta    = parseFloat(btn.dataset.delta) || 0;
  const selector = fieldPrefix ? `[data-field="${fieldPrefix}.${field}"]` : `[data-field="${field}"]`;
  const input    = card.querySelector(`${selector}[type="number"]`);
  if (!input) return;
  const min = parseFloat(input.min ?? defaultMin);
  input.value = Math.max(min, (parseFn(input.value) || defaultMin) + delta);
  _saveAllGroupCards();
}

function _toggleSubConfig(card, configSelector, checked) {
  card.querySelector(configSelector)?.classList.toggle('hidden', !checked);
  _saveAllGroupCards();
}

export function initGroupsPanel() {
  document.getElementById('btn-add-group')?.addEventListener('click', async () => {
    try {
      const groups = await apiFetch('/api/groups');
      groups.sort((a, b) => a.layer_range[0] - b.layer_range[0]);

      const last = groups[groups.length - 1];
      if (!last) {
        const total = window.App?.totalLayers || 100;
        const g = await apiFetch('/api/groups', {
          method: 'POST',
          body: JSON.stringify({ name: 'Group 0', layer_range: [1, total], config: { ...SCAFFOLD_DEFAULTS } }),
        });
        _expandedGroups.add(g.id);
        await loadGroups();
        toast('Layer group added', 'success');
        return;
      }

      const lastNL = last.layer_range[1] - last.layer_range[0] + 1;
      if (lastNL < 2) {
        toast('The last group only has 1 layer. Increase its range before adding another.', 'error');
        return;
      }

      const half     = Math.floor(lastNL / 2);
      const newStart = last.layer_range[0] + half;
      const newEnd   = last.layer_range[1];

      await apiFetch(`/api/groups/${last.id}`, {
        method: 'PUT',
        body: JSON.stringify({ name: last.name, layer_range: [last.layer_range[0], newStart - 1], config: last.config }),
      });

      const ng = await apiFetch('/api/groups', {
        method: 'POST',
        body: JSON.stringify({ name: `Group ${groups.length}`, layer_range: [newStart, newEnd], config: { ...SCAFFOLD_DEFAULTS } }),
      });
      _expandedGroups.add(ng.id);
      await loadGroups();
      toast('Layer group added', 'success');
    } catch (err) {
      toast(`Failed: ${err.message}`, 'error');
    }
  });

  const container = document.getElementById('groups-container');
  if (!container) return;

  container.addEventListener('click', async e => {
    const card = e.target.closest('.group-card');
    if (!card) return;
    const gid = card.dataset.gid;

    if (e.target.closest('.group-card-header') && !e.target.closest('button')) {
      const body    = card.querySelector('.group-card-body');
      const chevron = card.querySelector('.group-chevron');
      const summary = card.querySelector('.group-summary');
      if (!body) return;
      const collapsed = body.classList.toggle('hidden');
      chevron?.classList.toggle('rotate-90', !collapsed);
      summary?.classList.toggle('hidden', !collapsed);
      if (collapsed) _expandedGroups.delete(gid);
      else           _expandedGroups.add(gid);
    }

    if (e.target.closest('.btn-delete-group')) {
      if (!confirm('Delete this layer group?')) return;
      try {
        await apiFetch(`/api/groups/${gid}`, { method: 'DELETE' });
        _expandedGroups.delete(gid);
        await loadGroups();
        await _saveAllGroupCards();
        toast('Layer group deleted', 'success');
      } catch (err) { toast(`Failed: ${err.message}`, 'error'); }
    }

    const stepperBtn = e.target.closest('.gc-stepper');
    if (stepperBtn) _applyStepperDelta(card, stepperBtn, '', parseFloat, 0);

    const poreStepperBtn = e.target.closest('.gc-pore-stepper');
    if (poreStepperBtn) _applyStepperDelta(card, poreStepperBtn, 'pore_injection', parseInt, 1);

    const photoStepperBtn = e.target.closest('.gc-photo-stepper');
    if (photoStepperBtn) _applyStepperDelta(card, photoStepperBtn, 'photocuring', parseInt, 1);

    if (e.target.matches('.gc-pore-enable'))  _toggleSubConfig(card, '.gc-pore-config',  e.target.checked);
    if (e.target.matches('.gc-photo-enable')) _toggleSubConfig(card, '.gc-photo-config', e.target.checked);
  });

  container.addEventListener('input', e => {
    if (e.target.matches('[data-field="infill_percentage"][type="range"]')) {
      const card = e.target.closest('.group-card');
      const display = card?.querySelector('.gc-density-val');
      if (display) display.textContent = e.target.value + '%';
    }
    if (e.target.matches('[data-field="pore_injection.area_threshold"][type="range"]')) {
      const card = e.target.closest('.group-card');
      const display = card?.querySelector('.gc-pore-threshold-val');
      if (display) display.textContent = e.target.value + '%';
    }
  });

  container.addEventListener('change', async e => {
    if (e.target.matches('.gc-pattern-select')) {
      const card = e.target.closest('.group-card');
      if (card) {
        _updatePoreSizeVisibility(card);
        _updatePoreInjectionState(card);
      }
    }
    if (e.target.matches('[data-field="pore_injection.action"]')) {
      const card = e.target.closest('.group-card');
      if (card) {
        const isCustom = e.target.value === 'custom_gcode';
        const g1Fields = card.querySelector('.gc-pore-g1-fields');
        const customFields = card.querySelector('.gc-pore-custom-fields');
        if (g1Fields) g1Fields.classList.toggle('hidden', isCustom);
        if (customFields) customFields.classList.toggle('hidden', !isCustom);
      }
    }
    if (e.target.matches('[data-field="photocuring.pattern"]')) {
      const card = e.target.closest('.group-card');
      if (card) {
        const val = e.target.value;
        const isCustom = val === 'custom_gcode';
        const standardFields  = card.querySelector('.gc-photo-standard-fields');
        const customFields    = card.querySelector('.gc-photo-custom-fields');
        const spacingRow      = card.querySelector('[data-photo-sweep-spacing]');
        if (standardFields) standardFields.classList.toggle('hidden', isCustom);
        if (customFields)   customFields.classList.toggle('hidden', !isCustom);
        if (spacingRow)     spacingRow.classList.toggle('hidden', val !== 'linear_sweep');
      }
    }
    if (e.target.matches('input, select')) {
      await _saveAllGroupCards();
    }
  });

  const closureSection = document.getElementById('model-closure-section');
  closureSection?.addEventListener('change', _saveClosure);
  closureSection?.addEventListener('click', e => {
    const btn = e.target.closest('.closure-stepper');
    if (!btn) return;
    const input = document.getElementById(btn.dataset.target);
    if (!input) return;
    input.value = Math.max(0, (parseInt(input.value) || 0) + (parseInt(btn.dataset.delta) || 0));
    _saveClosure();
  });

  document.getElementById('scaffold-mode-selector')?.addEventListener('click', e => {
    const btn = e.target.closest('.scaffold-mode-btn');
    if (!btn) return;
    _applyScaffoldMode(btn.dataset.mode);
    renderGroups(window.App?.currentGroups ?? []);
  });

  window.addEventListener('bios:recalc-layers', _recalculateTotalLayers);

  loadGroups();
}

function _collectGroupPayload(card) {
  const f       = field => card.querySelector(`[data-field="${field}"]`);
  const numVal  = field => { const v = parseFloat(f(field)?.value); return isNaN(v) ? null : v; };
  const intVal  = field => { const v = parseInt(f(field)?.value);   return isNaN(v) ? null : v; };
  const strVal  = field => f(field)?.value || null;
  const boolVal = field => f(field)?.checked ?? false;

  const nl = intVal('num_layers');
  if (nl == null || nl < 1) return null;

  const config = {};
  const lh  = numVal('layer_height');        if (lh  != null) config.layer_height      = lh;
  const per = intVal('perimeters');           if (per != null) config.perimeters         = per;
  const fp  = strVal('fill_pattern');         if (fp)          config.fill_pattern        = fp;
  const ia  = numVal('infill_angle');         if (ia  != null) config.infill_angle        = ia;
  const ew  = numVal('extrusion_width');      if (ew  != null) config.extrusion_width     = ew;
  const iov = numVal('infill_overlap');       if (iov != null) config.infill_overlap      = iov;
  config.external_perimeters_first = boolVal('external_perimeters_first');
  const spd = numVal('print_speed');          if (spd != null) config.print_speed         = spd;
  const frm = numVal('flow_rate_multiplier'); if (frm != null) config.flow_rate_multiplier = frm;
  const tmp = numVal('temperature');          if (tmp != null && tmp > 0) config.temperature = tmp;

  // Default tool (fallback when role has no explicit assignment)
  const tidSel = f('tool_index');
  if (tidSel && tidSel.value !== '') config.tool_index = parseInt(tidSel.value);

  // Per-role tool assignments
  const ASSIGNABLE_ROLES = ['perimeter', 'infill', 'top_bottom', 'support', 'skirt', 'pore_fill', 'photocuring'];
  const ta = {};
  for (const role of ASSIGNABLE_ROLES) {
    const sel = f(`tool_assignment.${role}`);
    if (sel && sel.value !== '') ta[role] = parseInt(sel.value);
  }
  if (Object.keys(ta).length > 0) config.tool_assignments = ta;

  const ps    = numVal('pore_size');
  const ewVal = (ew != null ? ew : SCAFFOLD_DEFAULTS.extrusion_width);
  if (ps != null && ps > 0 && fp && PORE_COMPATIBLE.has(fp) &&
      (window.App?.scaffoldMode === 'advanced' || window.App?.scaffoldMode === 'expert')) {
    config.infill_percentage = Math.min(100, Math.max(0.1, (ewVal / (ps + ewVal)) * 100));
    config.pore_size = ps;
  } else {
    const fd = numVal('infill_percentage');
    if (fd != null) config.infill_percentage = fd;
  }

  // Collect pore injection config
  const poreEnabled = boolVal('pore_injection.enabled');
  if (poreEnabled) {
    const poreThreshold = numVal('pore_injection.area_threshold');
    config.pore_injection = {
      enabled: true,
      first_layer: intVal('pore_injection.first_layer') || 1,
      last_layer: intVal('pore_injection.last_layer') || null,
      every_n_layers: intVal('pore_injection.every_n_layers') || 1,
      action: strVal('pore_injection.action') || 'g1_extrude',
      extrusion_volume: numVal('pore_injection.extrusion_volume') || 0.5,
      injection_speed: numVal('pore_injection.injection_speed') || 5.0,
      travel_speed: numVal('pore_injection.travel_speed') || 100.0,
      z_hop:          numVal('pore_injection.z_hop')          ?? 0.0,
      z_dive:         numVal('pore_injection.z_dive')         ?? 0.0,
      retract_length: numVal('pore_injection.retract_length') ?? 0.0,
      retract_speed:  numVal('pore_injection.retract_speed')  ?? 25.0,
      area_threshold: poreThreshold !== null ? poreThreshold / 100.0 : 0.5,
      custom_gcode_block: strVal('pore_injection.custom_gcode_block') || '',
      pore_size_override: numVal('pore_injection.pore_size_override') || null,
    };
  } else {
    config.pore_injection = null;
  }

  // Collect photocuring config
  const photoEnabled = boolVal('photocuring.enabled');
  if (photoEnabled) {
    const photoToolSel = f('photocuring.tool_index');
    config.photocuring = {
      enabled: true,
      every_n_layers:     intVal('photocuring.every_n_layers')     || 1,
      first_layer:        intVal('photocuring.first_layer')         || 1,
      last_layer:         intVal('photocuring.last_layer')          || null,
      pattern:            strVal('photocuring.pattern')             || 'linear_sweep',
      exposure_time:      numVal('photocuring.exposure_time')       ?? 2.0,
      sweep_speed:        numVal('photocuring.sweep_speed')         ?? 30.0,
      sweep_line_spacing: numVal('photocuring.sweep_line_spacing')  ?? 1.0,
      tool_index:         (photoToolSel && photoToolSel.value !== '') ? parseInt(photoToolSel.value) : null,
      custom_gcode_block: strVal('photocuring.custom_gcode_block')  || '',
    };
  } else {
    config.photocuring = null;
  }

  return { name: card.dataset.name || 'Group', num_layers: nl, config };
}

function _computeReflow(payloads) {
  const result = [];
  let cursor = 1;

  for (let i = 0; i < payloads.length; i++) {
    const p      = payloads[i];
    const isLast = i === payloads.length - 1;
    const lh     = p.config.layer_height || 0.2;
    let nl       = Math.max(1, p.num_layers);

    if (isLast && window.App?.modelHeight > 0) {
      const usedZ = result.reduce((sum, r) => sum + r.num_layers * (r.config.layer_height || 0.2), 0);
      const remainZ = Math.max(0, window.App.modelHeight - usedZ);
      nl = remainZ > 0 ? Math.max(1, Math.ceil(remainZ / lh)) : Math.max(1, nl);
    }

    result.push({ ...p, num_layers: nl, layer_range: [cursor, cursor + nl - 1] });
    cursor += nl;
  }
  return result;
}

function _renderLayerStrip(reflowed) {
  const wrap     = document.getElementById('layer-strip-wrap');
  const strip    = document.getElementById('layer-strip');
  const topLabel = document.getElementById('layer-strip-top');
  if (!strip) return;

  if (reflowed.length === 0) { wrap?.classList.add('hidden'); return; }
  wrap?.classList.remove('hidden');

  const zHeights = reflowed.map(p => (p.config.layer_height || 0.2) * p.num_layers);
  const totalZ   = zHeights.reduce((a, b) => a + b, 0);
  if (topLabel) topLabel.textContent = totalZ.toFixed(2) + ' mm';

  strip.innerHTML = reflowed.map((p, i) => {
    const pct   = totalZ > 0 ? (zHeights[i] / totalZ * 100) : (100 / reflowed.length);
    const color = GROUP_COLORS[i % GROUP_COLORS.length];
    const nl    = p.num_layers;
    const label = pct > 7
      ? `<span class="text-[8px] text-white/90 font-mono leading-none truncate px-0.5 pointer-events-none">${nl}L</span>`
      : '';
    return `<div class="group-strip-seg flex items-center justify-center overflow-hidden transition-all cursor-pointer hover:brightness-110 active:brightness-90"
      style="width:${pct.toFixed(2)}%;background:${color};min-width:3px"
      data-gid="${p.id}" data-idx="${i}">${label}</div>`;
  }).join('');

  strip.querySelectorAll('.group-strip-seg').forEach(seg => {
    seg.addEventListener('click', e => {
      e.stopPropagation();
      const existing = document.getElementById('strip-popover');
      if (existing?.dataset.gid === seg.dataset.gid) { existing.remove(); return; }
      existing?.remove();
      const idx    = parseInt(seg.dataset.idx);
      const isLast = idx === reflowed.length - 1;
      _showStripPopover(seg, reflowed[idx], GROUP_COLORS[idx % GROUP_COLORS.length], isLast);
    });
  });
}

function _showStripPopover(seg, group, color, isLast) {
  document.getElementById('strip-popover')?.remove();

  const lh    = group.config?.layer_height || 0.2;
  const nl    = group.num_layers;
  const { zFrom, zTo } = getLayerZ(group.layer_range[0], group.layer_range[1], lh);

  const pop = document.createElement('div');
  pop.id = 'strip-popover';
  pop.dataset.gid = group.id;
  pop.className = 'bg-white rounded-lg shadow-xl border border-slate-200 p-3';
  pop.style.cssText = 'position:fixed;z-index:9999;width:172px;box-shadow:0 8px 24px rgba(0,0,0,.15)';

  pop.innerHTML = `
    <div class="absolute -top-1.5 left-1/2 -translate-x-1/2 w-3 h-3 rotate-45 bg-white border-l border-t border-slate-200"
         style="pointer-events:none"></div>
    <div class="flex items-center gap-1.5 mb-2">
      <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${color}"></span>
      <span class="text-[11px] font-semibold text-slate-700 truncate flex-1">${escHtml(group.name)}</span>
    </div>
    <div class="mb-1.5">
      <div class="flex items-center gap-2">
        <span class="text-[10px] text-slate-500 shrink-0">Layers</span>
        <input id="strip-pop-layers" type="number" min="1" value="${nl}"
          ${isLast ? 'readonly' : ''}
          class="flex-1 h-7 rounded border text-center text-sm font-mono font-semibold outline-none focus:ring-2 transition-colors"
          style="border-color:${color}60;${isLast ? 'background:#f8fafc;color:#94a3b8;' : `color:${color}`}" />
      </div>
      ${isLast ? `<p class="text-[9px] text-slate-400 mt-0.5 text-center">auto (cubre modelo)</p>` : ''}
    </div>
    <div id="strip-pop-z" class="text-[9px] text-slate-400 font-mono text-center bg-slate-50 rounded py-0.5 px-1">
      ${zFrom} → ${zTo} mm
    </div>`;

  document.body.appendChild(pop);

  const segRect = seg.getBoundingClientRect();
  const popW    = 172;
  let left = segRect.left + segRect.width / 2 - popW / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - popW - 8));
  pop.style.left = `${left}px`;
  pop.style.top  = `${segRect.bottom + 6}px`;

  const arrowLeft = Math.max(12, Math.min(segRect.left + segRect.width / 2 - left - 6, popW - 18));
  pop.querySelector('div[class*="-top-1.5"]').style.left = `${arrowLeft}px`;
  pop.querySelector('div[class*="-top-1.5"]').style.transform = 'none';

  const input = document.getElementById('strip-pop-layers');
  if (!isLast) { input?.focus(); input?.select(); }

  input?.addEventListener('input', () => {
    const val  = Math.max(1, parseInt(input.value) || 1);
    const newZ = ((group.layer_range[0] - 1 + val) * lh).toFixed(2);
    document.getElementById('strip-pop-z').textContent = `${zFrom} → ${newZ} mm`;
  });

  let committed = false;
  const commit = async () => {
    if (committed) return;
    committed = true;
    pop.remove();
    document.removeEventListener('mousedown', outsideHandler);
    if (isLast) return;
    const val = Math.max(1, parseInt(input?.value) || 1);
    if (val === nl) return;
    const card = document.querySelector(`.group-card[data-gid="${group.id}"]`);
    const cardInput = card?.querySelector('[data-field="num_layers"]');
    if (cardInput) { cardInput.value = val; await _saveAllGroupCards(); }
  };

  input?.addEventListener('keydown', e => {
    if (e.key === 'Enter')  { e.preventDefault(); commit(); }
    if (e.key === 'Escape') { committed = true; pop.remove(); document.removeEventListener('mousedown', outsideHandler); }
  });

  const outsideHandler = e => { if (!pop.contains(e.target)) commit(); };
  setTimeout(() => document.addEventListener('mousedown', outsideHandler), 60);
}

export async function _saveAllGroupCards() {
  const cards = [...document.querySelectorAll('#groups-container .group-card')];
  const entries = cards
    .map(card => ({ card, gid: card.dataset.gid, raw: _collectGroupPayload(card) }))
    .filter(e => e.gid && e.raw);

  if (entries.length === 0) return;

  const reflowed = _computeReflow(entries.map(e => ({ ...e.raw, id: e.gid })));

  entries.forEach((e, i) => {
    const r     = reflowed[i];
    const lh    = r.config.layer_height || 0.2;
    const { zFrom, zTo } = getLayerZ(r.layer_range[0], r.layer_range[1], lh);

    e.card.querySelector('.gc-range-start')?.replaceChildren(document.createTextNode(r.layer_range[0]));
    e.card.querySelector('.gc-range-end')?.replaceChildren(document.createTextNode(r.layer_range[1]));
    e.card.querySelector('.gc-z-range')?.replaceChildren(document.createTextNode(`${zFrom} → ${zTo} mm`));
    e.card.querySelector('.gc-range-badge')?.replaceChildren(document.createTextNode(`L${r.layer_range[0]}–${r.layer_range[1]}`));

    const nlInput = e.card.querySelector('[data-field="num_layers"]');
    if (nlInput && i === entries.length - 1) nlInput.value = r.num_layers;
  });

  _renderLayerStrip(reflowed);
  const lastRange = reflowed[reflowed.length - 1].layer_range;
  if (window.App) window.App.totalLayers = lastRange[1];
  const elLayers = document.getElementById('stat-layers');
  const elGroups = document.getElementById('stat-groups');
  const elTools  = document.getElementById('stat-tools');
  if (elLayers) elLayers.textContent = lastRange[1];
  if (elGroups) elGroups.textContent = reflowed.length;
  if (elTools) {
    const uniq = new Set(reflowed.flatMap(r => {
      const base = r.config.tool_index != null ? [r.config.tool_index] : [0];
      const assigned = r.config.tool_assignments ? Object.values(r.config.tool_assignments) : [];
      return [...base, ...assigned];
    }));
    elTools.textContent = uniq.size;
  }

  await Promise.all(reflowed.map((r, i) =>
    apiFetch(`/api/groups/${entries[i].gid}`, {
      method: 'PUT',
      body: JSON.stringify({ name: r.name, layer_range: r.layer_range, config: r.config }),
    }).catch(() => {})
  ));

  if (window.App) window.App.currentGroups = reflowed;
  window._biosprintViewer?.recolorModel(reflowed);
}

export async function loadGroups() {
  try {
    const groups = await apiFetch('/api/groups');
    if (window.App) window.App.currentGroups = groups;
    renderGroups(groups);
    window._biosprintViewer?.recolorModel(groups);
  } catch { /* server not up */ }
}

export function renderGroups(groups) {
  const container = document.getElementById('groups-container');
  const countEl   = document.getElementById('groups-count');
  if (!container) return;
  if (countEl) countEl.textContent = groups.length;

  if (groups.length === 0) {
    document.getElementById('layer-strip-wrap')?.classList.add('hidden');
    container.innerHTML = `<p class="text-xs text-slate-400 text-center py-3">No layer groups defined</p>`;
    return;
  }

  groups.forEach(g => { if (_isBaseGroup(g) && _expandedGroups.size === 0) _expandedGroups.add(g.id); });

  const sorted = [...groups].sort((a, b) => a.layer_range[0] - b.layer_range[0]);
  const isLast = g => g.id === sorted[sorted.length - 1]?.id;

  container.innerHTML = sorted.map((g, i) => _groupCardHTML(g, _expandedGroups.has(g.id), i, isLast(g))).join('');
  updateIcons();
  _applyScaffoldMode(window.App?.scaffoldMode || 'basic');
  // Initialize pore injection state for all cards
  document.querySelectorAll('.group-card').forEach(card => _updatePoreInjectionState(card));

  const stripData = sorted.map(g => ({
    id: g.id, name: g.name,
    num_layers: g.layer_range[1] - g.layer_range[0] + 1,
    layer_range: g.layer_range,
    config: g.config || {},
  }));
  _renderLayerStrip(stripData);
  _recalculateTotalLayers();
}

export function _recalculateTotalLayers() {
  const cards = [...document.querySelectorAll('#groups-container .group-card')];
  const raws  = cards.map(c => _collectGroupPayload(c)).filter(Boolean);
  if (raws.length === 0) return;

  const reflowed = _computeReflow(raws.map((r, i) => ({ ...r, id: cards[i].dataset.gid })));
  const last     = reflowed[reflowed.length - 1];
  if (window.App) window.App.totalLayers = last.layer_range[1];

  const elLayers = document.getElementById('stat-layers');
  const elGroups = document.getElementById('stat-groups');
  const elTools  = document.getElementById('stat-tools');
  if (elLayers) elLayers.textContent = last.layer_range[1];
  if (elGroups) elGroups.textContent = reflowed.length;
  if (elTools) {
    const uniq = new Set(reflowed.flatMap(r => {
      const base = r.config.tool_index != null ? [r.config.tool_index] : [0];
      const assigned = r.config.tool_assignments ? Object.values(r.config.tool_assignments) : [];
      return [...base, ...assigned];
    }));
    elTools.textContent = uniq.size;
  }
}

export async function _ensureDefaultGroup() {
  try {
    await apiFetch('/api/groups', { method: 'DELETE' });

    let targetLayers = 9999;
    if (window.App?.modelHeight) {
      const lh  = SCAFFOLD_DEFAULTS.layer_height;
      const flh = SCAFFOLD_DEFAULTS.first_layer_height;
      if (window.App.modelHeight > flh) {
        targetLayers = 1 + Math.ceil((window.App.modelHeight - flh) / lh);
      } else if (window.App.modelHeight > 0) {
        targetLayers = 1;
      }
      if (window.App) window.App.totalLayers = targetLayers;
    }

    const g = await apiFetch('/api/groups', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Group 0',
        layer_range: [1, targetLayers],
        config: { ...SCAFFOLD_DEFAULTS },
      }),
    });

    _expandedGroups.clear();
    _expandedGroups.add(g.id);
    await loadGroups();
  } catch {
    // Non-critical
  }
}

function _applyScaffoldMode(mode) {
  if (window.App) window.App.scaffoldMode = mode;
  const isAdv = mode === 'advanced' || mode === 'expert';
  document.querySelectorAll('.scaffold-mode-btn').forEach(btn => {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle('bg-[#D6006A]', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('text-slate-500', !active);
    btn.classList.toggle('bg-white', !active);
  });
  document.querySelectorAll('[data-mode-level="advanced"]').forEach(el => {
    if (!el.classList.contains('gc-pore-row')) el.classList.toggle('hidden', !isAdv);
  });
  document.querySelectorAll('.group-card').forEach(card => _updatePoreSizeVisibility(card));
}

function _updatePoreSizeVisibility(card) {
  const poreRow = card.querySelector('.gc-pore-row');
  if (!poreRow) return;
  const pattern = card.querySelector('.gc-pattern-select')?.value || '';
  const isAdv = window.App?.scaffoldMode === 'advanced' || window.App?.scaffoldMode === 'expert';
  poreRow.classList.toggle('hidden', !(isAdv && PORE_COMPATIBLE.has(pattern)));
}

function _updatePoreInjectionState(card) {
  const checkbox = card.querySelector('[data-field="pore_injection.enabled"]');
  if (!checkbox) return;

  const pattern = card.querySelector('.gc-pattern-select')?.value || '';
  const isGyroid = pattern === 'gyroid';

  // Get the parent section containing all pore injection controls
  const section = checkbox.closest('div.px-3.pt-2');

  if (isGyroid) {
    checkbox.disabled = true;
    checkbox.checked = false;
    if (section) section.classList.add('opacity-50', 'cursor-not-allowed');
    const configDiv = card.querySelector('.gc-pore-config');
    if (configDiv) configDiv.classList.add('hidden');
  } else {
    checkbox.disabled = false;
    if (section) section.classList.remove('opacity-50', 'cursor-not-allowed');
  }
}

function _toolOptions(selectedIdx) {
  const tools = window._cachedTools || [];
  const noneOpt = `<option value="" ${selectedIdx == null ? 'selected' : ''}>— default</option>`;
  const opts = tools.map(t =>
    `<option value="${t.firmware_index}" ${t.firmware_index === selectedIdx ? 'selected' : ''}>T${t.firmware_index} ${escHtml(t.name)}</option>`
  ).join('');
  return noneOpt + opts;
}

function _groupCardHTML(g, expanded, colorIdx = 0, isLastGroup = false) {
  const cfg     = g.config || {};
  const isBase  = _isBaseGroup(g);
  const numLayers = g.layer_range[1] - g.layer_range[0] + 1;
  const lh      = cfg.layer_height || 0.2;
  const { zFrom, zTo } = getLayerZ(g.layer_range[0], g.layer_range[1], lh);
  const color   = GROUP_COLORS[colorIdx % GROUP_COLORS.length];
  const v = (key, def) => cfg[key] != null ? cfg[key] : def;

  const sumLh = v('layer_height', 0.20);
  const sumFd = v('infill_percentage', 30);
  const sumFp = v('fill_pattern', 'grid');

  const borderCls  = isBase ? 'border-2 border-pink-200' : 'border border-slate-200';
  const headerBg   = isBase ? 'bg-pink-50 border-pink-100' : 'bg-slate-50 border-slate-100';
  const nameCls    = isBase ? 'font-bold text-pink-900' : 'font-medium text-slate-800';
  const badgeCls   = isBase ? 'bg-pink-100 text-pink-700' : 'bg-slate-100 text-slate-600';
  const chevronRot = expanded ? 'rotate-90' : '';
  const bodyHidden = expanded ? '' : 'hidden';
  const sumHidden  = expanded ? 'hidden' : '';

  const patternOpts = ['gyroid', 'grid', 'rectilinear', 'honeycomb', 'triangles', '3dhoneycomb'];
  const isAdv = window.App?.scaffoldMode === 'advanced' || window.App?.scaffoldMode === 'expert';
  const curPattern = v('fill_pattern', 'grid');
  const poreRowHidden = (!isAdv || !['grid', 'rectilinear', 'honeycomb'].includes(curPattern)) ? 'hidden' : '';
  const poreInjectionHidden = curPattern === 'gyroid' ? 'hidden' : '';

  return `
  <div class="group-card ${borderCls} rounded-md bg-white overflow-hidden" data-gid="${g.id}" data-name="${escHtml(g.name)}">
    <div class="group-card-header ${headerBg} border-b px-3 py-2 flex items-center justify-between cursor-pointer select-none">
      <div class="flex items-center gap-1.5 flex-1 min-w-0">
        <i data-lucide="chevron-right" class="group-chevron h-3.5 w-3.5 text-slate-400 shrink-0 transition-transform ${chevronRot}"></i>
        <span class="w-2 h-2 rounded-full shrink-0" style="background:${color}"></span>
        <span class="text-sm ${nameCls} truncate">${escHtml(g.name)}</span>
        <span class="gc-range-badge text-xs ${badgeCls} px-2 py-0.5 rounded-full font-mono shrink-0">L${g.layer_range[0]}–${g.layer_range[1]}</span>
      </div>
      <div class="flex items-center gap-2 shrink-0 ml-1">
        <span class="group-summary text-[10px] text-slate-400 font-mono ${sumHidden}">${sumLh}mm · ${sumFd}% · ${sumFp}</span>
        ${!isBase ? `<button class="btn-delete-group p-1 text-slate-300 hover:text-red-500" data-gid="${g.id}" title="Delete">
          <i data-lucide="trash-2" class="h-3 w-3 pointer-events-none"></i>
        </button>` : ''}
      </div>
    </div>

    <div class="group-card-body ${bodyHidden}">
      <div class="px-3 pt-3 pb-1 space-y-2">
        <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
          <i data-lucide="layers" class="h-3 w-3"></i> Layer Range
        </p>
        <div class="grid grid-cols-3 gap-1.5 text-center">
          <div class="rounded border border-slate-200 bg-slate-50 px-1 py-1.5">
            <p class="text-[9px] text-slate-400 uppercase tracking-wide leading-none mb-0.5">Start</p>
            <p class="text-xs font-mono font-semibold text-slate-500 gc-range-start">${g.layer_range[0]}</p>
          </div>
          <div class="rounded border px-1 py-1 flex flex-col items-center" style="border-color:${color}20;background:${color}08">
            <p class="text-[9px] uppercase tracking-wide leading-none mb-0.5" style="color:${color}cc">${isLastGroup ? 'Layers (auto)' : 'Layers'}</p>
            <input data-field="num_layers" type="number" min="1" value="${numLayers}"
              ${isLastGroup ? 'readonly title="Auto-calculated to cover the model"' : ''}
              class="w-full text-center text-xs font-mono font-semibold outline-none bg-transparent ${isLastGroup ? 'text-slate-400 cursor-default' : ''}"
              style="${isLastGroup ? '' : `color:${color}`}" />
          </div>
          <div class="rounded border border-slate-200 bg-slate-50 px-1 py-1.5">
            <p class="text-[9px] text-slate-400 uppercase tracking-wide leading-none mb-0.5">End</p>
            <p class="text-xs font-mono font-semibold text-slate-500 gc-range-end">${g.layer_range[1]}</p>
          </div>
        </div>
        <div class="flex items-center justify-center gap-1 text-[10px] text-slate-500 bg-slate-50 rounded py-1 border border-slate-100">
          <i data-lucide="move-vertical" class="h-2.5 w-2.5 shrink-0 text-slate-400"></i>
          <span class="gc-z-range font-mono">${zFrom} → ${zTo} mm</span>
        </div>
        <div class="grid grid-cols-2 items-center gap-2 pt-1">
          <label class="text-xs text-slate-600 font-medium">Layer Height</label>
          <div class="relative">
            <input data-field="layer_height" type="number" step="0.05" min="0.05" value="${v('layer_height', 0.20)}"
              class="h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs pr-8 text-right focus:outline-none focus:ring-1 focus:ring-[#D6006A]" />
            <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm</span>
          </div>
        </div>

        <p class="text-[10px] font-bold uppercase tracking-wider text-pink-500 flex items-center gap-1 pt-2 border-t border-slate-100 mt-2">
          <i data-lucide="square" class="h-3 w-3"></i> Walls
        </p>
        <div class="grid grid-cols-2 items-center gap-2">
          <label class="text-xs text-slate-600">Perimeters</label>
          <div class="flex items-center border border-slate-200 rounded h-7 bg-white">
            <button class="gc-stepper px-2 text-slate-500 hover:text-slate-800 select-none" data-target="perimeters" data-delta="-1">−</button>
            <input data-field="perimeters" type="number" min="0" value="${v('perimeters', 1)}" class="w-full text-center text-xs outline-none bg-transparent" />
            <button class="gc-stepper px-2 text-slate-500 hover:text-slate-800 select-none" data-target="perimeters" data-delta="1">+</button>
          </div>
        </div>
        <div class="${isAdv ? '' : 'hidden'} flex items-center justify-between" data-mode-level="advanced">
          <label class="text-xs text-slate-600">Ext. per. first</label>
          <label class="relative inline-flex items-center cursor-pointer">
            <input data-field="external_perimeters_first" type="checkbox" ${v('external_perimeters_first', false) ? 'checked' : ''} class="sr-only peer">
            <div class="w-7 h-3.5 bg-gray-200 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:bg-[#D6006A]"></div>
          </label>
        </div>

        <p class="text-[10px] font-bold uppercase tracking-wider text-pink-500 flex items-center gap-1 pt-2 border-t border-slate-100 mt-2">
          <i data-lucide="grid" class="h-3 w-3"></i> Infill Geometry
        </p>
        <div class="grid grid-cols-2 items-center gap-2">
          <label class="text-xs text-slate-600">Pattern</label>
          <select data-field="fill_pattern" class="gc-pattern-select h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs focus:outline-none focus:ring-1 focus:ring-[#D6006A]">
            ${patternOpts.map(p => `<option value="${p}" ${curPattern === p ? 'selected' : ''}>${p}</option>`).join('')}
          </select>
        </div>
        <div class="grid grid-cols-2 items-center gap-2">
          <label class="text-xs text-slate-600">Density</label>
          <div class="flex items-center gap-2">
            <input data-field="infill_percentage" type="range" min="0" max="100" value="${v('infill_percentage', 30)}"
              class="flex-1 h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-[#D6006A]" />
            <span class="gc-density-val text-xs w-8 text-right text-[#D6006A] font-medium">${v('infill_percentage', 30)}%</span>
          </div>
        </div>
        <div class="grid grid-cols-2 items-center gap-2">
          <label class="text-xs text-slate-600">Angle</label>
          <div class="relative">
            <input data-field="infill_angle" type="number" step="15" min="0" max="359" value="${v('infill_angle', 0)}"
              class="h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs pr-5 text-right focus:outline-none focus:ring-1 focus:ring-[#D6006A]" />
            <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">°</span>
          </div>
        </div>
        <div class="gc-pore-row ${poreRowHidden} grid grid-cols-2 items-center gap-2" data-mode-level="advanced">
          <label class="text-xs text-slate-600">Pore size</label>
          <div class="relative">
            <input data-field="pore_size" type="number" step="0.1" min="0.1" placeholder="—" value="${cfg.pore_size ?? ''}"
              class="h-7 w-full rounded border border-amber-200 bg-amber-50 px-2 text-xs pr-12 text-right focus:outline-none focus:ring-1 focus:ring-amber-400" />
            <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm²</span>
          </div>
        </div>
        <div class="${isAdv ? '' : 'hidden'} grid grid-cols-2 items-center gap-2" data-mode-level="advanced">
          <label class="text-xs text-slate-600">Line width</label>
          <div class="relative">
            <input data-field="extrusion_width" type="number" step="0.05" min="0.1" max="2.0" value="${v('extrusion_width', 0.45)}"
              class="h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs pr-8 text-right focus:outline-none focus:ring-1 focus:ring-[#D6006A]" />
            <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm</span>
          </div>
        </div>
        <div class="${isAdv ? '' : 'hidden'} grid grid-cols-2 items-center gap-2" data-mode-level="advanced">
          <label class="text-xs text-slate-600">Infill overlap</label>
          <div class="relative">
            <input data-field="infill_overlap" type="number" step="1" min="0" max="50" value="${v('infill_overlap', 15)}"
              class="h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs pr-5 text-right focus:outline-none focus:ring-1 focus:ring-[#D6006A]" />
            <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">%</span>
          </div>
        </div>

        <div class="${isAdv ? '' : 'hidden'} pt-2 border-t border-slate-100 mt-2 space-y-2" data-mode-level="advanced">
          <p class="text-[10px] font-bold uppercase tracking-wider text-teal-500 flex items-center gap-1">
            <i data-lucide="flask-conical" class="h-3 w-3"></i> Material and Process
          </p>
          <p class="text-[10px] font-semibold uppercase tracking-wider text-teal-600 pt-1">Tool assignments</p>
          <div class="space-y-1">
            ${[
              ['Default',       'tool_index',                  cfg.tool_index],
              ['Perímetro',     'tool_assignment.perimeter',   cfg.tool_assignments?.perimeter],
              ['Infill',        'tool_assignment.infill',      cfg.tool_assignments?.infill],
              ['Top/Bottom',    'tool_assignment.top_bottom',  cfg.tool_assignments?.top_bottom],
              ['Soporte',       'tool_assignment.support',     cfg.tool_assignments?.support],
              ['Skirt/Brim',    'tool_assignment.skirt',       cfg.tool_assignments?.skirt],
              ['Relleno poros', 'tool_assignment.pore_fill',   cfg.tool_assignments?.pore_fill],
              ['Fotocurado',    'tool_assignment.photocuring', cfg.tool_assignments?.photocuring],
            ].map(([label, field, val]) => `
              <div class="grid grid-cols-2 items-center gap-1.5">
                <label class="text-xs text-slate-500 truncate">${label}</label>
                <select data-field="${field}"
                  class="h-7 w-full rounded border border-slate-200 bg-white px-1 text-xs focus:outline-none focus:ring-1 focus:ring-teal-400">
                  ${_toolOptions(val ?? null)}
                </select>
              </div>`).join('')}
          </div>
          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Flow</label>
            <div class="relative">
              <input data-field="flow_rate_multiplier" type="number" step="1" min="10" max="300" value="${v('flow_rate_multiplier', 100)}"
                class="h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs pr-5 text-right focus:outline-none focus:ring-1 focus:ring-teal-400" />
              <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">%</span>
            </div>
          </div>
          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Temperature</label>
            <div class="relative">
              <input data-field="temperature" type="number" step="1" min="0" max="400" placeholder="—" value="${cfg.temperature || ''}"
                class="h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs pr-6 text-right focus:outline-none focus:ring-1 focus:ring-teal-400" />
              <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">°C</span>
            </div>
          </div>
        </div>
      </div>

      <div class="px-3 pt-2 pb-2 space-y-2 border-t border-slate-100">
        <p class="text-[10px] font-bold uppercase tracking-wider text-blue-500 flex items-center gap-1">
          <i data-lucide="zap" class="h-3 w-3"></i> Speed
        </p>
        <div class="grid grid-cols-2 items-center gap-2">
          <label class="text-xs text-slate-600">Print Speed</label>
          <div class="relative">
            <input data-field="print_speed" type="number" min="0" placeholder="—" value="${cfg.print_speed ?? ''}"
              class="h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs pr-10 text-right focus:outline-none focus:ring-1 focus:ring-[#0088CC]" />
            <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm/s</span>
          </div>
        </div>
      </div>

      <div class="px-3 pt-2 pb-3 space-y-2 border-t border-slate-100 ${poreInjectionHidden}">
        <div class="flex items-center justify-between">
          <p class="text-[10px] font-bold uppercase tracking-wider text-cyan-600 flex items-center gap-1">
            <span class="w-2 h-2 rounded-full bg-[#00E5FF] inline-block"></span> Pore Injection
          </p>
          <label class="relative inline-flex items-center cursor-pointer">
            <input data-field="pore_injection.enabled" type="checkbox" ${cfg.pore_injection?.enabled && curPattern !== 'gyroid' ? 'checked' : ''} ${curPattern === 'gyroid' ? 'disabled' : ''} class="sr-only peer gc-pore-enable">
            <div class="w-7 h-3.5 bg-gray-200 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:bg-[#00E5FF]"></div>
          </label>
        </div>

        <div class="gc-pore-config ${cfg.pore_injection?.enabled ? '' : 'hidden'} space-y-2">
          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="text-[10px] text-slate-500 uppercase tracking-wider">First (in group)</label>
              <input data-field="pore_injection.first_layer" type="number" min="1" max="${g.layer_range[0] + (g.layer_range[1] - g.layer_range[0])}" value="${cfg.pore_injection?.first_layer ?? 1}"
                class="mt-0.5 flex h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#00E5FF]" />
            </div>
            <div>
              <label class="text-[10px] text-slate-500 uppercase tracking-wider">Last (in group)</label>
              <input data-field="pore_injection.last_layer" type="number" min="1" max="${g.layer_range[1]}" placeholder="${g.layer_range[1]}" value="${cfg.pore_injection?.last_layer ?? ''}"
                class="mt-0.5 flex h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#00E5FF]" />
            </div>
          </div>

          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Every N layers</label>
            <div class="flex items-center border border-slate-200 rounded h-7 bg-white">
              <button class="gc-pore-stepper px-2 text-slate-400 text-xs select-none" data-target="every_n_layers" data-delta="-1">−</button>
              <input data-field="pore_injection.every_n_layers" type="number" min="1" value="${cfg.pore_injection?.every_n_layers ?? 1}" class="w-full text-center text-xs outline-none bg-transparent" />
              <button class="gc-pore-stepper px-2 text-slate-400 text-xs select-none" data-target="every_n_layers" data-delta="1">+</button>
            </div>
          </div>

          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Action</label>
            <select data-field="pore_injection.action"
              class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs focus:outline-none focus:ring-1 focus:ring-[#00E5FF]">
              <option value="g1_extrude" ${cfg.pore_injection?.action === 'g1_extrude' ? 'selected' : ''}>G1 Extrude</option>
              <option value="custom_gcode" ${cfg.pore_injection?.action === 'custom_gcode' ? 'selected' : ''}>Custom G-code</option>
            </select>
          </div>

          <div class="gc-pore-g1-fields ${cfg.pore_injection?.action === 'custom_gcode' ? 'hidden' : ''} space-y-2">
            <div class="grid grid-cols-2 items-center gap-2">
              <label class="text-xs text-slate-600">Volume (E mm)</label>
              <div class="relative">
                <input data-field="pore_injection.extrusion_volume" type="number" step="0.1" min="0.01" value="${cfg.pore_injection?.extrusion_volume ?? 0.5}"
                  class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-7 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#00E5FF]" />
                <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm</span>
              </div>
            </div>
            <div class="grid grid-cols-2 items-center gap-2">
              <label class="text-xs text-slate-600">Inject speed</label>
              <div class="relative">
                <input data-field="pore_injection.injection_speed" type="number" step="1" min="0.5" value="${cfg.pore_injection?.injection_speed ?? 5}"
                  class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-9 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#00E5FF]" />
                <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm/s</span>
              </div>
            </div>
          </div>

          <div class="gc-pore-custom-fields ${cfg.pore_injection?.action === 'custom_gcode' ? '' : 'hidden'} space-y-1.5">
            <label class="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">Custom G-code</label>
            <textarea data-field="pore_injection.custom_gcode_block" rows="3"
              class="w-full rounded border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-[#00E5FF]"
              placeholder="M280 P0 S90 ; open&#10;G4 P500&#10;M280 P0 S0 ; close">${cfg.pore_injection?.custom_gcode_block || ''}</textarea>
          </div>

          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Travel speed</label>
            <div class="relative">
              <input data-field="pore_injection.travel_speed" type="number" step="10" min="10" value="${cfg.pore_injection?.travel_speed ?? 100}"
                class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-9 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#00E5FF]" />
              <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm/s</span>
            </div>
          </div>

          <p class="text-[10px] font-semibold uppercase tracking-wider text-slate-500 pt-1">Z Motion</p>

          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Z-hop height</label>
            <div class="relative">
              <input data-field="pore_injection.z_hop" type="number" step="0.05" min="0" value="${cfg.pore_injection?.z_hop ?? 0}"
                class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-7 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#00E5FF]" />
              <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm</span>
            </div>
          </div>

          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Z-dive depth</label>
            <div class="relative">
              <input data-field="pore_injection.z_dive" type="number" step="0.05" min="0" value="${cfg.pore_injection?.z_dive ?? 0}"
                class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-7 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#00E5FF]" />
              <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm</span>
            </div>
          </div>

          <p class="text-[10px] font-semibold uppercase tracking-wider text-slate-500 pt-1">Retraction</p>

          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Retract length</label>
            <div class="relative">
              <input data-field="pore_injection.retract_length" type="number" step="0.1" min="0" value="${cfg.pore_injection?.retract_length ?? 0}"
                class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-7 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#00E5FF]" />
              <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm</span>
            </div>
          </div>

          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Retract speed</label>
            <div class="relative">
              <input data-field="pore_injection.retract_speed" type="number" step="1" min="1" value="${cfg.pore_injection?.retract_speed ?? 25}"
                class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-9 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#00E5FF]" />
              <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm/s</span>
            </div>
          </div>

          <div>
            <div class="flex justify-between mb-1">
              <label class="text-xs text-slate-600">Area threshold</label>
              <span class="gc-pore-threshold-val text-xs font-medium text-[#00E5FF]">${Math.round((cfg.pore_injection?.area_threshold ?? 0.5) * 100)}%</span>
            </div>
            <input data-field="pore_injection.area_threshold" type="range" min="0" max="100" value="${Math.round((cfg.pore_injection?.area_threshold ?? 0.5) * 100)}"
              class="w-full h-1.5 rounded-lg appearance-none cursor-pointer accent-[#00E5FF] gc-pore-threshold-slider" />
          </div>

          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Pore size override</label>
            <div class="relative">
              <input data-field="pore_injection.pore_size_override" type="number" step="0.01" min="0" placeholder="auto"
                value="${cfg.pore_injection?.pore_size_override ?? ''}"
                class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-7 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#00E5FF]" />
              <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm</span>
            </div>
          </div>
        </div>
      </div>

      <div class="px-3 pt-2 pb-3 space-y-2 border-t border-slate-100">
        <div class="flex items-center justify-between">
          <p class="text-[10px] font-bold uppercase tracking-wider text-amber-500 flex items-center gap-1">
            <span class="w-2 h-2 rounded-full bg-[#FBBF24] inline-block"></span> Fotocurado UV
          </p>
          <label class="relative inline-flex items-center cursor-pointer">
            <input data-field="photocuring.enabled" type="checkbox" ${cfg.photocuring?.enabled ? 'checked' : ''} class="sr-only peer gc-photo-enable">
            <div class="w-7 h-3.5 bg-gray-200 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:bg-[#FBBF24]"></div>
          </label>
        </div>

        <div class="gc-photo-config ${cfg.photocuring?.enabled ? '' : 'hidden'} space-y-2">
          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="text-[10px] text-slate-500 uppercase tracking-wider">Primera (en grupo)</label>
              <input data-field="photocuring.first_layer" type="number" min="1" value="${cfg.photocuring?.first_layer ?? 1}"
                class="mt-0.5 flex h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#FBBF24]" />
            </div>
            <div>
              <label class="text-[10px] text-slate-500 uppercase tracking-wider">Última (en grupo)</label>
              <input data-field="photocuring.last_layer" type="number" min="1" placeholder="${g.layer_range[1]}" value="${cfg.photocuring?.last_layer ?? ''}"
                class="mt-0.5 flex h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#FBBF24]" />
            </div>
          </div>

          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Cada N capas</label>
            <div class="flex items-center border border-slate-200 rounded h-7 bg-white">
              <button class="gc-photo-stepper px-2 text-slate-400 text-xs select-none" data-target="every_n_layers" data-delta="-1">−</button>
              <input data-field="photocuring.every_n_layers" type="number" min="1" value="${cfg.photocuring?.every_n_layers ?? 1}" class="w-full text-center text-xs outline-none bg-transparent" />
              <button class="gc-photo-stepper px-2 text-slate-400 text-xs select-none" data-target="every_n_layers" data-delta="1">+</button>
            </div>
          </div>

          <div class="grid grid-cols-2 items-center gap-2">
            <label class="text-xs text-slate-600">Patrón</label>
            <select data-field="photocuring.pattern"
              class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 text-xs focus:outline-none focus:ring-1 focus:ring-[#FBBF24]">
              <option value="linear_sweep"  ${(cfg.photocuring?.pattern ?? 'linear_sweep') === 'linear_sweep'    ? 'selected' : ''}>Barrido lineal</option>
              <option value="center_point"  ${cfg.photocuring?.pattern === 'center_point'                     ? 'selected' : ''}>Centro (punto fijo)</option>
              <option value="follow_path"   ${cfg.photocuring?.pattern === 'follow_path'                       ? 'selected' : ''}>Ruta anterior</option>
              <option value="custom_gcode"  ${cfg.photocuring?.pattern === 'custom_gcode'                      ? 'selected' : ''}>G-code personalizado</option>
            </select>
          </div>

          <div class="gc-photo-standard-fields ${cfg.photocuring?.pattern === 'custom_gcode' ? 'hidden' : ''} space-y-2">
            <div class="grid grid-cols-2 items-center gap-2">
              <label class="text-xs text-slate-600">Tiempo exposición</label>
              <div class="relative">
                <input data-field="photocuring.exposure_time" type="number" step="0.5" min="0.1" value="${cfg.photocuring?.exposure_time ?? 2.0}"
                  class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-4 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#FBBF24]" />
                <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">s</span>
              </div>
            </div>
            <div class="grid grid-cols-2 items-center gap-2">
              <label class="text-xs text-slate-600">Velocidad barrido</label>
              <div class="relative">
                <input data-field="photocuring.sweep_speed" type="number" step="5" min="1" value="${cfg.photocuring?.sweep_speed ?? 30}"
                  class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-9 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#FBBF24]" />
                <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm/s</span>
              </div>
            </div>
            <div class="grid grid-cols-2 items-center gap-2 ${cfg.photocuring?.pattern === 'linear_sweep' ? '' : 'hidden'}" data-photo-sweep-spacing>
              <label class="text-xs text-slate-600">Espaciado líneas</label>
              <div class="relative">
                <input data-field="photocuring.sweep_line_spacing" type="number" step="0.5" min="0.1" value="${cfg.photocuring?.sweep_line_spacing ?? 1.0}"
                  class="flex h-7 w-full rounded border border-slate-200 bg-white px-2 pr-7 text-xs text-right focus:outline-none focus:ring-1 focus:ring-[#FBBF24]" />
                <span class="absolute right-1.5 top-1 text-[10px] text-slate-400">mm</span>
              </div>
            </div>
            <div class="grid grid-cols-2 items-center gap-2">
              <label class="text-xs text-slate-600">Tool UV</label>
              <select data-field="photocuring.tool_index"
                class="flex h-7 w-full rounded border border-slate-200 bg-white px-1 text-xs focus:outline-none focus:ring-1 focus:ring-[#FBBF24]">
                ${_toolOptions(cfg.photocuring?.tool_index ?? null)}
              </select>
            </div>
          </div>

          <div class="gc-photo-custom-fields ${cfg.photocuring?.pattern === 'custom_gcode' ? '' : 'hidden'} space-y-1.5">
            <label class="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">G-code UV personalizado</label>
            <textarea data-field="photocuring.custom_gcode_block" rows="3"
              class="w-full rounded border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-[#FBBF24]"
              placeholder="M106 S255 ; UV on&#10;G4 S2&#10;M107 ; UV off">${cfg.photocuring?.custom_gcode_block || ''}</textarea>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}
