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
