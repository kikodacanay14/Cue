// Part of test/cue.test.js. Feature: BI-AGENT-2026-12-08 (CueAgentDrafts.gs, IndexCards.html). Kiko 8 Dec 2026 06:21:26Z "A A A A B",
// 06:28:31Z "Approve, build it" (CanvasWorkspace ADR-0282): an agent prepares a billing invoice draft; Kiko's Approve on the Cue card makes
// Canvas number it, save the BI row, build and file the PDF. Kiko may edit the invoice fields first. Nothing is emailed.
const biPrev = o => Object.assign({ bi_no: '0021', project_id: 'S-12345678TE', date: '2026-12-08', contact: 'Ana Cruz', company: 'Acme Inc', address: '1 Ayala Ave, Makati',
  tin: '000-111', term: '30 days', event: 'Year-end party', event_date: '2026-12-20', po: 'PO-8', description: 'Deposit', amount: 15000, asf_pct: 12, asf: 1800, total: 16800 }, o || {});
const biDraft = (n, o = {}) => agdDraft(n, Object.assign({ agent: 'Finance agent', door: 'ChatGPT', type: 'billing_invoice', type_label: 'Billing invoice', project_id: 'S-12345678TE',
  project: 'Acme year-end party', item: 'New invoice', recipient: '', subject: '', body: '', invoice: { preview: biPrev(), asked: { amount: 15000 }, result: null } }, o));
const biAnswer = (a, st) => {
  const d = st.drafts.filter(x => x.draft_id === a.draft_id)[0];
  if (a.decision === 'save') Object.assign(d, { status: 'Saved', decided: '2026-12-08 15:00', reason: 'BI 0021 on BI row 4 saved and filed',
    invoice: Object.assign({}, d.invoice, { result: { bi_no: '0021', row: 4, pdf: 'https://drive.google.com/file/d/NEWFILE000001/view', file_id: 'NEWFILE000001', pdf_name: 'BI - 0021.pdf' } }) });
  else Object.assign(d, { status: { send_back: 'Sent back', reject: 'Rejected' }[a.decision], note: a.note || '' });
  return { ok: true, draft: Object.assign({}, d) };
};

test('BI1 an invoice draft is a card with Canvas\'s preview; Approve sends decision save once, with no lines and no email words', () => {
  const b = agdBox({ drafts: [biDraft(41)], answer: biAnswer });
  assert.strictEqual(b.t.ctx.cueAgdTick_(), 1);
  const s = b.reqs()[0];
  assert.strictEqual(s.agd.type, 'billing_invoice'); assert.strictEqual(s.agd.invoice.preview.bi_no, '0021'); assert.strictEqual(s.agd.invoice.preview.total, 16800);
  assert.ok(/Finance agent drafted a billing invoice: New invoice/.test(b.chat(s.id).join('\n')));
  assert.throws(() => b.t.ctx.cueAgdDecide_(s.id, { decision: 'send' }), /approved, not sent/);
  const done = b.t.ctx.cueAgdDecide_(s.id, { decision: 'save' });
  assert.strictEqual(b.st.decide.length, 1);
  const a = JSON.parse(JSON.stringify(b.st.decide[0]));
  assert.strictEqual(a.decision, 'save'); assert.ok(!('lines' in a) && !('invoice' in a) && !('subject' in a) && !('body' in a), JSON.stringify(a));
  assert.strictEqual(bridgeCheck('agent_draft_decide', a), '');
  assert.strictEqual(done.status, 'Done'); assert.strictEqual(done.agd.invoice.result.bi_no, '0021');
  assert.ok(/Saved to Canvas\. BI 0021 on BI row 4 saved and filed/.test(b.chat(s.id).join('\n')));
});

test('BI2 Kiko\'s edits: only changed fields go to Canvas; bad dates or amounts stop on the card; a new PDF or mark sent has no edits', () => {
  const b = agdBox({ drafts: [biDraft(41), biDraft(42, { type: 'billing_invoice_sent', type_label: 'Billing invoice sent', item: 'BI 0020' })], answer: biAnswer });
  b.t.ctx.cueAgdTick_();
  const [s1, s2] = b.reqs();
  assert.throws(() => b.t.ctx.cueAgdDecide_(s1.id, { decision: 'save', invoice: { date: '8/12/2026' } }), /yyyy-mm-dd/);
  assert.throws(() => b.t.ctx.cueAgdDecide_(s1.id, { decision: 'save', invoice: { amount: '0' } }), /more than 0/);
  assert.throws(() => b.t.ctx.cueAgdDecide_(s1.id, { decision: 'save', invoice: { asf_pct: '120' } }), /0 to 100/);
  assert.strictEqual(b.st.decide.length, 0, 'nothing reached Canvas');
  b.t.ctx.cueAgdDecide_(s1.id, { decision: 'save', invoice: { date: '2026-12-08', contact: 'Ana Cruz', description: '  Deposit,  50% ', po: 'PO-8', amount: '₱20,000.00', asf_pct: '12', term: '30 days', event: 'Year-end party', event_date: '2026-12-20' } });
  deq(JSON.parse(JSON.stringify(b.st.decide[0].invoice)), { description: 'Deposit, 50%', amount: 20000 });
  assert.strictEqual(bridgeCheck('agent_draft_decide', JSON.parse(JSON.stringify(b.st.decide[0]))), '');
  assert.throws(() => b.t.ctx.cueAgdDecide_(s2.id, { decision: 'save', invoice: { amount: 1 } }), /Only a new invoice or an invoice change can be edited/);
  b.t.ctx.cueAgdDecide_(s2.id, { decision: 'save' });
  assert.ok(!('invoice' in b.st.decide[1]));
});

