/* Gmail helpers that many Cue features use (read, draft, reply in thread, send).
 * STRUCTURE-PHASE-1 (Kiko 28 Oct 2026 03:47Z, specs/cue-structure-review.md item 1.3): moved here unchanged from the feature
 * file named above each block, so shared helpers live in shared files. Apps Script shares one global space, so no call changed. */

// From CueChange.gs
const CUE_GMAIL_ = 'https://gmail.googleapis.com/gmail/v1/users/me';

/* ---------- Gmail, read only ---------- */
function cueGmail_(path) {
  const res = UrlFetchApp.fetch(CUE_GMAIL_ + path, { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
  if (res.getResponseCode() === 403 && /scope/i.test(res.getContentText())) throw new Error('Cue does not have Gmail access yet. Tap Fix Google access in the Threads pane.');
  if (res.getResponseCode() !== 200) throw new Error('Gmail search said HTTP ' + res.getResponseCode() + cueGoogleWhy_(res));
  return JSON.parse(res.getContentText() || '{}');
}
function cueOwnDomain_() { try { return String(Session.getEffectiveUser().getEmail()).toLowerCase().split('@')[1] || ''; } catch (e) { return ''; } }

/** Sends a draft Cue made (gmail.compose covers drafts.send). Returns the sent message id. Only after Kiko's Approve and send. */
/* BSE-M-1392 (QA FAIL 23 Dec 2026: "hold only unclear results, report clear refusals"): Gmail answered 4xx (except 408
 * timeout), so it refused and sent nothing. 5xx, a timeout or a 200 without a message id stay unclear. */
function cueGmailRefused_(code) { return code >= 400 && code < 500 && code !== 408; }
function cueGmailSendError_(res) {
  const code = res.getResponseCode();
  return Object.assign(new Error('Gmail did not send it; it is still in your Drafts (HTTP ' + code + ')' + cueGoogleWhy_(res)), { refused: cueGmailRefused_(code) });
}
function cueGmailSend_(draftId) {
  let res;
  // BSE-M-1385 (scope approved 23 Dec 2026): an error says whether Gmail clearly refused (HTTP 4xx) or left it unclear (no answer,
  // HTTP 5xx, or 200 without a message id); err.unsure marks the unclear ones, so the sweep neither counts nor resends them.
  try { res = UrlFetchApp.fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts/send', { method: 'post', contentType: 'application/json',
    muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, payload: JSON.stringify({ id: draftId }) }); }
  catch (e) { const u = new Error('Gmail gave no answer (' + String((e && e.message) || e).slice(0, 200) + ')'); u.unsure = true; throw u; }
  let o = null; try { o = JSON.parse(res.getContentText()); } catch (e) { o = null; }
  // BSE-M-1385 + BSE-M-1392: one error builder; err.refused (main) is a clear Gmail refusal, err.unsure is everything else.
  if (res.getResponseCode() !== 200 || !o || !o.id) { const u = cueGmailSendError_(res); u.unsure = !u.refused; throw u; }
  return o.id;
}
/** BSE-M-1385: the draft's current message id and thread id, or blanks when Gmail does not say. */
function cueGmailDraftInfo_(draftId) {
  try { const o = cueGmail_('/drafts/' + encodeURIComponent(draftId) + '?format=minimal'), m = o.message || {};
    return { id: String(m.id || ''), threadId: String(m.threadId || '') }; } catch (e) { return { id: '', threadId: '' }; }
}
/** BSE-M-1385: the message id inside a Cue draft, for the Open draft link. */
function cueGmailDraftMsg_(draftId) { return cueGmailDraftInfo_(draftId).id; }
/** BSE-M-1385: where a Cue draft stands. { state: 'draft' } still in Drafts; { state: 'sent', day } sent from Gmail on that PH day;
 * { state: 'gone' } deleted without being sent; { state: 'unknown' } Gmail did not answer clearly.
 * Gmail gives a sent draft a NEW message id and also changes it when Kiko edits the draft, so after the draft id is gone we look
 * in its thread for a SENT message to the same recipient after the draft was made. */
