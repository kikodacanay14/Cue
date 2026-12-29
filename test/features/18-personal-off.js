// Part of test/cue.test.js, loaded in file-name order into one shared scope. Feature: personal expense switched off.
/* ---------- PERSONAL-OFF-2026-12-18 (CuePersonal.gs CUE_PE_OFF_) ---------- */
test('PO1 personal expense is off: Kiko is sent to Dot, no AI call, no Drive upload, no task, no row', () => {
  const t = sandbox({ props: { CUE_PERSONAL_FOLDER: 'pe-folder' }, allow: [] });
  assert.strictEqual(t.ctx.CUE_PE_OFF_, true, 'off by default');
  const before = t.tabs.Requests.rows.length;
  const r = t.ctx.cueSend('personal expense, lunch today', [PE_PNG], '');
  assert.strictEqual(r.personal_off, true); assert.strictEqual(r.chat, true); assert.ok(!r.request_id, 'no task started');
  assert.strictEqual(t.log.gpt.length, 0); assert.strictEqual(t.log.claude.length, 0);
  assert.ok(!(t.log.drive || []).some(x => /^post /.test(x)), 'nothing uploaded to Drive');
  assert.strictEqual(t.tabs.Requests.rows.length, before, 'no request row');
  assert.ok(t.tabs.Chat.rows.some(r => /Send this to Dot/.test(r[2]) && /saved nothing/.test(r[2])));
  assert.ok(t.tabs.Chat.rows.some(r => /lunch today/.test(r[2]) && /lunch\.png/.test(r[2])), 'Kiko\'s line is kept, file named only');
});
test('PO2 personal expense is off: run, approve and the proof folder refuse, so no old card can save', () => {
  const t = sandbox({ allow: [] });
  assert.throws(() => t.ctx.cuePersonalApprove_('cue-20261021030000-0001', {}), /no longer records personal expenses/);
  assert.throws(() => t.ctx.cuePersonalRun_({ stage: 'GPT reading', files: [] }, () => {}), /no longer records personal expenses/);
  assert.throws(() => t.ctx.cuePeFolder_(), /no longer records personal expenses/);
});
test('PO3 project expense words still route as before (the personal route only answers personal words)', () => {
  const t = sandbox({ allow: [] });
  assert.strictEqual(t.ctx.cueIsPersonal_('Hi BSE, we need an LED wall for our personal assistant summit'), false);
  assert.strictEqual(t.ctx.cueIsPersonal_('record this as personal please'), true);
});

