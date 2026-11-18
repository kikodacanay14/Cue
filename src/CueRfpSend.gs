/**
 * CUE-RFP-SEND-2026-10-28 (Kiko 28 Oct 2026 07:35Z "i want it to send it when i click send", 07:45Z "from me"): the RFPs and RFP
 * follow-ups Kiko presses Send on in Canvas go out from Kiko's own Gmail, sent by his Cue. Kiko 08:33Z: "i need the rfp sending
 * faster", so it runs from its own 1-minute trigger (cueRfpKick), not the 5-minute resume.
 *
 * Canvas runs as info@ and cannot send as Kiko. So Kiko's Send click in Canvas (Scope Details > Send RFP, or Team Cue > Email >
 * RFP follow-ups > Send follow-up) puts one item per supplier in Canvas's RFP Outbox and logs the RFP as Queued. Every minute
 * this job reads the outbox (bridge `rfp_outbox`, read), sends each item from Kiko's Gmail (a draft, then drafts.send, so the
 * gmail.compose scope Cue already has covers it), and reports it (bridge `rfp_sent`, queue). Canvas then marks the RFP Log row
 * Sent with Kiko's Gmail thread, or Not sent. A follow-up goes as a reply in the RFP's own thread.
 *
 * Sent once: right after Gmail sends an item, a script property records it, so a report that fails is retried on the next tick
 * without sending again. Staff RFPs never come here: Canvas opens a compose window in their own Gmail (Kiko 27 Oct 11:22Z).
 * A cloud check only reads the outbox and returns what this tick would send.
 */
const CUE_RFPS_ = { max: 10, lease: 5 * 60e3 };   // one run sends at most 10 emails; a run holds the sender for up to 5 minutes

/** The 1-minute trigger. Skipped while Kiko has the "RFPs from your Gmail" row off in Settings > Scheduled tasks. Writes a Job
 * Runs row only when the run sent, failed or could not report, so quiet minutes (and the minutes before Canvas has the outbox)
 * leave no rows. */
function cueRfpKick() {
  if (globalThis.CUE_CHECK_ON_) return null;   // a cloud check calls cueRfpSendTick_ itself
  if (typeof cueMsgrKick_ === 'function') cueMsgrKick_();   // CUE-MSGR-FAST-2026-11-05: Messenger replies within a minute
  try { if (cueSchedRead_(cueSchedSheet_()).some(x => x.id === 'sys-rfps' && !x.on)) return null; } catch (e) { console.error('RFP row: ' + e); }
  const o = cueRfpRun_();
  if (o.row && (o.row[3] === 'Failed' || o.sent || o.failed || (o.note && !/^Could not read/.test(o.note)))) cueJobLog_([o.row]);
  return o;
}

/** One run, unless another run still holds the sender (so two runs never send the same email). Used by the trigger and by
 * Run now. Returns the run's { sent, failed, reported, note } plus its Job Runs row, or { busy: true }. */
function cueRfpRun_() {
  const P = PropertiesService.getScriptProperties(), l = LockService.getScriptLock(), now = cueNow_();
  if (!l.tryLock(10000)) return { busy: true };
  try { if (Number(P.getProperty('CUE_RFPS_RUN') || 0) > now) return { busy: true }; P.setProperty('CUE_RFPS_RUN', String(now + CUE_RFPS_.lease)); }
  finally { l.releaseLock(); }
  const started = new Date(now).toISOString();
  let out = {}, err = '';
  try { out = cueRfpSendTick_() || {}; }
  catch (e) { err = String((e && e.message) || e).split('\n')[0].slice(0, 300); console.error('RFPs from your Gmail: ' + e); }
  finally { P.deleteProperty('CUE_RFPS_RUN'); }
  return Object.assign({}, out, { row: [started, new Date(cueNow_()).toISOString(), 'RFPs from your Gmail', err ? 'Failed' : 'OK', err, out.sent || 0] });
}

