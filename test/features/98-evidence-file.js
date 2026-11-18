// Part of test/cue.test.js, loaded in file-name order into one shared scope. Feature: EI07-CUE-EVIDENCE-2026-11-18 (CueEvidence.gs).
// Kiko 18 Nov 2026: "We'll have Cue upload" (14:08:43Z), "Finance can send message to Cue and then Cue logs it" (14:09:20Z), "should
// return with URL" (14:09:33Z), "let it upload ... if its wrong i will comment or ask to unlink" (14:10:24Z).
const evdFile = Buffer.from('%PDF-1.4 synthetic deposit slip');
const evdSha = crypto.createHash('sha256').update(evdFile).digest('hex');
const evdNote = (o = {}) => JSON.stringify(Object.assign({ v: 1, message_id: '1a1aa698132b65f7', sha256: evdSha, name: 'deposit slip.pdf', mime: 'application/pdf',
  role: 'proof', payment_request: 'AP-TNT-KIN-1', auto: true, fields: { payee: 'Tent King Corporation', bank: 'BDO', confirmation_number: 'DS-0511' },
  why: 'Account, Amount' }, o));
const evdDraft = (n, o = {}) => agdDraft(n, Object.assign({ type: 'evidence_file', type_label: 'Evidence file', project_id: 'S-12345678TE', project: 'Test project',
  item: 'AP-TNT-KIN-1', recipient: '', subject: 'deposit slip.pdf', body: evdNote(o.note) }, o.draft || {}));
function evdBox(drafts, o = {}) {
  const b = agdBox({ drafts });
  const calls = b.calls = [];
  const prev = b.t.ctx.cueBridge_;
  b.t.ctx.cueBridge_ = (s, action, args, pid) => {
    if (action === 'attach_request_evidence' || action === 'unlink_request_evidence' || action === 'agent_message') {
      calls.push({ action, args, pid });
      assert.strictEqual(bridgeCheck(action, args), '', action + ' must match the Canvas schema');
      if (action === 'attach_request_evidence') return o.attach ? o.attach(args) : { url: 'https://drive.google.com/file/d/FILEID000001/view', linked: true, folder: 'Payment Proof', missing: [], conflicts: [] };
      if (action === 'unlink_request_evidence') return { unlinked: true, cleared: ['bank'], kept: [] };
      return { ok: true };
    }
    return prev(s, action, args, pid);
  };
  const att = (bytes, name) => ({ getBytes: () => Array.from(bytes).map(x => (x > 127 ? x - 256 : x)), getName: () => name, getContentType: () => 'application/pdf' });
  b.t.ctx.GmailApp = { getMessageById: id => (id === '1a1aa698132b65f7' ? { getAttachments: () => o.atts || [att(Buffer.from('other file'), 'other.pdf'), att(evdFile, 'deposit slip.pdf')] } : null) };
  return b;
}

test('EVD1 Finance\'s auto evidence is filed and linked when Cue reads it, with no tap; the link goes back to Finance on the draft', () => {
  const b = evdBox([evdDraft(31)]);
  b.t.ctx.cueAgdTick_();
  const at = b.calls.filter(c => c.action === 'attach_request_evidence');
  assert.strictEqual(at.length, 1, 'filed once');
  assert.strictEqual(at[0].pid, 'S-12345678TE');
  assert.ok(Buffer.from(at[0].args.data, 'base64').equals(evdFile), 'the email\'s own file, chosen by its sha256, whole');
  assert.strictEqual(JSON.stringify(at[0].args.fields), JSON.stringify({ payee: 'Tent King Corporation', bank: 'BDO', confirmation_number: 'DS-0511' }));
  const d = b.st.decide.filter(x => x.draft_id === 'DRF-0031');
  assert.strictEqual(d.length, 1); assert.strictEqual(d[0].decision, 'save');
  assert.strictEqual(bridgeCheck('agent_draft_decide', d[0]), '');
  assert.strictEqual(JSON.parse(d[0].note).url, 'https://drive.google.com/file/d/FILEID000001/view', 'the URL goes back with the draft');
  const s = b.reqs()[0];
  assert.strictEqual(s.status, 'Done'); assert.strictEqual(s.agd.status, 'Saved');
  assert.ok(b.chat(s.id).some(l => /^Filed deposit slip\.pdf in Payment Proof and linked it on AP-TNT-KIN-1 \(Test project\): https:\/\/drive\.google\.com\/file\/d\/FILEID000001\/view\.$/.test(l)), b.chat(s.id).join('|'));
});

