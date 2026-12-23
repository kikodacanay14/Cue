// Part of test/cue.test.js. Feature: GPT-MODEL-RETIRED-2026-12-23 (CueAi.gs cueGptModel_). OpenAI shut gpt-5-mini down in December 2026.
test('GMR1 every GPT call names a live model: the default and a saved gpt-5-mini use gpt-6.1-terra; any other saved model is kept', () => {
  const asks = props => JSON.parse(sandbox({ props }).ctx.cueGpt_({ step: 'x', system: 'You test.', user: 'hello', schema: {}, name: 'x' }).req.payload).model;
  assert.strictEqual(asks({}), 'gpt-6.1-terra');
  assert.strictEqual(asks({ OPENAI_MODEL: 'gpt-5-mini' }), 'gpt-6.1-terra');
  assert.strictEqual(asks({ OPENAI_MODEL: 'gpt-5-mini-2025-08-07' }), 'gpt-6.1-terra');
  assert.strictEqual(asks({ OPENAI_MODEL: 'gpt-6-luna' }), 'gpt-6-luna');
});
test('GMR2 the new model has a price, so AI usage and cost still counts it', () => {
  assert.strictEqual(sandbox({}).ctx.cueAiCost_('GPT', 'gpt-6.1-terra', 1e6, 1e6, 0), 6);
});