/** One run. Returns { sent, failed, reported, note }. */
function cueRfpSendTick_() {
  const s = { id: 'rfpsend-' + cuePh_(cueNow_()).day };
  let box;
  try { box = cueBridge_(s, 'rfp_outbox', {}) || {}; }
  catch (e) { return { sent: 0, failed: 0, reported: 0, note: 'Could not read the RFP Outbox: ' + String((e && e.message) || e).slice(0, 200) }; }
  const items = (box.items || []).filter(x => x && x.key).slice(0, CUE_RFPS_.max);
  if (globalThis.CUE_CHECK_ON_) return { sent: 0, failed: 0, reported: 0, note: '', would: items.map(x => ({ key: x.key, kind: x.kind, to: x.to, cc: x.cc, subject: x.subject })) };
  const P = PropertiesService.getScriptProperties(), out = { sent: 0, failed: 0, reported: 0, note: '' };
  items.forEach(x => {
    const mark = 'CUE_RFPS_' + cueSha_(x.key).slice(0, 24);
    let done = null; try { done = JSON.parse(P.getProperty(mark) || 'null'); } catch (e) { done = null; }
    if (!done) {
      try { done = Object.assign({ status: 'Sent' }, cueRfpSendOne_(x, box.logo)); out.sent++; }
      catch (e) { done = { status: 'Failed', note: cueStr_(String((e && e.message) || e).split('\n')[0], 300) }; out.failed++; }
      P.setProperty(mark, JSON.stringify(done));
    }
    const args = { key: x.key, status: done.status };
    if (done.thread_id) args.thread_id = done.thread_id;
    if (done.message_id) args.message_id = done.message_id;
    if (done.note) args.note = done.note;
    try { cueBridge_(s, 'rfp_sent', args); P.deleteProperty(mark); out.reported++; }
    catch (e) { out.note = 'Could not tell Canvas yet (tries again in a minute): ' + String((e && e.message) || e).slice(0, 200); }
  });
  return out;
}

/** Sends one outbox item from Kiko's Gmail. Returns { thread_id, message_id }. Throws with a plain reason when Gmail can't.
 * CUE-WELCOME-FROM-KIKO-2026-10-29 (Kiko 29 Oct 07:50Z "the client welcome make the email come from my inbox"): an item with
 * html (the client welcome) goes as the styled email with its plain text beside it, and logo (the outbox's base64 Canvas logo)
 * rides inline as cid:canvaslogo, so it looks the way it did from info@. */
function cueRfpSendOne_(x, logo) {
  let to = (x.to || []).map(cueEmail_).filter(Boolean), cc = (x.cc || []).map(cueEmail_).filter(Boolean);
  // CLIENT-QUESTION-2026-11-18 (Kiko 18 Nov 10:04:19Z: "ask Cue to reply in the email thread. The thread keeps the client details
  // and whoever is CC'ed"): an agent's client question is a reply-all in the client's own thread; its recipients come from the
  // thread, never from the outbox. No thread (Kiko 10:18:37Z "a new email will be sent"): a new email to the client contact Canvas
  // put on the outbox item.
  if (x.kind === 'agentclient' && x.thread_id) {
    const ra = cueRfpReplyAll_(x.thread_id); to = ra.to; cc = ra.cc;
    if (!to.length) throw new Error('The client thread has no one to reply to.');
  }
  if (x.kind === 'agentclient' && !to.length) throw new Error('No client email thread and no client email to send it to.');
  if (!to.length) throw new Error('No supplier email to send it to.');
  const b64 = t => Utilities.base64Encode(Utilities.newBlob(String(t)).getBytes());
  const subject = cueStr_(x.subject, 300).replace(/[\r\n]+/g, ' ');
  const ref = x.thread_id ? cueRfpLastId_(x.thread_id) : '';
  const mime = 'To: ' + to.join(', ') + '\r\n' + (cc.length ? 'Cc: ' + cc.join(', ') + '\r\n' : '')
    + 'Subject: =?UTF-8?B?' + b64(subject) + '?=\r\n'
    + (ref ? 'In-Reply-To: ' + ref + '\r\nReferences: ' + ref + '\r\n' : '')
    + 'MIME-Version: 1.0\r\n' + (x.html ? cueRfpRich_(x.body || '', x.html, logo) : 'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64(x.body || ''));
  const message = Object.assign({ raw: Utilities.base64EncodeWebSafe(Utilities.newBlob(mime).getBytes()) }, x.thread_id ? { threadId: x.thread_id } : {});
  const auth = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  const res = UrlFetchApp.fetch(CUE_GMAIL_ + '/drafts', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: auth, payload: JSON.stringify({ message }) });
  let d = null; try { d = JSON.parse(res.getContentText()); } catch (e) { d = null; }
  if (res.getResponseCode() !== 200 || !d || !d.id) throw new Error('Gmail did not make the draft (HTTP ' + res.getResponseCode() + ')' + cueGoogleWhy_(res));
  const r2 = UrlFetchApp.fetch(CUE_GMAIL_ + '/drafts/send', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: auth, payload: JSON.stringify({ id: d.id }) });
  let m = null; try { m = JSON.parse(r2.getContentText()); } catch (e) { m = null; }
  if (r2.getResponseCode() !== 200 || !m || !m.id) throw new Error('Gmail did not send it; it is still in your Drafts (HTTP ' + r2.getResponseCode() + ')' + cueGoogleWhy_(r2));
  return { thread_id: String(m.threadId || x.thread_id || ''), message_id: String(m.id) };
}

