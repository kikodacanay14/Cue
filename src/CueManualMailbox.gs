/** Give Email Intake an actual inbox message and retrievable original attachment, without sending mail. */
function cueLiveManualIntake_(p) {
  const mailbox = String(Gmail.Users.getProfile('me').emailAddress || '').toLowerCase();
  if (mailbox !== CUE_MI_OWNER_) throw new Error('Manual intake requires the configured Email Intake mailbox.');
  const book = SpreadsheetApp.openById(CUE_MI_BOOK_);
  const stableId = 'cue-manual-' + p.job + '@blankspaceevent.com';
  const claim = cueLocked_(() => {
    let sheet = book.getSheetByName(p.job);
    if (!sheet) sheet = book.insertSheet(p.job);
    const row = sheet.getRange('A1:H1').getValues()[0];
    if (row[0]) {
      if (row[7] !== p.digest) throw new Error('Existing manual intake has a different original document.');
      return {sheet, state:row[0], result:row[5], messageId:row[6]};
    }
    const literal = s => s.startsWith('=') ? "'" + s : s;
    sheet.getRange('G1:H1').setNumberFormat('@');
    sheet.getRange('A1:H1').setValues([['prepared',literal(p.name),literal(p.mime),p.bytes.length,literal(p.note),'','',p.digest]]);
    SpreadsheetApp.flush();
    return {sheet, state:'prepared'};
  });
  if (claim.state === 'ready') return cueLiveManualReply_(p, String(claim.messageId), claim.result);
  let messageId = String(claim.messageId || '');
  if (!messageId) {
    const found = Gmail.Users.Messages.list('me',{q:'in:anywhere rfc822msgid:' + stableId,maxResults:2}).messages || [];
    if (found.length > 1) throw new Error('Multiple inbox copies match this submission. Email Intake needs review.');
    if (found.length) messageId = found[0].id;
    // After an ambiguous insert the stored claim can only recover the original. Never insert again.
    else if (claim.state === 'prepared') {
      const raw = cueManualMime_(p, stableId);
      const mayInsert = cueLocked_(() => {
        const cell = claim.sheet.getRange('A1');
        if (cell.getValue() !== 'prepared') return false;
        cell.setValue('inserting');
        return true;
      });
      if (mayInsert) {
        try { messageId = Gmail.Users.Messages.insert({labelIds:['INBOX'],raw},'me').id; }
        catch (e) {
          // Retry only a definite rejection before Gmail accepted the body. Unknown outcomes must first find the copy by Message-ID.
          const message = String(e && e.message || e);
          const code = Number(e && (e.code || (e.details && e.details.code))) ||
            Number((/\b(?:HTTP|status(?: code)?)\s*[:=]?\s*(400|401|403|413|415|429)\b/i.exec(message) || [])[1]);
          if ([400,401,403,413,415,429].includes(code) || /insufficient (?:authentication scopes|permission)|invalid (?:argument|mime)|request entity too large|not authorized to call/i.test(message)) {
            claim.sheet.getRange('A1').setValue('prepared');
            SpreadsheetApp.flush();
            throw new Error('Gmail refused the inbox import' + (code ? ' (HTTP ' + code + ')' : '') + '. Check Gmail access and document size before retrying. Nothing was routed.');
          }
          throw new Error('Gmail did not confirm the inbox import. Reattach the same document and context to check for the original copy.');
        }
      }
    }
    if (!messageId) return {chat:true,suggest_intake:false,intake_job:p.job,route:null,
      reply:'The inbox copy of ' + p.name + ' is awaiting verification. Check again with the same document and context.'};
    claim.sheet.getRange('G1').setValue(String(messageId));
    SpreadsheetApp.flush();
  }
  cueVerifyManualOriginal_(messageId, stableId, p);
  claim.sheet.getRange('A1').setValue('ready');
  SpreadsheetApp.flush();
  return cueLiveManualReply_(p, String(messageId), claim.sheet.getRange('F1').getValue());
}

