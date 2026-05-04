import { toast, setStatus, escHtml, updateIcons } from './utils.js';

export function initSlice() {
  document.getElementById('btn-slice')?.addEventListener('click', runSlice);
}

export async function runSlice() {
  if (!window.App?.scaffoldId) {
    toast('Load an STL and configure settings first', 'warning');
    return;
  }

  const btn = document.getElementById('btn-slice');
  btn.innerHTML = '<i data-lucide="loader-2" class="h-4 w-4 animate-spin"></i> Slicing…';
  btn.disabled = true;
  setStatus('Slicing…', 'slicing');
  document.getElementById('slice-result')?.classList.add('hidden');

  const progressEl = document.getElementById('slice-progress');
  const barEl      = document.getElementById('slice-progress-bar');
  const pctEl      = document.getElementById('slice-progress-pct');
  const stepEl     = document.getElementById('slice-progress-step');
  if (progressEl) { progressEl.classList.remove('hidden'); }
  if (barEl)  barEl.style.width   = '0%';
  if (pctEl)  pctEl.textContent   = '0%';
  if (stepEl) stepEl.textContent  = 'Iniciando…';

  try {
    try { await window._biosprintGroups?.saveAllCards(); } catch (e) { console.error('Auto-save failed:', e); }
    try { await window._biosprintViewer?.flushTransforms(); } catch (e) { console.error('Transform save failed:', e); }

    const response = await fetch('/api/pipeline/slice/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scaffold_id: window.App.scaffoldId,
        pore_injection: _readPoreInjectionConfig(),
      }),
    });
    if (!response.ok) {
      const msg = await response.text().catch(() => response.statusText);
      throw new Error(msg);
    }

    const reader  = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let result = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        let event;
        try { event = JSON.parse(line.slice(6)); } catch { continue; }
        if (event.type === 'progress') {
          const pct = Math.round(event.value * 100);
          if (barEl)  barEl.style.width  = `${pct}%`;
          if (pctEl)  pctEl.textContent  = `${pct}%`;
          if (stepEl && event.step) stepEl.textContent = event.step;
        } else if (event.type === 'done') {
          result = event;
          if (barEl)  barEl.style.width  = '100%';
          if (pctEl)  pctEl.textContent  = '100%';
          if (stepEl) stepEl.textContent = 'Listo';
        } else if (event.type === 'error') {
          throw new Error(event.message);
        }
      }
    }

    if (!result) throw new Error('No se recibió resultado del servidor');

    if (window.App) window.App.totalLayers = result.total_layers;
    document.getElementById('stat-layers').textContent  = result.total_layers;
    document.getElementById('stat-groups').textContent  = result.layer_groups_applied;
    document.getElementById('stat-tools').textContent   = result.tools_applied;
    document.getElementById('stat-status').textContent  = '✓ Done';
    document.getElementById('stat-status').className    = 'text-sm font-bold text-green-600';

    const resultEl = document.getElementById('slice-result');
    const detail   = document.getElementById('slice-result-detail');
    if (resultEl) resultEl.classList.remove('hidden');
    if (detail) detail.textContent =
      `${result.total_layers} layers · ${result.layer_groups_applied} groups · ${result.tools_applied} tools` +
      (result.multi_slice ? ' · multi-slice' : '');

    const dlBtn = document.getElementById('btn-download');
    if (dlBtn) { dlBtn.classList.remove('hidden'); dlBtn.classList.add('inline-flex'); }

    setStatus('Ready', 'ready');
    toast('Slice complete!', 'success');

    await loadGcodePreview();
    window.dispatchEvent(new CustomEvent('bios:gcode-ready', { detail: { scaffoldId: window.App.scaffoldId } }));
    document.getElementById('gcode-legend')?.classList.remove('hidden');

  } catch (err) {
    toast(`Slice failed: ${err.message}`, 'error');
    setStatus('Error', 'error');
    document.getElementById('stat-status').textContent = '✗ Error';
    document.getElementById('stat-status').className   = 'text-sm font-bold text-red-600';
  } finally {
    btn.innerHTML = '<i data-lucide="play" class="h-4 w-4"></i> Slice';
    btn.disabled  = false;
    progressEl?.classList.add('hidden');
    if (barEl)  barEl.style.width = '0%';
    updateIcons();
  }
}

export function initDownload() {
  document.getElementById('btn-download')?.addEventListener('click', () => {
    if (!window.App?.scaffoldId) return;
    window.location.href = `/api/pipeline/download/${window.App.scaffoldId}`;
  });
}

