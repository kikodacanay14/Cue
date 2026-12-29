// BSE-M-1385 (scope approved by Kiko, 23 Dec 2026 1:44 PM Manila, apr-pnd-1385-scope-261223): a chaser counts, and its next date
// moves, only when an email really went out. Drafts, cancels and unclear sends count nothing. Acceptance cases 1-14 of the ticket.
const M_THREE = [
  { key: 'rfq:aaaaaaaaaaaaaaaa', who: 'Sonic Pro', to: 'sales@sonicpro.example', why: 'No quote', due_since: '2026-10-18' },
  { key: 'rfq:bbbbbbbbbbbbbbbb', who: 'Mats Co', to: 'hi@mats.example', why: 'No quote', due_since: '2026-10-17' },
  { key: 'rfq:dddddddddddddddd', who: 'Lights Inc', to: 'hello@lights.example', why: 'No quote', due_since: '2026-10-19' }];
const mBox = (o = {}, kind) => { const t = sweepBox(Object.assign({ items: M_THREE.map(x => Object.assign({ project: 'Acme Party' }, x)) }, o), kind); return t; };
const mRow = (t, key) => chase(t).filter(r => r[0] === key)[0];

test('CS1 Drafts only for 3 people: no count moves and no next date is set (acceptance 1)', () => {
  const t = mBox(); t.ctx.cueSweep(); t.ctx.cueApprove(batchOf(t).id, { send: false });
  assert.ok(!t.log.sent, 'nothing sent'); assert.strictEqual(t.log.gmail.length, 3);
  deq(chase(t).map(r => [r[5], r[6], r[4]]), [[0, '', ''], [0, '', ''], [0, '', '']]);
  assert.ok(chase(t).every(r => /^draft draft-\d+ m-draft-\d+ thr-draft-\d+ \d+$/.test(r[8])), 'each row keeps its draft ids and thread');
});

test('CS2 Send to 3, Gmail refuses 1: 2 counts go up; the refused one is failed with the reason, not counted, date unchanged, not resent (acceptance 2, 14)', () => {
  const t = mBox({ sendCode: 400, sendWhy: 'Invalid To header' }); t.at('2026-10-21', 10, 0); t.ctx.cueSweep();
  const s = t.ctx.cueApprove(batchOf(t).id, { send: true });
  assert.strictEqual(s.status, 'Done, drafts incomplete'); assert.strictEqual(t.log.sent.length, 3, 'three tries, one refused');
  const bad = s.batch.items.filter(i => i.failed); assert.strictEqual(bad.length, 1); assert.ok(/HTTP 400\): Invalid To header/.test(bad[0].error), bad[0].error);
  deq(chase(t).map(r => r[5]).sort(), [0, 1, 1]);
  const r = mRow(t, bad[0].key); assert.ok(!r[5] && !r[6], 'the refused one: no count and no next date');
  t.at('2026-10-21', 11, 0); t.ctx.cueResume(); assert.strictEqual(t.log.sent.length, 3, 'not resent by itself');
  assert.ok(t.tabs.Chat.rows.some(x => /2 emails sent/.test(x[2])), JSON.stringify(t.tabs.Chat.rows.map(x => x[2]).slice(-3)));
});

test('CS3 Cancelling a scheduled batch counts nothing (acceptance 3)', () => {
  const t = mBox(); t.ctx.cueSweep(); const id = batchOf(t).id; t.at('2026-10-21', 7, 40);
  assert.strictEqual(t.ctx.cueApprove(id, { send: true }).status, 'Scheduled'); t.ctx.cueSweepCancel(id);
  assert.ok(!t.log.sent); assert.ok(chase(t).every(r => !r[5] && !r[6]), 'no counts, no dates');
});

test('CS4 A draft Kiko sends from Gmail is counted once, on the day it was sent, even across two checks (acceptance 4)', () => {
  const t = mBox(); t.ctx.cueSweep(); t.ctx.cueApprove(batchOf(t).id, { send: false });
  const id = mRow(t, 'rfq:bbbbbbbbbbbbbbbb')[8].split(' ')[1];
  t.opts.draftGone = { [id]: { sent: true, ms: PH('2026-10-21', 15, 30), newMsg: true, newId: 'm-sent-new-1', to: 'hi@mats.example' } };
  t.at('2026-10-22', 7, 0); t.ctx.cueSweep();
  deq(mRow(t, 'rfq:bbbbbbbbbbbbbbbb').slice(4, 9), ['2026-10-21', 1, '2026-10-24', false, 'sent from Gmail']);
  assert.ok(!batchOf(t).batch.items.some(i => i.key === 'rfq:bbbbbbbbbbbbbbbb'), 'not due again until its next date');
  t.at('2026-10-23', 7, 0); t.ctx.cueSweep(); assert.strictEqual(mRow(t, 'rfq:bbbbbbbbbbbbbbbb')[5], 1, 'counted once');
});

