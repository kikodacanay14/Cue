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
 * Reserve before Gmail submission. Unknown outcomes require review. Retry a saved report
 * without sending again. Staff RFPs never come here: Canvas opens a compose window in their own Gmail (Kiko 27 Oct 11:22Z).
 * A cloud check only reads the outbox and returns what this tick would send.
 */
const CUE_RFPS_ = { max: 10, lease: 5 * 60e3 };
const CUE_RFPS_HELD_ = 'CUE_RFP_HELD';   // BSE-M-1392: keys held for review, so each is logged and alerted once   // one run sends at most 10 emails; a run holds the sender for up to 5 minutes

/** The 1-minute trigger. Skipped while Kiko has the "RFPs from your Gmail" row off in Settings > Scheduled tasks. Writes a Job
 * Runs row only when the run sent, failed or could not report, so quiet minutes (and the minutes before Canvas has the outbox)
 * leave no rows. */
function cueRfpKick() {
  if (globalThis.CUE_CHECK_ON_) return null;   // a cloud check calls cueRfpSendTick_ itself
  if (typeof cueMsgrKick_ === 'function') cueMsgrKick_();   // CUE-MSGR-FAST-2026-11-05: Messenger replies within a minute
  if (typeof cueAlertTeamKick_ === 'function') cueAlertTeamKick_();   // CUE-TEAM-BUZZ-2026-12-08: Team message buzz, every 2 minutes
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
  // BSE-M-1392 [ASSUMPTION: the Failed job phone alert (same recipient and channel) is the alert for a newly held send.]
  if ((out.held || []).length && typeof globalThis.cueAlertJob_ === 'function') cueAlertJob_('RFPs from your Gmail', out.note);
  return Object.assign({}, out, { row: [started, new Date(cueNow_()).toISOString(), 'RFPs from your Gmail', err ? 'Failed' : out.note ? 'Review' : 'OK', err || out.note, out.sent || 0] });
}

