export async function apiFetch(path, opts = {}) {
  const res = await fetch(path, {
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    ...opts,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    const detail = Array.isArray(err.detail)
      ? err.detail.map(e => e.msg || JSON.stringify(e)).join('; ')
      : err.detail;
    throw new Error(detail || err.message || res.statusText);
  }
  return res.status === 204 ? null : res.json();
}
