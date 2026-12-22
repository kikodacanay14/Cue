/* CUE-2026-10-22. Image batches (Kiko 22 Oct 03:03Z, specs/image-batches.md): "more coming" (or the More coming chip) holds
 * the files and text of several messages for one task, and Done sends them as one message. Plain code, no AI call until Done.
 * One batch per box: the main chat ('main') or a thread (its task id). Each is a script property, so a reload keeps it;
 * a batch untouched for 2 hours is dropped with a line in the chat.
 * PERSONAL-HELD-2026-12-23: the files themselves stay in Kiko's page until Done, so a receipt never reaches Drive before its words are
 * known. Cue holds each one's key, name and size only. A reload loses the files, and the page then asks for them again. An entry with an
 * id is one an older page had already put in Drive "Cue uploads" (cueUpload). */

const CUE_BATCH_KEY_ = 'CUE_BATCH:', CUE_BATCH_HOURS_ = 2, CUE_BATCH_TEXT_ = 5000;   // one property per box (9 KB each)

function cueBatchBox_(ref) { return /^cue-[0-9A-Za-z-]{6,40}$/.test(String(ref || '')) ? String(ref) : 'main'; }
/** All open batches by box, after dropping the stale ones. */
function cueBatchAll_() {
  const props = PropertiesService.getScriptProperties().getProperties(), all = {}, old = cueNow_() - CUE_BATCH_HOURS_ * 3600000;
  Object.keys(props).filter(p => p.indexOf(CUE_BATCH_KEY_) === 0).forEach(p => {
    const k = p.slice(CUE_BATCH_KEY_.length); let b = null; try { b = JSON.parse(props[p]); } catch (e) { b = null; }
    if (b && b.touched > old) { all[k] = b; return; }
    const n = ((b && b.files) || []).length;
    cueChat_('Cue', 'Dropped the batch of ' + n + ' file' + (n === 1 ? '' : 's') + ' I was holding: nothing was added for ' + CUE_BATCH_HOURS_
      + ' hours. Nothing was sent. Attach them again with "more coming" to start over.', k === 'main' ? '' : k);
    cueBatchSave_(k, null);
  });
  return all;
}
function cueBatchSave_(k, b) {
  const p = PropertiesService.getScriptProperties();
  if (b) p.setProperty(CUE_BATCH_KEY_ + k, JSON.stringify(b)); else p.deleteProperty(CUE_BATCH_KEY_ + k);
}
/** What the page shows: per box, the count line and whether Cue asked what to do. */
function cueBatchView_(all) {
  const out = {};
  Object.keys(all).forEach(k => { const b = all[k], size = b.files.reduce((n, f) => n + (f.size || 0), 0);
    out[k] = { count: b.files.length, msgs: b.msgs, mb: Math.round(size / 104857.6) / 10, texts: b.texts.length, asked: !!b.asked };
    const held = b.files.filter(f => f.key).map(f => ({ key: f.key, name: f.name })); if (held.length) out[k].held = held; });   // the page checks it still has these
  return out;
}
function cueBatchNew_() { const now = cueNow_(); return { files: [], texts: [], msgs: 0, started: now, touched: now, asked: false }; }

