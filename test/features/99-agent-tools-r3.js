// Part of test/cue.test.js. Feature: AGENT-TOOLS-R3-2026-12-15 (CueAgentDrafts.gs, IndexCards.html). Kiko's card "Approve, build Round 3"
// (15 Dec 2026 18:09:20Z; CanvasWorkspace ADR-0292, rules R-AGT-13 to R-AGT-16): an agent asks Kiko to fix a paid payment request or to
// change bank details on file. Kiko's Approve makes Canvas save it; Send back and Reject change nothing. The bank card shows the full new
// number only while it waits for Kiko.
const pfDraft = (n, o = {}) => agdDraft(n, Object.assign({ agent: 'Finance agent', door: 'ChatGPT', type: 'paid_expense_fix', type_label: 'Paid request fix', project_id: 'S-12345678TE',
  project: 'Acme year-end party', item: 'AP-LAL-KIN-3', recipient: 'Lights Co', subject: 'Fix paid AP-LAL-KIN-3: Payment Stage', body: '',
  paid_fix: { request_id: 'AP-LAL-KIN-3', scope_id: 'SCP26-048-35', paid: 4032, reason: 'Stage was typed wrong', changes: { payment_stage: { from: 'P1', to: 'P2' }, junk: { from: 'a', to: 'b' } } } }, o));
const bkDraft = (n, o = {}) => agdDraft(n, Object.assign({ agent: 'Finance agent', door: 'ChatGPT', type: 'bank_change', type_label: 'Bank change', project_id: '',
  item: 'BSEFR-0101', recipient: 'Juan Cruz', subject: "Change Juan Cruz's bank: BDO •••• 1111 to BPI •••• 5678", body: '',
  bank_change: { entity: 'freelancers', id: 'BSEFR-0101', payee: 'Juan Cruz', reason: 'New payroll account', old: { bank: 'BDO', account_last4: '•••• 1111' }, old_last4: '1111',
    new: { bank: 'BPI', account_name: 'Juan Cruz', account_last4: '•••• 5678', account_number: '0012345678' } } }, o));
const r3Answer = (a, st) => {
  const d = st.drafts.filter(x => x.draft_id === a.draft_id)[0];
  if (a.decision === 'save') Object.assign(d, { status: 'Saved', decided: '2026-12-15 19:00', reason: d.type === 'bank_change' ? "Changed Juan Cruz's bank to BPI •••• 5678" : 'Fixed paid AP-LAL-KIN-3: Payment Stage' });
  else Object.assign(d, { status: { send_back: 'Sent back', reject: 'Rejected' }[a.decision], note: a.note || '' });
  const out = JSON.parse(JSON.stringify(d));
  if (out.bank_change) delete out.bank_change.new.account_number;   // Canvas answers with the last 4 only
  return { ok: true, draft: out };
};
const r3Page = () => {
  const page = cuePage(), grab = name => { const a = page.indexOf('  function ' + name + '('); return page.slice(a, page.indexOf('\n  }\n', a) + 4); };
  const ctx = { editing: {}, agdLabel: x => x }; vm.createContext(ctx);
  vm.runInContext(grab('esc') + '\n' + page.match(/  var AGD_FROM = [^\n]*\n/)[0] + page.match(/  var AGD_PILL = [^\n]*\n[^\n]*\n/)[0] + grab('agdCardHtml') + grab('agdAwdHtml') + grab('agdR3Html'), ctx);
  return { page, ctx };
};

test('R3-1 a paid request fix is a card with the five fields only; Approve sends decision save once, no lines; Send is refused', () => {
  const b = agdBox({ drafts: [pfDraft(61)], answer: r3Answer });
  assert.strictEqual(b.t.ctx.cueAgdTick_(), 1);
  const s = b.reqs()[0];
  assert.strictEqual(s.agd.type, 'paid_expense_fix');
  deq(JSON.parse(JSON.stringify(s.agd.paid_fix.changes)), { payment_stage: { from: 'P1', to: 'P2' } });
  assert.strictEqual(s.agd.paid_fix.paid, '4032');
  assert.throws(() => b.t.ctx.cueAgdDecide_(s.id, { decision: 'send' }), /paid request fix is approved, not sent/);
  assert.throws(() => b.t.ctx.cueAgdDecide_(s.id, { decision: 'save', lines: [] }), /no lines/);
  assert.strictEqual(b.st.decide.length, 0, 'nothing reached Canvas');
  const done = b.t.ctx.cueAgdDecide_(s.id, { decision: 'save' });
  assert.strictEqual(b.st.decide.length, 1);
  const a = JSON.parse(JSON.stringify(b.st.decide[0]));
  assert.strictEqual(a.decision, 'save'); assert.ok(!('lines' in a) && !('invoice' in a) && !('subject' in a) && !('body' in a), JSON.stringify(a));
  assert.strictEqual(bridgeCheck('agent_draft_decide', a), '');
  assert.strictEqual(done.status, 'Done');
  assert.ok(/Saved to Canvas\. Fixed paid AP-LAL-KIN-3/.test(b.chat(s.id).join('\n')));
});

