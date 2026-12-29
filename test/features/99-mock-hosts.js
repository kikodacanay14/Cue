// I-0089: the mocks answer by exact host. Before, they matched the host name anywhere in the address.
test('Mock hosts: only the exact host is answered; a look-alike or a bad address is not', () => {
  const real = 'https://api.openai.com/v1/responses';
  assert.strictEqual(atHost(real, 'api.openai.com'), true);
  assert.strictEqual(atHost(real, 'api.anthropic.com', 'api.openai.com'), true);
  for (const u of ['https://x.example/?to=api.openai.com', 'https://api.openai.com.x.example/', 'https://x-api.openai.com/', 'https://api.openai.com@x.example/', 'api.openai.com', '', undefined]) {
    assert.strictEqual(atHost(u, 'api.openai.com'), false, String(u));
  }
});
test('Mock hosts: Cue code that calls a look-alike address gets no mock answer', () => {
  const t = sandbox(), call = u => t.ctx.UrlFetchApp.fetchAll([{ url: u, method: 'post', payload: '{}' }]);
  assert.throws(() => call('https://x.example/?to=script.google.com'), /unexpected fetch/);
});
