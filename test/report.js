// The reporting shared by the test pages: t(name, fn) runs one test (fn may be async) and lists it
// in #out, eq and ok check values, and done() waits for every test and writes the total in #sum.
const out = document.getElementById('out');
let pass = 0, fail = 0;
const running = [];
const escHtml = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

export function t(name, fn) {
  const run = (async () => {
    try { await fn(); pass++; out.insertAdjacentHTML('beforeend', `<li class="ok">${escHtml(name)}</li>`); }
    catch (e) { fail++; out.insertAdjacentHTML('beforeend', `<li class="bad">${escHtml(name)}: ${escHtml(e.message)}</li>`); console.error(name, e); }
  })();
  running.push(run);
  return run;
}
export const eq = (a, b, m = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
export const ok = (v, m = '') => { if (!v) throw new Error(m || 'expected true'); };

/** Waits for every test, then writes the total. */
export async function done() {
  await Promise.all(running);
  document.getElementById('sum').innerHTML = `<strong class="${fail ? 'bad' : 'ok'}">${pass} passed, ${fail} failed</strong>`;
}
