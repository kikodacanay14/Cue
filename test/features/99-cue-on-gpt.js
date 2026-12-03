// Part of test/cue.test.js. Feature: every AI step in Cue runs on ChatGPT (CUE-ON-GPT-2026-12-03, Kiko 3 Dec 2026 05:47Z
// "but switch already the Cue to GPT"; scope in the Email Intake project doc section 84). Script Property CUE_AI = claude switches back. The Ask Cue chat itself moved to GPT in PR #524 (its tests are in 68-claude-brain.js).
const gpSandbox = o => ctSandbox(Object.assign({}, o, { props: Object.assign({ CUE_AI: '' }, (o || {}).props) }));

test('GP3 a one-shot step written for Claude goes to ChatGPT: loose JSON schema, its effort, files turned into OpenAI parts in the same order', () => {
  const t = gpSandbox({}), schema = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] };
  const pdf = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'UERG' } }, img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5H' } };
  const c = t.ctx.cueClaude_({ step: 'second look', system: 'Sys', user: 'Look', schema, effort: 'medium', model: 'claude-haiku-5-5', parts: [pdf, img], partsFirst: true, memory: false });
  assert.strictEqual(c.provider, 'GPT'); assert.strictEqual(c.req.url, 'https://api.openai.com/v1/responses');
  const b = JSON.parse(c.req.payload);
  assert.strictEqual(b.model, 'gpt-5-mini', 'a Claude model name is not sent to OpenAI'); deq(b.reasoning, { effort: 'medium' });
  assert.strictEqual(b.text.format.strict, false); deq(b.text.format.schema, schema);
  deq(b.input[0].content.map(p => p.type), ['input_file', 'input_image', 'input_text'], 'files first, as the step asked');
  assert.strictEqual(b.input[0].content[0].file_data, 'data:application/pdf;base64,UERG'); assert.strictEqual(b.input[0].content[1].image_url, 'data:image/png;base64,UE5H');
});

test('GP4 the switch back: Script Property CUE_AI = claude sends the same step and the chat to Claude again', () => {
  const t = gpSandbox({ props: { CUE_AI: 'claude', CUE_CHAT_PROVIDER: '' }, agent: agScript([[agUse('answer', { reply: 'Hi Kiko.', sure: true })]]) });
  assert.strictEqual(t.ctx.cueClaude_({ step: 's', system: 'S', user: 'U', schema: { type: 'object' } }).provider, 'Claude');
  t.ctx.cueSend('hello there Cue', [], 'chat');
  assert.strictEqual((t.log.agent || []).length, 1, 'CUE_AI alone sends the chat back to Claude');
});