/** The More coming chip with nothing attached yet: open an empty batch in this box. */
function cueBatchStart(ref) {
  cueOwner_();
  return cueLocked_(() => { const all = cueBatchAll_(), k = cueBatchBox_(ref); if (!all[k]) { all[k] = cueBatchNew_(); cueBatchSave_(k, all[k]); } return cueBatchView_(all); });
}
/** One message of the batch: its text (without "more coming") and its files, [{ key, name, type, size }] held in the page or [{ id }] uploaded by an older page. */
function cueBatchAdd(ref, text, files) {
  cueOwner_();
  const t = String(text || '').trim(), list = (Array.isArray(files) ? files : []).filter(f => f && (f.id || f.key));
  const folder = list.some(f => f.id) ? cueUploads_() : '', got = list.map(f => f.id ? cueFileKnown_(f.id, folder) : cueBatchHeld_(f));   // Drive calls outside the lock
  return cueLocked_(() => {
    const all = cueBatchAll_(), k = cueBatchBox_(ref), b = all[k] || cueBatchNew_();
    const fresh = got.filter(f => !b.files.some(x => f.id ? x.id === f.id : x.key === f.key));
    const size = b.files.concat(fresh).reduce((n, f) => n + (f.size || 0), 0);
    if (b.files.length + fresh.length > CUE_FILES_MAX_.count) throw new Error('That is the most for one task (' + CUE_FILES_MAX_.count + ' files). '
      + 'I am holding ' + b.files.length + '. Say done, or Cancel.');
    if (size > CUE_FILES_MAX_.total) throw new Error('That is the most for one task (' + (CUE_FILES_MAX_.total / 1048576) + ' MB). '
      + 'I am holding ' + b.files.length + ' files. Say done, or Cancel.');
    if (b.texts.join('').length + t.length > CUE_BATCH_TEXT_) throw new Error('That is more text than a batch can hold (' + CUE_BATCH_TEXT_
      + ' characters). Send the files now, then put the long text in your last message, after "done".');
    b.files = b.files.concat(fresh.map(f => Object.assign(f.id ? { id: f.id } : { key: f.key }, { name: cueStr_(f.name, 60), size: f.size }))); if (t) { b.texts.push(t); b.asked = false; }
    b.msgs++; b.touched = cueNow_(); all[k] = b; cueBatchSave_(k, b);
    return cueBatchView_(all);
  });
}
/** A file that stays in the page: its key, name and size, with the same checks as an upload (cueBlob_). */
function cueBatchHeld_(f) {
  const name = String(f.name || 'file').replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 120), size = Number(f.size) || 0;
  if (!/^[a-z0-9]{8,40}$/.test(String(f.key))) throw new Error(name + ' could not be held. Attach it again.');
  if (!CUE_FILE_TYPES_[f.type]) throw new Error(name + ': Cue reads photos (JPG, PNG, WebP, GIF), PDFs and text files. Save it as a PDF or JPG first.');
  if (size > CUE_FILES_MAX_.each) throw new Error(name + ' is over 10 MB.');
  return { key: String(f.key), name, size };
}
/** Done. extra = text after "done", or Kiko's answer to "What should I do with these files?". With no text at all, Cue asks once and keeps the batch.
 * Returns { ask, count, batches } or { text, files: [{key or id, name}], count, batches }; the page then sends it as one message. */
function cueBatchTake(ref, extra) {
  cueOwner_();
  const x = String(extra || '').trim();
  return cueLocked_(() => {
    const all = cueBatchAll_(), k = cueBatchBox_(ref), b = all[k];
    if (!b) throw new Error('No batch is open here. Attach the files and say "more coming" to start one.');
    const texts = b.texts.concat(x ? [x] : []);
    if (!texts.length && b.files.length) { b.asked = true; b.touched = cueNow_(); cueBatchSave_(k, b); return { ask: true, count: b.files.length, batches: cueBatchView_(all) }; }
    if (!texts.length) throw new Error('Nothing is held yet. Attach files, or Cancel.');
    delete all[k]; cueBatchSave_(k, null);
    return { text: texts.join('\n\n'), files: b.files.map(f => f.id ? { id: f.id, name: f.name } : { key: f.key, name: f.name }), count: b.files.length, batches: cueBatchView_(all) };
  });
}
/** Cancel: drop the held list. Nothing went to any AI, and nothing was uploaded. */
function cueBatchCancel(ref) {
  cueOwner_();
  return cueLocked_(() => { const all = cueBatchAll_(), k = cueBatchBox_(ref), n = all[k] ? all[k].files.length : 0; delete all[k]; cueBatchSave_(k, null);
    return { dropped: n, batches: cueBatchView_(all) }; });
}
