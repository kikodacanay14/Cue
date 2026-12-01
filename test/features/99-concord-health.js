// Part of test/cue.test.js. Feature: Cue's heartbeat for Concord's online check (CONCORD-HEALTH-2026-12-01, src/CueConcord.gs and
// alerts/alerts-worker.js /beat and /concord/*). Kiko 26 Nov 2026 06:21Z "1. Yes"; 1 Dec 2026 17:11Z "3. B".

const CH_URL = 'https://cue-alerts.example.workers.dev';
function chBox(o = {}) {
  const sent = [];
  const t = sandbox({ props: Object.assign({ CUE_ALERTS_URL: CH_URL, CUE_ALERTS_KEY: 'ca-key-not-real' }, o.props || {}),
    web: req => {
      if (String(req.url).indexOf(CH_URL) !== 0) return null;
      const p = String(req.url).slice(CH_URL.length);
      sent.push({ path: p, auth: (req.headers || {}).Authorization });
      if (o.down) return resp(503, { error: 'down' });
      if (p === '/beat') return resp(200, { at: '2026-12-01T17:00:00Z' });
      if (p === '/concord/open') return resp(200, o.paired ? { paired: true } : { paired: false, minutes: 10 });
      return resp(404, {});
    } });
  t.sent = sent;
  return t;
}
const chProp = (t, k) => t.ctx.PropertiesService.getScriptProperties().getProperty(k);

test('CH1 without the cue-alerts key nothing is sent and nothing fails', () => {
  const t = sandbox();
  assert.strictEqual(t.ctx.cueConcordTick_(), 'not set up');
});

test('CH2 heartbeat with Cue\'s key, at most every 15 minutes', () => {
  const t = chBox({ paired: true });
  assert.strictEqual(t.ctx.cueConcordTick_(), 'beat,paired');
  assert.ok(t.sent.every(x => x.auth === 'Bearer ca-key-not-real'));
  t.ctx.__wait(5 * 60e3); assert.strictEqual(t.ctx.cueConcordTick_(), 'nothing due');
  t.ctx.__wait(10 * 60e3 + 1000); assert.strictEqual(t.ctx.cueConcordTick_(), 'beat');
  deq(t.sent.map(x => x.path), ['/beat', '/concord/open', '/beat']);
});

test('CH3 pairing window opens once a day until Concord is paired, then never again', () => {
  const t = chBox();
  assert.strictEqual(t.ctx.cueConcordTick_(), 'beat,open');
  t.ctx.__wait(20 * 60e3); assert.strictEqual(t.ctx.cueConcordTick_(), 'beat', 'not again the same day');
  t.ctx.__wait(24 * 3600e3); assert.strictEqual(t.ctx.cueConcordTick_(), 'beat,open');
  assert.strictEqual(chProp(t, 'CUE_CONCORD_PAIRED'), null);
  const p = chBox({ paired: true });
  p.ctx.cueConcordTick_(); assert.strictEqual(chProp(p, 'CUE_CONCORD_PAIRED'), '1');
  p.ctx.__wait(48 * 3600e3); p.ctx.cueConcordTick_();
  assert.strictEqual(p.sent.filter(x => x.path === '/concord/open').length, 1);
});

test('CH4 a failed answer is logged, not saved, and retried next tick; nothing here sends mail', () => {
  const t = chBox({ down: true });
  assert.strictEqual(t.ctx.cueConcordTick_(), 'nothing due');
  assert.strictEqual(chProp(t, 'CUE_CONCORD_BEAT_AT'), null);
  assert.strictEqual(chProp(t, 'CUE_CONCORD_OPEN_AT'), null);
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'CueConcord.gs'), 'utf8');
  assert.ok(!/GmailApp|MailApp|drafts|messages\/send/.test(code), 'no mail from this file');
});
