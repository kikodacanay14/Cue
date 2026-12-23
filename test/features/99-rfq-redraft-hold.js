// Part of test/cue.test.js: BSE-M-1392 (QA FAIL on f42a2fa, 23 Dec 2026 14:00 Manila). A held RFQ stays held, with its warning, when
// the RFQ list is rebuilt. Uses rfqPair() from 99-rfq-overlap.js: the real intake sheet row, a stand-in for Gmail.
const rfqWho = q => q.suppliers[0].name;
const rfqMail = who => who.toLowerCase().replace(/[^a-z0-9]/g, '') + '@example.test';
/** Every send for a supplier in t.unclear reaches Gmail but gets no clear answer. t.tries counts attempts per supplier. */
function rfqHoldBox() {
  const t = rfqPair(), by = {}; let n = 0; t.tries = {}; t.unclear = {};
  t.names = t.rfqs().map(rfqWho);
  t.ctx.cueGmailDraft_ = to => { const d = 'd' + (++n); by[d] = to; return d; };
  t.ctx.cueGmailSend_ = d => { const who = by[d]; t.tries[who] = (t.tries[who] || 0) + 1; if (t.unclear[who]) throw new Error('Gmail did not send it (HTTP 503)'); return 'sent-' + d; };
  t.at = who => t.rfqs().findIndex(q => rfqWho(q) === who);
  t.tap = (who, act) => t.ctx.cueRfq(t.id, t.at(who), act || 'send', act && act !== 'send' ? null : { to: rfqMail(who) });
  t.count = who => t.tries[rfqMail(who)] || 0;
  t.hold = who => { t.unclear[rfqMail(who)] = true; assert.throws(() => t.tap(who), /uncertain/); };
  t.redraft = () => { assert.ok(t.ctx.cuePhReply_(t.id, 'Make them shorter', []), 'the reply starts a redraft'); return t.ctx.cueRun(t.id); };
  t.isHeld = who => { const q = t.rfqs()[t.at(who)], card = t.ctx.cuePhView_(t.ctx.cueLoad_(t.id).s).rfqs[t.at(who)];
    assert.ok(q.delivery_pending && /uncertain/.test(card.error), 'held, with its warning on the card');
    for (const act of ['send', 'draft', 'cancel']) assert.throws(() => t.tap(who, act), /uncertain/);
    deq(t.count(who), 1, who + ' tried once'); };
  return t;
}
[['first in the list, another already sent', 0, 1, true], ['first in the list, none sent', 0, 1, false],
  ['second in the list, another already sent', 1, 0, true], ['second in the list, none sent', 1, 0, false]].forEach(([order, h, o, sent]) => {
  test('BSE-M-1392 redraft: a held RFQ ' + order + ', stays held; the others can be sent once', () => {
    const t = rfqHoldBox(), held = t.names[h], other = t.names[o];
    if (sent) t.tap(other);
    t.hold(held);
    t.redraft(); t.isHeld(held);
    t.redraft(); t.isHeld(held);
    if (!sent) t.tap(other);
    assert.throws(() => t.tap(other), /already sent/);
    t.names.filter(x => x !== held && x !== other).forEach(x => t.tap(x));
    deq([t.count(other), t.rfqs().length, t.ctx.cueLoad_(t.id).s.status], [1, t.names.length, 'Needs you'], 'no RFQ blocked by the wrong hold, none lost, and the intake stays open');
    t.isHeld(held);
  });
});
test('BSE-M-1392 redraft: every RFQ sent or held keeps the intake waiting, not Done', () => {
  const t = rfqHoldBox();
  t.names.slice(1).forEach(x => t.tap(x)); t.hold(t.names[0]);
  t.redraft(); t.isHeld(t.names[0]);
  deq(t.ctx.cueLoad_(t.id).s.status, 'Needs you');
});
test('BSE-M-1392 redraft: GPT unreachable, then Retry: sent and held RFQs are both kept', () => {
  const t = rfqHoldBox(), all = t.ctx.cueAiAll_;
  t.tap(t.names[1]); t.hold(t.names[0]);
  t.ctx.cueAiAll_ = () => { throw new Error('Address unavailable'); };
  deq(t.redraft().status, 'Failed');
  t.ctx.cueAiAll_ = all;
  deq(t.ctx.cueRetry(t.id).status, 'Needs you');
  t.isHeld(t.names[0]);
  assert.throws(() => t.tap(t.names[1]), /already sent/);
  deq(t.count(t.names[1]), 1);
});
test('BSE-M-1392 redraft: a hold known only from its reservation is kept too', () => {
  const t = rfqHoldBox(), save = t.ctx.cueSave_;
  t.ctx.cueSave_ = (sh, row, s) => { if ((s.proposal.rfqs || []).some(q => q.delivery_pending)) throw new Error('sheet lost'); return save(sh, row, s); };
  assert.throws(() => t.tap(t.names[0]), /uncertain/);
  t.ctx.cueSave_ = save;
  t.redraft();
  const q = t.rfqs()[t.at(t.names[0])];
  assert.ok(q.delivery_pending && /uncertain/.test(q.error));
  assert.throws(() => t.tap(t.names[0]), /uncertain/);
});
test('BSE-M-1392 redraft: a note sent just before the email leaves stops that send', () => {
  const t = rfqHoldBox(), a = t.names[0];
  t.during('cueGmailDraft_', false, () => t.ctx.cuePhReply_(t.id, 'Make them shorter', []));
  assert.throws(() => t.tap(a), /RFQ changed/);
  deq(t.count(a), 0);
  t.ctx.cueRun(t.id); t.tap(a);
  deq([t.count(a), t.rfqs()[t.at(a)].state], [1, 'sent']);
});
test('BSE-M-1392 redraft: a send that finishes while GPT redrafts stays sent', () => {
  const t = rfqHoldBox(), a = t.names[0]; let gpt;
  // Kiko's note lands while Gmail takes A; the redraft reads the intake, and A's result is saved while GPT writes.
  const send = t.ctx.cueGmailSend_;
  t.ctx.cueGmailSend_ = d => { const r = send(d); t.ctx.cuePhReply_(t.id, 'Make them shorter', []); return r; };
  const copy = () => JSON.parse(JSON.stringify(t.ctx.cueLoad_(t.id).s));
  t.during('cueBridge_', true, () => { gpt = copy(); });   // the redraft's copy: A reserved, not yet sent
  t.tap(a);
  deq([gpt.proposal.rfqs[t.at(a)].delivery_pending, t.rfqs()[t.at(a)].state, copy().status], [true, 'sent', 'Working']);
  t.ctx.cuePhRfqs_(gpt);
  deq(gpt.proposal.rfqs.filter(q => rfqWho(q) === a).map(q => [q.state, !!q.delivery_pending]), [['sent', false]]);
});
