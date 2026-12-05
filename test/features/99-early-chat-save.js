test('General chat commits the sender line once before AI starts, even if AI fails', () => {
  const t = sandbox(), c = t.ctx, message = 'Hello from the other window';
  let flushed = false, calls = 0;
  const saved = () => t.tabs.Chat.rows.filter(row => row[1] === 'Kiko' && row[2] === message);
  c.SpreadsheetApp.flush = () => { if (saved().length) flushed = true; };
  c.cueTalkCall_ = () => {
    calls++;
    assert.ok(flushed);
    deq(saved().length, 1);
    return { ok: false, error: 'temporarily unavailable' };
  };
  c.cueTalk_(message, '');
  deq(calls, 1);
  deq(saved().length, 1);
});