function cueManualMime_(p, stableId) {
  const base64 = text => Utilities.base64Encode(text, Utilities.Charset.UTF_8);
  const fold = text => (text.match(/.{1,76}/g) || []).join('\r\n');
  const fallback = p.name.replace(/[^A-Za-z0-9._ -]/g,'_');
  const filename = encodeURIComponent(p.name).replace(/['()*]/g, c=>'%' + c.charCodeAt(0).toString(16));
  const mime = /^[\w.+-]+\/[\w.+-]+$/.test(p.mime) ? p.mime : 'application/octet-stream';
  const boundary = 'cue_' + p.job;
  const msg = ['From: Cue Manual Intake <' + CUE_MI_OWNER_ + '>','To: ' + CUE_MI_OWNER_,
    'Date: ' + new Date().toUTCString(),'Message-ID: <' + stableId + '>','X-Cue-Intake-Job: ' + p.job,
    'Subject: Manual document intake','MIME-Version: 1.0','Content-Type: multipart/mixed; boundary="' + boundary + '"','',
    '--' + boundary,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',fold(base64(p.note || '')),
    '--' + boundary,'Content-Type: ' + mime,'Content-Disposition: attachment; filename="' + fallback + '";',
    " filename*=UTF-8''" + filename,'Content-Transfer-Encoding: base64','',fold(p.data),'--' + boundary + '--',''];
  return Utilities.base64EncodeWebSafe(msg.join('\r\n'), Utilities.Charset.UTF_8);
}

function cueVerifyManualOriginal_(id, stableId, p) {
  const msg = Gmail.Users.Messages.get('me',id,{format:'full'});
  const headers = (msg.payload.headers || []).reduce((h,x)=>{ h[String(x.name).toLowerCase()] = x.value; return h; },{});
  if (msg.id !== id || headers['message-id'] !== '<' + stableId + '>' || headers['x-cue-intake-job'] !== p.job)
    throw new Error('Could not verify the original manual intake message.');
  const labels = msg.labelIds || [];
  if (!labels.includes('INBOX') || labels.some(l=>['SENT','DRAFT','SPAM','TRASH','CATEGORY_PROMOTIONS','CATEGORY_SOCIAL'].includes(l)))
    throw new Error('The imported document is outside the Email Intake scan. Check the inbox copy.');
  const attachments = [];
  function walk(part) {
    if (part.filename) attachments.push(part);
    (part.parts || []).forEach(walk);
  }
  walk(msg.payload);
  if (attachments.length !== 1) throw new Error('Could not verify a single original document in the intake message.');
  if (attachments[0].filename !== p.name || String(attachments[0].mimeType).toLowerCase() !== p.mime.toLowerCase())
    throw new Error('The inbox attachment metadata does not match the selected document.');
  const part = attachments[0].body;
  const data = part.attachmentId ? Gmail.Users.Messages.Attachments.get('me',id,part.attachmentId).data : part.data;
  const bytes = data ? Utilities.base64DecodeWebSafe(data) : [];
  if (bytes.length !== p.bytes.length || cueIntakeHash_(bytes) !== p.digest)
    throw new Error('The inbox attachment does not match the selected document.');
}

function cueLiveManualReply_(p, messageId, value) {
  const out = {chat:true,suggest_intake:false,intake_job:p.job,route:null};
  if (!value) {
    out.reply = p.name + ' is queued for Email Intake. It checks the inbox every 15 minutes. Resend the same document and context to see its routing status.';
    return out;
  }
  const r = JSON.parse(value);
  const original = r.original || {};
  const intake = r.intakeReceipt || {};
  const verified = r.job === p.job && r.sha256 === p.digest && r.messageId === messageId && Boolean(messageId)
    && original.verified === true && original.messageId === messageId && original.sha256 === p.digest
    && original.name === p.name && original.mime === p.mime && original.size === p.bytes.length
    && typeof original.attachmentId === 'string' && original.attachmentId.length > 0
    && ['inline','attachment'].includes(original.attachmentSource);
  if (!verified || intake.state !== 'done' || intake.messageId !== messageId || !intake.threadId
      || !Array.isArray(intake.cardLineKinds) || !intake.cardLineKinds.length || !Array.isArray(r.routes))
    throw new Error('Email Intake returned an unverified routing record.');
  const eligible = r.routes.filter(x=>x.eligible === true);
  if (r.status === 'review' && !r.receiver && !eligible.length && Array.isArray(r.deliveryReceipts) && !r.deliveryReceipts.length
      && intake.cardLineKinds.every(k=>['not_routed','held','noise'].includes(k)))
    out.reply = p.name + ' needs review in Email Intake.';
  else {
    const receipts = Array.isArray(r.deliveryReceipts) ? r.deliveryReceipts : [];
    const confirmed = eligible.every(x=>x.receiver && x.handoff_key && receipts.some(a=>
      a.verified === true && ['Dispatched','Acknowledged','Returned'].includes(a.state)
      && a.receiver === x.receiver && a.handoff_key === x.handoff_key && a.material === 'email:' + messageId));
    if (r.status !== 'routed' || !intake.cardLineKinds.includes('routed') || !eligible.length || !confirmed || !eligible.some(x=>x.receiver === r.receiver))
      throw new Error('Email Intake has not verified delivery to each receiving team.');
    out.reply = p.name + ' routed to ' + [...new Set(eligible.map(x=>x.receiver))].join(', ') + '.';
  }
  if (r.purpose) out.reply += ' ' + String(r.purpose).slice(0,500);
  out.route = r;
  return out;
}
