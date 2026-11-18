/* EI07-CUE-EVIDENCE-2026-11-18 (Kiko 18 Nov 2026, Email Intake step 07 thread: 14:08:43Z "We'll have Cue upload"; 14:09:20Z "Finance
 * can send message to Cue and then Cue logs it"; 14:09:33Z "should return with URL"; 14:10:24Z "let it upload i dont want to be a bottle
 * neck - i will just review later on and if its wrong i will comment or ask to unlink"; 12:16:14Z "A": the agent links a proof on its own
 * only when the account it was sent to and the amount match exactly one open payment request).
 * The Finance agent's message is an Agent Drafts row of type evidence_file (Canvas draft_add); its body is the evidence note as JSON:
 *   { v: 1, message_id, sha256, name, mime, role: proof | receipt, payment_request, auto, fields, why, ops_e }
 * Cue logs it: it reads the attachment from Kiko's Gmail (gmail.readonly), keeps it only when its sha256 is the one Finance reviewed,
 * asks Canvas to file it in the project's Admin drive Payment Proof or Receipts folder and attach its link on the payment request
 * (bridge attach_request_evidence: no payment is recorded, filled cells never change), and records Canvas's answer on the draft
 * (agent_draft_decide save, note = {url, linked, folder, missing, conflicts}) so Finance reads the URL with draft_status.
 * auto = true is logged when Cue reads the draft (no tap); any other note waits on its card for Kiko's Link or Reject. A linked card has
 * Unlink (bridge unlink_request_evidence), which Cue also tells the Finance agent (agent_message). */
const CUE_EVD_ = { retry_min: 15 };

/** The evidence note on a draft, or null. Pure: the tests call it. */
function cueEvdNote_(a) {
  let e = null; try { e = JSON.parse(String((a && a.body) || '')); } catch (x) { return null; }
  if (!e || e.v !== 1 || !/^[0-9a-f]{64}$/.test(String(e.sha256 || '')) || !/^[A-Za-z0-9]{10,40}$/.test(String(e.message_id || ''))
    || ['proof', 'receipt'].indexOf(e.role) < 0 || !/^AP-[A-Za-z0-9-]{3,40}$/.test(String(e.payment_request || ''))) return null;
  return e;
}
const cueEvdHex_ = bytes => bytes.map(b => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
const cueEvdFields_ = (role, f) => {
  f = f || {}; const v = x => cueStr_(x == null || String(x).trim() === '' ? 'missing' : String(x).trim(), 200);
  return role === 'receipt' ? { invoice_number: v(f.invoice_number), legal_name: v(f.legal_name), amount: v(f.amount) }
    : { payee: v(f.payee), bank: v(f.bank), confirmation_number: v(f.confirmation_number) };
};

/** Logs one evidence draft (see the top). Kiko's Link tap and the auto run both come here. Returns the card. */
function cueEvdLink(id) { cueOwner_(); return cueView_(cueEvdLink_(id)); }
function cueEvdLink_(id) {
  if (globalThis.CUE_CHECK_ON_) throw new Error('A check never files evidence.');
  const L = cueLocked_(() => {
    const L = cueLoad_(id);
    if (!L || L.s.kind !== 'agentdraft' || !L.s.agd || L.s.agd.type !== 'evidence_file') throw new Error('No such evidence card.');
    if (L.s.agd.status !== 'Waiting for Kiko') throw new Error('This evidence is ' + L.s.agd.status + ' in Canvas, not waiting.');
    if (L.s.status === 'Sending') throw new Error('Cue is already filing this evidence.');
    L.s.tries = (L.s.tries || 0) + 1; L.s.tap_at = cueNow_(); L.s.status = L.s.stage = 'Sending'; L.s.error = '';
    cueSave_(L.sh, L.row, L.s);
    return L;
  });
  const s = L.s, a = s.agd, ev = cueEvdNote_(a);
  let res = null, err = '', line = '';
  try {
    if (!ev) throw new Error('The evidence note from ' + cueAgdLabel_(a.agent) + ' is unreadable; nothing was filed.');
    const msg = GmailApp.getMessageById(ev.message_id);
    const att = (msg ? msg.getAttachments() : []).filter(x => cueEvdHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, x.getBytes())) === ev.sha256)[0];
    if (!att) throw new Error(cueStr_(ev.name, 120) + ' is no longer in that email, or it changed since Finance read it; nothing was filed.');
    res = cueBridge_(s, 'attach_request_evidence', { request_id: cueStr_('evd-' + ev.sha256.slice(0, 24) + '-' + ev.payment_request, 80),
      payment_request: ev.payment_request, role: ev.role, name: cueStr_(att.getName() || ev.name, 150), mime: att.getContentType(),
      data: Utilities.base64Encode(att.getBytes()), fields: cueEvdFields_(ev.role, ev.fields) }, a.project_id) || {};
    if (!/^https:\/\//.test(String(res.url || ''))) throw new Error('Canvas did not file it: ' + (res.error || res.refused || 'no link came back'));
    const back = { url: res.url, linked: !!res.linked, folder: cueStr_(res.folder, 100), missing: res.missing || [], conflicts: res.conflicts || [],
      why_not_linked: cueStr_(res.why_not_linked, 300) };
    const d = cueBridge_(s, 'agent_draft_decide', { request_id: cueStr_('agd:evd:' + s.id.replace(/^cue-/, '') + ':' + s.tries, 80), draft_id: a.draft_id,
      decision: 'save', note: JSON.stringify(back).slice(0, 2000) }) || {};
    if (d.ok === false) throw new Error('Canvas filed it but did not record it on ' + a.draft_id + ': ' + (d.error || 'no answer'));
    res = back;
  } catch (e) { err = cueStr_((e && e.message) || e, 500); }
  cueLocked_(() => {
    const M = cueLoad_(id), t = M.s;
    if (err) {
      // Nothing recorded in Canvas, so the draft still waits there: an auto note is tried again on a later read, a card waits for Kiko.
      t.status = t.stage = 'Needs you'; t.error = err; t.evd_next = cueNow_() + CUE_EVD_.retry_min * 60000;
      line = 'Could not file ' + cueStr_((ev && ev.name) || a.item, 120) + ': ' + err;
    } else {
      t.agd.status = 'Saved'; t.agd.note = JSON.stringify(res); t.agd.evd = res; t.status = t.stage = 'Done'; t.error = ''; t.ready_at = cueNow_();
      const notes = (res.missing.length ? ' Missing on the file: ' + res.missing.join(', ') + '.' : '')
        + (res.conflicts.length ? ' Canvas already had a different ' + res.conflicts.map(c => c.field.replace(/_/g, ' ')).join(', ') + ' (not changed).' : '');
      line = res.linked ? 'Filed ' + cueStr_(ev.name, 120) + ' in ' + (res.folder || 'the Admin drive') + ' and linked it on ' + ev.payment_request + (a.project ? ' (' + a.project + ')' : '') + ': ' + res.url + '.' + notes
        : 'Filed ' + cueStr_(ev.name, 120) + ' in ' + (res.folder || 'the Admin drive') + ' but did not link it: ' + (res.why_not_linked || 'no open transfer line') + '. Link it in Canvas: ' + res.url;
    }
    cueSave_(M.sh, M.row, t);
    Object.assign(s, { status: t.status, error: t.error, agd: t.agd });
  });
  cueChat_('Cue', line, id);
  return s;
}

