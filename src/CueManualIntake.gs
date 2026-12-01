const CUE_MI_STAGE_ = '1dqkCCi2PdiDYzcTjFDQQFHDT7d_2egiZgmnXJxaYXYvhDs3fbMq9wzaH';
const CUE_MI_LIVE_ = '1YfI_9bhIFaEntRVR8EPNSYFUH2ZmoLo-oqtkr8b-qTj-FbBgkpsExq5d';
const CUE_MI_BOOK_ = '1BYVoRfiOsDMEQhefnsH6m4K472vEeD7hADMtM-c9ino';
const CUE_MI_OWNER_ = 'kikodacanay@blankspaceevent.com';

function cueIntakeHash_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value)
    .map(b => (b & 255).toString(16).padStart(2, '0')).join('');
}

function cueManualIntake_(context, files) {
  const script = ScriptApp.getScriptId();
  if (script !== CUE_MI_STAGE_ && script !== CUE_MI_LIVE_) throw new Error('Manual intake is not configured for this Cue project.');
  if (!Array.isArray(files) || files.length !== 1) throw new Error('Attach one original document to @manual intake.');
  const file = files[0];
  if (!file || !file.name || !file.data || typeof file.data !== 'string') throw new Error('Attach the original document.');
  if (file.data.length > 4 * Math.ceil(10485760 / 3)) throw new Error('Email Intake accepts files up to 10 MB.');
  const bytes = Utilities.base64Decode(file.data);
  if (!bytes.length || bytes.length > 10485760) throw new Error('Attach a non-empty document up to 10 MB.');
  const mime = String(file.type || 'application/octet-stream').slice(0, 200);
  const name = String(file.name).slice(0, 255);
  const note = String(context || '').trim().slice(0, 4000);
  const digest = cueIntakeHash_(bytes);
  const job = 'mi_' + cueIntakeHash_(JSON.stringify([digest, name, mime, note])).slice(0,32);
  if (script === CUE_MI_LIVE_) {
    const out = cueLiveManualIntake_({job, digest, bytes, name, mime, note, data:file.data});
    cueChat_('Kiko', '@manual intake' + (note ? ' ' + note : '') + '\n📎 ' + name, '');
    cueChat_('Cue', out.reply, '');
    return out;
  }
  const book = SpreadsheetApp.openById('1VH59K6CFK9saQVMZsMf1UQdNTy9gqQz4bY39zLQ1AWc');
  const sheet = cueLocked_(() => {
    let sheet = book.getSheetByName(job);
    if (sheet && sheet.getRange('A1').getValue()) return sheet;
    if (!sheet) sheet = book.insertSheet(job);
    const chunks = file.data.match(/.{1,40000}/g);
    sheet.getRange(2, 1, chunks.length, 1).setValues(chunks.map(s => ['.' + s]));
    // User-supplied names and notes starting with "=" stay literal sheet values.
    const literal = s => s.startsWith('=') ? "'" + s : s;
    sheet.getRange(1, 1, 1, 5).setValues([['ready',literal(name),literal(mime),bytes.length,literal(note)]]);
    SpreadsheetApp.flush();
    return sheet;
  });
  const deadline = Date.now() + 150000;
  let reply = 'Email Intake is still processing ' + name + '. Resend the same document and context to check this submission.';
  let route = null;
  while (Date.now() < deadline) {
    const cell = sheet.getRange('F1').createTextFinder('{').findNext();
    if (!cell) { Utilities.sleep(2000); continue; }
    route = JSON.parse(cell.getValue());
    if (!['routed','review'].includes(route.status)) throw new Error('Email Intake could not route the document. Check the staging intake job ' + job + '.');
    reply = route.status === 'routed' ? name + ' routed to ' + String(route.receiver) + '.' : name + ' needs review in Email Intake.';
    if (route.purpose) reply += ' ' + String(route.purpose).slice(0,500);
    break;
  }
  cueChat_('Kiko', '@manual intake' + (note ? ' ' + note : '') + '\n📎 ' + name, '');
  cueChat_('Cue', reply, '');
  return {chat:true, suggest_intake:false, reply, intake_job:job, route};
}
