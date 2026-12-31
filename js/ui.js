// Small UI helpers shared by the views.

export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** An <option> for a <select>, escaped. */
export const opt = (value, label, selected) => `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;

/** Very small Markdown for rules text: **bold**, *italic*, `code`, newlines. Escapes first. */
export function md(text) {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<em>$2</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br>');
}

/**
 * Markdown for notes: headings (#, ##, ###), lists (- or 1.), quotes (>), rules (---), paragraphs,
 * **bold**, *italic*, `code` and [links](https://…). Escapes first; only http(s) links are made.
 */
export function mdBlock(text) {
  const inline = s => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\[([^\]]+)\]\((?![a-z][a-z0-9+.-]*:)[^\s)]+\)/gi, '$1');   // a link to another rules file (no scheme): its words only
  const out = [];
  let list = null, para = [], quote = [], table = [];
  const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const flush = () => {
    if (table.length) {
      const rows = table.filter(r => !/^\s*\|?\s*:?-{3,}/.test(r)).map(cells);
      const [head, ...body] = rows;
      out.push(`<table class="md-table"><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      table = [];
    }
    if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; }
    if (quote.length) { out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`); quote = []; }
    if (list) { out.push(`<${list.tag}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; }
  };
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { flush(); continue; }
    if (/^\s*\|/.test(line)) { if (!table.length) flush(); table.push(line); continue; }
    if (table.length) flush();
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { flush(); const n = m[1].length + 2; out.push(`<h${n}>${inline(m[2])}</h${n}>`); continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flush(); out.push('<hr>'); continue; }
    if ((m = line.match(/^\s*>\s?(.*)$/))) { if (para.length || list) flush(); quote.push(m[1]); continue; }
    if ((m = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/))) {
      const tag = /\d/.test(m[1]) ? 'ol' : 'ul';
      if (para.length || quote.length || (list && list.tag !== tag)) flush();
      if (!list) list = { tag, items: [] };
      list.items.push(m[2]);
      continue;
    }
    if (list || quote.length) flush();
    para.push(line);
  }
  flush();
  return out.join('');
}

export function when(ms) {
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return sameDay ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

/**
 * A redraw guard for a screen: held() is true while the person is typing in one of root's
 * `fields` (a redraw would lose what they typed), and the screen redraws once they leave the
 * field, so a change that arrived meanwhile isn't lost. `when(el)` can narrow which fields count.
 * A screen with half-filled forms (a redraw would empty them) passes catchUp: false, and redraws
 * at its next change instead.
 */
export function holdWhileTyping(root, redraw, { fields = 'input, textarea, select', when = () => true, catchUp = true } = {}) {
  let pending = false;
  const typing = () => { const a = document.activeElement; return !!a && root.contains(a) && a.matches(fields) && when(a); };
  if (catchUp) root.addEventListener('focusout', () => setTimeout(() => { if (pending && !typing()) { pending = false; redraw(); } }, 0));
  return () => { pending = typing(); return pending; };
}

/** Logs an error and tells the person (a failed save says so instead of only reaching the console). */
export function reportError(err) {
  console.error(err);
  toast(err?.message || String(err), { error: true });
}
/** Runs fn (sync or async), reporting any error; `after` runs after a failure (to redraw, say). */
export const attempt = (fn, after) => Promise.resolve().then(fn).catch(err => { reportError(err); after?.(); });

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
  // Escape closes only the top dialog (a handout or scene dialog can open over the chat)
  const onKey = e => { if (e.key === 'Escape' && [...document.querySelectorAll('.modal-wrap')].at(-1) === wrap) close(); };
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

/** A "?" that explains something on hover or focus, in place of a paragraph on the screen. */
export const help = text => `<span class="qhelp" tabindex="0" role="note" title="${esc(text)}" aria-label="${esc(text)}">?</span>`;

/** A small drop-down menu: a button that opens a list of actions (rare or risky ones, such as Delete).
 *  The actions are plain buttons, so a view's click handler sees them as usual. */
export const menu = (summary, body, { label = '', right = false, cls = '' } = {}) =>
  `<details class="menu ${right ? 'right' : ''} ${cls}"><summary class="key"${label ? ` aria-label="${esc(label)}" title="${esc(label)}"` : ''}>${summary}</summary><div class="menu-body">${body}</div></details>`;

// a menu closes when someone clicks outside it, or picks something in it
document.addEventListener('click', e => {
  for (const d of document.querySelectorAll('details.menu[open]')) {
    if (!d.contains(e.target) || (e.target.closest('.menu-body button') && !e.target.closest('.menu-body .keep-open'))) d.open = false;
  }
});