// Rules reference data: the dex, moves, abilities, items, archetypes, apps and the Sage roll tables.
//
// None of it is published with the app. tools/build_data.py turns Rules/Data/*.md into
// App-Import/rules-data.json, and the campaign owner loads that file into each campaign
// (saveRulesFile). It is stored in the campaign's `rules` collection, one record per part, which
// only the campaign's members can read and only the owner can change (firestore.rules).
//
// load(camp) builds the searchable entries from the open campaign's records.

export const KINDS = {
  'pokemon-tasmere': { label: 'Pokemon', setting: 'tasmere' },
  'pokemon-standard': { label: 'Pokemon', setting: 'standard' },
  move: { label: 'Move' },
  ability: { label: 'Ability' },
  'item-tasmere': { label: 'Item', setting: 'tasmere' },
  'item-standard': { label: 'Item', setting: 'standard' },
  archetype: { label: 'Archetype' },
  app: { label: 'App' },
  definition: { label: 'Definition' },
  table: { label: 'Table' },   // the RPG Sage roll tables (encounters and loot), one row per result
  rule: { label: 'Rule' },     // a section of a rule chapter (Rules/01 to 14): its heading and text
};

/**
 * A link that opens the Rules panel at one section of the rule chapters, such as
 * rulesLink('Honour'). `name` is the section's heading; `text` is what the link says.
 */
export const rulesLink = (name, text = 'Rules', cls = '') =>
  `<a class="rules-link ${cls}" href="#lookup/Rule:${encodeURIComponent(name)}" title="${name.replace(/[&<>"]/g, '')}: open the rule">${text}</a>`;

// Filter chips on the lookup screen, by label
export const FILTERS = ['Rule', 'Pokemon', 'Move', 'Ability', 'Item', 'Archetype', 'App', 'Definition', 'Table'];

export class NoRulesError extends Error {
  constructor() { super("This campaign has no rules data yet."); }
}

/** Which Pokedex and item list the campaign uses: 'standard' or 'tasmere'. */
export const settingOf = camp => camp.record.config?.dex || (camp.record.setting === 'standard' ? 'standard' : 'tasmere');

/** The build date and file list of a campaign's rules data, or null if it has none. */
export function rulesInfo(camp) {
  return camp.get('rules', 'manifest');
}

const cache = new Map(); // campaign id -> { stamp, data }

/** The campaign's rules as { built, entries }. Throws NoRulesError if none are loaded. */
export async function load(camp) {
  if (!camp) throw new NoRulesError();
  await (camp.need ? camp.need(['rules']) : camp.whenLoaded?.());
  const manifest = rulesInfo(camp);
  if (!manifest) throw new NoRulesError();
  const parts = camp.all('rules').filter(p => p.id !== 'manifest');
  const stamp = `${manifest.built}|${manifest.loaded}|${parts.length}`;
  const hit = cache.get(camp.id);
  if (hit?.stamp === stamp) return hit.data;

  const entries = [];
  for (const file of parts.sort((a, b) => a.file.localeCompare(b.file) || a.part - b.part)) {
    const meta = KINDS[file.kind] || { label: file.kind };
    for (const t of file.tables) {
      const nameCol = t.columns[0];
      for (const row of t.rows) {
        const name = row[nameCol];
        entries.push({
          kind: file.kind, label: meta.label, setting: meta.setting || null,
          section: t.section, source: file.source, name, row, columns: t.columns,
          key: name.toLowerCase(),
          text: Object.values(row).join(' \n ').toLowerCase(),
        });
      }
    }
  }
  const missing = manifest.files.filter(f => !parts.some(p => p.file === f.file && p.part === f.parts));
  const data = { built: manifest.built, entries, incomplete: missing.length > 0 };
  cache.set(camp.id, { stamp, data });
  return data;
}

/** Checks a rules-data.json file. Returns its build date and counts, or throws a readable error. */
export function checkRulesFile(file) {
  if (file?.app !== 'tasmere-companion' || file?.kind !== 'rules-data' || !Array.isArray(file.parts)) {
    throw new Error("That file isn't rules data. Pick App-Import/rules-data.json (made by tools/build_data.py).");
  }
  const rows = file.files.reduce((n, f) => n + f.rows, 0);
  return { built: file.built, files: file.files.length, rows };
}

/** Loads a rules-data.json file into a campaign, replacing any rules data it had. */
export async function saveRulesFile(camp, file) {
  checkRulesFile(file);
  const old = camp.all('rules').map(p => p.id);
  const keep = new Set(file.parts.map(p => p.id));
  const stale = old.filter(id => id !== 'manifest' && !keep.has(id));
  if (stale.length) await camp.delMany('rules', stale);
  const manifest = { id: 'manifest', built: file.built, loaded: Date.now(), files: file.files };
  await camp.putMany('rules', [...file.parts, manifest], `Loaded the rules data (built ${file.built})`);
  await camp.backend.updateCampaign(camp.id, { rulesBuilt: file.built });
  cache.delete(camp.id);
}

/**
 * Searches entries. Names that start with the query come first, then names that contain it,
 * then entries whose other text contains it. `setting` hides the other setting's dex and items.
 */
export function search(data, query, { label = null, setting = null, limit = 60 } = {}) {
  const q = query.trim().toLowerCase();
  const pool = data.entries.filter(e =>
    (!label || e.label === label) && (!setting || !e.setting || e.setting === setting));
  if (!q) return pool.slice(0, limit);
  const starts = [], contains = [], inText = [];
  for (const e of pool) {
    if (e.key.startsWith(q)) starts.push(e);
    else if (e.key.includes(q)) contains.push(e);
    else if (e.text.includes(q)) inText.push(e);
  }
  const byName = (a, b) => a.key.localeCompare(b.key);
  return [...starts.sort(byName), ...contains.sort(byName), ...inText].slice(0, limit);
}
