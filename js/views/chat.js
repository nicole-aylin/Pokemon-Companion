// Scene chat (feature 41): in character (IC) and out of character (OOC) messages, whispers between
// a player and the owner, and the roll log's rolls between them. Opens from the header's Chat
// button. On a wide screen it is a panel at the side that stays open between screens.
//
// chat/{id} or private_<player email>/{id} (a whisper, marked _chat)
//   { kind: 'ic'|'ooc', text, as: { kind: 'trainer'|'pokemon'|'npc'|'narrator'|'name', ref, name },
//     emote (a /me action), to (whisper: the other person's email), by, byName, at, gameDate }
//
// Messages are append-only (firestore.rules): nobody edits one, and only the owner can delete one.
import { esc, md, toast, confirmBox, when } from '../ui.js';
import { parse, roll, formatExpr, DiceError } from '../dice.js';
import { shortDate } from '../days.js';
import { CHAT_LIMIT } from '../store.js';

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
  const state = { show: 'all', rolls: saved.rolls ?? true, kind: saved.kind || 'ic', as: saved.as || '', to: '', older: true, loading: false };
  const savePrefs = () => localStorage.setItem(PREFS, JSON.stringify({ rolls: state.rolls, kind: state.kind, as: state.as }));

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
  function msgHtml(m) {
    const ic = m.kind === 'ic';
    const whisper = m._chat;
    const cls = ['ch-msg', ic ? 'ic' : 'ooc', whisper ? 'whisper' : '', m.by === me ? 'mine' : '', m.emote ? 'emote' : '', m.as?.kind === 'narrator' ? 'narrator' : ''].join(' ');
    const wh = whisper ? `<span class="ch-tag wh">${m.by === me ? `Whisper to ${esc(playerName(m.to))}` : 'Whisper to you'}</span>` : '';
    const player = ic && m.as?.kind !== 'narrator' ? `<span class="ch-player">${esc(String(m.byName || m.by || '').split(' ')[0])}</span>` : '';
    const del = camp.isOwner ? `<button class="icon ch-del" data-id="${esc(m.id)}" data-coll="${esc(m.coll)}" aria-label="Delete this message" title="Delete">×</button>` : '';
    const body = m.emote ? `<em>${speaker(m)} ${md(m.text)}</em>` : md(m.text);
    if (m.as?.kind === 'narrator') return `<li class="${cls}">${wh}<div class="ch-text">${md(m.text)}</div><span class="ch-meta">${esc(when(m.at))}${del}</span></li>`;
    return `<li class="${cls}">
      <div class="ch-head">${m.emote ? '' : `<strong class="ch-who">${speaker(m)}</strong>`}${ic ? '' : '<span class="ch-tag">OOC</span>'}${wh}${player}<span class="spacer"></span><span class="ch-meta">${esc(when(m.at))}</span>${del}</div>
      <div class="ch-text">${body}</div></li>`;
  }
  function rollHtml(r) {
    return `<li class="ch-roll"><span class="ch-die" aria-hidden="true">⚄</span><span class="grow"><strong>${esc(String(r.byName || r.by || '').split(' ')[0])}</strong> rolled ${esc(r.expr || '')}${r.why ? ` · ${esc(r.why)}` : ''}</span><strong class="ch-total">${esc(r.result?.total ?? '')}</strong></li>`;
  }

  function feedHtml() {
    const items = feedItems();
    let day = null;
    const out = [];
    for (const it of items) {
      if (it.gameDate && it.gameDate !== day) { day = it.gameDate; out.push(`<li class="ch-day"><span>${esc(shortDate(day))}</span></li>`); }
      out.push(it.t === 'msg' ? msgHtml(it.m) : rollHtml(it.r));
    }
    const older = state.older && camp.all('chat').length >= CHAT_LIMIT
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
      <div class="ch-send"><textarea class="ch-input" rows="2" maxlength="2000" placeholder="${state.kind === 'ic' ? 'Say something in character… /me for an action' : 'Talk out of character… /roll d8! + 2 for a roll'}" aria-label="Message"></textarea>
        <button class="primary ch-go">Send</button></div>
      <p class="small muted ch-help">Enter sends, Shift+Enter starts a new line. <code>/roll d8! + 2 for Ember</code> rolls · <code>/me ducks</code> acts · <code>/ooc</code> sends one OOC line.</p>
    </form>`;
  }

  // ---------------------------------------------------------------- drawing
  root.innerHTML = `<div class="ch-pop">
    <div class="chips ch-filter" role="group" aria-label="Show">
      ${[['all', 'All'], ['ic', 'In character'], ['ooc', 'Out of character'], ['whispers', 'Whispers']].map(([k, l]) => `<button class="chip ${state.show === k ? 'on' : ''}" data-show="${k}">${l}</button>`).join('')}
      <span class="spacer"></span><label class="check small"><input type="checkbox" class="ch-rolls" ${state.rolls ? 'checked' : ''}> Rolls</label></div>
    <ol class="plain ch-feed" aria-live="polite"></ol>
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
  }

  // ---------------------------------------------------------------- sending
  async function send() {
    const input = $('.ch-input');
    let text = input.value.trim();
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
    const msg = { kind, text, emote, to: state.to || null };
    if (kind === 'ic') {
      const v = voices().find(x => x.key === state.as);
      if (!v) { toast('Make a trainer first, so you have someone to speak as.', { error: true }); return; }
      const name = v.kind === 'name' ? $('.ch-name').value.trim() : v.name;
      if (!name) { toast('Type the name to speak as.', { error: true }); $('.ch-name').focus(); return; }
      msg.as = { kind: v.kind, ref: v.ref, name };
      if (emote && v.kind === 'narrator') msg.emote = false;
    }
    input.value = '';
    try { await camp.addChat(msg); }
    catch (e) { console.error(e); toast(`The message wasn't sent: ${e.message || e}`, { error: true }); input.value = text; }
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.show) {
      state.show = b.dataset.show;
      root.querySelectorAll('.ch-filter .chip').forEach(c => c.classList.toggle('on', c === b));
      feed.innerHTML = ''; drawFeed(); feed.scrollTop = feed.scrollHeight;
    } else if (b.matches('.load-older')) {
      state.loading = true; drawFeed();
      try { const n = await camp.loadOlder('chat'); if (!n) state.older = false; }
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
  root.addEventListener('keydown', e => {
    if (e.target.matches('.ch-input') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  root.addEventListener('change', e => {
    const t = e.target;
    if (t.name === 'kind') { state.kind = t.value; savePrefs(); drawComposer(); $('.ch-input').focus(); }
    else if (t.matches('.ch-as')) { state.as = t.value; savePrefs(); $('.ch-name').hidden = t.value !== 'name'; if (t.value === 'name') $('.ch-name').focus(); }
    else if (t.matches('.ch-to')) { state.to = t.value; t.classList.toggle('on', !!t.value); }
    else if (t.matches('.ch-rolls')) { state.rolls = t.checked; savePrefs(); drawFeed(); }
  });

  drawFeed();
  drawComposer();
  feed.scrollTop = feed.scrollHeight;
  setTimeout(() => $('.ch-input')?.focus(), 0);
  return {
    update(coll) {
      if (coll === 'chat' || coll === 'rolls' || coll.startsWith('private_')) drawFeed();
      else if (['trainers', 'pokemon', 'npcs', 'gm_npcs', 'campaigns'].includes(coll)) drawComposer();
    },
  };
}
