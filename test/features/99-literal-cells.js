test('Daybreak literal cells preserve data types and formula-looking user text', () => {
  const t = startToCard(), c = t.ctx, d = new Date();
  for (const text of ['=1+1', '  =1', '\t+2', '-2', '@text']) {
    assert.strictEqual(c.cueLiteralCell_(text), "'" + text);
    assert.strictEqual(c.cueLiteralCell_(c.cueLiteralCell_(text)), "'" + text);
  }
  for (const raw of [d, 0, -2, true, false, null, '', 'ordinary', "O'Brien"]) {
    assert.strictEqual(c.cueLiteralCell_(raw), raw);
  }
  const s = c.cueLoad_(t.id).s;
  s.text = '=1+1';
  let row;
  c.cueSave_({ getRange() { return { setValues(rows) { row = rows[0]; } }; } }, 2, s);
  assert.strictEqual(row[4], "'=1+1");
  assert.strictEqual(JSON.parse(row.slice(10).join('')).text, s.text);
});
/** Every raw row or range written to one tab, before the mock drops the apostrophe as Sheets does. */
function rawWrites(sheet) {
  const out = [], add = sheet.appendRow, get = sheet.getRange;
  sheet.appendRow = v => { out.push(v); return add(v); };
  sheet.getRange = (...a) => { const r = get(...a), set = r.setValues; r.setValues = v => { out.push(...v); return set(v); }; return r; };
  return out;
}
test('Literal cells: text from people, websites and AI is never written as a formula', () => {
  const t = inboxBox(), c = t.ctx, F = '=HYPERLINK("https://example.com","x")';
  const chat = inboxChat(t, 'claude.ai', 'Canvas Ops'), msgs = rawWrites(t.tabs['Inbox Messages']);
  const id = c.cueInboxSend(chat, 'Question', F).message_id;
  assert.strictEqual(msgs[0][5], "'" + F);
  const m = c.cueInboxFind_(id);
  assert.strictEqual(m.v[5], F);   // read back whole, no apostrophe
  c.cueInboxSetRow_('Inbox Messages', m.row, 15, m.v);   // a status change writes the whole row again
  assert.strictEqual(msgs[msgs.length - 1][5], "'" + F);

  const flags = rawWrites(c.cueSheet_('Flagged'));
  c.cueFlag({ key: 'r:test-1', who: 'Cue', time: '8:00', text: '+63 917' }, true);
  assert.strictEqual(flags[0][6], "'+63 917");

  const edits = rawWrites(c.cueSheet_('Canvas edits'));
  c.cueEdLog_({ book: 'Finance', tab: 'BI', key: 'BI 0014', set: { NOTE: 'new' }, was: { NOTE: F } });
  assert.strictEqual(edits[0][6], "'" + F);
  assert.strictEqual(c.cueAdminEdits()[0].old, F);   // Undo puts back exactly this
});
test('Literal cells: Request more details keeps the bid summary, budget and start date as text', () => {
  const c = sandbox().ctx, sheet = sheetMock(), raw = rawWrites(sheet);
  c.cueBidsSheet_ = () => ({ getSheetByName: () => sheet });
  c.cueBidsColR_ = () => {}; c.cueBidsSameOrg_ = () => true; c.cueBidsRows_ = () => [{ row: 2, key: 'k', agency: 'A' }];
  c.cueBidsRowUpdate_({ key: 'k', agency: 'A', abc: 500000, summary: '- stage\n- lights', posted: '=1', deadline: '', documents: [] });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(raw)), [[500000], ["'- stage\n- lights"], ["'=1"]]);
});
test('Literal cells: saved routing examples, scheduled tasks and closed inbox rows protect user text', () => {
  const F = '=HYPERLINK("https://example.com","x")';

  const route = sandbox(), rc = route.ctx;
  const routeSheet = sheetMock();
  routeSheet.appendRow(['Saved', 'Phrase', 'Command']);
  const routeRaw = rawWrites(routeSheet);
  rc.SpreadsheetApp.openById = () => ({ getSheetByName: n => n === 'Routing examples' ? routeSheet : null,
    insertSheet: () => routeSheet });
  rc.cueRouteSave_(F, 'intake');
  assert.strictEqual(routeRaw[0][1], "'" + F);
  assert.ok(routeRaw[0][0] instanceof Date);
  assert.strictEqual(routeRaw[0][2], 'intake');

  const task = sandbox(), tc = task.ctx, taskSheet = sheetMock();
  taskSheet.appendRow(new Array(16).fill('header'));
  const taskRaw = rawWrites(taskSheet);
  tc.cueSchedWrite_(taskSheet, { row: 2, id: 'sch-1', name: '-2', type: 'user', repeat: 'daily', days: [],
    dom: 0, date: '', time: '08:00', command: '+SUM(1,2)', run: 'say', on: true, next: Date.parse('2026-10-21T04:00:00Z'),
    last: Date.parse('2026-10-20T04:00:00Z'), result: '@result', task: 'task-1', created: Date.parse('2026-10-20T03:00:00Z') });
  const taskRow = taskRaw[0];
  assert.deepStrictEqual([taskRow[1], taskRow[8], taskRow[13]], ["'-2", "'+SUM(1,2)", "'@result"]);
  assert.strictEqual(taskRow[7], "'08:00");
  assert.strictEqual(taskRow[10], true);
  assert.ok(taskRow[11] instanceof Date && taskRow[12] instanceof Date && taskRow[15] instanceof Date);

  const inbox = agentBox(), ic = inbox.ctx, closed = ic.cueSheet_('Closed'), raw = rawWrites(closed);
  ic.cueSheet_('For Kiko');
  inbox.tabs['Team Requests'].appendRow(['R1', 'QA', 'Question', '', F, 'cue-session', '', 'Sent', '', '', '', '']);
  inbox.tabs['For Kiko'].appendRow(['K1', '', 'QA', 'Question', F, 'why', '', 'Answer', 'Done', 'n', 'QA']);
  ic.cueTeamClose_();
  assert.strictEqual(raw[0][5], "'" + F);
  assert.strictEqual(raw[0][7], 'Sent');
  assert.strictEqual(raw[1][5], "'" + F);
  assert.strictEqual(raw[1][7], 'Done');
});
test('Literal cells: Workflows approvals protect formula-looking names and triggers while keeping dates and counts typed', () => {
  const F = '=HYPERLINK("https://example.com","x")', T = '+SUM(1,2)';
  const headers = ['Saved', 'Name', 'Version', 'Target', 'Status', 'Trigger', 'Steps', 'Flags', 'AI calls', 'Zap build steps', 'Steps JSON', 'Request', 'Use in prompts'];
  const p = { summary: 'One process', processes: [{ name: F, goal: 'x', trigger: T, steps: [{ title: 'Do it', who: 'ChatGPT' }], questions: [], updates: '' }] };
  const t = teachRun('learn my process\n' + 'x'.repeat(40), { process: p });
  t.tabs.Workflows = sheetMock(); t.tabs.Workflows.appendRow(headers);
  const raw = rawWrites(t.tabs.Workflows);
  t.ctx.cueApprove(t.id, {});
  assert.strictEqual(raw[0][1], "'" + F);
  assert.strictEqual(raw[0][5], "'" + T);
  assert.ok(raw[0][0] instanceof Date); assert.strictEqual(typeof raw[0][2], 'number'); assert.strictEqual(raw[0][12], true);

  const map = Object.assign({}, MAP, { name: F, trigger: T, steps: MAP.steps.map((x, i) => i ? x : Object.assign({}, x, { title: '=1+1' })) });
  const m = mapToCard({ cost: map });
  m.tabs.Workflows = sheetMock(); m.tabs.Workflows.appendRow(headers);
  const mraw = rawWrites(m.tabs.Workflows);
  m.ctx.cueApprove(m.id, {});
  assert.strictEqual(mraw[0][1], "'" + F);
  assert.strictEqual(mraw[0][5], "'" + T);
  assert.ok(mraw[0][0] instanceof Date); assert.strictEqual(typeof mraw[0][2], 'number'); assert.strictEqual(mraw[0][12], false);
});