test('CS4b A draft Kiko edits, then sends from Gmail: the new draft and sent message ids are followed, counted once (acceptance 4)', () => {
  const t = mBox(); t.ctx.cueSweep(); t.ctx.cueApprove(batchOf(t).id, { send: false });
  const key = 'rfq:bbbbbbbbbbbbbbbb', id = mRow(t, key)[8].split(' ')[1];
  t.opts.draftEdited = { [id]: 'm-edited-' + id };
  t.at('2026-10-22', 7, 0); t.ctx.cueSweep();
  assert.ok(/^draft draft-\d+ m-edited-draft-\d+ thr-draft-\d+ \d+$/.test(mRow(t, key)[8]), mRow(t, key)[8]);
  t.opts.draftGone = { [id]: { sent: true, ms: PH('2026-10-22', 15, 30), newMsg: true, newId: 'm-sent-edited-1', to: 'hi@mats.example' } };
  t.at('2026-10-23', 7, 0); t.ctx.cueSweep();
  deq(mRow(t, key).slice(4, 9), ['2026-10-22', 1, '2026-10-25', false, 'sent from Gmail']);
  t.at('2026-10-24', 7, 0); t.ctx.cueSweep(); assert.strictEqual(mRow(t, key)[5], 1, 'counted once');
});

test('CS4c A draft deleted unsent can be replaced on the next check, and counts nothing (acceptance 4)', () => {
  const t = mBox(); t.ctx.cueSweep(); t.ctx.cueApprove(batchOf(t).id, { send: false });
  const key = 'rfq:bbbbbbbbbbbbbbbb', old = mRow(t, key)[8].split(' ')[1];
  t.opts.draftGone = { [old]: {} };
  t.at('2026-10-22', 7, 0); t.ctx.cueSweep();
  const b = batchOf(t), line = b.batch.items.filter(i => i.key === key)[0];
  assert.ok(line && !line.reused, 'a fresh line replaces the deleted unsent draft');
  t.ctx.cueApprove(b.id, { send: false });
  assert.strictEqual(t.log.gmail.length, 4, 'one new draft only');
  const r = mRow(t, key); assert.ok(!r[5] && !r[6], 'nothing counted or scheduled'); assert.ok(r[8].indexOf(old) < 0, 'the old draft id is gone');
});

test('CS4d If Gmail cannot say whether a vanished draft was sent, do not count it and do not make a new draft (acceptance 4)', () => {
  const t = mBox(); t.ctx.cueSweep(); t.ctx.cueApprove(batchOf(t).id, { send: false });
  const key = 'rfq:bbbbbbbbbbbbbbbb', old = mRow(t, key)[8].split(' ')[1], note = mRow(t, key)[8];
  t.opts.draftGone = { [old]: {} }; t.opts.threadFail = 503;
  t.at('2026-10-22', 7, 0); t.ctx.cueSweep();
  const line = batchOf(t).batch.items.filter(i => i.key === key)[0];
  assert.ok(line && line.reused && line.draft_msg === 'm-' + old, 'the old draft is held, not replaced: ' + JSON.stringify(line));
  assert.strictEqual(t.log.gmail.length, 3, 'no new draft'); assert.strictEqual(mRow(t, key)[5], 0, 'not counted'); assert.strictEqual(mRow(t, key)[8], note, 'the note is kept');
});

test('CS5 A rerun reuses the draft already in Gmail: no second draft, no new words (acceptance 5)', () => {
  const t = mBox(); t.ctx.cueSweep(); t.ctx.cueApprove(batchOf(t).id, { send: false });
  const made = t.log.gmail.length, gpt = t.log.gpt.length, ids = chase(t).map(r => r[8].split(' ')[1]);
  t.at('2026-10-22', 7, 0); t.ctx.cueSweep(); const b = batchOf(t);
  assert.ok(b.batch.items.every(i => i.reused), 'every line reused'); deq(b.batch.items.map(i => i.draft_msg).sort(), ids.map(x => 'm-' + x).sort());
  assert.strictEqual(t.log.gpt.length, gpt, 'no AI call for lines already drafted');
  t.at('2026-10-22', 10, 0); t.ctx.cueApprove(b.id, { send: true });
  assert.strictEqual(t.log.gmail.length, made, 'no second draft'); assert.strictEqual(t.log.sent.length, 3, 'the same drafts go out');
  assert.ok(chase(t).every(r => r[5] === 1 && r[8] === 'sent'));
});

