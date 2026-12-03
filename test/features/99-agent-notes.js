// Part of test/cue.test.js. Feature: AGENT-NOTES-2026-12-02 (src/IndexThreads.html agentButtonEcho, agentNotes, renderThread).
// Kiko 2 Dec 2026 09:36:41Z: "is there a way to properly position these message notifications within threads? its always off. if the
// notification can be below the card where it applies so that it can be understandable. and make it subtle different from a real
// message UI". In an agent's thread, a card button's echo ("Email route") and Cue's answer for that card sit right under the card as
// one small muted notice line, not as two chat bubbles at the bottom of the thread.
const AGN_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexThreads.html'), 'utf8');
const AGN_CSS = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexStyle.html'), 'utf8');
const AGN = (() => {
  const a = AGN_SRC.indexOf('  var agdOpen = {};'), b = AGN_SRC.indexOf("  $('tmsgs').addEventListener('click', function (e) {\n    var b = e.target.closest && e.target.closest('[data-agd-open]')");
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ctx = { esc, noTok: t => String(t || ''), msgWhen: v => v ? String(v).slice(11, 16) : '', agdLabel: v => String(v), agKv: t => t, agdNextLines: t => t,
    cardOf: r => '<div class="card">CARD ' + r.id + '</div>', moreBtn: () => '', isDismissed: () => false, askOf: m => m.ask || null,
    lineKind: m => /^Saved for /.test(String(m.text || '')) ? 'agm' : '' };
  vm.runInNewContext(AGN_SRC.slice(a, b) + '\nthis.f = { agentNotes, agentButtonEcho, agentNoteLine, agentNoteSays };', ctx); return ctx.f;
})();
const AGN_R = { id: 'cue-ei1', created: '2026-12-02T09:20:00Z', agd: { agent: 'Email Intake', type: 'update', status: 'Unread',
  replies: [{ at: '2026-12-02T09:32:00Z', text: 'Email route' }, { at: '2026-12-02T09:33:00Z', text: 'Email route' }, { at: '2026-12-02T09:34:00Z', text: 'please check KLM' }] } };
const AGN_LINES = [
  { who: 'Cue', text: 'Canvas now shows it as Unread.', time: '2026-12-02T09:32:05Z', request_id: 'cue-ei1' },
  { who: 'Cue', text: 'Canvas now shows it as Unread.', time: '2026-12-02T09:33:04Z', request_id: 'cue-ei1' },
  { who: 'Cue', text: 'Saved for Email Intake · it reads it on its next run', time: '2026-12-02T09:34:02Z', request_id: 'cue-ei1' },
  { who: 'Cue', text: 'Canvas did not take it: draft is closed', time: '2026-12-02T09:35:00Z', request_id: 'cue-ei1' },
  { who: 'Cue', text: 'Sent to a@b.com.', time: '2026-12-02T09:36:00Z', request_id: 'cue-other' },
  { who: 'Kiko', text: 'hello', time: '2026-12-02T09:37:00Z', request_id: 'cue-ei1' }];
