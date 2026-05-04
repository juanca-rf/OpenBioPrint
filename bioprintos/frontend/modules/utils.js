function _dismissToast(el) {
  if (el._dismissing) return;
  el._dismissing = true;
  el.classList.add('removing');
  setTimeout(() => el.remove(), 180);
}

export function toast(msg, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const el = document.createElement('div');
  el.className = `toast ${type}`;

  const msgEl = document.createElement('span');
  msgEl.className = 'toast-msg';
  msgEl.textContent = msg;
  el.appendChild(msgEl);

  if (type === 'error') {
    const closeBtn = document.createElement('span');
    closeBtn.className = 'toast-close';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => _dismissToast(el));
    el.appendChild(closeBtn);
  } else {
    el.addEventListener('click', () => _dismissToast(el));
    setTimeout(() => _dismissToast(el), 4000);
  }

  container.appendChild(el);
}

export function setStatus(text, state = 'ready') {
  const badge = document.getElementById('status-badge');
  if (!badge) return;
  badge.textContent = text;
  badge.className = 'flex items-center gap-1.5 px-2 py-0.5 rounded uppercase font-bold tracking-wider ' + state;
}

export function setViewerLabel(text) {
  let el = document.getElementById('viewer-label');
  if (!el) {
    el = document.createElement('div');
    el.id = 'viewer-label';
    el.className = 'absolute inset-0 flex items-center justify-center pointer-events-none text-sm text-slate-400 font-medium';
    document.getElementById('visualizer')?.appendChild(el);
  }
  el.textContent = text;
  el.style.display = text ? 'flex' : 'none';
}

export function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function openModal(id) {
  document.getElementById(id)?.classList.remove('hidden');
}

export function closeModal(id) {
  document.getElementById(id)?.classList.add('hidden');
}

export function clearModal(id) {
  document.getElementById(id)?.querySelectorAll('input').forEach(i => {
    i.value = i.defaultValue || '';
  });
}

export function updateIcons() {
  if (window.lucide) lucide.createIcons();
}