export async function loadGcodePreview() {
  if (!window.App?.scaffoldId) return;
  try {
    const res  = await fetch(`/api/pipeline/download/${window.App.scaffoldId}`);
    if (!res.ok) return;
    const text = await res.text();
    const lines = text.split('\n').filter(l => l.trim());
    renderGcodePreview(lines);
  } catch { /* ignore */ }
}

export function renderGcodePreview(lines) {
  const el = document.getElementById('gcode-preview');
  if (!el) return;
  el.classList.add('relative'); // Ensure offsetTop works correctly
  if (!lines.length) {
    el.innerHTML = '<p class="text-slate-400 text-center mt-4">No G-code available</p>';
    return;
  }
  el.innerHTML = lines.map((line, index) => {
    let cls = '';
    const l = line.trim();
    if (l.startsWith(';'))          cls = 'gcode-comment';
    else if (/^G[01]\s/i.test(l))  cls = 'gcode-move';
    else if (/^M[0-9]+/i.test(l))  cls = 'gcode-temp';
    else if (/^T\d/i.test(l))      cls = 'gcode-tool';
    return `<p id="gcode-line-${index}" class="${cls} px-1 rounded transition-colors duration-75">${escHtml(line)}</p>`;
  }).join('');
}

export function resetGcodePreview() {
  const el = document.getElementById('gcode-preview');
  if (el) el.innerHTML = '<p class="text-slate-400 text-center mt-4">Run Slice to see G-code</p>';
  const elStatus = document.getElementById('stat-status');
  document.getElementById('stat-layers').textContent  = '—';
  document.getElementById('stat-groups').textContent  = '—';
  document.getElementById('stat-tools').textContent   = '—';
  if (elStatus) { elStatus.textContent = '—'; elStatus.className = 'text-sm font-bold text-slate-500'; }
}

export function initPoreInjectionPanel() {
  document.getElementById('btn-pore-toggle')?.addEventListener('click', () => {
    document.getElementById('pore-body')?.classList.toggle('hidden');
    document.getElementById('pore-chevron')?.classList.toggle('rotate-180');
  });

  document.getElementById('pore-action')?.addEventListener('change', e => {
    const isCustom = e.target.value === 'custom_gcode';
    document.getElementById('pore-g1-fields')?.classList.toggle('hidden', isCustom);
    document.getElementById('pore-custom-fields')?.classList.toggle('hidden', !isCustom);
  });

  const thr    = document.getElementById('pore-threshold');
  const thrVal = document.getElementById('pore-threshold-val');
  thr?.addEventListener('input', () => {
    if (thrVal) thrVal.textContent = `${thr.value}%`;
  });

  document.querySelectorAll('.pore-stepper').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.target);
      if (!target) return;
      const val = parseInt(target.value || '1') + parseInt(btn.dataset.delta);
      target.value = Math.max(1, val);
    });
  });
}

function _readPoreInjectionConfig() {
  const lastVal = document.getElementById('pore-last-layer')?.value;
  return {
    enabled:            document.getElementById('pore-enabled')?.checked ?? false,
    every_n_layers:     parseInt(document.getElementById('pore-every-n')?.value || '1'),
    first_layer:        parseInt(document.getElementById('pore-first-layer')?.value || '1'),
    last_layer:         lastVal ? parseInt(lastVal) : null,
    area_threshold:     parseInt(document.getElementById('pore-threshold')?.value || '50') / 100.0,
    action:             document.getElementById('pore-action')?.value || 'g1_extrude',
    extrusion_volume:   parseFloat(document.getElementById('pore-extrusion-volume')?.value || '0.5'),
    injection_speed:    parseFloat(document.getElementById('pore-inject-speed')?.value || '5'),
    travel_speed:       parseFloat(document.getElementById('pore-travel-speed')?.value || '100'),
    z_hop:          parseFloat(document.getElementById('pore-z-hop')?.value          ?? '0'),
    z_dive:         parseFloat(document.getElementById('pore-z-dive')?.value         ?? '0'),
    retract_length: parseFloat(document.getElementById('pore-retract-length')?.value ?? '0'),
    retract_speed:  parseFloat(document.getElementById('pore-retract-speed')?.value  ?? '25'),
    custom_gcode_block: document.getElementById('pore-custom-gcode')?.value || '',
    pore_size_override: (() => {
      const v = document.getElementById('pore-size-override')?.value;
      return v ? parseFloat(v) : null;
    })(),
  };
}