test('AGN1 a card button echo is recognised; a typed reply is not', () => {
  deq(['Email route', 'Email route correction', 'please check KLM', 'Email routes'].map(t => AGN.agentButtonEcho({ text: t })), [true, true, false, false]);
});
test('AGN2 the notices of a card are its button echoes folded with Cue answers, plus its other Cue lines, oldest first', () => {
  const n = AGN.agentNotes(AGN_R, AGN_LINES);
  deq(n.map(x => x.text), ['Route sent. Canvas marked it Unread.', 'Route sent. Canvas marked it Unread.', 'Canvas did not take it: draft is closed']);
  deq(n.map(x => !!x.bad), [false, false, true]);
  deq(n.used.map(m => m.time), ['2026-12-02T09:32:05Z', '2026-12-02T09:33:04Z', '2026-12-02T09:35:00Z'], 'the Saved-for line, other cards and Kiko stay in the chat');
});
test('AGN3 an echo with no answer yet still shows; an answer far from the echo is not folded into it', () => {
  const r = { id: 'x', agd: { replies: [{ at: '2026-12-02T09:00:00Z', text: 'Email route' }] } };
  deq(AGN.agentNotes(r, []).map(x => x.text), ['Route sent. Canvas has not confirmed it yet.']);
  deq(AGN.agentNotes(r, [{ who: 'Cue', text: 'Sent.', time: '2026-12-02T09:30:00Z', request_id: 'x' }]).map(x => x.text), ['Route sent. Canvas has not confirmed it yet.', 'Sent.']);
  deq(AGN.agentNotes({ id: 'y', agd: { agent: 'Email Intake', replies: [{ at: '2026-12-02T09:00:00Z', text: 'Email route correction' }] } }, []).map(x => x.text), ['Correction sent. Canvas has not confirmed it yet.']);
});
// Bug (3 Dec 2026, live Cue V305): a saved route showed "Canvas has not confirmed it yet" because Canvas's answer is the "You replied ...
// reads it on its next run" line, which the thread hides as an echo. That answer now completes the notice.
test('AGN3b a route Canvas saved says who picks it up next, not that Canvas has not confirmed it', () => {
  const r = { id: 'z', agd: { agent: 'Email Intake', replies: [{ at: '2026-12-03T02:40:00Z', text: 'Email route' }] } };
  const saved = { who: 'Cue', text: 'You replied: "Email route". Email Intake reads it on its next run.', time: '2026-12-03T02:40:06Z', request_id: 'z' };
  const n = AGN.agentNotes(r, [saved]);
  deq(n.map(x => x.text), ['Route sent. Email Intake reads it on its next run.']);
  deq(n.used.map(m => m.time), ['2026-12-03T02:40:06Z'], 'the answer is folded under the card, not repeated in the chat');
  deq(AGN.agentNotes(r, [Object.assign({}, saved, { request_id: 'other' })]).map(x => x.text), ['Route sent. Canvas has not confirmed it yet.'], 'another card\'s answer does not count');
  deq(AGN.agentNotes(r, [Object.assign({}, saved, { time: '2026-12-03T03:40:00Z' })]).map(x => x.text), ['Route sent. Canvas has not confirmed it yet.'], 'an answer an hour later is not this one');
});
test('AGN6 each notice is a full sentence; Kiko\'s own bubble is lavender, not pink', () => {
  assert.strictEqual(AGN.agentNoteSays('Canvas now shows it as Read.'), 'Canvas marked it Read.');
  assert.strictEqual(AGN.agentNoteSays('Sent to a@b.com.'), 'Sent to a@b.com.');
  assert.ok(/#tmsgs > \.msg\.me \{ background:var\(--soft\); border:1px solid #D9CFF2;/.test(AGN_CSS) && !/\.msg\.me \{ background:var\(--stream-pale\)/.test(AGN_CSS));
});
test('AGN7 the save status under Kiko\'s typed message reads as a full sentence', () => {
  assert.ok(AGN_SRC.includes("'Saved. $1 reads it on its next run.'"));
});
test('AGN4 a notice line is small and muted, not a bubble, with its time; text is escaped', () => {
  const h = AGN.agentNoteLine({ text: '<b>x</b>', at: '2026-12-02T09:32:05Z' });
  assert.ok(h.startsWith('<div class="agnote">') && h.includes('&lt;b&gt;x&lt;/b&gt;') && h.includes('<span class="agnw">09:32</span>') && !h.includes('msg'), h);
  assert.ok(AGN.agentNoteLine({ text: 'Not sent', at: '', bad: true }).startsWith('<div class="agnote bad">'));
});
test('AGN5 renderThread puts the notices under the card and leaves them out of the chat stream', () => {
  assert.ok(/var nt = agentNotes\(r, t\.lines\);/.test(AGN_SRC));
  assert.ok(/html: agentBubble\(r\) \+ agentNotesHtml\(nt\)/.test(AGN_SRC));
  assert.ok(/if \(agentDecisionEcho\(r, x\) \|\| agentButtonEcho\(x\)\) return;/.test(AGN_SRC));
  assert.ok(/if \(agT && \(agentEcho\(m\) \|\| noted\.indexOf\(m\) >= 0\)\) return;/.test(AGN_SRC));
  assert.ok(/#tmsgs \.agnotes \{[^}]*border-left:2px solid var\(--line2\)/.test(AGN_CSS) && /#tmsgs \.agnote \{[^}]*font-size:12px[^}]*color:var\(--muted\)/.test(AGN_CSS));
});
test('AGN8 in a thread a bubble\'s time sits beside it: left of Kiko\'s bubble, right of the sender\'s; cards keep it under', () => {
  assert.ok(/#tmsgs > \.msg\.me\[data-t\]:not\(\.agmsg\)::after \{ right:calc\(100% \+ 8px\); left:auto; \}/.test(AGN_CSS));
  assert.ok(/#tmsgs > \.msg\.cue\[data-t\]:not\(\.agmsg\):not\(\.act\):not\(\.learn\)::after \{ left:calc\(100% \+ 8px\); right:auto; \}/.test(AGN_CSS));
  assert.ok(/#tmsgs > \.msg\[data-t\]:not\(\.agmsg\):not\(\.act\):not\(\.learn\)::after \{ top:auto; bottom:6px;/.test(AGN_CSS));
});
test('AGN9 on a phone the Email Intake rows stack left-aligned, so the Status label is not centred (Kiko 2 Dec 12:05Z)', () => {
  const cards = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexCards.html'), 'utf8');
  assert.ok(cards.includes('.cue-email-report .agrow td{display:block;width:auto;min-width:0;border:0;padding:3px;text-align:left!important}'));
});
