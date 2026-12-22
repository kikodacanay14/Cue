// Part of test/cue.test.js, loaded in file-name order into one shared scope. Feature: personal receipts never reach Drive, and batch
// files stay in the page until "done". PERSONAL-HELD-2026-12-23 (senior review of PR #570). Uses poPage (18-personal-off.js), which runs
// the page's own send, batch and upload code against the server code.
const pgFile = n => Object.assign({ size: 9 }, PE_PNG, { name: n });
const pgUploads = p => p.ui.calls.filter(c => c === 'cueUpload').length;
function pgTask(p, more) {
  const id = 'cue-20261021020000-0001', now = p.ctx.cueNow_();
  p.tabs.Requests.rows.push([id]);
  p.ctx.cueSave_(p.ctx.cueSheet_('Requests'), p.tabs.Requests.rows.length, Object.assign({ id, kind: 'intake', created: new Date(now).toISOString(), started: now, text: 'Unilever launch', files: [],
    status: 'Done', stage: 'Done', metrics: { ai_calls: 0, calls: [] }, notes: [] }, more));
  return id;
}
/** Make the next call of one server function fail, before it runs. */
function pgFail(p, fn, nth) { const real = p.ui.call; let n = 0; p.ui.call = (f, a, ok, bad) => f === fn && ++n === (nth || 1) ? (p.ui.calls.push(f), bad(new Error('network'))) : real(f, a, ok, bad); }

