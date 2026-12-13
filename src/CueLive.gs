/* CUE-LIVE-2026-12-08: instant Cue messages for Kiko (Kiko 8 Dec 2026: option A "Live layer, keep Cue screen" 14:00Z; answers
 * "1. A" only Kiko, "2. A and PC", "3. yes", "4. B" 15:00Z; mockups 15:07Z; scope and design "Approve" 15:09Z). Spec: project files,
 * cue-instant-messaging/spec.md. The cue-alerts Worker holds one live connection per open Cue screen (alerts/alerts-worker.js,
 * LiveRoom). After Cue saves a chat line it tells the Worker which thread changed; each screen then reads it through cueState,
 * so the owner check stays the only way in and no message text leaves Google. The 20-second check stays as the safety net.
 * Uses the cue-alerts address and key (CueAlerts.gs): with alerts not connected, there is no live connection and nothing fails. */
const CUE_LIVE_TICKET_MS_ = 10 * 60 * 1000;
/** The page asks for a ticket to open its live connection: the Worker's wss address with a ticket signed with Cue's key, good
 * for 10 minutes. Owner only. null when alerts are not connected (the page then keeps the 20-second check alone). */
function cueLiveTicket() {
  cueOwner_();
  if (!cueAlertReady_()) return null;
  const exp = cueNow_() + CUE_LIVE_TICKET_MS_;
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature('cue-live:' + exp, cueProp_('CUE_ALERTS_KEY', ''))).replace(/=+$/, '');
  return { url: cueAlertUrl_().replace(/^https:/, 'wss:') + '/live/ws?t=' + exp + '.' + sig, exp };
}
/** Tells Kiko's open Cue screens that a thread changed ('' = the main chat). Called after every saved chat line. Never throws;
 * returns 'sent', 'not set up', 'skipped' (a check run) or 'failed'. */
function cueLivePing_(thread) {
  if (globalThis.CUE_CHECK_ON_) return 'skipped';   // Check Cue's test lines are not Kiko's
  try {
    if (!cueAlertReady_()) return 'not set up';
    const r = UrlFetchApp.fetch(cueAlertUrl_() + '/live/ping', { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + cueProp_('CUE_ALERTS_KEY', '') }, payload: JSON.stringify({ thread: String(thread || '').slice(0, 120) }) });
    return r.getResponseCode() === 200 ? 'sent' : 'failed';
  } catch (e) { console.warn('Live ping: ' + e); return 'failed'; }
}
