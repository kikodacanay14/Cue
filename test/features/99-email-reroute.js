// Part of test/cue.test.js. EMAIL-REROUTE-2026-12-02 (Kiko 2 Dec 2026 05:01:38Z: "Change the Mark Read to Reroute and then when clicked
// the Destination becomes a dropdown of agent names"; 05:05:12Z chose "Save or Cancel marks it read"; mockup approved 05:13:50Z "approve").
// Uses eicView / eicGrab from 99-email-intake-card.js.
const rrRouted = [
  { number: 1, msg_id: 'r1', from: 'buyer@client.example', subject: 'RFQ: HK trip', routed_to: 'AS agent', why: 'RFQ',
    correction: { handoff_key: 'EI:r1', revision: 1, eligible_roles: ['AS', 'ECII', 'FINANCE', 'ADMIN', 'ECI', 'MULTIMEDIA'] } },
  { number: 2, msg_id: 'r2', from: 'billing@supplier.example', subject: 'Invoice 2211', routed_to: 'Finance agent', why: 'invoice' }];
const rrHeld = [{ number: 3, msg_id: 'h3', from: 'events@client.example', subject: 'Sound system', decision_needed: true }];
const rrSkipped = [{ number: 4, msg_id: 's4', from: 'alerts@x.example', subject: 'Alert', noise_kind: 'Alert' }];
const rrCard = () => { const v = eicView({ run: eicRun, routed: rrRouted, not_routed: rrHeld, skipped: rrSkipped }), ctx = eicGrab(); return { v, ctx }; };
test('RR1 the card shows Reroute where Mark read was, and no dropdown until it is tapped', () => {
  const { v, ctx } = rrCard(), html = ctx.agdUpdHtml(v);
  assert.ok(/data-act="agd-reroute" data-id="[^"]+">Reroute<\/button>/.test(html), html.slice(-600));
  assert.ok(!/Mark read/.test(html) && !/data-reroute/.test(html) && !/Save routes/.test(html));
});
test('RR2 after Reroute each Destination is a tick list of the agents; the current agent replies; held rows ask; others say why not', () => {
  const { v, ctx } = rrCard(); ctx.agdReroute[v.id] = {}; const html = ctx.agdUpdHtml(v);
  const pick = (row) => (html.match(new RegExp('<div class="pick" data-reroute[^>]*data-row="' + row + '"[\\s\\S]*?</div></div>')) || [''])[0];
  const r1 = pick('r1'), h3 = pick('h3');
  assert.ok(/data-kind="routed" data-cur="AS"/.test(r1) && /aria-expanded="false"[^>]*>Account Specialist<\/button>/.test(r1), r1);
  assert.ok(/<input type="checkbox" data-rrtick value="AS" checked> Account Specialist<span class="cue-email-pill">Replies<\/span>/.test(r1), 'the current agent is ticked and replies');
  assert.ok(/value="ECII"> Procurement Specialist</.test(r1) && /value="MULTIMEDIA"> Multimedia</.test(r1), 'all six, ECII included (approved point A5)');
  assert.ok(/data-kind="held" data-cur=""/.test(h3) && />Choose agents<\/button>/.test(h3) && (h3.match(/data-rrtick/g) || []).length === 6 && !/ checked/.test(h3), h3);
  assert.ok(/class="menu" role="group" aria-label="Send to" hidden><div class="lead">Tick every agent who should get it\. The first one ticked replies to the sender\.<\/div>/.test(r1), 'menu closed until the button is tapped');
  assert.ok(!pick('r2') && /Finance agent<span class="cue-email-from">Can't reroute this one yet<\/span>/.test(html), 'no reroute key, no tick list');
  assert.ok(/data-kind="held" data-cur=""/.test(pick('s4') || ''), 'a skipped email reroutes like a held one (EMAIL-ROUTE-SKIPPED-2026-12-03)');
  assert.ok(/<div class="actions"[^>]*><button class="btn ghost" type="button" data-act="agd-reroute-cancel"[^>]*>Cancel<\/button><button class="btn ghost"[^>]*>Lessons<\/button><button class="btn" type="button" data-act="agd-reroute-save"[^>]*>Save routes<\/button>/.test(html), "Cancel sits beside Save routes");
  assert.ok(!/>Reroute<\/button>/.test(html) && !/Mark read/.test(html) && !/<select class="cue-email-rr"/.test(html));
});
test('RR3 a row with a saved route shows its destination, not a dropdown', () => {
  const v = eicView({ run: eicRun, not_routed: rrHeld }), ctx = eicGrab();
  v.agd.replies = [{ route_correction: { action: 'route', card_id: v.agd.draft_id, msg_id: 'h3', number: 3, to_role: 'FINANCE' } }];
  ctx.agdReroute[v.id] = {}; assert.ok(!/data-reroute/.test(ctx.agdUpdHtml(v)));
});
test('RR4 the page wiring: Save routes sends changed rows (replier plus copies) through the correction and route chain, then marks read', () => {
  const page = cuePage();
  assert.ok(/if \(act === 'agd-reroute'\) \{ agdReroute\[id\] = \{\}; return render\(\); \}/.test(page));
  assert.ok(/var list = agdReroute\[id\]\[pk\.getAttribute\('data-row'\)\];\s*return list && list\.join\(','\) !== pk\.getAttribute\('data-cur'\);/.test(page), 'only changed rows are sent');
  assert.ok(/email_route:agdRrTo\(\{number:hr\.number,msg_id:rk,note:''\}, list\)/.test(page));
  assert.ok(/route_correction:agdRrTo\(\{number:rr\.number,msg_id:rk,\s*handoff_key:rr\.correction\.handoff_key,revision:rr\.correction\.revision,note:''\}, list\)/.test(page));
  assert.ok(/if \(rrA\.unread\) rrJobs\.push\(\{decision:'read',note:''\}\);/.test(page), 'an unread card is marked read after its changed rows are sent');
  assert.ok(/call\('cueAgdDecide', \[id, rrJobs\[i\]\], function \(res\)/.test(page) && /if \(res && res\.error\) \{ delete running\[id\]; b\.disabled = false; return refresh\(\); \}\s*next\(i \+ 1\);/.test(page), 'one at a time; a refused row stops the run and keeps Reroute open');
  assert.ok(/x\.hasAttribute\('data-rrtick'\)/.test(page) && /agdRrTick\(/.test(page), 'ticks are remembered in tick order');
});
test('RR4b changed Save and Cancel both queue a read for an unread email, after the changed rows', () => {
  const page = cuePage();
  const m = page.match(/if \(rrA\.unread\) rrJobs\.push\(\{decision:'read',note:''\}\);/);
  assert.ok(m, 'read is appended for any unread card, whether changed rows were sent or not');
  assert.ok(page.indexOf(m[0]) > page.indexOf('rrJobs = [];') && page.indexOf(m[0]) < page.indexOf("call('cueAgdDecide', [id, rrJobs[i]]"), 'the read is queued after the changed-row jobs and runs in the same ordered loop');
});
test('RR5 ticks made before a redraw are still ticked after it, in the order they were ticked', () => {
  const { v, ctx } = rrCard(); ctx.agdReroute[v.id] = { r1: ['FINANCE', 'AS'], h3: ['ADMIN'] }; const html = ctx.agdUpdHtml(v);
  assert.ok(/value="FINANCE" checked> Finance<span class="cue-email-pill">Replies<\/span>/.test(html) && /value="AS" checked> Account Specialist<span class="cue-email-pill plain">Copy<\/span>/.test(html), 'routed row keeps its ticks');
  assert.ok(/>Finance \+1<\/button>/.test(html) && /<span class="chg">Changed: Finance replies, adds Finance<\/span>/.test(html), html.slice(0, 0));
  assert.ok(/value="ADMIN" checked> Admin<span class="cue-email-pill">Replies<\/span>/.test(html) && />Admin<\/button>/.test(html), 'held row keeps its tick');
});
test('RR6 a refused save shows its error in red on the button row (Kiko 2 Dec 2026 05:24:05Z, 05:24:19Z "A")', () => {
  const { v, ctx } = rrCard(); ctx.agdReroute[v.id] = {}; v.error = 'Canvas did not answer.'; const html = ctx.agdUpdHtml(v);
  assert.ok(/<div class="actions"[^>]*><p class="err" role="alert"[^>]*>Canvas did not answer\.<\/p><button/.test(html), html.slice(-700));
  assert.ok((html.match(/Canvas did not answer/g) || []).length === 1, 'shown once');
});
// EMAIL-MULTI-AGENT-2026-12-02 (Kiko 2 Dec 2026 05:23:25Z "also the dropdown can you make that a checkbox? so we can send to many";
// scope and mockup approved 05:32:08Z "A"; rules R-ER9 to R-ER12 in CanvasWorkspace docs/business-rules.md).
test('MA1 the tick helper keeps tick order: the first ticked replies, unticking removes, re-ticking goes last', () => {
  const ctx = eicGrab(), t = ctx.agdRrTick;
  let l = t(['AS'], 'ECII', true); assert.deepStrictEqual(Array.from(l), ['AS', 'ECII']);
  l = t(l, 'AS', false); assert.deepStrictEqual(Array.from(l), ['ECII'], 'unticking the replier makes the next one reply');
  l = t(l, 'AS', true); assert.deepStrictEqual(Array.from(l), ['ECII', 'AS']);
  assert.deepStrictEqual(Array.from(t(l, 'AS', true)), ['ECII', 'AS'], 'no duplicates');
});
test('MA2 a saved route sends the first agent as the replier and the rest as copies; one agent sends no copy list', () => {
  const ctx = eicGrab(), to = ctx.agdRrTo;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(to({ number: 1, note: '' }, ['AS', 'ECII', 'MULTIMEDIA']))), { number: 1, note: '', to_role: 'AS', copy_roles: ['ECII', 'MULTIMEDIA'] });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(to({ number: 1 }, ['FINANCE']))), { number: 1, to_role: 'FINANCE' }, 'old shape when only one agent');
});
test('MA3 the menu opens for one row at a time from its button', () => {
  const { v, ctx } = rrCard(); ctx.agdReroute[v.id] = {}; ctx.agdRrOpen[v.id] = 'r1'; const html = ctx.agdUpdHtml(v);
  assert.ok(/data-act="agd-rr-pick" data-id="[^"]+" data-row="r1" aria-expanded="true"/.test(html) && /data-row="h3" aria-expanded="false"/.test(html));
  assert.equal((html.match(/aria-label="Send to" hidden/g) || []).length, 2, 'the held and skipped rows stay closed');
  assert.ok(/if \(act === 'agd-rr-pick'\) \{ var rrRow = b\.getAttribute\('data-row'\); agdRrOpen\[id\] = agdRrOpen\[id\] === rrRow \? null : rrRow; return render\(\); \}/.test(cuePage()));
});
test('MA4 unticking a copy shows what changes; a routed row with everything unticked cannot be saved', () => {
  const v = eicView({ run: eicRun, routed: [Object.assign({}, rrRouted[0], { correction: Object.assign({}, rrRouted[0].correction, { copy_roles: ['ECII'] }) })] }), ctx = eicGrab();
  ctx.agdReroute[v.id] = {}; let html = ctx.agdUpdHtml(v);
  assert.ok(/data-cur="AS,ECII"/.test(html) && />Account Specialist \+1<\/button>/.test(html) && /value="ECII" checked> Procurement Specialist<span class="cue-email-pill plain">Copy<\/span>/.test(html), 'current copies come ticked');
  ctx.agdReroute[v.id] = { r1: ['AS'] }; html = ctx.agdUpdHtml(v);
  assert.ok(/<span class="chg">Changed: takes back the Procurement Specialist copy<\/span>/.test(html), html.slice(0, 0));
  assert.ok(/if \(!list\.length\) return \{ error: 'Tick at least one agent for email ' \+ number \+ '\.' \};/.test(cuePage()));
});
test('MA5 after saving, the row lists every agent it went to and who replies', () => {
  const v = eicView({ run: eicRun, not_routed: rrHeld }), ctx = eicGrab();
  v.agd.replies = [{ route_correction: { action: 'route', card_id: v.agd.draft_id, msg_id: 'h3', number: 3, to_role: 'AS', copy_roles: ['ECI', 'MULTIMEDIA'] } }];
  const html = ctx.agdUpdHtml(v);
  assert.ok(/<div class="dest"><span>Account Specialist <span class="cue-email-pill">Replies<\/span><\/span><span>Event Specialist <span class="cue-email-pill plain">Copy<\/span><\/span><span>Multimedia <span class="cue-email-pill plain">Copy<\/span><\/span><\/div>/.test(html), html.slice(0, 0));
  assert.ok(/\.cue-email-pill\.plain\{background:#f1edf7;color:#4a3f5c\}/.test(html), 'Copy uses the plain pill');
});
test('MA6 the server keeps a routed row\'s valid copies and drops bad ones; a receipt must carry the same copies', () => {
  const row = c => Object.assign({}, rrRouted[0], { correction: Object.assign({}, rrRouted[0].correction, { copy_roles: c }) });
  const v = eicView({ run: eicRun, routed: [row(['ECII', 'ECI']), Object.assign(row(['KIKO']), { msg_id: 'r9', number: 9 })] }), R = v.agd.handover.intake.routed;
  assert.deepStrictEqual(R[0].correction.copy_roles, ['ECII', 'ECI']);
  assert.ok(R[1].correction && !('copy_roles' in R[1].correction), 'an unknown agent drops the copy list, the correction stays');
  const ctx = sandbox({}).ctx, reply = { card_id: 'DRF-1', reply_id: 'DRF-2', number: 1, msg_id: 'r1', handoff_key: 'EI:r1', revision: 1, action: 'correct', to_role: 'AS', copy_roles: ['ECII'] };
  const rec = Object.assign({ status: 'received_by_email_intake', received_at: '2026-12-02T05:00:00Z' }, reply);
  assert.ok(ctx.cueEmailExactReceipt_(reply, rec));
  assert.ok(!ctx.cueEmailExactReceipt_(reply, Object.assign({}, rec, { copy_roles: undefined })), 'copies missing from the receipt');
  assert.ok(!ctx.cueEmailExactReceipt_(reply, Object.assign({}, rec, { copy_roles: ['ECI'] })), 'different copies');
});