test('EVD2 a note that is not auto waits for Kiko\'s Link; a file no longer in the email is never filed and the card says why', () => {
  const b = evdBox([evdDraft(32, { note: { auto: false } })]);
  b.t.ctx.cueAgdTick_();
  assert.strictEqual(b.calls.length, 0, 'nothing filed before the tap');
  const id = b.reqs()[0].id;
  b.t.ctx.GmailApp = { getMessageById: () => ({ getAttachments: () => [] }) };
  let v = b.t.ctx.cueAgdDecide(id, { decision: 'save', lines: [] });
  assert.strictEqual(v.status, 'Needs you'); assert.ok(/no longer in that email/.test(v.error), v.error);
  assert.strictEqual(b.calls.length, 0); assert.strictEqual(b.st.decide.length, 0, 'Canvas records nothing');
  const att = { getBytes: () => Array.from(evdFile), getName: () => 'deposit slip.pdf', getContentType: () => 'application/pdf' };
  b.t.ctx.GmailApp = { getMessageById: () => ({ getAttachments: () => [att] }) };
  v = b.t.ctx.cueAgdDecide(id, { decision: 'save', lines: [] });
  assert.strictEqual(v.agd.status, 'Saved'); assert.strictEqual(b.calls.filter(c => c.action === 'attach_request_evidence').length, 1);
});

test('EVD3 Unlink takes the agent\'s link off and tells the Finance agent; the file stays', () => {
  const b = evdBox([evdDraft(33)]);
  b.t.ctx.cueAgdTick_();
  const id = b.reqs()[0].id;
  const v = b.t.ctx.cueEvdUnlink(id);
  const u = b.calls.filter(c => c.action === 'unlink_request_evidence')[0];
  assert.deepStrictEqual([u.args.payment_request, u.args.url, u.pid], ['AP-TNT-KIN-1', 'https://drive.google.com/file/d/FILEID000001/view', 'S-12345678TE']);
  const m = b.calls.filter(c => c.action === 'agent_message')[0];
  assert.ok(m && /unlinked .* from AP-TNT-KIN-1/i.test(m.args.text) && m.args.about === 'DRF-0033');
  assert.strictEqual(v.agd.unlinked, true);
  assert.throws(() => b.t.ctx.cueEvdUnlink(id), /Already unlinked/);
});

test('EVD4 Canvas filed it but had no line to link: Finance hears "not linked", and an auto note that failed is tried again after 15 minutes', () => {
  let n = 0;
  const b = evdBox([evdDraft(34)], { attach: () => (n++ ? { url: 'https://drive.google.com/file/d/FILEID000002/view', linked: false, folder: 'Payment Proof',
    why_not_linked: 'AP-TNT-KIN-1 has no transfer line yet', missing: [], conflicts: [] } : { error: 'Another save is in progress' }) });
  b.t.ctx.cueAgdTick_();
  let s = b.reqs()[0];
  assert.strictEqual(s.status, 'Needs you'); assert.ok(/did not file/.test(s.error));
  b.t.ctx.cueAgdTick_(); assert.strictEqual(n, 1, 'not again within 15 minutes');
  b.due(); s = b.reqs()[0]; s.evd_next = 0; b.t.tabs.Requests.rows[1] = b.t.tabs.Requests.rows[1];
  b.t.ctx.cueLocked_(() => { const L = b.t.ctx.cueLoad_(s.id); L.s.evd_next = 0; b.t.ctx.cueSave_(L.sh, L.row, L.s); });
  b.t.ctx.cueAgdTick_();
  s = b.reqs()[0];
  assert.strictEqual(n, 2); assert.strictEqual(s.agd.status, 'Saved');
  assert.strictEqual(JSON.parse(b.st.decide[0].note).linked, false);
  assert.ok(b.chat(s.id).some(l => /but did not link it: AP-TNT-KIN-1 has no transfer line yet/.test(l)));
});

test('EVD5 the page shows Link and Reject on a waiting evidence card and Unlink on a linked one; a check never files or unlinks', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexCards.html'), 'utf8');
  assert.ok(/if \(A\.type === 'evidence_file'\) return h \+ agdEvdHtml\(r, A, id, wait\)/.test(page));
  assert.ok(/data-act="agd-save" data-id="' \+ id \+ '">Link</.test(page) && /data-act="agd-unlink"/.test(page) && /call\('cueEvdUnlink', \[id\]/.test(page));
  assert.ok(/CUE_CHECK_NEVER_ = \[[^\]]*'cueEvdLink', 'cueEvdUnlink'/.test(CODE));
});
