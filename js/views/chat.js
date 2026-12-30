// Scene chat (feature 41): in character (IC) and out of character (OOC) messages, whispers between
// a player and the owner, and the roll log's rolls between them. Opens from the header's Chat
// button. On a wide screen it is a panel at the side that stays open between screens.
//
// chat/{id}, or whispers_<player email>/{id} for a whisper (older whispers: private_<player email>/{id}, marked _chat)
//   { kind: 'ic'|'ooc', text, as: { kind: 'trainer'|'pokemon'|'npc'|'narrator'|'name', ref, name },
//     emote (a /me action), to (whisper: the other person's email), sticker (a species name: the
//     message is that Pokemon's sprite, and text is ''), by, byName, at, gameDate }
//
// The composer's ☺ button opens an emoji picker (emoji are plain text) and its Poke Ball button a
// sticker picker: any species with a sprite, the speaker's own team first. Faces such as :D and
// Discord-style codes such as :fire: turn into emoji as they're typed (emoji.js); Backspace straight
// after puts back what was typed, and the emoji picker has a box to turn this off.
//
// Messages are append-only (firestore.rules): nobody edits one, and only the owner can delete one.
import { esc, md, toast, confirmBox, when } from '../ui.js';
import { parse, roll, formatExpr, DiceError } from '../dice.js';
import { shortDate } from '../days.js';
import { avatar, hasSprite } from '../sprites.js';
import { EMOJI, recentEmoji, useEmoji, convertSpan, convertLast, codeOf } from '../emoji.js';
import * as R from '../rules.js';

const SEEN = cid => `utt:chat-seen:${cid}`;

/** How many messages this person hasn't seen yet (for the header button). */
export function unread(camp) {
  const seen = +localStorage.getItem(SEEN(camp.id)) || 0;
  return camp.chatMessages().filter(m => m.by !== camp.me.email && (m.at || 0) > seen).length;
}
export function markSeen(camp) {
  const last = camp.chatMessages().at(-1)?.at || 0;
  localStorage.setItem(SEEN(camp.id), String(Math.max(last, +localStorage.getItem(SEEN(camp.id)) || 0)));
}

