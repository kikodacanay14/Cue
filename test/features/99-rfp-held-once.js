// Part of test/cue.test.js: BSE-M-1392 refit (PR 569 review, faults 4 and 5). Items held for review do not count toward the 10
// a run sends, and a newly held item is named once (one Job Runs row and one Failed job phone alert), not every minute.

test('BSE-M-1392 ten held RFP items never block the eleventh', () => {
  const keys = Array.from({ length: 10 }, (_, i) => 'rfp:RFP26-048-08-01:held' + i + ':mabc12' + (40 + i));
  const t = sandbox({ rfpBox: keys.map(key => RFP_ITEM({ key })).concat([RFP_ITEM({ key: 'rfp:RFP26-048-08-01:fresh:mabc1299' })]) });
  keys.forEach(k => { t.props['CUE_RFPS_' + require('crypto').createHash('sha256').update(k).digest('hex').slice(0, 24)] = JSON.stringify({ status: 'Uncertain', draft: 'd', at: 1 }); });
  const r1 = t.ctx.cueRfpSendTick_();
  assert.match(r1.note, /uncertain/);
  const r2 = t.ctx.cueRfpSendTick_();
  deq([r2.sent, (t.log.sent || []).length], [1, 1]);
  deq(t.log.rfpSent.map(a => a.key), ['rfp:RFP26-048-08-01:fresh:mabc1299']);
  assert.ok(!/held\d/.test(r2.note || ''), 'held items are not sent or named again');
});

test('BSE-M-1392 a newly held RFP send is logged and alerted once, not every minute', () => {
  const t = paBox({ rfpBox: [RFP_ITEM()], sendFail: 503 });
  for (let i = 0; i < 4; i++) t.ctx.cueRfpKick();
  const rows = ((t.tabs['Job Runs'] || { rows: [] }).rows).filter(r => r[2] === 'RFPs from your Gmail');
  deq(rows.map(r => r[3]), ['Review']);
  assert.match(rows[0][4], /Delivery uncertain for rfp:RFP26-048-08-01:sonicpro:mabc1230/);
  const alerts = t.sent.filter(x => x.path === '/send' && /RFPs from your Gmail/.test(x.body.title));
  deq(alerts.length, 1);
  deq([t.log.sent.length, (t.log.rfpSent || []).length], [1, 0]);
});
