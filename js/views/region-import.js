// Importing a region file into a campaign that already has one (the owner, from the campaign's page).
// The merge rules are in region.js (mergeImport): what the campaign has is kept, with only its
// empty fields filled in, and anything new comes in as it would in a new campaign.
import { esc, modal, toast, reportError } from '../ui.js';
import { mergeImport, saveMerge } from '../region.js';
import { visibleList } from '../store.js';

/** The collections the import reads and writes. */
export const REGION_COLLECTIONS = ['regions', 'biomes', 'locations', 'gm_locations', 'gm_notes', 'gm_lists', 'meta'];

/** Opens the import dialog for an open campaign. onClose runs however it closes. */
export function importRegionDialog(camp, { onClose } = {}) {
  const m = modal('Import a region file', `<form class="form">
    <p class="small">Pick a region file, such as tasmere-region.json. Regions and biomes you already have (by name),
      and places and routes (by name), are kept, with only their empty fields filled in from the file: nothing you've
      written, revealed or hidden changes. Anything new comes in as it would in a new campaign, with hidden places hidden.</p>
    <label>File <input type="file" name="file" accept=".json,application/json" required></label>
    <fieldset class="row wrap"><legend class="small">Bring in</legend>
      <label class="check"><input type="radio" name="what" value="all" checked> Everything</label>
      <label class="check"><input type="radio" name="what" value="biomes"> Regions and biomes only</label></fieldset>
    <label class="check"><input type="checkbox" name="replaceTravel"> Replace travel times you've already set with the file's</label>
    <div class="preview small"></div><p class="neg err" role="alert"></p>
    <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary" disabled>Import</button></div></form>`, { onClose });
  const form = m.el.querySelector('form');
  let data = null, recs = null;
  m.el.querySelector('.cancel').onclick = m.close;
  const preview = () => {
    const err = form.querySelector('.err'), pv = form.querySelector('.preview'), go = form.querySelector('button.primary');
    err.textContent = ''; pv.textContent = ''; go.disabled = true; recs = null;
    if (!data) return;
    try {
      recs = mergeImport(data, {
        regions: camp.all('regions'), biomes: camp.all('biomes'), places: visibleList(camp, 'locations'),
        gmNote: id => camp.get('gm_notes', id), gmList: id => camp.get('gm_lists', id),
        restricted: camp.get('meta', 'restricted')?.list || [],
      }, { what: form.what.value, replaceTravel: form.replaceTravel.checked });
      const c = recs.counts;
      const bits = [c.regions && `${c.regions} regions`, c.biomes && `${c.biomes} biomes`, c.places && `${c.places} places${c.hidden ? ` (${c.hidden} hidden)` : ''}`].filter(Boolean);
      pv.innerHTML = `<p>New: ${esc(bits.join(', ') || 'nothing')}.${c.filled ? ` ${esc(c.filled)} you already have get their empty fields filled.` : ''}${c.travel ? ` ${esc(c.travel)} routes get their travel time from the file.` : ''}${c.restricted ? ` ${esc(c.restricted)} more restricted Pokemon.` : ''}</p>`;
      go.disabled = !(c.regions + c.biomes + c.places + c.filled + c.restricted + recs.gmNotes.length);
      if (go.disabled) pv.innerHTML += '<p>Nothing new to import.</p>';
    } catch (e) { err.textContent = e.message || String(e); }
  };
  form.file.onchange = async () => {
    data = null;
    try { data = JSON.parse(await form.file.files[0].text()); } catch { form.querySelector('.err').textContent = "That file isn't JSON. Pick a region file, such as tasmere-region.json."; return; }
    preview();
  };
  form.addEventListener('change', e => { if (e.target.name !== 'file') preview(); });
  form.onsubmit = async e => {
    e.preventDefault();
    if (!recs) return;
    const go = form.querySelector('button.primary');
    go.disabled = true; go.textContent = 'Importing…';
    try {
      await saveMerge(camp, recs, `Imported ${data.name || 'region'}`);
      toast(`Region imported into ${camp.record.name}: ${recs.counts.places} new places, ${recs.counts.filled} updated.`);
      m.close();
    } catch (err) { reportError(err); go.disabled = false; go.textContent = 'Import'; }
  };
  return m;
}