export function mount(root, ctx) {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const PREFS = `utt:chat-prefs:${camp.id}`;
  const saved = (() => { try { return JSON.parse(localStorage.getItem(PREFS) || '{}'); } catch { return {}; } })();
  const state = { show: 'all', rolls: saved.rolls ?? true, faces: saved.faces ?? true, kind: saved.kind || 'ic', as: saved.as || '', to: '', loading: false, picker: null, emojiTab: recentEmoji().length ? 'Recent' : EMOJI[0][0], find: '' };
  const savePrefs = () => localStorage.setItem(PREFS, JSON.stringify({ rolls: state.rolls, kind: state.kind, as: state.as, faces: state.faces }));

  // ---------------------------------------------------------------- who can speak, and to whom
  const playerName = email => {
    if (email === me) return camp.me.name;
    const t = camp.all('trainers').find(x => x.owner === email);
    return t ? `${String(email).split('@')[0]} (${t.name})` : String(email || '').split('@')[0];
  };
  function voices() {
    const out = [];
    const mine = camp.all('trainers').filter(t => t.owner === me).sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
    for (const t of mine) {
      out.push({ key: `trainer:${t.id}`, kind: 'trainer', ref: t.id, name: t.name, group: 'Trainers' });
      for (const p of camp.all('pokemon').filter(p => p.trainerId === t.id && p.place !== 'box').sort((a, b) => (a.order ?? 99) - (b.order ?? 99))) {
        out.push({ key: `pokemon:${p.id}`, kind: 'pokemon', ref: p.id, name: p.nickname || p.species, group: `${t.name}'s Pokemon` });
      }
    }
    if (camp.isOwner) {
      out.push({ key: 'narrator', kind: 'narrator', ref: '', name: 'Narrator', group: 'GM' });
      const npcs = [...camp.all('npcs'), ...camp.all('gm_npcs')].filter(n => n.name).sort((a, b) => String(a.name).localeCompare(String(b.name)));
      for (const n of npcs) out.push({ key: `npc:${n.id}`, kind: 'npc', ref: n.id, name: n.name, group: 'NPCs' });
      out.push({ key: 'name', kind: 'name', ref: '', name: '', group: 'GM' });
    }
    return out;
  }
  function whisperTargets() {
    if (!camp.isOwner) return camp.record.ownerEmail === me ? [] : [[camp.record.ownerEmail, 'the GM (campaign owner)']];
    return (camp.record.members || []).filter(e => e !== me).map(e => [e, playerName(e)]);
  }

  // ---------------------------------------------------------------- the feed
  function feedItems() {
    let msgs = camp.chatMessages();
    if (state.show === 'ic') msgs = msgs.filter(m => m.kind === 'ic' && !m._chat);
    else if (state.show === 'ooc') msgs = msgs.filter(m => m.kind !== 'ic' && !m._chat);
    else if (state.show === 'whispers') msgs = msgs.filter(m => m._chat);
    const items = msgs.map(m => ({ t: 'msg', at: m.at || 0, gameDate: m.gameDate, m }));
    if (state.rolls && state.show === 'all') {
      // rolls from the time the loaded chat starts
      const from = camp.chatMessages()[0]?.at ?? 0;
      for (const r of camp.all('rolls')) if ((r.at || 0) >= from) items.push({ t: 'roll', at: r.at || 0, gameDate: r.gameDate, r });
    }
    return items.sort((a, b) => a.at - b.at);
  }

  function speaker(m) {
    if (m.kind !== 'ic') return esc(m.byName || playerName(m.by));
    return esc(m.as?.name || m.byName || 'Someone');
  }
  // A run of messages from one sender, speaking as one voice, a few minutes apart, reads as one
  // group: the name over the first bubble, the face beside the last (as on a phone).
  const GROUP_GAP = 5 * 60 * 1000;
  const voiceKey = m => [m.by, m.kind, m.as?.kind, m.as?.ref, m.as?.name, m._chat ? m.to : '', m.emote ? 'e' : ''].join('|');
  function face(m) {
    const name = m.kind === 'ic' ? (m.as?.name || 'Someone') : (m.byName || playerName(m.by));
    if (m.kind === 'ic' && m.as?.kind === 'trainer') return avatar({ label: name, bg: '#23262d', cls: 'ch-face', upload: camp.get('trainers', m.as.ref)?.sprite });
    if (m.kind === 'ic' && m.as?.kind === 'pokemon') { const p = camp.get('pokemon', m.as.ref); return avatar({ species: p?.species, gender: p?.gender, label: name, bg: '#6b7380', cls: 'ch-face' }); }
    return avatar({ label: name, bg: m.kind === 'ic' ? '#5b4a8c' : '#6b7380', cls: 'ch-face' });
  }
  function msgHtml(m, { first = true, last = true } = {}) {
    const ic = m.kind === 'ic', mine = m.by === me, whisper = m._chat;
    const del = camp.isOwner ? `<button class="icon ch-del" data-id="${esc(m.id)}" data-coll="${esc(m.coll)}" aria-label="Delete this message" title="Delete">×</button>` : '';
    const time = `<span class="ch-time">${esc(when(m.at))}</span>`;
    const wh = whisper ? `<span class="ch-tag wh">${mine ? `Whisper to ${esc(playerName(m.to))}` : 'Whisper to you'}</span>` : '';
    // the Narrator: a line across the middle, like a phone's notices
    if (m.as?.kind === 'narrator') return `<li class="ch-sys narrator">${wh}<div class="ch-text">${sticker(m) || md(m.text)}</div><span class="ch-meta">${esc(when(m.at))}${del}</span></li>`;
    const st = sticker(m);
    const cls = ['ch-msg', ic ? 'ic' : 'ooc', mine ? 'mine' : 'theirs', whisper ? 'whisper' : '', m.emote ? 'emote' : '', st ? 'has-sticker' : '', first ? 'first' : '', last ? 'last' : ''].join(' ');
    const player = ic && !mine ? `<span class="ch-player">${esc(String(m.byName || m.by || '').split(' ')[0])}</span>` : '';
    const showName = !m.emote && (!mine || ic);
    const head = first && (showName || !ic || wh)
      ? `<div class="ch-head">${showName ? `<strong class="ch-who">${speaker(m)}</strong>` : ''}${ic ? '' : '<span class="ch-tag">OOC</span>'}${wh}${player}</div>` : '';
    const body = st || (m.emote ? `<em>${speaker(m)} ${md(m.text)}</em>` : md(m.text));
    const faceBox = mine ? '' : `<span class="ch-face-box">${last ? face(m) : ''}</span>`;
    return `<li class="${cls}">${faceBox}<div class="ch-col">${head}
      <div class="ch-line"><div class="ch-bubble"><span class="ch-text">${body}</span>${time}</div>${del}</div></div></li>`;
  }
  function sticker(m) {
    if (typeof m.sticker !== 'string' || !m.sticker) return '';
    return `<span class="ch-sticker" title="${esc(m.sticker)}">${avatar({ species: m.sticker, label: m.sticker, bg: '#6b7380', cls: 'sticker' })}<span class="sr-only">Sticker: ${esc(m.sticker)}</span></span>`;
  }
  function rollHtml(r) {
    return `<li class="ch-roll"><span class="ch-roll-pill"><span class="ch-die" aria-hidden="true">⚄</span><span><strong>${esc(String(r.byName || r.by || '').split(' ')[0])}</strong> rolled ${esc(r.expr || '')}${r.why ? ` · ${esc(r.why)}` : ''}</span><strong class="ch-total">${esc(r.result?.total ?? '')}</strong></span></li>`;
  }

  /** The capped collections the feed is drawn from that may have older messages. */
  const olderColls = () => ['chat', ...camp.whisperColls].filter(c => camp.hasOlder(c));
  function feedHtml() {
    const items = feedItems();
    let day = null;
    const out = [];
    items.forEach((it, i) => {
      if (it.gameDate && it.gameDate !== day) { day = it.gameDate; out.push(`<li class="ch-day"><span>${esc(shortDate(day))}</span></li>`); }
      if (it.t !== 'msg') { out.push(rollHtml(it.r)); return; }
      const joins = (a, b) => a?.t === 'msg' && b?.t === 'msg' && voiceKey(a.m) === voiceKey(b.m) && a.m.as?.kind !== 'narrator'
        && (a.gameDate || '') === (b.gameDate || '') && Math.abs(b.at - a.at) < GROUP_GAP;
      out.push(msgHtml(it.m, { first: !joins(items[i - 1], it), last: !joins(it, items[i + 1]) }));
    });
    const older = olderColls().length
      ? `<li class="ch-older"><button class="small-key load-older" ${state.loading ? 'disabled' : ''}>${state.loading ? 'Loading…' : 'Load older messages'}</button></li>` : '';
    return older + (out.join('') || `<li class="ch-empty muted">${state.show === 'all' ? 'No messages yet. Set the scene, or say hello out of character.' : 'Nothing here yet.'}</li>`);
  }

  // ---------------------------------------------------------------- the composer
  function asOptions() {
    const list = voices();
    if (!list.some(v => v.key === state.as)) state.as = list[0]?.key || '';
    const groups = [...new Set(list.map(v => v.group))];
    return groups.map(g => `<optgroup label="${esc(g)}">${list.filter(v => v.group === g).map(v =>
      `<option value="${esc(v.key)}" ${v.key === state.as ? 'selected' : ''}>${esc(v.kind === 'name' ? 'Another name…' : v.name)}</option>`).join('')}</optgroup>`).join('');
  }
  function composerHtml() {
    const targets = whisperTargets();
    const canIc = voices().length > 0;
    if (!canIc) state.kind = 'ooc';
    return `<form class="ch-form">
      <div class="ch-opts">
        <fieldset class="seg two ch-kind"><legend class="sr-only">In or out of character</legend>
          <label class="key seg-opt c"><input type="radio" name="kind" value="ic" ${state.kind === 'ic' ? 'checked' : ''} ${canIc ? '' : 'disabled'}> IC</label>
          <label class="key seg-opt c"><input type="radio" name="kind" value="ooc" ${state.kind === 'ooc' ? 'checked' : ''}> OOC</label></fieldset>
        <select class="ch-as" aria-label="Speak as" ${state.kind === 'ic' ? '' : 'hidden'}>${asOptions()}</select>
        <input class="ch-name" placeholder="Name" maxlength="60" aria-label="Name to speak as" ${state.kind === 'ic' && state.as === 'name' ? '' : 'hidden'}>
        ${targets.length ? `<select class="ch-to ${state.to ? 'on' : ''}" aria-label="Send to"><option value="">To everyone</option>${targets.map(([e, n]) => `<option value="${esc(e)}" ${state.to === e ? 'selected' : ''}>Whisper to ${esc(n)}</option>`).join('')}</select>` : ''}
      </div>
      <div class="ch-send">
        <div class="ch-pill">
          <button type="button" class="icon ch-pick ${state.picker === 'emoji' ? 'on' : ''}" data-pick="emoji" aria-label="Emoji" aria-expanded="${state.picker === 'emoji'}" title="Emoji">☺</button>
          <textarea class="ch-input" rows="1" maxlength="2000" placeholder="${state.kind === 'ic' ? 'In character…' : 'Out of character…'}" aria-label="Message"></textarea>
          <button type="button" class="icon ch-pick ${state.picker === 'stickers' ? 'on' : ''}" data-pick="stickers" aria-label="Pokemon stickers" aria-expanded="${state.picker === 'stickers'}" title="Pokemon stickers"><span class="ch-ball" aria-hidden="true"></span></button>
        </div>
        <button class="primary ch-go" aria-label="Send" title="Send"><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" fill="currentColor"/></svg></button></div>
      <p class="small muted ch-help">Enter sends, Shift+Enter starts a new line. <code>/roll d8! + 2 for Ember</code> rolls · <code>/me ducks</code> acts · <code>/ooc</code> sends one OOC line.</p>
    </form>`;
  }

  // ---------------------------------------------------------------- drawing
  root.innerHTML = `<div class="ch-pop">
    <div class="chips ch-filter" role="group" aria-label="Show">
      ${[['all', 'All', ''], ['ic', 'IC', 'In character'], ['ooc', 'OOC', 'Out of character'], ['whispers', 'Whispers', '']].map(([k, l, t]) => `<button class="chip ${state.show === k ? 'on' : ''}" data-show="${k}"${t ? ` title="${t}" aria-label="${t}"` : ''}>${l}</button>`).join('')}
      <span class="spacer"></span><label class="check small"><input type="checkbox" class="ch-rolls" ${state.rolls ? 'checked' : ''}> Rolls</label></div>
    <ol class="plain ch-feed" aria-live="polite"></ol>
    <div class="ch-picker" hidden></div>
    <div class="ch-compose"></div></div>`;
  const $ = s => root.querySelector(s);
  const feed = $('.ch-feed');

  function drawFeed() {
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
    const fromBottom = feed.scrollHeight - feed.scrollTop;
    feed.innerHTML = feedHtml();
    // stay at the bottom for new messages; keep your place when reading back (or loading older ones)
    feed.scrollTop = atBottom ? feed.scrollHeight : feed.scrollHeight - fromBottom;
    markSeen(camp);
  }
  function drawComposer() {
    const box = $('.ch-compose');
    const text = box.querySelector('.ch-input')?.value || '';
    const name = box.querySelector('.ch-name')?.value || '';
    const focused = box.contains(document.activeElement) && document.activeElement.matches('.ch-input');
    box.innerHTML = composerHtml();
    box.querySelector('.ch-input').value = text;
    box.querySelector('.ch-name').value = name;
    if (focused) box.querySelector('.ch-input').focus();
    grow();
  }

  // ---------------------------------------------------------------- sending
  /** A message from the composer's settings (IC voice, whisper), or null (with a toast) if it can't be sent. */
  function message(kind, extra) {
    const msg = { kind, ...extra, to: state.to || null };
    if (kind === 'ic') {
      const v = voices().find(x => x.key === state.as);
      if (!v) { toast('Make a trainer first, so you have someone to speak as.', { error: true }); return null; }
      const name = v.kind === 'name' ? $('.ch-name').value.trim() : v.name;
      if (!name) { toast('Type the name to speak as.', { error: true }); $('.ch-name').focus(); return null; }
      msg.as = { kind: v.kind, ref: v.ref, name };
    }
    return msg;
  }
  async function sendSticker(species) {
    const msg = message(state.kind, { text: '', emote: false, sticker: species });
    if (!msg) return;
    try { await camp.addChat(msg); }
    catch (e) { console.error(e); toast(`The sticker wasn't sent: ${e.message || e}`, { error: true }); }
  }

  // ---------------------------------------------------------------- emoji and sticker pickers
  let dex = null;   // species names with a sprite, from the rules data (loaded on first use)
  async function loadDex() {
    if (dex) return;
    try {
      const data = await R.load(camp);
      dex = [...new Set(data.entries.filter(e => e.label === 'Pokemon').map(e => e.name))].filter(hasSprite).sort((a, b) => a.localeCompare(b));
    } catch (e) {
      if (!(e instanceof R.NoRulesError)) console.warn('stickers', e);
      dex = [];
    }
  }
  function teamSpecies() {
    const mine = new Set(camp.all('trainers').filter(t => t.owner === me).map(t => t.id));
    return [...new Set(camp.all('pokemon').filter(p => mine.has(p.trainerId) && p.place !== 'box').map(p => p.species))].filter(s => s && hasSprite(s));
  }
  const stickerBtn = s => `<button type="button" class="ch-stk" data-sticker="${esc(s)}" title="${esc(s)}" aria-label="Send ${esc(s)} sticker">${avatar({ species: s, label: s, bg: '#6b7380', cls: 'sm' })}</button>`;
  function stickerGrid() {
    const q = state.find.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    const team = teamSpecies();
    const all = dex || [];
    if (!q) {
      const rest = all.filter(s => !team.includes(s));
      return (team.length ? `<p class="ch-pk-h">Your team</p><div class="ch-grid stk">${team.map(stickerBtn).join('')}</div>` : '')
        + (dex === null ? '<p class="small muted">Loading…</p>'
          : rest.length ? `<p class="ch-pk-h">Every Pokemon</p><div class="ch-grid stk">${rest.map(stickerBtn).join('')}</div>`
          : team.length ? '' : '<p class="small muted">No Pokemon with a sprite yet. Once the campaign has rules data, every species with art shows here.</p>');
    }
    const hits = [...new Set([...team, ...all])].filter(s => s.toLowerCase().replace(/[^a-z0-9]/g, '').includes(q));
    return hits.length ? `<div class="ch-grid stk">${hits.slice(0, 120).map(stickerBtn).join('')}</div>` : '<p class="small muted">No Pokemon with a sprite matches that.</p>';
  }
  function emojiGrid() {
    const list = state.emojiTab === 'Recent' ? recentEmoji() : (EMOJI.find(([n]) => n === state.emojiTab) || EMOJI[0])[1];
    return `<div class="ch-grid emo">${list.map(e => `<button type="button" class="ch-emo" data-emoji="${esc(e)}" aria-label="${esc(e)}"${codeOf(e) ? ` title=":${esc(codeOf(e))}:"` : ''}>${esc(e)}</button>`).join('')}</div>`;
  }
  function drawPicker() {
    const box = $('.ch-picker');
    root.querySelectorAll('.ch-pick').forEach(b => { const on = b.dataset.pick === state.picker; b.classList.toggle('on', on); b.setAttribute('aria-expanded', on); });
    box.hidden = !state.picker;
    if (!state.picker) { box.innerHTML = ''; return; }
    if (state.picker === 'emoji') {
      const tabs = [...(recentEmoji().length ? ['Recent'] : []), ...EMOJI.map(([n]) => n)];
      if (!tabs.includes(state.emojiTab)) state.emojiTab = tabs[0];
      box.innerHTML = `<div class="chips ch-pk-tabs" role="group" aria-label="Emoji groups">${tabs.map(t => `<button type="button" class="chip ${t === state.emojiTab ? 'on' : ''}" data-etab="${esc(t)}">${esc(t)}</button>`).join('')}</div>
        <div class="ch-pk-body">${emojiGrid()}</div>
        <label class="check small ch-faces"><input type="checkbox" class="ch-faces-on" ${state.faces ? 'checked' : ''}> Turn faces like :D and codes like :fire: into emoji as I type</label>`;
    } else {
      const focused = document.activeElement?.matches?.('.ch-find');
      box.innerHTML = `<input type="search" class="ch-find" placeholder="Find a Pokemon…" aria-label="Find a Pokemon sticker" value="${esc(state.find)}">
        <div class="ch-pk-body">${stickerGrid()}</div>`;
      if (focused) { const f = box.querySelector('.ch-find'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
      if (dex === null) loadDex().then(() => { if (state.picker === 'stickers') box.querySelector('.ch-pk-body').innerHTML = stickerGrid(); });
    }
  }
  function insertEmoji(e) {
    const input = $('.ch-input');
    const a = input.selectionStart ?? input.value.length, b = input.selectionEnd ?? a;
    if (input.value.length - (b - a) + e.length > input.maxLength) return;
    input.setRangeText(e, a, b, 'end');
    input.focus();
    grow();
    useEmoji(e);
  }

  async function send() {
    const input = $('.ch-input');
    let text = (state.faces ? convertLast(input.value.trimEnd(), at => kept.has(at)) : input.value).trim();
    if (!text) return;
    let kind = state.kind, emote = false;
    const cmd = text.match(/^\/(\w+)\s*([\s\S]*)$/);
    if (cmd) {
      const [, c, rest] = cmd;
      if (c === 'roll' || c === 'r') {
        const [expr, why = ''] = rest.split(/\s+for\s+/i);
        let terms;
        try { terms = parse(expr.trim()); } catch (e) {
          if (e instanceof DiceError) { toast(e.message, { error: true }); return; }
          throw e;
        }
        input.value = '';
        await camp.addRoll({ expr: formatExpr(terms), result: roll(terms), why: why.trim() });
        if (!state.rolls) toast('Rolled. Tick Rolls to see rolls in the chat.');
        return;
      }
      if (c === 'ooc') { kind = 'ooc'; text = rest.trim(); }
      else if (c === 'me') { kind = 'ic'; emote = true; text = rest.trim(); }
      else { toast(`There's no /${c}. Try /roll, /me or /ooc.`, { error: true }); return; }
      if (!text) return;
    }
    const msg = message(kind, { text, emote });
    if (!msg) return;
    if (emote && msg.as?.kind === 'narrator') msg.emote = false;
    input.value = ''; grow(); lastConv = null; kept.clear();
    try { await camp.addChat(msg); }
    catch (e) { console.error(e); toast(`The message wasn't sent: ${e.message || e}`, { error: true }); input.value = text; }
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.pick) {
      state.picker = state.picker === b.dataset.pick ? null : b.dataset.pick;
      drawPicker();
      if (state.picker === 'stickers') root.querySelector('.ch-find')?.focus();
    } else if (b.dataset.etab) {
      state.emojiTab = b.dataset.etab; drawPicker();
    } else if (b.dataset.emoji) {
      insertEmoji(b.dataset.emoji);
    } else if (b.dataset.sticker) {
      state.picker = null; drawPicker();
      await sendSticker(b.dataset.sticker);
      $('.ch-input')?.focus();
    } else if (b.dataset.show) {
      state.show = b.dataset.show;
      root.querySelectorAll('.ch-filter .chip').forEach(c => c.classList.toggle('on', c === b));
      feed.innerHTML = ''; drawFeed(); feed.scrollTop = feed.scrollHeight;
    } else if (b.matches('.load-older')) {
      state.loading = true; drawFeed();
      try {
        for (const c of olderColls()) await camp.loadOlder(c);
        // the rolls shown between them: back to the day the loaded chat now starts on
        const first = camp.chatMessages()[0];
        if (first?.gameDate) await camp.loadBackTo('rolls', first.gameDate, { max: 3 });
      }
      catch (err) { console.error(err); toast(`Couldn't load older messages: ${err.message || err}`, { error: true }); }
      state.loading = false; drawFeed();
    } else if (b.matches('.ch-del')) {
      if (await confirmBox('Delete message', 'Delete this message for everyone? It can\'t be brought back.', { yes: 'Delete', danger: true })) {
        camp.data.get(b.dataset.coll)?.delete(b.dataset.id); camp.emit(b.dataset.coll);
        await camp.backend.remove(camp.id, b.dataset.coll, b.dataset.id);
      }
    }
  });
  root.addEventListener('submit', e => { e.preventDefault(); send(); });
  /** The message box grows with what's typed, like a phone's, up to a few lines. */
  function grow() {
    const t = $('.ch-input');
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight + 2, 140)}px`;
    t.style.overflowY = t.scrollHeight > 140 ? 'auto' : 'hidden';
  }
  // faces and :codes: turning into emoji as they're typed. lastConv is the last one turned, so a
  // Backspace straight after can put the text back; kept holds where that happened, so sending
  // doesn't turn it again.
  let lastConv = null;
  const kept = new Set();
  function convertInput(t, e) {
    lastConv = null;
    if (!state.faces || e.isComposing || !/^insert(Text|LineBreak)$/.test(e.inputType || '') || t.selectionStart !== t.selectionEnd) return;
    const r = convertSpan(t.value, t.selectionStart - Math.max(1, e.data?.length || 0), t.selectionStart);
    if (!r) return;
    t.value = r.text;
    t.setSelectionRange(r.caret, r.caret);
    if (r.last) lastConv = { start: r.last.start, caret: r.caret, original: r.last.original, now: r.text.slice(r.last.start, r.caret) };
  }
  function undoConvert(t) {
    const c = lastConv;
    lastConv = null;
    if (!c || t.selectionStart !== c.caret || t.selectionEnd !== c.caret || t.value.slice(c.start, c.caret) !== c.now) return false;
    t.setRangeText(c.original, c.start, c.caret, 'end');
    kept.add(c.start);
    grow();
    return true;
  }
  root.addEventListener('input', e => {
    if (e.target.matches('.ch-input')) { convertInput(e.target, e); if (!e.target.value) kept.clear(); grow(); }
    if (e.target.matches('.ch-find')) { state.find = e.target.value; root.querySelector('.ch-pk-body').innerHTML = stickerGrid(); }
  });
  root.addEventListener('keydown', e => {
    if (e.target.matches('.ch-input') && e.key !== 'Shift') {
      if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.metaKey && undoConvert(e.target)) { e.preventDefault(); return; }
      if (e.key !== 'Backspace') lastConv = e.key.length === 1 || e.key === 'Enter' ? lastConv : null;
    }
    if (e.key === 'Escape' && state.picker) { e.preventDefault(); e.stopPropagation(); state.picker = null; drawPicker(); $('.ch-input')?.focus(); return; }
    if (e.target.matches('.ch-input') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  root.addEventListener('change', e => {
    const t = e.target;
    if (t.name === 'kind') { state.kind = t.value; savePrefs(); drawComposer(); $('.ch-input').focus(); }
    else if (t.matches('.ch-as')) { state.as = t.value; savePrefs(); $('.ch-name').hidden = t.value !== 'name'; if (t.value === 'name') $('.ch-name').focus(); }
    else if (t.matches('.ch-to')) { state.to = t.value; t.classList.toggle('on', !!t.value); }
    else if (t.matches('.ch-rolls')) { state.rolls = t.checked; savePrefs(); drawFeed(); }
    else if (t.matches('.ch-faces-on')) { state.faces = t.checked; savePrefs(); }
  });

  drawFeed();
  drawComposer();
  feed.scrollTop = feed.scrollHeight;
  setTimeout(() => $('.ch-input')?.focus(), 0);
  return {
    update(coll) {
      if (coll === 'chat' || coll === 'rolls' || coll.startsWith('private_') || coll.startsWith('whispers_')) drawFeed();
      else if (['trainers', 'pokemon', 'npcs', 'gm_npcs', 'campaigns'].includes(coll)) { drawComposer(); if (state.picker === 'stickers') drawPicker(); }
      else if (coll === 'rules') { dex = null; if (state.picker === 'stickers') drawPicker(); }
    },
  };
}
