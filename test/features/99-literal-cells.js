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
