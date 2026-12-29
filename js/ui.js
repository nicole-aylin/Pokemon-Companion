// Small UI helpers shared by the views.

export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Very small Markdown for rules text: **bold**, *italic*, `code`, newlines. Escapes first. */
export function md(text) {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<em>$2</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br>');
}

export function when(ms) {
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return sameDay ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

export function toast(message, { error = false } = {}) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' neg' : '');
  el.setAttribute('role', 'status');
  el.textContent = message;
  document.body.append(el);
  setTimeout(() => el.classList.add('gone'), 3200);
  setTimeout(() => el.remove(), 3700);
}

/** A modal dialog. Returns { el, close }. Closes with Escape, the × button, or a click outside. */
export function modal(title, html, { onClose } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <header><h2>${esc(title)}</h2><button class="icon close" aria-label="Close">×</button></header>
    <div class="modal-body">${html}</div></div>`;
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  wrap.addEventListener('click', e => { if (e.target === wrap || e.target.closest('.close')) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(wrap);
  wrap.querySelector('input, select, textarea, button:not(.close)')?.focus();
  return { el: wrap, close };
}

/** Asks a question with two buttons. Resolves true for the main button. */
export function confirmBox(title, text, { yes = 'OK', no = 'Cancel', danger = false } = {}) {
  return new Promise(resolve => {
    let answered = false;
    const m = modal(title, `<p>${esc(text)}</p><div class="row end">
      <button class="no">${esc(no)}</button><button class="yes ${danger ? 'danger' : 'primary'}">${esc(yes)}</button></div>`,
    { onClose: () => { if (!answered) resolve(false); } });
    m.el.querySelector('.yes').onclick = () => { answered = true; m.close(); resolve(true); };
    m.el.querySelector('.no').onclick = () => { answered = true; m.close(); resolve(false); };
  });
}

export function download(filename, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const slug = s => String(s || 'campaign').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'campaign';
