// Part of test/cue.test.js, loaded in file-name order into one shared scope. Feature: unclear recipient on the Email card.
/* BSE-M-1388 (scope approval apr-pnd-1388-scope-261223; rules CUE-007.2, CUE-026.2, CUE-D07): when the person or the email thread
 * is unclear, the chat Email card shows the choices, Send stays off with a line saying why, and Save to Gmail drafts still works.
 * Synthetic contacts and mail only; nothing here sends a real email. */
const UR_MAIL = CT_MAIL.filter(m => m.id !== 'ct2').concat([   // Archie Tan has one thread here (ur3)
  { id: 'ur1', thread: 'tA', date: '2026-11-20T02:00:00Z', h: { From: '"Archie Cruz" <archie.cruz@amigroup.com.ph>', To: 'kiko@example.com', Subject: 'AMI Christmas party program', 'Message-ID': '<ur1@mail>' }, body: 'Program attached.' },
  { id: 'ur2', thread: 'tB', date: '2026-11-25T02:00:00Z', h: { From: 'Kiko <kiko@example.com>', To: 'archie.cruz@amigroup.com.ph', Subject: 'Re: AMI sportsfest venue', 'Message-ID': '<ur2@mail>' }, body: 'Venue options below.' },
  { id: 'ur3', thread: 'tC', date: '2026-11-02T02:00:00Z', h: { From: 'Archie Tan <archie@other.example>', To: 'kiko@example.com', Subject: 'Booth quote', 'Message-ID': '<ur3@mail>' }, body: 'Quote attached.' }]);
const urRun = (to, e, o) => { const t = sandbox(Object.assign({ allow: [CT_P0], ctMail: UR_MAIL, talk: mailAsk(Object.assign({ to, audience: 'client', project: '' }, e)) }, o));
  const id = t.ctx.cueSend('email ' + to, [], '').request_id, v = t.ctx.cueRun(id); return Object.assign(t, { id, v }); };
const urNothing = t => { assert.ok(!(t.log.gmail || []).length && !(t.log.replies || []).length && !t.log.sent, 'no draft and no email'); };

