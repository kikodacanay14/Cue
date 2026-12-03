// Part of test/cue.test.js. Feature: every AI step in Cue runs on ChatGPT (CUE-ON-GPT-2026-12-03, Kiko 3 Dec 2026 05:47Z
// "but switch already the Cue to GPT"; scope in the Email Intake project doc section 84). Script Property CUE_AI = claude switches back.
const gpCall = (name, args, id) => ({ type: 'function_call', call_id: id || 'call_' + name, name, arguments: JSON.stringify(args) });
const gpMsg = items => resp(200, { status: 'completed', model: 'gpt-5-mini', usage: { input_tokens: 2500, output_tokens: 150 }, output: items });
const gpScript = rounds => (body, n) => gpMsg(rounds[Math.min(n, rounds.length) - 1]);
const gpSandbox = o => ctSandbox(Object.assign({}, o, { props: Object.assign({ CUE_AI: '' }, (o || {}).props) }));

test('GP1 Ask Cue on ChatGPT: it looks Ruth up, the Canvas address goes back to it, its answer is the reply; no Claude call', () => {
  const t = gpSandbox({ agentGpt: gpScript([[{ type: 'reasoning', id: 'rs_1', encrypted_content: 'x' }, gpCall('find_contact', { names: ['Ruth'], company: 'Moldex' })],
    [gpCall('answer', { reply: 'Ruth Andres at Moldex: ruth.andres@moldex.example (from Canvas P0 Contacts).', sure: true })]]) });
  const r = t.ctx.cueSend("find Ruth at Moldex's email", [], 'chat');
  assert.strictEqual(r.reply, 'Ruth Andres at Moldex: ruth.andres@moldex.example (from Canvas P0 Contacts).');
  assert.strictEqual(t.log.agentGpt.length, 2, 'two rounds'); assert.ok(!(t.log.agent || []).length && !t.log.claude.length, 'no Claude call');
  const back = t.log.agentGpt[1].input.filter(x => x.type === 'function_call_output');
  assert.ok(back.length === 1 && back[0].call_id === 'call_find_contact' && /ruth\.andres@moldex\.example/.test(back[0].output), JSON.stringify(back));
  assert.ok(t.log.agentGpt[1].input.some(x => x.type === 'reasoning'), 'the reasoning item goes back with the call (store is off)');
  deq(t.tabs['AI Runs'].rows.slice(1).map(x => [x[2], x[3], x[9], x[10]]), [['chat', 'GPT', 'OK', 'tools: find_contact'], ['chat', 'GPT', 'OK', 'tools: answer']]);
});

test('GP2 the chat request: OpenAI model, a tool every round, the same read-only tools plus the answer form, Cue\'s rules without "You are Claude"', () => {
  const t = gpSandbox({ agentGpt: gpScript([[gpCall('answer', { reply: 'Hi Kiko.', sure: true })]]) });
  t.ctx.cueSend('hello there Cue', [], 'chat');
  const b = t.log.agentGpt[0];
  assert.strictEqual(b.model, 'gpt-5-mini'); assert.strictEqual(b.tool_choice, 'required'); assert.strictEqual(b.store, false);
  assert.ok(/^You are Cue, the personal assistant/.test(b.instructions) && !/You are Claude/.test(b.instructions), b.instructions.slice(-400));
  deq(b.tools.map(x => x.name), ['find_contact', 'search_gmail', 'read_email', 'find_project', 'canvas_tabs', 'canvas_read', 'add_work_days', 'answer']);
  assert.ok(b.tools.every(x => x.type === 'function' && x.strict === false && x.parameters && x.parameters.type === 'object'));
});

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
  const t = gpSandbox({ props: { CUE_AI: 'claude' }, agent: agScript([[agUse('answer', { reply: 'Hi Kiko.', sure: true })]]) });
  assert.strictEqual(t.ctx.cueClaude_({ step: 's', system: 'S', user: 'U', schema: { type: 'object' } }).provider, 'Claude');
  t.ctx.cueSend('hello there Cue', [], 'chat');
  assert.strictEqual((t.log.agent || []).length, 1); assert.ok(!(t.log.agentGpt || []).length);
});
