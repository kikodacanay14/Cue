// Part of test/cue.test.js, loaded in file-name order into one shared scope. Feature: instant Cue messages for Kiko
// (CUE-LIVE-2026-12-08, src/CueLive.gs, the hook in cueChat_, the screen's live connection in src/IndexThreads.html, and the
// LiveRoom in alerts/alerts-worker.js). Kiko 8 Dec 2026: option A 14:00Z, answers 15:00Z, mockups 15:07Z, "Approve" 15:09Z.

const lvBox = o => paBox(o);   // paBox (99-phone-alerts.js) answers /live/ping and keeps each ping in t.pings

test('LV-T1 cueLiveTicket: owner only; a wss address with a 10-minute ticket signed with Cue\'s key; null when alerts are not connected', () => {
  assert.throws(() => lvBox({ viewer: 'staff@example.com' }).ctx.cueLiveTicket(), /private to its owner/);
  assert.strictEqual(sandbox().ctx.cueLiveTicket(), null);
  const t = lvBox(), now = t.ctx.cueNow_(), r = t.ctx.cueLiveTicket();
  const m = /^wss:\/\/cue-alerts\.example\.workers\.dev\/live\/ws\?t=(\d{13})\.([\w-]{43})$/.exec(r.url);
  assert.ok(m, r.url);
  assert.strictEqual(+m[1], now + 10 * 60 * 1000); assert.strictEqual(r.exp, now + 10 * 60 * 1000);
  assert.strictEqual(m[2], require('crypto').createHmac('sha256', 'ca-key-not-real').update('cue-live:' + m[1]).digest('base64url'), 'the Worker checks the same HMAC');
});

test('LV-T5 cueLivePing_ never throws: no key, Worker down or refusing; the chat line is saved either way', () => {
  assert.strictEqual(sandbox().ctx.cueLivePing_('cue-1'), 'not set up');
  const down = lvBox({ liveDown: true });
  assert.strictEqual(down.ctx.cueLivePing_('cue-1'), 'failed');
  down.ctx.cueChat_('Cue', 'Truck is at the venue.', 'cue-1');
  assert.strictEqual(down.tabs.Chat.rows[down.tabs.Chat.rows.length - 1][2], 'Truck is at the venue.');
  assert.strictEqual(lvBox({ liveStatus: 403 }).ctx.cueLivePing_('cue-1'), 'failed');
});

test('LV-T6 every saved chat line pings once with its thread id and Cue\'s key; a repeat that is not saved does not ping', () => {
  const t = lvBox();
  t.ctx.cueChat_('Kiko', 'Is the truck there yet?', 'cue-1');
  t.ctx.cueChat_('Cue', 'Morning update', '');
  t.ctx.cueChat_('Cue', '', 'cue-2');
  t.ctx.cueChat_('Cue', 'Morning update', '');   // word for word the newest Cue line here: not posted again (cueChatRepeat_)
  assert.deepStrictEqual(t.pings.map(p => p.body.thread), ['cue-1', '', 'cue-2']);
  assert.ok(t.pings.every(p => p.auth === 'Bearer ca-key-not-real'));
  assert.ok(t.pings.every(p => Object.keys(p.body).join() === 'thread'), 'only the thread id leaves Google, never the text');
  const c = lvBox(); c.ctx.CUE_CHECK_ON_ = true; c.ctx.cueCheckTag_ = () => 'check';
  c.ctx.cueChat_('Cue', 'Check line', 'cue-1');
  assert.strictEqual(c.pings.length, 0, 'Check Cue\'s test lines do not reach Kiko\'s screens');
});

test('LV-T9 the screen: live connection with a 20-second fallback, reconnect with backoff, refresh on a signal', () => {
  const h = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexThreads.html'), 'utf8');
  assert.ok(/call\('cueLiveTicket'/.test(h), 'asks Cue for a ticket');
  assert.ok(/new WebSocket\(/.test(h), 'opens the live connection');
  assert.ok(/onclose[\s\S]{0,200}liveRetry\(\)/.test(h), 'reconnects when the connection closes');
  assert.ok(/Math\.min\(live\.wait \* 2, 60000\)/.test(h), 'backs off up to a minute');
  assert.ok(/setTimeout\(refresh, busy\(\) \? 2000 : 20000\)/.test(h), 'the 20-second check stays');
  assert.ok(/visibilitychange[\s\S]{0,160}liveOn\(\)/.test(h), 'a shown tab reconnects');
});
