// Part of test/cue.test.js. Feature: every sheet write goes through one safe route (ISS-CUE-CELL-TEXT-261223).
// Google Sheets reads text that starts with = or + as a formula, also in a cell formatted as plain text. cueAddRow_ and
// cuePutRows_ (src/CueText.gs) are the only places in src/ that write cells, so a new save cannot miss the protection.
// Synthetic data only.
const SAFE_LEADS = ['=1+1', '+1+1', '-2 sets', '@everyone', '  =1+1', '\t=1+1'];
const BARE_CELL = v => typeof v === 'string' && /^[\s\x00-\x1f]*[=+@-]/.test(v);
/** Every raw row Cue sends, by tab name, for tabs that exist now and tabs made later. */
function writesByTab(t) {
  const out = {}, seen = new Set(), app = t.ctx.SpreadsheetApp;
  const watch = (n, sh) => { if (sh && !seen.has(sh)) { seen.add(sh); out[n] = rawWrites(sh); } return sh; };
  t.ctx.SpreadsheetApp = Object.assign({}, app, { openById: id => { const b = app.openById(id);
    return Object.assign({}, b, { getSheetByName: n => watch(n, b.getSheetByName(n)), insertSheet: n => watch(n, b.insertSheet(n)) }); } });
  return out;
}
/** No cell in the tab's raw writes can become a formula, and the text itself was written (so the check looked at something). */
function assertSafe(raw, tab, text) {
  const cells = [].concat(...(raw[tab] || []));
  deq(cells.filter(BARE_CELL), [], tab + ': text sent as a formula');
  if (text != null) assert.ok(cells.some(v => String(v).indexOf("'" + text) === 0), tab + ': the text was not written: ' + JSON.stringify(cells));
}

