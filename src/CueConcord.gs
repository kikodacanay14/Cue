/**
 * CONCORD-HEALTH-2026-12-01: Cue tells Concord it is alive, through the cue-alerts Worker (alerts/alerts-worker.js).
 * Kiko 26 Nov 2026 06:21Z "1. Yes" (real online checks for Cue, Canvas and Chase); 1 Dec 2026 17:11Z "3. B": Cue's heartbeat
 * at a Cue address only Concord's key can read. Spec: Concord project files, concord/docs/specs/app-health-and-alerts-spec.md.
 *
 * Cue's own web app only lets Kiko in, so Concord cannot ask it. Instead Cue's 5-minute trigger posts a heartbeat to the Worker
 * (at most every 15 minutes), and Concord reads it there with its own key.
 * Concord's key: Concord makes it and hands it to the Worker itself. While the Worker says Concord is not paired, Cue opens a
 * 10-minute pairing window once a day. Once paired, Cue stops opening it. Nobody pastes a key.
 * Alert email: Concord's down and back-online alerts wait in the Worker's mail queue. Once paired, each tick Cue sends each one
 * to info@blankspaceevent.com through its own Gmail (drafts/send), then tells the Worker it is done. This is the one exception
 * to "approve = send, per message": Kiko 1 Dec 2026 17:11Z "4. A" and 17:19Z "Yes, auto-send alert emails only".
 * Ids already mailed are remembered (CUE_CONCORD_MAILED), so a lost "done" never sends the same alert twice.
 * Without the cue-alerts key (CUE_ALERTS_KEY) nothing is sent and nothing fails.
 */
const CUE_CONCORD_BEAT_MS_ = 15 * 60 * 1000;
const CUE_CONCORD_OPEN_MS_ = 24 * 60 * 60 * 1000;
const CUE_CONCORD_MAIL_TO_ = 'info@blankspaceevent.com';

function cueConcordTick_() {
  if (!cueAlertReady_()) return 'not set up';
  const P = PropertiesService.getScriptProperties(), now = cueNow_(), out = [];
  const post = (path, body) => UrlFetchApp.fetch(cueAlertUrl_() + path, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + cueProp_('CUE_ALERTS_KEY', '') }, payload: JSON.stringify(body || {}) });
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
    if (cueProp_('CUE_CONCORD_PAIRED', '') === '1') {
      const r = post('/concord/mail');
      let mails = []; try { mails = JSON.parse(r.getContentText()).mails || []; } catch (e) { mails = []; }
      let mailed = []; try { mailed = JSON.parse(cueProp_('CUE_CONCORD_MAILED', '[]')); } catch (e) { mailed = []; }
      const done = [];
      mails.forEach(m => {
        const id = String(m.id || '');
        if (!id) return;
        if (mailed.indexOf(id) < 0) {
          cueGmailSend_(cueGmailDraft_(CUE_CONCORD_MAIL_TO_, String(m.title || 'App alert'), cueConcordMailBody_(m)));
          mailed = mailed.concat(id).slice(-50); P.setProperty('CUE_CONCORD_MAILED', JSON.stringify(mailed)); out.push('mailed');
        }
        done.push(id);
      });
      if (done.length) post('/concord/mail', { done });
    }
  } catch (e) { console.warn('Concord heartbeat: ' + e); return 'failed'; }
  return out.join(',') || 'nothing due';
}

function cueConcordMailBody_(m) {
  return [String(m.title || ''), m.detail ? 'What Concord saw: ' + m.detail : '', m.since ? 'Since: ' + m.since : '',
    '', 'Sent automatically by Cue for Concord\'s online check. Outage and back-online alerts to info@ are the only emails Cue sends without your approval.']
    .filter((x, i) => x || i === 3).join('\n');
}