/** One run. Returns { sent, failed, reported, note }. */
function cueRfpSendTick_() {
  const s = { id: 'rfpsend-' + cuePh_(cueNow_()).day };
  let box;
  try { box = cueBridge_(s, 'rfp_outbox', {}) || {}; }
  catch (e) { return { sent: 0, failed: 0, reported: 0, note: 'Could not read the RFP Outbox: ' + String((e && e.message) || e).slice(0, 200) }; }
  const P = PropertiesService.getScriptProperties();
  // BSE-M-1392: items already held for review do not count toward the 10, so ten held items never block later ones. A held
  // item is only looked at again (never sent): a readable receipt is reported to Canvas, and no reservation at all puts it back
  // in the queue for the next run.
  const all = (box.items || []).filter(x => x && x.key), live = new Set(all.map(x => x.key));
  let held = {};
  try { held = JSON.parse(P.getProperty(CUE_RFPS_HELD_) || '{}') || {}; } catch (e) { held = {}; }
  Object.keys(held).forEach(k => { if (!live.has(k)) delete held[k]; });   // Canvas no longer lists it: forget it
  const fresh = all.filter(x => !held[x.key]).slice(0, CUE_RFPS_.max);
  const items = fresh.concat(all.filter(x => held[x.key]));
  if (globalThis.CUE_CHECK_ON_) return { sent: 0, failed: 0, reported: 0, note: '', would: fresh.map(x => ({ key: x.key, kind: x.kind, to: x.to, cc: x.cc, subject: x.subject })) };
  const out = { sent: 0, failed: 0, reported: 0, note: '', held: [] };
  const seen = new Set();
  items.forEach(x => {
    if (seen.has(x.key)) return;
    seen.add(x.key);
    const mark = 'CUE_RFPS_' + cueSha_(x.key).slice(0, 24);
    const again = !!held[x.key];
    const hold = () => { if (!again) { held[x.key] = cueNow_(); out.held.push(x.key); } };   // named once, then quiet
    let raw;
    try { raw = P.getProperty(mark); } catch (e) { return hold(); }
    let done;
    if (raw === null && again) { delete held[x.key]; return; }   // nothing was reserved: back in the queue next run
    if (raw !== null) {
      try { done = JSON.parse(raw); } catch (e) { return hold(); }
      if (!done || !['Sent','Failed'].includes(done.status)) return hold();
      if (done.status === 'Sent' && (typeof done.message_id !== 'string' || !done.message_id.trim())) return hold();
      if (done.status === 'Failed' && (!done.note || done.message_id)) return hold();
    } else {
      let submitting = false;
      try {
        const result = cueRfpSendOne_(x, box.logo, draft => {
          submitting = true;
          cueLocked_(() => {
            if (P.getProperty(mark) !== null) throw new Error('Already reserved');
            const reservation = JSON.stringify({status:'Uncertain', draft, at:cueNow_()});
            P.setProperty(mark, reservation);
            if (P.getProperty(mark) !== reservation) throw new Error('Reservation unavailable');
          });
        });
        done = Object.assign({status:'Sent'}, result);
        out.sent++;
      } catch (e) {
        if (submitting && !e.refused) return hold();   // BSE-M-1392: a clear Gmail refusal is reported as Failed
        done = {status:'Failed', note:cueStr_(String(e.message || e).split('\n')[0],300)};
        out.failed++;
      }
      try {
        cueLocked_(() => {
          if (!submitting && P.getProperty(mark) !== null) throw new Error('Already reserved');
          P.setProperty(mark, JSON.stringify(done));
        });
      } catch (e) { return hold(); }
    }
    const args = { key: x.key, status: done.status };
    if (done.thread_id) args.thread_id = done.thread_id;
    if (done.message_id) args.message_id = done.message_id;
    if (done.note) args.note = done.note;
    try { cueBridge_(s, 'rfp_sent', args); P.deleteProperty(mark); delete held[x.key]; out.reported++; }
    catch (e) { out.note = out.note || 'Could not tell Canvas yet (tries again in a minute): ' + String((e && e.message) || e).slice(0, 200); }
  });
  try { P.setProperty(CUE_RFPS_HELD_, JSON.stringify(held)); } catch (e) { console.error('RFP held list: ' + e); }
  // A newly held item is named once, in this run's row and in one phone alert; later runs leave it out quietly.
  if (out.held.length) out.note = 'Delivery uncertain for ' + out.held.join(', ').slice(0, 200) + '. Check Sent and the original draft before taking action. No automatic resend.' + (out.note ? ' ' + out.note : '');
  return out;
}

/** Sends one outbox item from Kiko's Gmail. Returns { thread_id, message_id }. Throws with a plain reason when Gmail can't.
 * CUE-WELCOME-FROM-KIKO-2026-10-29 (Kiko 29 Oct 07:50Z "the client welcome make the email come from my inbox"): an item with
 * html (the client welcome) goes as the styled email with its plain text beside it, and logo (the outbox's base64 Canvas logo)
 * rides inline as cid:canvaslogo, so it looks the way it did from info@. */