// PERSONAL-OFF-2026-12-23 (QA 3:14 AM, PR 559): the page put the receipt in Drive before the server said "saved nothing". These run the
// page's own send, upload and batch code against the server code, so the order of the calls is the real one.
function poPage(o) {
  const t = sandbox(Object.assign({ allow: [] }, o)), page = cuePage(), box = { value: '' }, tbox = { value: '' };
  const cut = (a, b) => { const i = page.indexOf(a), j = page.indexOf(b, i); assert.ok(i > 0 && j > i, a); return page.slice(i, j); };
  const ui = { state: { batches: {} }, pending: [], outbox: [], running: {}, lastTalk: '', replyTo: '', replyQ: null, fileHost: 'files', reading: 0, PHONE: true, shown: [], errs: [], held: {}, expRoute: {},
    byId: () => ({}), tagMatch: () => null, tagErr: () => {}, renderFiles: () => {}, renderChat: () => {}, renderBatch: () => {}, setReply: () => {}, refresh: f => f && f(), hostFiles: h => { ui.fileHost = h; }, unbox: () => {},
    addLocal: (w, x) => ui.shown.push(x), alertErr: e => ui.errs.push(String((e && e.message) || e)), agmMid: () => '', agmKeep: () => {}, memPaste: () => false, CV_SAY: /^$/, CHATS_RE: /^$/,
    $: id => id === 'box' ? box : id === 'tbox' ? tbox : { hidden: false },
    call: (fn, args, ok, bad) => { ui.calls.push(fn); let r; try { r = t.ctx[fn].apply(null, args); } catch (e) { return bad(e); } ok && ok(r); }, calls: [] };
  ui.EXP_RE = new RegExp(page.match(/EXP_RE = \/(.+?)\/i;/)[1], 'i');
  vm.createContext(ui);
  vm.runInContext(cut('  function sendFrom(', '  function renderBatch(') + cut('  function send(t, files', '  // AGENT-REPLIES-2026-11-14 (Codex review on Cue PR #386): one id per message')
    + cut('  // PERSONAL-OFF-2026-12-23', '  // Files go up one call each') + cut('  function restoreReply(', '  // Enter sends; Shift+Enter'), ui);
  const say = (text, files, ref) => { const b = ref ? tbox : box; b.value = text; ui.pending = (files || []).slice(); ui.fileHost = ref ? 'tfiles' : 'files'; ui.sendFrom(b, ui.fileHost, ref || ''); };
  const last = () => t.tabs.Chat.rows[t.tabs.Chat.rows.length - 1][2], drive = () => (t.log.drive || []).filter(x => !/^get /.test(x));
  return Object.assign(t, { ui, box, tbox, say, last, writes: drive });
}
test('PO4 page: a personal receipt in the main chat is never uploaded, alone or with "more coming", and the reply is true', () => {
  ['personal expense, lunch today', 'record this as personal', 'personal expense, more coming'].forEach(text => {
    const p = poPage(); p.say(text, [PE_PNG]);
    deq([p.ui.errs, p.ui.calls, p.writes()], [[], ['cueSend'], []], text);
    assert.ok(/Send this to Dot.*saved nothing: no file, no row/.test(p.last()), p.last());
    assert.ok(p.tabs.Chat.rows.some(r => /lunch\.png/.test(r[2])), 'the file is named only');
  });
  const page = cuePage(), re = n => page.match(new RegExp(n + ' = (/.*/i)[,;]'))[1], t = sandbox({ allow: [] });
  deq([re('PE_RE'), re('ADDP_RE')], [vm.runInContext('String(CUE_PE_RE_)', t.ctx), vm.runInContext('String(CUE_ADD_PROJECT_RE_)', t.ctx)], 'the page and the server use the same words');
});
test('PO5 page: other messages with files still upload first (a project with "personal" in its name, an intake, a slash command)', () => {
  ['add project for Personal Collection, brief attached', 'New event for our client, the brief is attached', '/intake personal expenses expo brief'].forEach(text => {
    const p = poPage(); p.say(text, [PE_PNG]); assert.strictEqual(p.ui.calls[0], 'cueUpload', text);
  });
});
test('PO6 server: one receipt an older page had already uploaded goes to the Drive trash, and Cue names it', () => {
  const t = sandbox({ allow: [] }), f = t.ctx.cueUpload(PE_PNG), r = t.ctx.cueSend('personal expense', [{ id: f.id, name: f.name }], '');
  assert.strictEqual(t.drive.meta[f.id].trashed, true);
  assert.ok(/No row was saved\. Cue had already uploaded lunch\.png; it is now in your Drive trash\./.test(r.reply), r.reply);
  assert.strictEqual(t.ctx.cueSend('personal expense', [{ id: f.id, name: f.name }], '').reply, r.reply, 'the same message sent twice gives the same answer');
});
test('PO7 server: a file that cannot be removed is named, never "saved nothing"; a file Cue did not upload is left alone', () => {
  const b = sandbox({ allow: [], trashFails: true }), f = b.ctx.cueUpload(PE_PNG), x = b.ctx.cueSend('personal expense', [{ id: f.id, name: f.name }], '').reply;
  assert.ok(/could not remove lunch\.png from Cue uploads/.test(x) && !/saved nothing/.test(x), x);
  const t = sandbox({ allow: [] }), r = t.ctx.cueSend('personal expense', [{ id: 'not-ours', name: 'x.pdf' }], '');
  assert.ok(/could not remove x\.pdf/.test(r.reply)); assert.ok(!(t.log.drive || []).some(x => /^patch /.test(x)), 'no change to a file that is not Cue\'s');
});