test('PB1 a personal message in an open batch: no held receipt is in Drive, and "saved nothing" is true', () => {
  const p = poPage(); p.say('more coming', [pgFile('a.png')]); p.say('personal expense, lunch and dinner', [pgFile('b.png')]);
  assert.ok(!p.tabs.Chat.rows.some(r => /saved nothing/.test(r[2])), 'no answer while the batch is still open'); deq(p.writes(), [], 'nothing in Drive while held');
  p.say('done'); deq([p.ui.errs, p.writes(), p.ui.state.batches], [[], [], {}]);
  assert.ok(/Send this to Dot.*saved nothing: no file, no row/.test(p.last()), p.last());
});
test('PB2 a personal receipt sent with Reply: no upload, not added to that task, and Cue names Dot', () => {
  const p = poPage(), id = pgTask(p); p.ui.replyTo = id; p.say('personal expense, lunch', [pgFile('a.png')]);
  deq([p.ui.errs, p.ui.calls, p.writes()], [[], ['cueSend'], []]); deq(p.ctx.cueLoad_(id).s.files, []);
  assert.ok(/Send this to Dot.*saved nothing/.test(p.last()), p.last());
  assert.ok(p.tabs.Chat.rows.some(r => /a\.png/.test(r[2]) && r[3] === '↩' + id), 'Kiko\'s line keeps its quote');
  const q = poPage(), k = pgTask(q); q.ui.replyTo = k; q.say('here is the brief', [pgFile('brief.png')]);
  assert.strictEqual(q.ctx.cueLoad_(k).s.files.length, 1, 'any other file still joins the task');
});
test('PB3 the trash step never touches a file a saved task uses, or one from another day', () => {
  const p = poPage(), id = pgTask(p), f = p.ctx.cueUpload(pgFile('brief.png')); p.ctx.cueSend('here is the brief', [{ id: f.id }], '', '', id);
  const r = p.ctx.cueSend('personal expense', [{ id: f.id, name: 'brief.png' }], '');
  assert.ok(!p.drive.meta[f.id].trashed); assert.ok(/brief\.png stays in your Drive because a saved task uses it/.test(r.reply), r.reply);
  const old = p.ctx.cueUpload(pgFile('old.png')); p.ctx.__wait(25 * 3600000);
  const o = p.ctx.cueSend('personal expense', [{ id: old.id, name: 'old.png' }], '');
  assert.ok(!p.drive.meta[old.id].trashed); assert.ok(/could not remove old\.png/.test(o.reply), o.reply);
});
test('PB4 a thread: a personal receipt is never uploaded, so a failed send leaves nothing in Drive; also while an intake card waits there', () => {
  const p = poPage(), id = pgTask(p); p.say('personal expense, lunch', [pgFile('a.png')], id);
  deq([p.ui.errs, p.ui.calls, p.writes()], [[], ['cueSend'], []]); assert.ok(/saved nothing/.test(p.last()));
  const q = poPage(), k = pgTask(q); pgFail(q, 'cueSend'); q.say('personal expense, lunch', [pgFile('a.png'), pgFile('b.png')], k);
  deq([q.ui.errs, q.writes()], [['network'], []]);
  const w = poPage(), h = pgTask(w, { phased: true, phase: 1, status: 'Needs you' }); w.say('personal expense, lunch', [pgFile('a.png')], h);
  deq([w.ui.errs, w.writes(), w.ctx.cueLoad_(h).s.files], [[], [], []]); assert.ok(/Send this to Dot/.test(w.last()));
});
test('PB5 the last file sent with "done, personal expense" is not uploaded either', () => {
  const p = poPage(); p.say('more coming', [pgFile('a.png')]); p.say('done, personal expense', [pgFile('b.png')]);
  deq([p.ui.errs, p.writes(), pgUploads(p)], [[], [], 0]); assert.ok(/saved nothing/.test(p.last()));
});
test('PB6 a batch of business files uploads only at "done", and the task gets every file', () => {
  const p = poPage(); p.say('New event for our client, more coming', [pgFile('a.png')]); p.say('', [pgFile('b.png')]);
  deq([pgUploads(p), p.writes(), p.ui.state.batches.main.count], [0, [], 2]);
  p.say('done'); deq(p.ui.errs, []); assert.strictEqual(pgUploads(p), 2);
  const s = p.state(p.tabs.Requests.rows[1][0]); deq(s.files.map(f => f.name), ['a.png', 'b.png']);
});
test('PB7 a mixed batch: nothing is uploaded or trashed, and the files not marked personal go back in the box', () => {
  const p = poPage(); p.say('LED wall receipt for Unilever, more coming', [pgFile('led.png')]); p.say('personal expense, lunch', [pgFile('lunch.png')]); p.say('done');
  deq([p.ui.errs, p.writes()], [[], []]); deq(p.ui.pending.map(f => f.name), ['led.png']);
  assert.ok(p.ui.shown.some(x => /led\.png is back in the box/.test(x)), JSON.stringify(p.ui.shown));
  p.say('New event for our client, the receipt is attached', p.ui.pending); deq(p.state(p.tabs.Requests.rows[1][0]).files.map(f => f.name), ['led.png'], 'and it can be sent as business');
  const q = poPage(); q.say('more coming', [pgFile('led.png')]); q.say('', [pgFile('lunch.png')]); q.say('done, the second one is a personal expense');
  deq([q.writes(), q.ui.pending.map(f => f.name)], [[], ['led.png', 'lunch.png']], 'Cue cannot tell which is which, so both come back');
  const one = poPage(); one.say('more coming', [pgFile('lunch.png')]); one.say('done, personal expense'); deq(one.ui.pending, [], 'one file cannot be mixed');
});
test('PB8 files an older page already uploaded: with more than one, Cue trashes none and says so', () => {
  const p = poPage(), a = p.ctx.cueUpload(pgFile('led.png')), b = p.ctx.cueUpload(pgFile('lunch.png'));
  p.ui.state.batches = p.ctx.cueBatchAdd('', '', [{ id: a.id }, { id: b.id }]); p.say('done, the second one is a personal expense');
  deq([a.id, b.id].map(i => !!p.drive.meta[i].trashed), [false, false]);
  assert.ok(/cannot tell which of led\.png, lunch\.png are personal/.test(p.last()) && !/saved nothing/.test(p.last()), p.last());
});
test('PB9 "done" when an upload fails: the text and every file go back in the box, and a second try uploads only what is missing', () => {
  const p = poPage(); p.say('New event for our client, more coming', [pgFile('a.png')]); p.say('', [pgFile('b.png')]); pgFail(p, 'cueUpload', 2); p.say('done');
  assert.ok(/b\.png did not upload/.test(p.ui.errs[0])); assert.strictEqual(p.box.value, 'New event for our client'); deq(p.ui.pending.map(f => f.name), ['a.png', 'b.png']);
  p.say(p.box.value, p.ui.pending); assert.strictEqual(Object.keys(p.drive.files).length, 2, 'a.png is not uploaded twice');
  deq(p.state(p.tabs.Requests.rows[1][0]).files.map(f => f.name), ['a.png', 'b.png']);
});
test('PB10 a reloaded page no longer has the held files: Cue says so, sends nothing, and gives the text back', () => {
  const p = poPage(); p.say('New event for our client, more coming', [pgFile('a.png')]); vm.runInContext('braw = {}', p.ui);   // a reload empties the page
  assert.ok(/a\.png is no longer in this page/.test(p.ui.batchGone('')), 'the bar says it before Done');
  p.say('', [pgFile('b.png')]); p.say('done');
  deq([p.writes(), p.tabs.Requests.rows.length], [[], 1]); assert.strictEqual(p.box.value, 'New event for our client'); deq(p.ui.pending.map(f => f.name), ['b.png']);
  assert.ok(p.ui.shown.some(x => /a\.png is no longer in this page.*Attach it again/.test(x)), JSON.stringify(p.ui.shown));
});
test('PB11 the held list keeps names and sizes only, and refuses a wrong type, a big file and more than 30', () => {
  const t = sandbox({ allow: [] }), f = (n, o) => Object.assign({ key: 'k' + String(n).padStart(9, '0'), name: n + '.png', type: 'image/png', size: 5 }, o);
  t.ctx.cueBatchAdd('', '', [f(1, { data: 'SECRET' })]); assert.ok(!/SECRET/.test(t.props['CUE_BATCH:main'])); deq(t.ctx.cueBatchAdd('', '', [f(1)]).main.count, 1, 'a file sent twice counts once');
  assert.throws(() => t.ctx.cueBatchAdd('', '', [f(2, { type: 'application/zip' })]), /Cue reads photos/);
  assert.throws(() => t.ctx.cueBatchAdd('', '', [f(2, { size: 11 * 1048576 })]), /over 10 MB/);
  assert.throws(() => t.ctx.cueBatchAdd('', '', Array.from({ length: 30 }, (_, i) => f(i + 2))), /most for one task \(30 files\)/);
  const r = t.ctx.cueBatchTake('', 'go'); deq(r.files, [{ key: 'k000000001', name: '1.png' }]); assert.ok(!t.log.drive, 'no Drive call');
});
test('PB12 a project expense sent as a batch still goes to the expense path with its files, and nothing goes to Drive', () => {
  const p = poPage(); let sent = null; const real = p.ui.call; p.ui.call = (f, a, ok, bad) => f === 'cueExpense' ? (sent = a, p.ui.calls.push(f), ok({ id: 'x' })) : real(f, a, ok, bad);
  p.say('record this expense for the JBL booth, more coming', [pgFile('a.png')]); p.say('', [pgFile('b.png')]); p.say('done');
  deq([p.ui.errs, p.writes()], [[], []]); deq(sent && sent[1].map(f => [f.name, !!f.data]), [['a.png', true], ['b.png', true]]);
});