/** Kiko's Unlink on a filed evidence card: Canvas takes off the link and the details the agent wrote (the file stays), and the
 *  Finance agent is told on its next run. */
function cueEvdUnlink(id) { cueOwner_(); return cueView_(cueEvdUnlink_(id)); }
function cueEvdUnlink_(id) {
  if (globalThis.CUE_CHECK_ON_) throw new Error('A check never unlinks evidence.');
  const L = cueLoad_(id);
  if (!L || !L.s.agd || L.s.agd.type !== 'evidence_file') throw new Error('No such evidence card.');
  const s = L.s, a = s.agd, ev = cueEvdNote_(a);
  let r = {}; try { r = JSON.parse(a.note || '{}') || {}; } catch (e) { r = {}; }
  if (!ev || !r.url || !r.linked) throw new Error('This evidence is not linked, so there is nothing to unlink.');
  if (a.unlinked) throw new Error('Already unlinked.');
  const res = cueBridge_(s, 'unlink_request_evidence', { request_id: cueStr_('evu-' + ev.sha256.slice(0, 24) + '-' + ev.payment_request, 80),
    payment_request: ev.payment_request, url: r.url }, a.project_id) || {};
  if (!res.unlinked) throw new Error('Canvas did not unlink it: ' + (res.refused || res.why || res.error || 'no answer'));
  try { cueBridge_(s, 'agent_message', { request_id: cueStr_('evu-msg-' + ev.sha256.slice(0, 24), 80), agent: a.agent, about: a.draft_id,
    text: 'Kiko unlinked ' + r.url + ' from ' + ev.payment_request + '. Do not link this file there again.' }); } catch (e) { /* the unlink stands; the agent sees the draft */ }
  cueLocked_(() => { const M = cueLoad_(id); M.s.agd.unlinked = true; cueSave_(M.sh, M.row, M.s); s.agd = M.s.agd; });
  cueChat_('Cue', 'Unlinked ' + cueStr_(ev.name, 120) + ' from ' + ev.payment_request + '. The file stays in the Admin drive' + (res.kept && res.kept.length
    ? '; ' + res.kept.join(', ') + ' stayed because someone changed it since.' : '.'), id);
  return s;
}

/** After a read: every auto evidence note still waiting is logged (one try per 15 minutes each). Never throws. */
function cueEvdAuto_(ids) {
  (ids || []).forEach(id => { try { cueEvdLink_(id); } catch (e) { /* the card shows why; tried again on a later read */ } });
}