/** The body of a styled item: text and html as alternatives, plus the inline Canvas logo when the outbox sent one and the html
 * shows it. */
function cueRfpRich_(text, html, logo) {
  const b64 = t => Utilities.base64Encode(Utilities.newBlob(String(t)).getBytes());
  const wrap = t => String(t).replace(/(.{76})/g, '$1\r\n'), id = Utilities.getUuid().replace(/-/g, '');
  const part = (type, b) => 'Content-Type: ' + type + '; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + wrap(b) + '\r\n';
  const alt = 'Content-Type: multipart/alternative; boundary="a' + id + '"\r\n\r\n--a' + id + '\r\n' + part('text/plain', b64(text))
    + '--a' + id + '\r\n' + part('text/html', b64(html)) + '--a' + id + '--\r\n';
  const png = String(logo || '').replace(/[^A-Za-z0-9+/=]/g, '');
  if (!png || !/cid:canvaslogo/.test(html)) return alt;
  return 'Content-Type: multipart/related; boundary="r' + id + '"\r\n\r\n--r' + id + '\r\n' + alt + '--r' + id + '\r\n'
    + 'Content-Type: image/png; name="canvas.png"\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <canvaslogo>\r\n'
    + 'Content-Disposition: inline; filename="canvas.png"\r\n\r\n' + wrap(png) + '\r\n--r' + id + '--\r\n';
}

/** Reply-all recipients of a thread's last email, as Gmail's Reply all: to = its Reply-To or From (or, when Kiko sent the last one,
 * its To), cc = everyone else on To and Cc. Kiko's own address is left out. Throws when Gmail can't read the thread. */
function cueRfpReplyAll_(threadId) {
  const t = cueGmail_('/threads/' + encodeURIComponent(threadId) + '?format=metadata&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=To&metadataHeaders=Cc');
  const last = (t.messages || []).slice(-1)[0];
  if (!last) throw new Error('Could not read the client thread.');
  const hs = (last.payload && last.payload.headers) || [], h = n => hs.filter(x => x.name.toLowerCase() === n).map(x => x.value).join(', ');
  const list = v => String(v || '').split(',').map(s => cueEmail_((s.match(/<([^>]+)>/) || [])[1] || s.trim())).filter(Boolean);
  const me = String(cueMe_() || '').toLowerCase(), seen = {}, uniq = a => a.filter(e => e.toLowerCase() !== me && !seen[e.toLowerCase()] && (seen[e.toLowerCase()] = 1));
  const fromMe = list(h('from')).some(e => e.toLowerCase() === me);
  const to = uniq(fromMe ? list(h('to')) : list(h('reply-to')).length ? list(h('reply-to')) : list(h('from')));
  const cc = uniq((fromMe ? [] : list(h('to'))).concat(list(h('cc'))));
  return { to, cc };
}

/** The Message-ID header of the last email in a thread, so the follow-up threads for the supplier too. '' when Gmail can't say. */
function cueRfpLastId_(threadId) {
  try {
    const t = cueGmail_('/threads/' + encodeURIComponent(threadId) + '?format=metadata&metadataHeaders=Message-ID');
    const last = (t.messages || []).slice(-1)[0];
    const h = ((last && last.payload && last.payload.headers) || []).filter(x => /^message-id$/i.test(x.name))[0];
    return h ? String(h.value).replace(/[\r\n]/g, '') : '';
  } catch (e) { return ''; }
}