test('CS6 No clear answer from Gmail: not counted, never sent again, Check Gmail on the line and the next day (acceptance 6)', () => {
  const t = mBox({ sendCode: 503 }); t.at('2026-10-21', 10, 0); t.ctx.cueSweep();
  const s = t.ctx.cueApprove(batchOf(t).id, { send: true }), u = s.batch.items.filter(i => i.unsure), tries = t.log.sent.length;
  assert.strictEqual(u.length, 1); assert.ok(!u[0].error && !u[0].sent_id); assert.strictEqual(s.status, 'Done', 'not a failure to retry');
  const r = mRow(t, u[0].key); assert.ok(!r[5] && !r[6] && /^unsure 2026-10-21T02:00:00\.000Z draft-\d+ m-draft-\d+ thr-draft-\d+ \d+$/.test(r[8]), String(r));
  assert.ok(t.tabs.Chat.rows.some(x => /2 emails sent, 1 to check in Gmail \(not counted\)/.test(x[2])));
  t.opts.draftGone = { [r[8].split(' ')[2]]: {} };   // the draft left Drafts but Gmail shows no sent message: still unclear
  t.at('2026-10-24', 7, 0); t.ctx.cueSweep(); const n = batchOf(t), line = n.batch.items.filter(i => i.key === u[0].key)[0];
  assert.ok(line.unsure && !line.selected, 'still Check Gmail, not ticked'); t.at('2026-10-24', 10, 0); t.ctx.cueApprove(n.id, { send: true });
  assert.strictEqual(t.log.sent.slice(tries).filter(x => x === r[8].split(' ')[2]).length, 0, 'the unclear draft is not sent again');
  assert.ok(!mRow(t, u[0].key)[5], 'still not counted');
});

test('CS7 The chase limit counts real sends only: drafts never reach it (acceptance 7)', () => {
  const t = mBox({}, { max: 1 });
  for (const d of ['2026-10-21', '2026-10-22', '2026-10-23']) { t.at(d, 7, 0); t.ctx.cueSweep(); t.ctx.cueApprove(batchOf(t).id, { send: false }); }
  t.at('2026-10-24', 7, 0); t.ctx.cueSweep(); const b = batchOf(t);
  assert.strictEqual(b.batch.stopped.length, 0); assert.strictEqual(b.batch.items.length, 3);
  assert.strictEqual(t.log.gmail.length, 3, 'three drafts in all, reused each day');
});

test('CS9 Saved counts and dates stay as they are: an old "draft" row without ids is left alone (acceptance 9)', () => {
  const t = mBox(); const it = { key: 'rfq:aaaaaaaaaaaaaaaa', kind: 'nudge', project: 'Acme Party', who: 'Sonic Pro' };
  t.ctx.cueChaseWrite_(t.ctx.cueChaseLog_(), it, { last: '2026-10-15', times: 1, next: '2026-10-18', note: 'draft' });
  t.at('2026-10-21', 7, 0); t.ctx.cueSweep(); const line = batchOf(t).batch.items.filter(i => i.key === it.key)[0];
  assert.ok(line && !line.reused && line.times === 1); deq(mRow(t, it.key).slice(4, 9), ['2026-10-15', 1, '2026-10-18', false, 'draft']);
});

test('CS12 info@ lines (payments through Canvas): no receipt is Check Gmail with no ids; only a Canvas receipt counts; the line names info@ (acceptance 12)', () => {
  let ret = ''; const t = mBox({}, { mailbox: 'info@', send: () => ret, draft: () => 'info-draft' }); t.at('2026-10-21', 10, 0); t.ctx.cueSweep();
  assert.ok(t.ctx.cueView_(batchOf(t)).batch.items.every(i => i.mailbox === 'info@'));
  const s = t.ctx.cueApprove(batchOf(t).id, { send: true }); assert.strictEqual(s.batch.items.filter(i => i.unsure).length, 3);
  assert.ok(chase(t).every(r => !r[5] && /^unsure \S+$/.test(r[8])), 'no ids for an info@ line');
  t.at('2026-10-24', 7, 0); t.ctx.cueSweep(); assert.ok(batchOf(t).batch.items.every(i => i.unsure && !i.selected));
  const u = mBox({}, { mailbox: 'info@', send: () => 'canvas-1', draft: () => 'info-draft' }); u.at('2026-10-21', 10, 0); u.ctx.cueSweep(); u.ctx.cueApprove(batchOf(u).id, { send: true });
  assert.ok(chase(u).every(r => r[5] === 1 && r[8] === 'sent'));
});