test('BI3 Send back and Reject save nothing; the chat line says an invoice is saved, never sent', () => {
  const b = agdBox({ drafts: [biDraft(41), biDraft(42, { item: 'New invoice 2' })], answer: biAnswer });
  b.t.ctx.cueAgdTick_();
  const [s1, s2] = b.reqs();
  b.t.ctx.cueAgdDecide_(s1.id, { decision: 'send_back', note: 'Use the PO from the client email.' });
  b.t.ctx.cueAgdDecide_(s2.id, { decision: 'reject' });
  deq(JSON.parse(JSON.stringify(b.st.decide.map(x => x.decision))), ['send_back', 'reject']);
  assert.strictEqual(b.t.ctx.cueAgdLine_({ type: 'billing_invoice', status: 'Rejected' }), 'Rejected. Nothing was saved.');
  assert.strictEqual(b.t.ctx.cueAgdLine_({ type: 'billing_invoice', status: 'Sending' }), 'Approved. Canvas is saving the invoice.');
  assert.ok(/^Failed: BI 0021 on BI row 4 is saved but its PDF was not filed/.test(b.t.ctx.cueAgdLine_({ type: 'billing_invoice', status: 'Failed', reason: 'BI 0021 on BI row 4 is saved but its PDF was not filed: Drive is down' })));
});

test('BI4 the page: an invoice card shows the preview, Approve, Edit (new and change only), Send back and Reject; no Send or Rewrite', () => {
  const page = cuePage(), grab = name => { const a = page.indexOf('  function ' + name + '('); return page.slice(a, page.indexOf('\n  }\n', a) + 4); };
  const ctx = { editing: {}, agdLabel: x => x }; vm.createContext(ctx);
  vm.runInContext(grab('esc') + '\n' + page.match(/  var AGD_FROM = [^\n]*\n/)[0] + page.match(/  var AGD_PILL = [^\n]*\n[^\n]*\n/)[0] + grab('agdCardHtml') + grab('agdInvHtml'), ctx);
  const b = agdBox({ drafts: [biDraft(41), biDraft(42, { type: 'billing_invoice_reissue', type_label: 'Billing invoice PDF', item: 'BI 0020', invoice: { preview: biPrev({ bi_no: '0020' }) } })] });
  b.t.ctx.cueAgdTick_();
  const [n, re] = b.reqs().map(s => JSON.parse(JSON.stringify(b.t.ctx.cueView_(s))));
  const hn = ctx.agdCardHtml(n), hr = ctx.agdCardHtml(re);
  ['agd-save', 'edit', 'agd-back', 'agd-reject'].forEach(a => assert.ok(hn.indexOf('data-act="' + a + '"') >= 0, a));
  assert.ok(!/agd-send|agd-rewrite/.test(hn) && />Approve</.test(hn) && /New invoice/.test(hn) && /0021/.test(hn) && /next free number/.test(hn));
  assert.ok(/₱16,800\.00/.test(hn) && /Acme Inc/.test(hn) && /PO-8/.test(hn) && /Nothing is emailed/.test(hn));
  assert.ok(!/data-act="edit"/.test(hr) && /New PDF of BI 0020/.test(hr));
  ctx.editing[n.id] = 1; const he = ctx.agdCardHtml(n);
  assert.strictEqual((he.match(/data-agd-inv=/g) || []).length, 9); assert.ok(/data-act="cancel-edit"/.test(he));
  const saved = Object.assign({}, n, { status: 'Done', agd: Object.assign({}, n.agd, { status: 'Saved', waiting: false, reason: 'BI 0021 on BI row 4 saved and filed',
    invoice: { preview: biPrev(), result: { bi_no: '0021', row: 4, pdf: 'https://drive.google.com/file/d/NEWFILE000001/view' } } }) });
  const hs = ctx.agdCardHtml(saved);
  assert.ok(/Open PDF/.test(hs) && /NEWFILE000001/.test(hs) && !/data-act="agd-save"/.test(hs));
  assert.ok(/if \(act === 'agd-save' && \/\^billing_invoice\/\.test\(agdOf\(id\)\.type/.test(page) && /data-agd-inv="' \+ id \+ '"\]'\)\.forEach/.test(page));
});