test('R3-2 a bank change keeps the full new number while it waits, and only the last 4 once decided', () => {
  const b = agdBox({ drafts: [bkDraft(62)], answer: r3Answer });
  b.t.ctx.cueAgdTick_();
  const s = b.reqs()[0];
  assert.strictEqual(s.agd.bank_change.new.account_number, '0012345678');
  assert.throws(() => b.t.ctx.cueAgdDecide_(s.id, { decision: 'send' }), /bank change is approved, not sent/);
  const done = b.t.ctx.cueAgdDecide_(s.id, { decision: 'save' });
  assert.strictEqual(done.status, 'Done');
  assert.ok(!('account_number' in done.agd.bank_change.new), JSON.stringify(done.agd.bank_change));
  assert.ok(JSON.stringify(b.reqs()[0]).indexOf('0012345678') < 0, 'the stored card no longer has the full number');
  assert.strictEqual(b.reqs()[0].agd.bank_change.new.account_last4, '•••• 5678');
});

test('R3-3 a bank card decided in Canvas before a tap (tick) also drops the full number; Send back and Reject reach Canvas as themselves', () => {
  const b = agdBox({ drafts: [bkDraft(63), pfDraft(64)], answer: r3Answer });
  b.t.ctx.cueAgdTick_();
  const [s1, s2] = b.reqs();
  b.t.ctx.cueAgdDecide_(s1.id, { decision: 'reject' });
  b.t.ctx.cueAgdDecide_(s2.id, { decision: 'send_back', note: 'Use P3.' });
  deq(JSON.parse(JSON.stringify(b.st.decide.map(x => x.decision))), ['reject', 'send_back']);
  assert.ok(JSON.stringify(b.reqs()).indexOf('0012345678') < 0);
  assert.strictEqual(b.t.ctx.cueAgdLine_({ type: 'bank_change', status: 'Rejected' }), 'Rejected. Nothing was saved.');
  assert.strictEqual(b.t.ctx.cueAgdLine_({ type: 'paid_expense_fix', status: 'Sending' }), 'Approved. Canvas is fixing the paid request.');
  assert.strictEqual(b.t.ctx.cueAgdLine_({ type: 'bank_change', status: 'Sending' }), 'Approved. Canvas is saving the bank details.');
  // pure: a decided record never keeps the full number
  const v = b.t.ctx.cueAgdBkc_({ new: { account_number: '0012345678', account_last4: '•••• 5678' } }, false);
  assert.ok(!('account_number' in v.new));
});

test('R3-4 the page: both cards show what changes, with Approve, Send back and Reject only', () => {
  const { page, ctx } = r3Page();
  const b = agdBox({ drafts: [pfDraft(61), bkDraft(62)] });
  b.t.ctx.cueAgdTick_();
  const [p, k] = b.reqs().map(r => JSON.parse(JSON.stringify(b.t.ctx.cueView_(r))));
  const hp = ctx.agdCardHtml(p), hk = ctx.agdCardHtml(k);
  [hp, hk].forEach(h => {
    ['agd-save', 'agd-back', 'agd-reject'].forEach(a => assert.ok(h.indexOf('data-act="' + a + '"') >= 0, a));
    assert.ok(!/agd-send|agd-rewrite|data-act="edit"/.test(h) && />Approve</.test(h));
  });
  assert.ok(/Fix paid AP-LAL-KIN-3/.test(hp) && /Payment stage/.test(hp) && />P1</.test(hp) && />P2</.test(hp) && /₱4,032\.00/.test(hp) && /SCP26-048-35/.test(hp));
  assert.ok(!/Payee</.test(hp), 'only the fields asked for');
  assert.ok(/Change Juan Cruz&#39;s bank|Change Juan Cruz's bank/.test(hk) && /BDO •••• 1111/.test(hk) && /0012345678/.test(hk) && /New payroll account/.test(hk));
  const saved = Object.assign({}, k, { status: 'Done', agd: Object.assign({}, k.agd, { status: 'Saved', waiting: false, reason: "Changed Juan Cruz's bank to BPI •••• 5678",
    bank_change: Object.assign({}, k.agd.bank_change, { new: { bank: 'BPI', account_name: 'Juan Cruz', account_last4: '•••• 5678' } }) }) });
  const hs = ctx.agdCardHtml(saved);
  assert.ok(!/data-act="agd-save"/.test(hs) && /•••• 5678/.test(hs) && hs.indexOf('0012345678') < 0);
  assert.ok(page.indexOf("if (act === 'agd-save' && /^(supplier_award|paid_expense_fix|bank_change)$/.test(agdOf(id).type || ''))") >= 0);
});
