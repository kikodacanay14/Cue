// Part of test/cue.test.js. Feature: AGENT-TOOLS-R2-2026-12-15 (CueAgentDrafts.gs, IndexCards.html). Kiko's card "Approve, build Round 2"
// (15 Dec 2026 17:25:15Z; CanvasWorkspace ADR-0289, rule R-AGT-12): an agent asks Kiko to award a supplier's quote. Kiko's Approve on the
// Cue card makes Canvas run its own Award with its checks; Send back and Reject change nothing in Canvas.
const awDraft = (n, o = {}) => agdDraft(n, Object.assign({ agent: 'Events agent', door: 'ChatGPT', type: 'supplier_award', type_label: 'Supplier award', project_id: 'S-12345678TE',
  project: 'Acme year-end party', item: 'SCP26-048-35', recipient: 'Lights Co', subject: 'Award Lights Co on SCP26-048-35, 42000', body: '',
  award: { scope_id: 'SCP26-048-35', entry_id: 'ENT-26-048-12', supplier: 'Lights Co', amount: 42000 } }, o));
const awAnswer = (a, st) => {
  const d = st.drafts.filter(x => x.draft_id === a.draft_id)[0];
  if (a.decision === 'save') Object.assign(d, { status: 'Saved', decided: '2026-12-15 19:00', reason: 'Awarded Lights Co (quote ENT-26-048-12) on SCP26-048-35' });
  else Object.assign(d, { status: { send_back: 'Sent back', reject: 'Rejected' }[a.decision], note: a.note || '' });
  return { ok: true, draft: Object.assign({}, d) };
};

test('AW1 an award draft is a card; Approve sends decision save once, with no lines and no email words; Send is refused', () => {
  const b = agdBox({ drafts: [awDraft(51)], answer: awAnswer });
  assert.strictEqual(b.t.ctx.cueAgdTick_(), 1);
  const s = b.reqs()[0];
  assert.strictEqual(s.agd.type, 'supplier_award'); assert.strictEqual(s.agd.award.entry_id, 'ENT-26-048-12'); assert.strictEqual(s.agd.award.amount, '42000');
  assert.throws(() => b.t.ctx.cueAgdDecide_(s.id, { decision: 'send' }), /approved, not sent/);
  assert.throws(() => b.t.ctx.cueAgdDecide_(s.id, { decision: 'save', lines: [] }), /no lines/);
  assert.strictEqual(b.st.decide.length, 0, 'nothing reached Canvas');
  const done = b.t.ctx.cueAgdDecide_(s.id, { decision: 'save' });
  assert.strictEqual(b.st.decide.length, 1);
  const a = JSON.parse(JSON.stringify(b.st.decide[0]));
  assert.strictEqual(a.decision, 'save'); assert.ok(!('lines' in a) && !('invoice' in a) && !('subject' in a) && !('body' in a), JSON.stringify(a));
  assert.strictEqual(bridgeCheck('agent_draft_decide', a), '');
  assert.strictEqual(done.status, 'Done');
  assert.ok(/Saved to Canvas\. Awarded Lights Co/.test(b.chat(s.id).join('\n')));
});

test('AW2 Send back and Reject reach Canvas as themselves; the lines say nothing was saved', () => {
  const b = agdBox({ drafts: [awDraft(51), awDraft(52, { item: 'SCP26-048-36' })], answer: awAnswer });
  b.t.ctx.cueAgdTick_();
  const [s1, s2] = b.reqs();
  b.t.ctx.cueAgdDecide_(s1.id, { decision: 'send_back', note: 'Use the cheaper quote.' });
  b.t.ctx.cueAgdDecide_(s2.id, { decision: 'reject' });
  deq(JSON.parse(JSON.stringify(b.st.decide.map(x => x.decision))), ['send_back', 'reject']);
  assert.strictEqual(b.t.ctx.cueAgdLine_({ type: 'supplier_award', status: 'Rejected' }), 'Rejected. Nothing was saved.');
  assert.strictEqual(b.t.ctx.cueAgdLine_({ type: 'supplier_award', status: 'Sending' }), 'Approved. Canvas is awarding the quote.');
});

test('AW3 the page: an award card shows project, scope, supplier, quote and amount, with Approve, Send back and Reject only', () => {
  const page = cuePage(), grab = name => { const a = page.indexOf('  function ' + name + '('); return page.slice(a, page.indexOf('\n  }\n', a) + 4); };
  const ctx = { editing: {}, agdLabel: x => x }; vm.createContext(ctx);
  vm.runInContext(grab('esc') + '\n' + page.match(/  var AGD_FROM = [^\n]*\n/)[0] + page.match(/  var AGD_PILL = [^\n]*\n[^\n]*\n/)[0] + grab('agdCardHtml') + grab('agdAwdHtml'), ctx);
  const b = agdBox({ drafts: [awDraft(51)] });
  b.t.ctx.cueAgdTick_();
  const v = JSON.parse(JSON.stringify(b.t.ctx.cueView_(b.reqs()[0])));
  const h = ctx.agdCardHtml(v);
  ['agd-save', 'agd-back', 'agd-reject'].forEach(a => assert.ok(h.indexOf('data-act="' + a + '"') >= 0, a));
  assert.ok(!/agd-send|agd-rewrite|data-act="edit"/.test(h) && />Approve</.test(h));
  assert.ok(/Award Lights Co/.test(h) && /SCP26-048-35/.test(h) && /ENT-26-048-12/.test(h) && /₱42,000\.00/.test(h) && /S-12345678TE/.test(h));
  const saved = Object.assign({}, v, { status: 'Done', agd: Object.assign({}, v.agd, { status: 'Saved', waiting: false, reason: 'Awarded Lights Co (quote ENT-26-048-12) on SCP26-048-35' }) });
  const hs = ctx.agdCardHtml(saved);
  assert.ok(/Awarded Lights Co/.test(hs) && !/data-act="agd-save"/.test(hs));
  assert.ok(page.indexOf("if (act === 'agd-save' && /^(supplier_award|paid_expense_fix|bank_change)$/.test(agdOf(id).type || ''))") >= 0);
});
