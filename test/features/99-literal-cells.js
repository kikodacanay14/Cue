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
