// Part of test/cue.test.js: BSE-M-1392 corrected fix (QA FAIL 23 Dec 2026 06:02 Manila; senior review 23 Dec 02:23).
// Hold only unclear send results. A clear refusal (Gmail or Meta answered 4xx) is reported like any other failure,
// and a Messenger line that already went is never sent again while its button keeps being refused.

test('BSE-M-1392 RFP: Gmail clearly refuses the send, Canvas is told Not sent once and nothing is held', () => {
  const t = sandbox({ rfpBox: [RFP_ITEM()], sendFail: 403 });
  const r = t.ctx.cueRfpSendTick_();
  deq([r.sent, r.failed, r.reported], [0, 1, 1]);
  assert.ok(!/uncertain/.test(r.note || ''), r.note);
  deq(t.log.rfpSent.map(a => a.status), ['Failed']);
  assert.match(t.log.rfpSent[0].note, /still in your Drafts \(HTTP 403\)/);
  assert.ok(!Object.keys(t.props).some(k => /^CUE_RFPS_/.test(k)), 'no reservation left behind');
  t.ctx.cueRfpSendTick_();
  deq([t.log.sent.length, t.log.rfpSent.length], [1, 1]);
});
test('BSE-M-1392 RFP: an unclear Gmail answer (5xx) is still held, never reported or resent', () => {
  const t = sandbox({ rfpBox: [RFP_ITEM()], sendFail: 503 });
  assert.match(t.ctx.cueRfpSendTick_().note, /uncertain/);
  assert.ok(!/uncertain/.test(t.ctx.cueRfpSendTick_().note), 'named once, then quiet');
  deq([t.log.sent.length, (t.log.rfpSent || []).length], [1, 0]);
});
test('BSE-M-1392 Gmail send: 4xx is a clear refusal, 5xx and a 200 without id are not', () => {
  const t = sandbox();
  for (const [code, body, refused] of [[400, {}, true], [403, {}, true], [429, {}, true], [408, {}, false], [500, {}, false], [200, {}, false]]) {
    t.ctx.UrlFetchApp.fetch = () => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body), getHeaders: () => ({}) });
    let err; try { t.ctx.cueGmailSend_('d1'); } catch (e) { err = e; }
    assert.ok(err, 'code ' + code);
    assert.strictEqual(!!err.refused, refused, 'code ' + code);
  }
});
test('BSE-M-1392 RFQ: Gmail clearly refuses, the RFQ is not held and can be sent again', () => {
  const c = sandbox().ctx;
  let now = 1000000, sends = 0, saved = { phase: 4, status: 'Needs you', notes: [], proposal: { rfqs: [
    { state: 'open', suppliers: [{ email: 'qa@example.test' }], keys: [], draft_id: 'test-draft' }] } };
  c.cueNow_ = () => now;
  c.cueLoad_ = () => ({ s: JSON.parse(JSON.stringify(saved)) });
  c.cueSave_ = (sh, row, s) => { saved = JSON.parse(JSON.stringify(s)); };
  c.cueGmailSend_ = () => { sends++; if (sends === 1) throw Object.assign(new Error('Gmail did not send it; it is still in your Drafts (HTTP 403)'), { refused: true }); return 'receipt'; };
  c.cueBridge_ = c.cueChat_ = c.cuePhDone_ = () => {};
  const send = () => c.cuePhRfq_('qa', 0, 'send');
  assert.throws(send, /HTTP 403/);
  const q = saved.proposal.rfqs[0];
  assert.ok(!q.delivery_pending, 'not held');
  assert.match(q.error, /HTTP 403/);
  assert.ok(!Object.keys(c.PropertiesService.getScriptProperties().getProperties ? c.PropertiesService.getScriptProperties().getProperties() : {}).some(k => /^CUE_RFQ_PENDING_/.test(k)));
  send();
  deq([sends, saved.proposal.rfqs[0].state], [2, 'sent']);
});
test('BSE-M-1392 RFQ: an unclear Gmail failure is still held', () => {
  const c = sandbox().ctx;
  let saved = { phase: 4, status: 'Needs you', notes: [], proposal: { rfqs: [
    { state: 'open', suppliers: [{ email: 'qa@example.test' }], keys: [], draft_id: 'test-draft' }] } }, sends = 0;
  c.cueNow_ = () => 1000000;
  c.cueLoad_ = () => ({ s: JSON.parse(JSON.stringify(saved)) });
  c.cueSave_ = (sh, row, s) => { saved = JSON.parse(JSON.stringify(s)); };
  c.cueGmailSend_ = () => { sends++; throw new Error('Gmail did not send it; it is still in your Drafts (HTTP 500)'); };
  c.cueBridge_ = c.cueChat_ = c.cuePhDone_ = () => {};
  assert.throws(() => c.cuePhRfq_('qa', 0, 'send'), /uncertain/);
  assert.throws(() => c.cuePhRfq_('qa', 0, 'send'), /uncertain/);
  assert.strictEqual(sends, 1);
});
test('BSE-M-1392 Messenger: the line went, Meta refuses picture and button; the line is never sent again', () => {
  let accept = false;
  const b = msgrBox({ img: PIC, code: (req, url) => {
    if (!/me\/messages$/.test(url)) return 200;
    const m = JSON.parse(req.payload).message;
    return (m.text || accept) ? 200 : 400; } });
  const lines = () => b.log.fetch.filter(f => /me\/messages$/.test(f[0]) && JSON.parse(f[1].payload).message.text).length;
  assert.throws(() => b.ctx.cueMsgrRun_(MSGR_NOW), /Messenger: 1 not sent/);
  assert.throws(() => b.ctx.cueMsgrRun_(MSGR_NOW + 900000), /Messenger: 1 not sent/);
  assert.strictEqual(lines(), 1, 'the line went once');
  assert.ok(!b.log.bridge.some(x => x[0] === 'msgr_mark'));
  accept = true;
  assert.strictEqual(b.ctx.cueMsgrRun_(MSGR_NOW + 1800000).sent, 1);
  assert.strictEqual(lines(), 1, 'still one line after the button went');
  assert.strictEqual(b.log.bridge.filter(x => x[0] === 'msgr_mark').length, 1);
  assert.ok(!Object.keys(b.props).some(k => /^CUE_MSGR_(LINE|PENDING)_/.test(k)));
});