/* ---------- the guard: no write outside the two shared functions ---------- */
// Any Apps Script or Sheets API call that puts content in a cell. Formatting, deleting and reading are not listed.
const RAW_WRITE = /(?:\.\s*|\[\s*['"`])(?:appendRow|setValues?|setFormulas?(?:R1C1)?|setRichTextValues?|copyTo|copyValuesToRange|replaceAllWith|replaceWith)\b|\bSheets\s*\.\s*Spreadsheets|sheets\.googleapis\.com/;
const rawWriteLines = (name, src) => src.split('\n').map((l, i) => ({ at: name + ':' + (i + 1), l: l.replace(/^\s*(?:\/\/|\*|\/\*).*$/, '') })).filter(x => RAW_WRITE.test(x.l));
test('Safe writes: no file in src/ writes a cell except through cueAddRow_ and cuePutRows_', () => {
  const dir = path.join(__dirname, '..', 'src');
  const found = [].concat(...fs.readdirSync(dir).filter(f => /\.(gs|html)$/.test(f)).map(f => rawWriteLines(f, fs.readFileSync(path.join(dir, f), 'utf8'))));
  const ok = [/^CueText\.gs:\d+ function cueAddRow_\(sh, row\) \{ sh\.appendRow\(/, /^CueText\.gs:\d+ function cuePutRows_\(range, rows\) \{ range\.setValues\(/,
    // Copies the format or the formula of the row above; no saved text passes through either.
    /^CuePersonal\.gs:\d+ .*\.copyTo\([^;]*PASTE_FORMAT, false\);$/, /^CuePersonal\.gs:\d+ .*\.copyTo\([^;]*PASTE_FORMULA, false\); \}\);$/];
  const line = x => x.at + ' ' + x.l.trim();
  deq(found.map(line).filter(x => !ok.some(re => re.test(x))), [], 'use cueAddRow_(sheet, row) or cuePutRows_(range, rows)');
  ok.forEach(re => assert.strictEqual(found.map(line).filter(x => re.test(x)).length, 1, 'expected once: ' + re));
});
test('Safe writes: the guard catches each way a new save could skip the safe route', () => {
  ["sh.appendRow([name]);", "sh.getRange(1, 1).setValue(name);", "r\n  .setValues([[name]]);", "sh['appendRow']([name]);", "r.setFormula(name);", "r.setFormulasR1C1(x);",
    "r.setRichTextValue(x);", "f.replaceAllWith(name);", "a.copyTo(b);", "Sheets.Spreadsheets.Values.append(b, id, 'A1');", "UrlFetchApp.fetch('https://sheets.googleapis.com/v4/x');"]
    .forEach(code => assert.strictEqual(rawWriteLines('New.gs', code).length, 1, code));
  ['cueAddRow_(sh, [name]);', 'cuePutRows_(sh.getRange(1, 1), [[name]]);', '// sh.appendRow(x) was here', 'r.getValues();', "P.setProperty('k', v);"].forEach(code => assert.strictEqual(rawWriteLines('New.gs', code).length, 0, code));
});

/* ---------- the two shared functions ---------- */
test('Safe writes: text stays text; numbers, dates, yes/no and blanks keep their type; a formula Cue writes itself stays a formula', () => {
  const c = sandbox().ctx, d = new Date(), kept = [0, -2, 1.5, d, true, false, '', null, 'ordinary', "'08:00", '2026-10-21'];
  const sh = sheetMock(), raw = rawWrites(sh);
  c.cueAddRow_(sh, SAFE_LEADS.concat(kept)); c.cuePutRows_(sh.getRange(2, 1, 2, 2), [['=1+1', -2], [d, c.cueFormula_('=B2+C2')]]);
  SAFE_LEADS.forEach((x, i) => assert.strictEqual(raw[0][i], "'" + x));
  kept.forEach((x, i) => assert.strictEqual(raw[0][SAFE_LEADS.length + i], x));
  assert.strictEqual(raw[1][0], "'=1+1"); assert.strictEqual(raw[1][1], -2); assert.strictEqual(raw[2][0], d); assert.strictEqual(raw[2][1], '=B2+C2');
  deq(sh.rows[0].slice(0, SAFE_LEADS.length), SAFE_LEADS, 'read back exactly as typed');
  const fake = JSON.parse('{"mark":{},"f":"=1+1"}'); c.cueAddRow_(sh, [fake]); assert.notStrictEqual(raw[3][0], '=1+1', 'data cannot pass itself off as a formula');
  const row = ['=1+1']; c.cueAddRow_(sh, row); assert.strictEqual(row[0], '=1+1', 'the caller\'s own row is not changed');
});

/* ---------- each tab that was still open on Version 340 ---------- */
test('Safe writes, Triage types: a type name and its reason stay text and read back the same', () => {
  SAFE_LEADS.slice(0, 4).forEach(F => { const t = sandbox(), raw = writesByTab(t);
    t.ctx.cueMtSave_([{ type: F, setting: 'Own chat', why: F }]);
    assertSafe(raw, 'Triage types', F);
    t.ctx.cueAdminTypeSender('@acme.test', 'Quotes'); assertSafe(raw, 'Triage rules', '@acme.test'); assert.strictEqual(t.tabs['Triage rules'].rows.slice(-1)[0][0], '@acme.test');
    const row = t.tabs['Triage types'].rows[1]; assert.strictEqual(row[0], F); assert.strictEqual(row[3], F); assert.ok(raw['Triage types'].slice(-1)[0][2] instanceof t.ctx.Date); });
});
test('Safe writes, Inbox Chats: a new Canvas project and an added chat keep their names; a second sync adds and renames nothing', () => {
  SAFE_LEADS.slice(0, 4).forEach(F => { const t = projBox({ projects: [{ id: 'S-1', name: F, status: 'For CE Creation', phase: 'Planning' }] }), raw = writesByTab(t);
    t.ctx.cueInboxSyncProjects(true); assertSafe(raw, 'Inbox Chats', F);
    deq(inboxJson(t.ctx.cueInboxSyncProjects(true)), { added: 0, renamed: 0, retired: 0 });
    t.ctx.cueInboxAddChat({ provider: 'claude.ai', label: F }); assertSafe(raw, 'Inbox Chats', F);
    deq(inboxRows(t, 'Inbox Chats').map(r => r[2]), [F, F]); });
});
test('Safe writes, Vendor runs: what was asked and the pick stay text', () => {
  const t = sandbox({ talk: VTALK({ item: '=1+1' }), db: [dbSup('+Plus Lights', { preferred: true }), dbSup('Two Co'), dbSup('Three Co')] }), raw = writesByTab(t);
  t.ctx.cueRun(t.ctx.cueSend('Find LED wall suppliers in Cebu for 14 Nov', [], 'chat').request_id);
  assertSafe(raw, 'Vendor runs', '=1+1'); assert.strictEqual(typeof raw['Vendor runs'].slice(-1)[0][4], 'number');
});
test('Safe writes, Contact scan: an email address starting with + stays text, so the same person is not scanned twice', () => {
  const who = '+events@acme.test', t = sandbox({ gaps: [{ row: 12, name: 'Ana Cruz', email: who, company: '', blanks: ['company'] }], csMail: {} }), raw = writesByTab(t);
  t.ctx.cueSend('fill contact details from old emails', [], ''); assertSafe(raw, 'Contact scan', who);
  t.ctx.cueSend('fill contact details from old emails', [], ''); assert.strictEqual(t.tabs['Contact scan'].rows.length, 2, 'found again by its address');
});
test('Safe writes, New contacts: an email address starting with + stays text beside its already protected cells', () => {
  const c = sandbox().ctx, raw = [], row = ['+a@acme.test', '+63 917', '', '', '', '', '', '', '', '', '', ''];
  c.cueCnPut_({ rows: [row], sh: { getRange: () => ({ setValues: v => raw.push(...v) }) } }, 0);
  assert.strictEqual(raw[0][0], "'+a@acme.test"); assert.strictEqual(raw[0][1], "'+63 917");
});
test('Safe writes, AI Runs, Job Runs and Release Notes: error text and release names stay text, counts stay numbers', () => {
  const t = sandbox(), c = t.ctx, raw = writesByTab(t);
  c.cueAiLog_({ id: 'R1' }, { step: 's', provider: 'claude' }, 'm', 5, 6, 1.5, 'Failed', '=1+1');
  assertSafe(raw, 'AI Runs', '=1+1'); assert.strictEqual(raw['AI Runs'].slice(-1)[0][5], 5);
  c.cueJobLog_([[new Date(c.cueNow_()).toISOString(), new Date(c.cueNow_()).toISOString(), 'Job', 'Failed', '-2 rows', 3]]);
  assertSafe(raw, 'Job Runs', '-2 rows'); assert.strictEqual(raw['Job Runs'].slice(-1)[0][5], 3);
  c.cueRnMark_({ id: 'R1', rn: { day: '2026-10-21', entries: [{ key: 'k', app: 'Cue', name: '@home fix', at: 0 }] } }, 'Posted');
  assertSafe(raw, 'Release Notes', '@home fix');
});
test('Safe writes, learned patterns: the pattern name stays text and is found again, with its count a number', () => {
  const t = sandbox(), c = t.ctx, raw = writesByTab(t), tab = vm.runInContext('CUE_PAT_TAB_', c);
  assert.strictEqual(c.cuePatApprove_('=find led', 'vendor', 'x', null).n, 1); assert.strictEqual(c.cuePatApprove_('=find led', 'vendor', 'x', null).n, 2);
  assertSafe(raw, tab, '=find led'); assert.strictEqual(raw[tab].slice(-1)[0][2], 2);
});
test('Safe writes, Save as Sheet: project, client and supplier names stay text while Cue\'s own formulas still work', () => {
  const t = sandbox(), r = t.ctx.cueSend('profit on Acme Gala?'), raw = {}, L = t.ctx.cueLoad_(r.task), T = L.s.fin.tables;
  T.projects[0].name = '=1+1'; T.projects[0].account = '+1+1'; T.ar = [{ account: '-2 sets', project: '@p', bi: '=B', billed_on: '', due: '', open: 5, days_late: null }];
  T.ap = [{ supplier: '=S', project: '+P', item: '-i', due: '', open: 7, approval: '@a' }];
  t.ctx.cueSave_(L.sh, L.row, L.s);
  const tabs = [{ getName: () => 'Sheet1' }];
  t.ctx.SpreadsheetApp.create = () => ({ getUrl: () => 'https://docs.google.com/spreadsheets/d/X', getSheets: () => tabs, deleteSheet: () => {},
    insertSheet: n => { const sh = sheetMock(); raw[n] = rawWrites(sh); sh.getName = () => n; tabs.push(sh); return sh; } });
  t.ctx.cueFinSheet(r.task);
  const p = raw.Projects[1]; deq([p[0], p[1]], ["'=1+1", "'+1+1"]); assert.strictEqual(p[7], '=IF(E2>0,E2,D2)-G2'); assert.ok(/^=IFERROR\(H2\//.test(p[8]));
  deq(raw.Receivables[1].slice(0, 3), ["'-2 sets", "'@p", "'=B"]); assert.strictEqual(raw.Receivables[1][5], 5);
  deq(raw.Payables[1].slice(0, 3), ["'=S", "'+P", "'-i"]); assert.strictEqual(raw.Payables[1][5], "'@a");
  assert.strictEqual(raw['Cash 13 weeks'][2][6], '=G2+F3');
});
test('Safe writes, personal expenses (switched off): receipt text stays text and still reads back as correct', () => {
  const t = peCard({ personal: { items: [Object.assign({}, PE_ITEM, { payee: '=1+1', recipient_account: '+63 917 000 0000' })], notes: '' } }), raw = [], get = t.pe.getRange;
  t.pe.getRange = (...a) => { const r = get(...a), set = r.setValues; r.setValues = v => { raw.push(...v); set(v.map(x => x.map(y => (BARE_CELL(String(y).replace(/^'/, '')) ? String(y).replace(/^'/, '') : y)))); }; return r; };
  t.ctx.cueApprove(t.id, {});
  const cells = [].concat(...raw); deq(cells.filter(BARE_CELL), []); assert.ok(cells.indexOf("'=1+1") >= 0 && cells.indexOf("'+63 917 000 0000") >= 0, JSON.stringify(cells));
  assert.strictEqual(t.state(t.id).personal ? t.state(t.id).personal.items[0].verified : t.state(t.id).items[0].verified, true);
});
