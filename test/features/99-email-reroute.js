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
test('RR2 after Reroute each Destination is a dropdown of the agents; the current agent is picked; held rows ask; others say why not', () => {
  const { v, ctx } = rrCard(); ctx.agdReroute[v.id] = {}; const html = ctx.agdUpdHtml(v);
  const sel = (row) => (html.match(new RegExp('<select[^>]*data-row="' + row + '"[^>]*>[\\s\\S]*?</select>')) || [''])[0];
  const r1 = sel('r1'), h3 = sel('h3');
  assert.ok(/data-kind="routed" data-cur="AS"/.test(r1) && /<option value="AS" selected>Account Specialist<\/option>/.test(r1), r1);
  assert.ok(/<option value="FINANCE">Finance<\/option>/.test(r1) && /<option value="MULTIMEDIA">Multimedia<\/option>/.test(r1) && !/value="ECII"/.test(r1), 'routed rows keep the live correction list');
  assert.ok(/data-kind="held" data-cur=""/.test(h3) && /<option value="" selected>Choose an agent<\/option>/.test(h3) && (h3.match(/<option value="[A-Z]/g) || []).length === 6, h3);
  assert.ok(!sel('r2') && /Finance agent<span class="cue-email-from">Can't reroute this one yet<\/span>/.test(html), 'no reroute key, no dropdown');
  assert.ok(!sel('s4'), 'a skipped email has no dropdown');
  assert.ok(/<div class="actions"[^>]*><button class="btn ghost" type="button" data-act="agd-reroute-cancel"[^>]*>Cancel<\/button><button class="btn ghost"[^>]*>Lessons<\/button><button class="btn" type="button" data-act="agd-reroute-save"[^>]*>Save routes<\/button>/.test(html), "Cancel sits beside Save routes");
  assert.ok(!/>Reroute<\/button>/.test(html) && !/Mark read/.test(html));
});
test('RR3 a row with a saved route shows its destination, not a dropdown', () => {
  const v = eicView({ run: eicRun, not_routed: rrHeld }), ctx = eicGrab();
  v.agd.replies = [{ route_correction: { action: 'route', card_id: v.agd.draft_id, msg_id: 'h3', number: 3, to_role: 'FINANCE' } }];
  ctx.agdReroute[v.id] = {}; assert.ok(!/data-reroute/.test(ctx.agdUpdHtml(v)));
});
test('RR4 the page wiring: Save routes sends changed rows through the correction and route chain; Save with no change or Cancel marks read', () => {
  const page = cuePage();
  assert.ok(/if \(act === 'agd-reroute'\) \{ agdReroute\[id\] = \{\}; return render\(\); \}/.test(page));
  assert.ok(/sel\.value && sel\.value !== sel\.getAttribute\('data-cur'\)/.test(page), 'only changed rows are sent');
  assert.ok(/email_route:\{number:hr\.number,msg_id:rk,to_role:to,note:''\}/.test(page));
  assert.ok(/route_correction:\{number:rr\.number,msg_id:rk,\s*handoff_key:rr\.correction\.handoff_key,revision:rr\.correction\.revision,to_role:to,note:''\}/.test(page));
  assert.ok(/if \(!rrJobs\.length && rrA\.unread\) rrJobs = \[\{decision:'read',note:''\}\];/.test(page));
  assert.ok(/call\('cueAgdDecide', \[id, rrJobs\[i\]\], function \(res\)/.test(page) && /if \(res && res\.error\) \{ delete running\[id\]; b\.disabled = false; return refresh\(\); \}\s*next\(i \+ 1\);/.test(page), 'one at a time; a refused row stops the run and keeps Reroute open');
  assert.ok(/agdReroute\[x\.getAttribute\('data-id'\)\]\[x\.getAttribute\('data-row'\)\] = x\.value/.test(page), 'choices are remembered');
});
test('RR5 a choice made before a redraw is still picked after it', () => {
  const { v, ctx } = rrCard(); ctx.agdReroute[v.id] = { r1: 'FINANCE', h3: 'ADMIN' }; const html = ctx.agdUpdHtml(v);
  assert.ok(/<option value="FINANCE" selected>Finance<\/option>/.test(html) && !/<option value="AS" selected>/.test(html), 'routed row keeps its pick');
  assert.ok(/<option value="ADMIN" selected>Admin<\/option>/.test(html) && !/<option value="" selected>Choose an agent/.test(html), 'held row keeps its pick');
});
test('RR6 a refused save shows its error in red on the button row (Kiko 2 Dec 2026 05:24:05Z, 05:24:19Z "A")', () => {
  const { v, ctx } = rrCard(); ctx.agdReroute[v.id] = {}; v.error = 'Canvas did not answer.'; const html = ctx.agdUpdHtml(v);
  assert.ok(/<div class="actions"[^>]*><p class="err" role="alert"[^>]*>Canvas did not answer\.<\/p><button/.test(html), html.slice(-700));
  assert.ok((html.match(/Canvas did not answer/g) || []).length === 1, 'shown once');
});