function cueRfpSendOne_(x, logo, reserve) {
  // CLIENT-QUESTION-2026-11-18: an agent's client question with the client's thread is a reply-all in it (cueRfpReplyAll_).
  const ra = x.kind === 'agentclient' && x.thread_id ? cueRfpReplyAll_(x.thread_id) : null;
  const to = ra ? ra.to : (x.to || []).map(cueEmail_).filter(Boolean), cc = ra ? ra.cc : (x.cc || []).map(cueEmail_).filter(Boolean);
  if (!to.length) throw new Error(ra ? 'The client\'s thread has no one to reply to except you.' : 'No ' + (x.kind === 'agentclient' ? 'client' : 'supplier') + ' email to send it to.');
  const b64 = t => Utilities.base64Encode(Utilities.newBlob(String(t)).getBytes());
  const subject = cueStr_(ra ? ra.subject : x.subject, 300).replace(/[\r\n]+/g, ' ');
  const ref = ra ? ra.ref : x.thread_id ? cueRfpLastId_(x.thread_id) : '';
  const mime = 'To: ' + to.join(', ') + '\r\n' + (cc.length ? 'Cc: ' + cc.join(', ') + '\r\n' : '')
    + 'Subject: =?UTF-8?B?' + b64(subject) + '?=\r\n'
    + (ref ? 'In-Reply-To: ' + ref + '\r\nReferences: ' + ref + '\r\n' : '')
    + 'MIME-Version: 1.0\r\n' + (x.html ? cueRfpRich_(x.body || '', x.html, logo) : 'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64(x.body || ''));
  const message = Object.assign({ raw: Utilities.base64EncodeWebSafe(Utilities.newBlob(mime).getBytes()) }, x.thread_id ? { threadId: x.thread_id } : {});
  const auth = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  const res = UrlFetchApp.fetch(CUE_GMAIL_ + '/drafts', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: auth, payload: JSON.stringify({ message }) });
  let d = null; try { d = JSON.parse(res.getContentText()); } catch (e) { d = null; }
  if (res.getResponseCode() !== 200 || !d || !d.id) throw new Error('Gmail did not make the draft (HTTP ' + res.getResponseCode() + ')' + cueGoogleWhy_(res));
  if (reserve) reserve(d.id); // Direct status reports use their own send controls.
  const r2 = UrlFetchApp.fetch(CUE_GMAIL_ + '/drafts/send', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: auth, payload: JSON.stringify({ id: d.id }) });
  let m = null; try { m = JSON.parse(r2.getContentText()); } catch (e) { m = null; }
  if (r2.getResponseCode() !== 200 || !m || !m.id) throw cueGmailSendError_(r2);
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

/** CLIENT-QUESTION-2026-11-18 (Kiko 18 Nov 2026 10:22:01Z: "When the client's Gmail thread is known, send a reply-all in that
 * thread"). Reads the thread in Kiko's Gmail and answers what Gmail's Reply all would: To = the last email's Reply-To (else its From)
 * plus its To; Cc = its Cc; Kiko left out, each address once. Subject = the thread's subject with "Re: ", so it stays in the thread.
 * Drafts in the thread are skipped. Throws a plain reason when Gmail can't open the thread; then nothing is sent. */
function cueRfpReplyAll_(threadId) {
  let t;
  try { t = cueGmail_('/threads/' + encodeURIComponent(threadId) + '?format=metadata' + ['From', 'To', 'Cc', 'Reply-To', 'Subject', 'Message-ID'].map(h => '&metadataHeaders=' + h).join('')); }
  catch (e) { throw new Error('Gmail could not open the client\'s thread (' + cueStr_(String((e && e.message) || e), 150) + '). Nothing was sent.'); }
  const msgs = (t.messages || []).filter(m => (m.labelIds || []).indexOf('DRAFT') < 0), last = msgs[msgs.length - 1];
  if (!last) throw new Error('The client\'s thread has no email in your Gmail. Nothing was sent.');
  const H = n => { const h = ((last.payload && last.payload.headers) || []).filter(x => String(x.name).toLowerCase() === n.toLowerCase())[0]; return h ? String(h.value || '') : ''; };
  const me = String(cueMe_() || '').toLowerCase(), seen = {};
  const list = s => (String(s || '').match(/[^\s<>,;"']+@[^\s<>,;"']+/g) || []).map(a => cueEmail_(a).toLowerCase())
    .filter(a => a && a !== me && !seen[a] && (seen[a] = 1));
  const from = list(H('Reply-To') || H('From')), to = from.concat(list(H('To'))), cc = list(H('Cc'));
  const subj = cueStr_(H('Subject'), 290).replace(/[\r\n]+/g, ' ').trim();
  return { to, cc, subject: /^re:/i.test(subj) ? subj : 'Re: ' + (subj || '(no subject)'), ref: H('Message-ID').replace(/[\r\n]/g, '') };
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
