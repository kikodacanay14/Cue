// Part of test/cue.test.js: BSE-M-1392 (QA FAIL on 655935a, 23 Dec 2026 13:28 Manila). Two RFQs of one intake handled at the same
// time must not undo each other. A runs on the real intake sheet row; B is tapped while A is at one point of its run.
function rfqPair() {
  const t = phStart(), next = { inquiry: { types: ['Event'], theme: '', theme_owner: '', deliverables: ['Pitch Deck'] } };
  t.ctx.cueApprove(t.id, next); t.ctx.cueApprove(t.id, next);
  const v = phPick(t, t.ctx.cueApprove(t.id, next));
  assert.ok(v.ph.rfqs.length >= 2, 'two or more RFQs');
  let n = 0; t.mails = [];
  t.ctx.cueGmailDraft_ = () => 'd' + (++n);
  t.ctx.cueGmailSend_ = d => { t.mails.push(d); return 'sent-' + d; };
  t.act = (i, act) => t.ctx.cueRfq(t.id, i, act, act === 'send' ? { to: 'supplier' + i + '@example.test' } : null);
  t.rfqs = () => t.ctx.cueLoad_(t.id).s.proposal.rfqs;
  t.guards = () => Object.keys(t.props).filter(k => /^CUE_RFQ_PENDING_/.test(k));
  // Runs fn once, in the middle of the first call to ctx[name] (before = true) or right after it.
  t.during = (name, before, fn) => { const real = t.ctx[name]; let hit = false;
    t.ctx[name] = function () { const go = !hit; hit = true; if (go && before) fn(); const r = real.apply(this, arguments); if (go && !before) fn(); return r; }; };
  return t;
}
[['before A is reserved', 'cueGmailDraft_', true], ['while Gmail takes A', 'cueGmailSend_', true], ['after Gmail took A', 'cueGmailSend_', false],
  ['while Canvas records A', 'cueBridge_', true]].forEach(([when, name, before]) => {
  test('BSE-M-1392 RFQ overlap: B sent ' + when + ' stays sent, and neither can go twice', () => {
    const t = rfqPair();
    t.during(name, before, () => t.act(1, 'send'));
    const v = t.act(0, 'send');
    deq(t.rfqs().slice(0, 2).map(q => [q.state, String(q.sent_id).slice(0, 5), !!q.delivery_pending, q.logged]), [['sent', 'sent-', false, true], ['sent', 'sent-', false, true]]);
    deq(v.ph.rfqs.slice(0, 2).map(q => q.state), ['sent', 'sent'], 'the card shows both');
    assert.throws(() => t.act(0, 'send'), /already sent|no RFQs waiting/);
    assert.throws(() => t.act(1, 'send'), /already sent|no RFQs waiting/);
    deq([t.mails.length, t.guards()], [2, []]);
  });
});
test('BSE-M-1392 RFQ overlap: B saved as a draft or cancelled during A\'s send keeps that result', () => {
  for (const [act, state] of [['draft', 'draft'], ['cancel', 'cancelled']]) {
    const t = rfqPair();
    t.during('cueGmailSend_', true, () => t.act(1, act));
    t.act(0, 'send');
    deq(t.rfqs().slice(0, 2).map(q => q.state), ['sent', state]);
  }
});
test('BSE-M-1392 RFQ overlap: A refused by Gmail does not reopen B, and A can be sent again', () => {
  const t = rfqPair(), ok = t.ctx.cueGmailSend_; let first = true;
  t.ctx.cueGmailSend_ = d => { if (!first) return ok(d); first = false; t.act(1, 'send'); throw Object.assign(new Error('Gmail did not send it (HTTP 403)'), { refused: true }); };
  assert.throws(() => t.act(0, 'send'), /HTTP 403/);
  deq(t.rfqs().slice(0, 2).map(q => [q.state, !!q.delivery_pending]), [['open', false], ['sent', false]]);
  assert.throws(() => t.act(1, 'send'), /already sent/);
  t.act(0, 'send');
  deq([t.mails.length, t.rfqs()[0].state], [2, 'sent']);
});
test('BSE-M-1392 RFQ overlap: an unclear B stays held when A finishes after it', () => {
  const t = rfqPair(), ok = t.ctx.cueGmailSend_; let n = 0;
  t.ctx.cueGmailSend_ = d => { if (++n === 1) { assert.throws(() => t.act(1, 'send'), /uncertain/); return ok(d); } throw new Error('timeout'); };
  t.act(0, 'send');
  deq(t.rfqs().slice(0, 2).map(q => [q.state, !!q.delivery_pending]), [['sent', false], ['open', true]]);
  assert.throws(() => t.act(1, 'send'), /uncertain/);
  deq([n, t.guards().length], [2, 1]);
});
test('BSE-M-1392 RFQ overlap: the last of two overlapping RFQs closes the intake once', () => {
  const t = rfqPair();
  for (let i = 2; i < t.rfqs().length; i++) t.act(i, 'cancel');
  t.during('cueGmailSend_', true, () => t.act(1, 'send'));
  deq(t.act(0, 'send').status, 'Done');
  deq(t.tabs.Chat.rows.filter(r => r[3] === '>' + t.id && /^Summary for /.test(r[2])).length, 1);
});
test('BSE-M-1392 RFQ overlap: Reject during a send stays rejected, with the sent RFQ recorded', () => {
  const t = rfqPair();
  t.during('cueGmailSend_', true, () => t.ctx.cuePhReject_(t.id));
  t.act(0, 'send');
  deq([t.ctx.cueLoad_(t.id).s.status, t.rfqs()[0].state], ['Rejected', 'sent']);
});
