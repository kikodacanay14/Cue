/** Check only the Gmail permission already declared by Cue. Never change or revoke a grant here. */
function cueManualGrant_(includeLink) {
  if (ScriptApp.getScriptId() === CUE_MI_STAGE_) return {status:'staging', message:'Staging uses its isolated intake queue.'};
  if (ScriptApp.getScriptId() !== CUE_MI_LIVE_) throw new Error('Manual intake is not configured for this Cue project.');
  const scope = 'https://www.googleapis.com/auth/gmail.modify';
  const info = ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL, [scope]);
  const status = info.getAuthorizationStatus();
  if (status === ScriptApp.AuthorizationStatus.REQUIRED) {
    const out = {status:'required', message:'Google requires your approval for Cue to add uploaded documents to your Gmail inbox.'};
    if (includeLink) {
      const url = String(info.getAuthorizationUrl() || '');
      if (/^https:\/\/(?:accounts|script)\.google\.com\//i.test(url)) out.url = url;
    }
    return out;
  }
  if (status === ScriptApp.AuthorizationStatus.NOT_REQUIRED) {
    const token = cueAccess_();
    if (token.checked && token.have.some(s=>s === 'gmail.modify' || s === 'https://mail.google.com/'))
      return {status:'granted',message:'Verified. Cue has Gmail access for manual intake.'};
    return {status:'unverified',message:token.checked ?
      'Google reports no new consent is required, but this session’s Gmail permission does not allow an inbox import.' :
      'Google reports no new consent is required. Cue could not verify the current session’s Gmail permission.'};
  }
  return {status:'unverified',message:'Google did not confirm the Gmail permission for manual intake.'};
}

function cueManualIntakePermission() {
  cueOwner_();
  const grant = cueManualGrant_(false);
  if (grant.status === 'required' || grant.status === 'unverified') grant.pageUrl = ScriptApp.getService().getUrl() + '?view=manual-intake-access';
  return grant;
}

/** Access URLs exist only on this owner-only page, never in chat, a sheet, or application logs. */
function cueManualAccessPage_() {
  const access = cueManualGrant_(true);
  const page = HtmlService.createTemplateFromFile('ManualIntakeAccess');
  page.statusMessage = access.message;
  page.grantUrl = access.url || '';
  page.recheckUrl = ScriptApp.getService().getUrl() + '?view=manual-intake-access';
  return page.evaluate().setTitle('Cue · Manual intake access');
}
