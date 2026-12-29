// Part of test/cue.test.js: BUG-CUE-RFQ-RETRY-261223 — vendor RFQ retry must hold only unclear Gmail results.
// Synthetic mocks only: no real email, no Canvas call after the supplier lookup.
test('BUG-CUE-RFQ-RETRY: clear Gmail refusal stays retryable and retry sends once more', () => {
  const t = vendorRun({ sendFail: 403 });
  const need = t.ctx.cueVendorRfqs(t.id, ['K1']);
  assert.strictEqual(need.status, 'Needs you');
  const d = t.ctx.cueApprove(t.id, { skip: [], bodies: {}, send: true });
  assert.strictEqual(d.status, 'Done, drafts incomplete');
  const q = t.ctx.cueLoad_(t.id).s.vendor.rfqs[0];
  assert.ok(!q.delivery_pending, 'clear refusal is not held');
  assert.ok(!q.sent_id, 'not sent');
  assert.match(q.error, /HTTP 403/);
  assert.strictEqual(d.vendor.rfqs[0].held, false);
  assert.strictEqual(d.vendor.rfqs[0].made, true);
  deq(t.log.sent, ['draft-1']);
  assert.ok(t.tabs.Chat.rows.some(x => /Not done yet: Sonic Pro\. Tap the button again to retry those\./.test(x[2])));
  const r = t.ctx.cueApprove(t.id, { skip: [], bodies: {}, send: true });
  assert.strictEqual(r.status, 'Done');
  const q2 = t.ctx.cueLoad_(t.id).s.vendor.rfqs[0];
  assert.ok(q2.sent_id, 'sent on retry');
  assert.ok(!q2.delivery_pending, 'not held after clear refusal');
  deq(t.log.sent, ['draft-1', 'draft-1'], 'same draft retried after clear refusal');
  assert.ok(t.tabs.Chat.rows.some(x => /Sent 1 RFQ from your Gmail/.test(x[2])));
});
test('BUG-CUE-RFQ-RETRY: unclear Gmail answers hold the RFQ and retry sends nothing', () => {
  for (const code of [408, 500, 503, 200]) {
    const t = vendorRun({ sendFail: code });
    t.ctx.cueVendorRfqs(t.id, ['K1']);
    const d = t.ctx.cueApprove(t.id, { skip: [], bodies: {}, send: true });
    assert.strictEqual(d.status, 'Done, drafts incomplete', 'code ' + code);
    const q = t.ctx.cueLoad_(t.id).s.vendor.rfqs[0];
    assert.strictEqual(q.delivery_pending, true, 'held on ' + code);
    assert.strictEqual(q.error, 'RFQ delivery uncertain. Check Gmail Sent before taking any further action.');
    assert.strictEqual(d.vendor.rfqs[0].held, true);
    assert.strictEqual(d.vendor.rfqs[0].sent, false);
    assert.strictEqual(d.vendor.rfqs[0].made, true);
    assert.ok(!t.tabs.Chat.rows.some(x => /Not done yet: Sonic Pro/.test(x[2])), 'no invitation to retry unclear send');
    assert.ok(t.tabs.Chat.rows.some(x => /Delivery uncertain for Sonic Pro\. Check Gmail Sent before taking any further action\./.test(x[2])));
    deq(t.log.sent, ['draft-1']);
    const r = t.ctx.cueApprove(t.id, { skip: [], bodies: {}, send: true });
    assert.strictEqual(r.status, 'Done, drafts incomplete');
    deq(t.log.sent, ['draft-1'], 'retry must not call Gmail again for held RFQ');
    assert.strictEqual(t.ctx.cueLoad_(t.id).s.vendor.rfqs[0].delivery_pending, true);
    assert.ok(!t.tabs.Chat.rows.some(x => /Tap the button again to retry those\./.test(x[2])), 'no retry prompt for held');
  }
});
test('BUG-CUE-RFQ-RETRY: one unclear RFQ is held while the other sends; retry leaves the held one alone', () => {
  const vrfqs = { rfqs: [
    { k: 'K1', subject: 'RFQ: LED wall', body: 'Dear Sonic Pro,\nPlease quote an LED wall.\nBlank Space Events' },
    { k: 'K3', subject: 'RFQ: LED wall', body: 'Dear Glow Rentals,\nPlease quote an LED wall.\nBlank Space Events' },
  ] };
  const t = vendorRun({ sendFail: 503, vrfqs });
  const need = t.ctx.cueVendorRfqs(t.id, ['K1', 'K3']);
  deq(need.vendor.rfqs.map(x => [x.k, x.to]), [['K1', 'sonicpro@example.test'], ['K3', 'glowrentals@example.test']]);
  const d = t.ctx.cueApprove(t.id, { skip: [], bodies: {}, send: true });
  assert.strictEqual(d.status, 'Done, drafts incomplete');
  deq(d.vendor.rfqs.map(x => [x.k, x.sent, x.held, x.made]), [['K1', false, true, true], ['K3', true, false, true]]);
  deq(t.log.sent, ['draft-1', 'draft-2']);
  assert.ok(t.tabs.Chat.rows.some(x => /Supplier search for .*: 4 suppliers; Claude's pick Sonic Pro; sent 1 RFQ; 1 RFQ delivery uncertain\. Nothing was written to Canvas\. Check Gmail Sent before taking any further action\./.test(x[2])));
  const r = t.ctx.cueApprove(t.id, { skip: [], bodies: {}, send: true });
  assert.strictEqual(r.status, 'Done, drafts incomplete');
  deq(t.log.sent, ['draft-1', 'draft-2'], 'retry does not resend held or already-sent RFQs');
  deq(r.vendor.rfqs.map(x => [x.k, x.sent, x.held]), [['K1', false, true], ['K3', true, false]]);
});