test('UR1 two contacts fit: Send is off, both show, and picking one turns Send on with that address', () => {
  const t = urRun('Archie', { job: 'new' }), M = t.v.mail;
  assert.strictEqual(t.v.status, 'Needs you', t.v.error); assert.ok(!M.gate.ok); assert.strictEqual(M.gate.why, 'Send is off until you choose who.');
  deq(M.who[0].choices.map(c => c.email), ['archie.cruz@amigroup.com.ph', 'archie@other.example']); deq(M.who[0].choices.map(c => c.name), ['Archie Cruz', 'Archie Tan']);
  assert.strictEqual(M.draft.to, '', 'nobody is picked for Kiko');
  const p = t.ctx.cueMailPick(t.id, { person: 0, email: 'archie@other.example' }, { body: 'Kiko edited this' });
  assert.ok(p.mail.gate.ok, p.mail.gate.why); assert.strictEqual(p.mail.draft.to, 'archie@other.example'); assert.strictEqual(p.mail.draft.body, 'Kiko edited this');
  assert.throws(() => t.ctx.cueMailPick(t.id, { person: 0, email: 'someone@else.example' }, {}), /not one of the choices/);
  const d = t.ctx.cueApprove(t.id, { to: 'archie@other.example', send: true }); assert.strictEqual(d.status, 'Done'); assert.strictEqual(t.log.sent.length, 1);
});
test('UR2 a name one letter off: Send is off until Kiko confirms the contact', () => {
  const t = urRun('Rommel Sienna', { job: 'new' }), M = t.v.mail;
  assert.strictEqual(M.who[0].why, 'loose'); assert.strictEqual(M.gate.why, 'Send is off until you confirm Rommel Sienna.');
  deq(M.who[0].choices, [{ name: 'Rommel Siena', email: 'rommel.siena@amigroup.com.ph', company: 'AMI Group' }]);
  assert.throws(() => t.ctx.cueApprove(t.id, { send: true }), /Type their email address in To first/); urNothing(t);
  const p = t.ctx.cueMailPick(t.id, { person: 0, email: 'rommel.siena@amigroup.com.ph' }, {});
  assert.ok(p.mail.gate.ok); assert.strictEqual(p.mail.draft.to, 'rommel.siena@amigroup.com.ph'); assert.strictEqual(p.mail.who[0].company, 'AMI Group');
});
test('UR3 "reply to X" with no earlier email: Send is off until Kiko taps "Send as a new email"', () => {
  const t = urRun('Bea Lim', { job: 'reply' }), M = t.v.mail;
  assert.ok(M.who[0].ok); assert.strictEqual(M.th.why, 'none'); assert.strictEqual(M.thread, null);
  assert.strictEqual(M.gate.why, 'Send is off until you confirm a new email.'); assert.strictEqual(M.draft.to, 'bea@solo.example');
  assert.ok(!t.v.notes.some(n => /so this is a new email/.test(n)), 'Cue no longer turns a reply into a new email by itself');
  assert.throws(() => t.ctx.cueApprove(t.id, { send: true }), /Not sent: first, you confirm a new email\. Nothing was sent\./); urNothing(t);
  const p = t.ctx.cueMailPick(t.id, { thread: 'new' }, {}); assert.ok(p.mail.gate.ok); assert.strictEqual(p.mail.thread, null);
  assert.ok(!/^re:/i.test(p.mail.draft.subject), p.mail.draft.subject);
});
test('UR4 Gmail search fails: Send is off and the reason shows; Try again checks again and keeps Kiko\'s text', () => {
  const o = { ctGmailFail: true }, t = urRun('archie.cruz@amigroup.com.ph', { job: 'reply' }, o), M = t.v.mail;
  assert.ok(M.who[0].ok, 'a typed address is clear'); assert.strictEqual(M.th.why, 'failed'); assert.ok(M.th.reason, 'the reason is kept for the card');
  assert.strictEqual(M.gate.why, 'Send is off until Cue can check Gmail. You can still save it to Gmail drafts.');
  assert.throws(() => t.ctx.cueApprove(t.id, { send: true }), /Nothing was sent/); urNothing(t);
  const n = urRun('Archie', { job: 'new' }, { ctGmailFail: true, allow: [] });
  assert.strictEqual(n.v.mail.who[0].why, 'failed'); assert.ok(/Send is off until Cue can look up Archie\. You can still save it to Gmail drafts\./.test(n.v.mail.gate.why), n.v.mail.gate.why);
  const r = t.ctx.cueMailPick(t.id, { retry: true }, { body: 'Kept by Kiko' });
  assert.strictEqual(r.mail.draft.body, 'Kept by Kiko'); assert.ok(!r.mail.gate.ok, 'still failing, still off');
});
test('UR5 one exact person and one thread: Send is on at once, in that thread', () => {
  const t = urRun('Bea Lim', { job: 'new' }); assert.ok(t.v.mail.gate.ok); assert.strictEqual(t.v.mail.gate.why, '');
  const one = urRun('Archie Tan', { job: 'reply' }), M = one.v.mail;
  assert.ok(M.gate.ok, M.gate.why); assert.strictEqual(M.thread.subject, 'Booth quote'); assert.strictEqual(M.draft.subject, 'Re: Booth quote');
  const d = one.ctx.cueApprove(one.id, { send: true }); assert.strictEqual(d.status, 'Done'); assert.ok(/"threadId":"tC"/.test(one.log.replies[0].payload));
});
test('UR6 a send forced while unclear is refused on the server: no draft and no email', () => {
  const t = urRun('Archie', { job: 'reply' });
  assert.throws(() => t.ctx.cueApprove(t.id, { send: true }), /Type their email address in To first/);
  const two = urRun('Rommel Siena and Archie', { job: 'new' });
  assert.throws(() => two.ctx.cueApprove(two.id, { send: true }), /Not sent: first, you choose who: Archie\. Nothing was sent\./);
  urNothing(t); urNothing(two);
});
test('UR7 the person changed after a thread was picked: the old thread is not used', () => {
  const t = urRun('Archie', { job: 'reply', about: 'the sportsfest venue' });
  const a = t.ctx.cueMailPick(t.id, { person: 0, email: 'archie.cruz@amigroup.com.ph' }, {});
  assert.strictEqual(a.mail.thread.subject, 'Re: AMI sportsfest venue', 'Kiko\'s words point to this one');
  const b = t.ctx.cueMailPick(t.id, { person: 0, email: 'archie@other.example' }, { body: 'Same words' });
  assert.strictEqual(b.mail.thread.subject, 'Booth quote', 'Archie Tan\'s own thread'); assert.strictEqual(b.mail.draft.to, 'archie@other.example');
  assert.strictEqual(b.mail.draft.subject, 'Re: Booth quote'); assert.strictEqual(b.mail.draft.body, 'Same words');
  t.ctx.cueApprove(t.id, { send: true }); assert.ok(/"threadId":"tC"/.test(t.log.replies[0].payload) && !/"threadId":"tB"/.test(t.log.replies[0].payload));
});
test('UR8 Save to Gmail drafts works while unclear, and nothing is sent', () => {
  const t = urRun('Archie', { job: 'new' }); const d = t.ctx.cueApprove(t.id, { send: false });
  assert.strictEqual(d.status, 'Done'); assert.strictEqual(t.log.gmail.length, 1); assert.ok(!t.log.sent);
  assert.throws(() => t.ctx.cueMailPick(t.id, { person: 0, email: 'archie@other.example' }, {}), /not waiting/);
});
test('UR9 two people named, one unclear: Send is off; the clear one is already in To', () => {
  const t = urRun('Rommel Siena and Archie', { job: 'new' }), M = t.v.mail;
  assert.ok(M.who[0].ok && !M.who[1].ok); assert.strictEqual(M.draft.to, 'rommel.siena@amigroup.com.ph'); assert.strictEqual(M.gate.why, 'Send is off until you choose who: Archie.');
});
test('UR10 several threads and Kiko\'s words point to one: that thread is used and Send is on', () => {
  const t = urRun('Archie Cruz', { job: 'reply', about: 'Confirm the Christmas party program' }), M = t.v.mail;
  assert.ok(M.gate.ok, M.gate.why); assert.strictEqual(M.thread.subject, 'AMI Christmas party program'); assert.strictEqual(M.th.choices.length, 3);
});
test('UR11 several threads and his words do not point to one: Send is off until Kiko picks', () => {
  const t = urRun('Archie Cruz', { job: 'reply', about: 'Quick follow up' }), M = t.v.mail;
  assert.strictEqual(M.th.why, 'many'); assert.strictEqual(M.thread, null); assert.strictEqual(M.gate.why, 'Send is off until you choose the email.');
  deq(M.th.choices.map(c => c.subject), ['Re: AMI sportsfest venue', 'AMI Christmas party program', 'AMI Christmas party brief']);
  assert.strictEqual(M.th.choices[0].subject, 'Re: AMI sportsfest venue', 'newest first'); assert.strictEqual(M.th.choices[0].from, 'you');
  assert.throws(() => t.ctx.cueMailPick(t.id, { thread: 'nope' }, {}), /not one of the choices/);
  const p = t.ctx.cueMailPick(t.id, { thread: 'tB' }, {}); assert.ok(p.mail.gate.ok); assert.strictEqual(p.mail.draft.subject, 'Re: AMI sportsfest venue');
});
test('UR12 the card: while Send is off, a line under the buttons names what is missing; it goes away once Send is on', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexCards.html'), 'utf8');
  assert.ok(/class="why" id="mail-why-/.test(html) && /aria-describedby="mail-why-/.test(html), 'the line is tied to the disabled Send button');
  const t = urRun('Archie', { job: 'new' }); assert.ok(t.v.mail.gate.why);
  const p = t.ctx.cueMailPick(t.id, { person: 0, email: 'archie.cruz@amigroup.com.ph' }, {}); assert.strictEqual(p.mail.gate.why, '');
});
test('UR13 a card made before this release has no check yet: Send stays off until Cue checks again; New mail replies are not touched', () => {
  const t = urRun('Bea Lim', { job: 'new' }); const s = t.ctx.cueLoad_(t.id).s; delete s.mail.who; delete s.mail.th;
  const g = t.ctx.cueMailGate_(s.mail); assert.ok(!g.ok && g.recheck);
  const r = t.ctx.cueMailGate_({ job: 'reply', reply_subject: 'Re: x', thread: { thread_id: 'q' } }); assert.ok(r.ok, 'a reply from New mail is checked by New mail');
});
test('UR14 the card at 375, 768 and 1280 px: choice rows at least 44 px, card buttons 44 px on phones and 30 px on larger screens', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexStyle.html'), 'utf8');
  assert.ok(/\.pick \.opt \{[^}]*min-height:44px/.test(css), 'choice rows'); assert.ok(/@media \(max-width:640px\) \{ \.card \.actions \.btn \{ min-height:44px/.test(css), 'phone buttons');
  assert.ok(/\.why \{[^}]*font-size:13px/.test(css));
});
test('UR21 with main\'s Gmail refusal rule (BSE-M-1392): the unclear-send block still holds, and a clear send that Gmail refuses can be sent once more', () => {
  const t = urRun('Archie', { job: 'new' }, { sendFail: 403 });
  assert.throws(() => t.ctx.cueApprove(t.id, { send: true }), /Type their email address in To first/);
  urNothing(t);
  t.ctx.cueMailPick(t.id, { person: 0, email: 'archie@other.example' }, {});
  const r = t.ctx.cueApprove(t.id, { to: 'archie@other.example', send: true });
  assert.strictEqual(r.status, 'Needs you'); assert.ok(/HTTP 403/.test(r.mail.error), r.mail.error); assert.strictEqual(t.log.sent.length, 1);
  const d = t.ctx.cueApprove(t.id, { to: 'archie@other.example', send: true });
  assert.strictEqual(d.status, 'Done'); deq(t.log.sent, [t.log.sent[0], t.log.sent[0]], 'the same draft, sent once after the refusal');
});
/* BSE-M-1388 QA FAIL, 30 Dec 2026 12:16 AM Manila (Cue PR 576 at a2edb89): "Gmail or contacts cannot be read: Send stays off with
 * the reason and Try again" must hold even when the other source found someone, and when Gmail opens only some of the emails. */
const UR_P0_CRUZ = Object.assign({}, CT_P0, { rows: CT_P0.rows.concat([{ _row: 8, Company: 'AMI Group', 'Contact Name': 'Archie Cruz', 'Email Address': 'archie.cruz@amigroup.com.ph', 'Position / Title': '' }]) });
const UR_MAIL_TAN = UR_MAIL.filter(m => m.id === 'ur3');   // Kiko's Gmail knows only Archie Tan
test('UR22 contacts cannot be read and Gmail knows one person with that name: Send is off with the reason, and nothing is sent', () => {
  const ok = urRun('Archie', { job: 'new' }, { allow: [UR_P0_CRUZ], ctMail: UR_MAIL_TAN });
  assert.ok(ok.v.mail.gate.ok, ok.v.mail.gate.why); assert.strictEqual(ok.v.mail.draft.to, 'archie.cruz@amigroup.com.ph', 'contacts readable: the contact on file');
  const t = urRun('Archie', { job: 'new' }, { allow: [], ctMail: UR_MAIL_TAN }), M = t.v.mail;
  assert.ok(!M.who[0].ok); assert.strictEqual(M.who[0].why, 'failed'); assert.ok(/Canvas P0 Contacts/.test(M.who[0].reason), M.who[0].reason);
  assert.strictEqual(M.draft.to, '', 'Archie Tan is not put in To');
  assert.ok(/^Send is off until Cue can look up Archie\. You can still save it to Gmail drafts\.$/.test(M.gate.why), M.gate.why);
  assert.throws(() => t.ctx.cueApprove(t.id, { send: true }), /Nothing was sent|Type their email address in To first/); urNothing(t);
  const r = t.ctx.cueMailPick(t.id, { retry: true }, { body: 'Kept' }); assert.ok(!r.mail.gate.ok, 'Try again: still unreadable, still off'); assert.strictEqual(r.mail.draft.body, 'Kept');
});
test('UR23 a new email to a person on file while Gmail cannot be read: Send is off with the reason', () => {
  const t = urRun('Bea Lim', { job: 'new' }, { ctGmailFail: true }), M = t.v.mail;
  assert.strictEqual(M.who[0].why, 'failed'); assert.ok(/Gmail/.test(M.who[0].reason), M.who[0].reason); assert.ok(!M.gate.ok);
  assert.strictEqual(M.gate.why, 'Send is off until Cue can look up Bea Lim. You can still save it to Gmail drafts.');
  assert.throws(() => t.ctx.cueApprove(t.id, { send: true }), /Nothing was sent|Type their email address in To first/); urNothing(t);
});
test('UR24 Gmail lists several threads but opens only one: Send is off until Cue can check Gmail, and no thread is picked', () => {
  const t = urRun('archie.cruz@amigroup.com.ph', { job: 'reply', about: 'Quick follow up' }, { ctMsgFail: ['ur1', 'ct1'] }), M = t.v.mail;
  assert.strictEqual(M.th.why, 'failed'); assert.strictEqual(M.thread, null); assert.ok(M.th.reason, 'the reason is kept for the card');
  assert.strictEqual(M.gate.why, 'Send is off until Cue can check Gmail. You can still save it to Gmail drafts.');
  assert.throws(() => t.ctx.cueApprove(t.id, { send: true }), /Nothing was sent/); urNothing(t);
});