function cueGmailDraftState_(draftId, msgId, threadId, createdAt, to) {
  const get = path => { try { const r = UrlFetchApp.fetch(CUE_GMAIL_ + path, { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
    let o = null; try { o = JSON.parse(r.getContentText() || '{}'); } catch (e) { o = null; } return { code: r.getResponseCode(), o: o || {} }; } catch (e) { return { code: 0, o: {} }; } };
  if (draftId) { const d = get('/drafts/' + encodeURIComponent(draftId) + '?format=minimal');
    if (d.code === 200) { const dm = d.o.message || {}; return { state: 'draft', msgId: String(dm.id || msgId || ''), threadId: String(dm.threadId || threadId || '') }; }
    if (d.code !== 404) return { state: 'unknown' }; }
  if (msgId) { const m = get('/messages/' + encodeURIComponent(msgId) + '?format=minimal');
    if (m.code === 200 && (m.o.labelIds || []).indexOf('SENT') >= 0) return { state: 'sent', day: cuePh_(Number(m.o.internalDate) || cueNow_()).day };
    if (m.code !== 200 && m.code !== 404) return { state: 'unknown' }; }
  const since = Number(createdAt) || 0;
  if (threadId && since) {
    const t = get('/threads/' + encodeURIComponent(threadId) + '?format=metadata&metadataHeaders=To');
    if (t.code !== 200) return { state: 'unknown' };
    const want = cueEmail_(to || '').toLowerCase();
    const hits = (t.o.messages || []).filter(m => {
      if ((m.labelIds || []).indexOf('SENT') < 0 || Number(m.internalDate || 0) < since - 60000) return false;
      if (!want) return true;
      return ((m.payload || {}).headers || []).some(h => String(h.name || '').toLowerCase() === 'to' && String(h.value || '').toLowerCase().indexOf(want) >= 0);
    }).sort((a, b) => Number(a.internalDate || 0) - Number(b.internalDate || 0));
    if (hits.length) return { state: 'sent', day: cuePh_(Number(hits[0].internalDate) || cueNow_()).day };
    return { state: 'gone' };
  }
  if (!msgId) return { state: draftId ? 'gone' : 'unknown' };
  return { state: 'gone' };
}

/** One reply draft in thread f, with attachments. Multipart upload, so big attachments fit (Gmail allows 35 MB). */
function cueGmailReply_(f, body, files, html) {
  const b64 = t => Utilities.base64Encode(Utilities.newBlob(String(t)).getBytes());
  const wrap = t => t.replace(/.{1,76}/g, '$&\r\n');
  const subj = /^re:/i.test(f.subject) ? f.subject : 'Re: ' + f.subject, mix = 'cue_mix_' + cueNow_().toString(36);
  let mime = 'To: ' + f.to + '\r\nSubject: =?UTF-8?B?' + b64(subj.replace(/[\r\n]+/g, ' ')) + '?=\r\n'
    + (f.message_id ? 'In-Reply-To: ' + f.message_id + '\r\nReferences: ' + f.message_id + '\r\n' : '')
    + 'MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="' + mix + '"\r\n\r\n'
    + '--' + mix + '\r\n' + (html ? cueRfpRich_(body, html, '') : 'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + wrap(b64(body)) + '\r\n');   // CUE-TEMPLATES-2026-10-31: text and the designed html
  (files || []).forEach(a => {
    const n = a.name.replace(/["\\\r\n]/g, '_');
    mime += '--' + mix + '\r\nContent-Type: ' + a.type + '; name="' + n + '"\r\nContent-Disposition: attachment; filename="' + n + '"\r\n'
      + 'Content-Transfer-Encoding: base64\r\n\r\n' + wrap(a.b64) + '\r\n';
  });
  mime += '--' + mix + '--\r\n';
  const rel = 'cue_rel_' + cueNow_().toString(36);
  const payload = '--' + rel + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify({ message: { threadId: f.thread_id } }) + '\r\n'
    + '--' + rel + '\r\nContent-Type: message/rfc822\r\n\r\n' + mime + '\r\n--' + rel + '--';
  const res = UrlFetchApp.fetch('https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=multipart', { method: 'post',
    contentType: 'multipart/related; boundary=' + rel, payload, muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
  let o = null; try { o = JSON.parse(res.getContentText()); } catch (e) { o = null; }
  if (res.getResponseCode() !== 200 || !o || !o.id) throw new Error('Gmail did not make the draft (HTTP ' + res.getResponseCode() + ')' + cueGoogleWhy_(res));
  return o.id;
}

/** Replaces the text of a draft Cue made (Kiko edited it on the card before Approve and send). */
function cueGmailDraftPut_(id, to, subject, body) {
  const b64 = t => Utilities.base64Encode(Utilities.newBlob(String(t)).getBytes());
  const mime = (cueEmail_(to) ? 'To: ' + cueEmail_(to) + '\r\n' : '') + 'Subject: =?UTF-8?B?' + b64(String(subject || '').replace(/[\r\n]+/g, ' ')) + '?=\r\n'
    + 'MIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64(body || '');
  const res = UrlFetchApp.fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts/' + encodeURIComponent(id), { method: 'put', contentType: 'application/json',
    muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ id, message: { raw: Utilities.base64EncodeWebSafe(Utilities.newBlob(mime).getBytes()) } }) });
  if (res.getResponseCode() !== 200) throw new Error('Gmail did not save your edits; nothing was sent (HTTP ' + res.getResponseCode() + ')' + cueGoogleWhy_(res));
}
/** Deletes a draft Cue made (Cancel on the card). */
function cueGmailDraftDelete_(id) {
  const res = UrlFetchApp.fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts/' + encodeURIComponent(id), { method: 'delete', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
  if ([200, 204, 404].indexOf(res.getResponseCode()) < 0) throw new Error('Gmail did not delete the draft (HTTP ' + res.getResponseCode() + ')');
}

// From CueIntake.gs
/** Makes one Gmail draft through the Gmail API (gmail.compose scope only). To is left blank when the supplier has no email. */
function cueGmailDraft_(to, subject, body, html) {
  const b64 = t => Utilities.base64Encode(Utilities.newBlob(String(t)).getBytes());
  const mime = (cueEmailList_(to) ? 'To: ' + cueEmailList_(to) + '\r\n' : '') + 'Subject: =?UTF-8?B?' + b64(String(subject || '').replace(/[\r\n]+/g, ' ')) + '?=\r\n'
    + 'MIME-Version: 1.0\r\n' + (html ? cueRfpRich_(body || '', html, '') : 'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64(body || ''));   // CUE-TEMPLATES-2026-10-31
  const res = UrlFetchApp.fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', { method: 'post', contentType: 'application/json',
    muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ message: { raw: Utilities.base64EncodeWebSafe(Utilities.newBlob(mime).getBytes()) } }) });
  let o = null; try { o = JSON.parse(res.getContentText()); } catch (e) { o = null; }
  if (res.getResponseCode() !== 200 || !o || !o.id) throw new Error('Gmail did not make the draft (HTTP ' + res.getResponseCode() + ')');
  return o.id;
}
