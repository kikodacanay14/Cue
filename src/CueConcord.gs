/**
 * CONCORD-HEALTH-2026-12-01: Cue tells Concord it is alive, through the cue-alerts Worker (alerts/alerts-worker.js).
 * Kiko 26 Nov 2026 06:21Z "1. Yes" (real online checks for Cue, Canvas and Chase); 1 Dec 2026 17:11Z "3. B": Cue's heartbeat
 * at a Cue address only Concord's key can read. Spec: Concord project files, concord/docs/specs/app-health-and-alerts-spec.md.
 *
 * Cue's own web app only lets Kiko in, so Concord cannot ask it. Instead Cue's 5-minute trigger posts a heartbeat to the Worker
 * (at most every 15 minutes), and Concord reads it there with its own key.
 * Concord's key: Concord makes it and hands it to the Worker itself. While the Worker says Concord is not paired, Cue opens a
 * 10-minute pairing window once a day. Once paired, Cue stops opening it. Nobody pastes a key.
 * Nothing here sends mail. The info@ down-alert email waits for Kiko's separate yes (Cue's mail rule: approve = send, per message).
 * Without the cue-alerts key (CUE_ALERTS_KEY) nothing is sent and nothing fails.
 */
const CUE_CONCORD_BEAT_MS_ = 15 * 60 * 1000;
const CUE_CONCORD_OPEN_MS_ = 24 * 60 * 60 * 1000;

function cueConcordTick_() {
  if (!cueAlertReady_()) return 'not set up';
  const P = PropertiesService.getScriptProperties(), now = cueNow_(), out = [];
  const post = path => UrlFetchApp.fetch(cueAlertUrl_() + path, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + cueProp_('CUE_ALERTS_KEY', '') }, payload: '{}' });
  try {
    if (!(now - Number(cueProp_('CUE_CONCORD_BEAT_AT', '0')) < CUE_CONCORD_BEAT_MS_)) {
      const r = post('/beat');
      if (r.getResponseCode() === 200) { P.setProperty('CUE_CONCORD_BEAT_AT', String(now)); out.push('beat'); }
      else console.warn('Concord heartbeat: the alerts service answered ' + r.getResponseCode());
    }
    if (cueProp_('CUE_CONCORD_PAIRED', '') !== '1' && !(now - Number(cueProp_('CUE_CONCORD_OPEN_AT', '0')) < CUE_CONCORD_OPEN_MS_)) {
      const r = post('/concord/open');
      let o = {}; try { o = JSON.parse(r.getContentText()); } catch (e) { o = {}; }
      if (r.getResponseCode() === 200) {
        P.setProperty('CUE_CONCORD_OPEN_AT', String(now));
        if (o.paired) { P.setProperty('CUE_CONCORD_PAIRED', '1'); out.push('paired'); } else out.push('open');
      }
    }
  } catch (e) { console.warn('Concord heartbeat: ' + e); return 'failed'; }
  return out.join(',') || 'nothing due';
}