test('CS10-13 the card: in-Drafts line and Open draft, Check Gmail label (not a button) with note and Open Gmail Sent, failed with reason, info@ note; button sizes (acceptance 10, 11, 12, 13)', () => {
  const page = cuePage();
  const src = page.slice(page.indexOf('  var swOpen = {};'), page.indexOf('  // ---- Settings page'));
  const ctx = vm.createContext({ document: { addEventListener() {} }, String, Number, Date, JSON, encodeURIComponent });
  vm.runInContext('var SWEEP_GROUP = {}; function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"); } function metricLine() { return ""; }\n'
    + src + '\nthis.card = sweepCardHtml;', ctx);
  const it = o => Object.assign({ kind: 'rfq', label: 'RFQ reminders', project: 'Expo', priority: 'normal', times: 0, removed: '', task_id: '', action: '', no_email: false, send_ok: true, body: 'Hi' }, o);
  const h = ctx.card({ id: 'R1', status: 'Needs you', day: '2026-10-22', notes: [], batch: { over: 0, stopped: [], items: [
    it({ key: 'rfq:a', who: 'Ana', to: 'a@x.ph', made: true, reused: true, draft_msg: 'm-draft-1', selected: true }),
    it({ key: 'rfq:b', who: 'Ben', to: 'b@x.ph', unsure: '2026-10-21T02:00:00.000Z' }),
    it({ key: 'rfq:c', who: 'Cy', to: 'c@x.ph', failed: true, error: 'Gmail did not send it; it is still in your Drafts (HTTP 400): Invalid To header' }),
    it({ key: 'payment:d', kind: 'payment', label: 'C7 Payment chasers', who: 'Dee', to: 'd@x.ph', mailbox: 'info@', unsure: '2026-10-21T02:00:00.000Z' }),
    it({ key: 'payment:e', kind: 'payment', label: 'C7 Payment chasers', who: 'Eve', to: 'e@x.ph', mailbox: 'info@', selected: true })] } });
  const line = k => { const i = h.indexOf('data-swfold="R1|' + k + '"'); return h.slice(i, h.indexOf('</details>', h.indexOf('<div', i))); };
  const a = line('rfq:a');
  assert.ok(/<span class="tag warn">in Drafts<\/span>/.test(a) && /Draft already in your Gmail, not sent yet\. Not counted until it goes out\./.test(a));
  assert.ok(/<div class="actions swst"><a class="btn ghost" href="https:\/\/mail\.google\.com\/mail\/u\/0\/#drafts\?compose=m-draft-1" target="_blank" rel="noopener"[^>]*>Open draft in Gmail<\/a>/.test(a));
  assert.ok(!/<textarea/.test(a), 'a reused draft keeps its own words');
  const b = line('rfq:b');
  assert.ok(/<span class="tag crit">Check Gmail<\/span>/.test(b) && !/<button[^>]*>Check Gmail/.test(b), 'the label is not a button');
  assert.ok(/Tried to send at 2026-10-21 10:00 but got no clear answer\. Not counted\. Cue won't send it again\./.test(b));
  assert.ok(/href="https:\/\/mail\.google\.com\/mail\/u\/0\/#sent"[^>]*>Open Gmail Sent<\/a>/.test(b) && !/type="checkbox"/.test(b), 'no tick on a Check Gmail line');
  const c = line('rfq:c'); assert.ok(/<span class="tag crit">failed<\/span>/.test(c) && /<div class="err">Gmail did not send it; it is still in your Drafts \(HTTP 400\): Invalid To header<\/div>/.test(c));
  const d = line('payment:d'); assert.ok(/Check the info@ mailbox's Sent folder\./.test(d) && !/mail\.google\.com/.test(d), 'info@: names the mailbox, no Gmail buttons');
  const e = line('payment:e'); assert.ok(/Goes from the info@ mailbox, not your Gmail\./.test(e) && !/mail\.google\.com/.test(e));
  const css = fs.readFileSync(require('path').join(__dirname, '..', 'src', 'IndexStyle.html'), 'utf8');
  assert.ok(/@media \(max-width:640px\) \{ \.card\.sweep \.btn \{ min-height:44px;/.test(css), '44 px on phones, every button on the card');
  assert.ok(/\.card \.actions \.btn, \.card > \.btn \{ min-height:30px;/.test(css), '30 px from 641 px up');
  // Acceptance 13 covers every button on the card, not only the two new links: the phone rule is keyed to the card's own class,
  // and every card button (Skip today, Stop chasing, Approve and send, Drafts only, Close without sending) carries .btn inside it.
  assert.ok(h.startsWith('<div class="card sweep need">'), 'the Chasers card carries the sweep class');
  ['Skip today', 'Stop chasing', 'Approve and send', 'Drafts only', 'Close without sending'].forEach(t =>
    assert.ok(new RegExp('<button class="btn[^"]*"[^>]*>' + t + '</button>').test(h), t + ' is a .btn on the card'));
});
