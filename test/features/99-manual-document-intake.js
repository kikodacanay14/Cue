// Manual General commands own the original attachment before agent, expense, or generic upload routing.
test('MI1: General dispatches the original non-expense document with optional context', () => {
  const t = sandbox();
  const file = {name:'brief.pdf',type:'application/pdf',data:Buffer.from('brief').toString('base64')};
  let received = null;
  t.ctx.cueManualIntake_ = (note, files) => { received = [note,files]; return {chat:true}; };
  assert.ok(t.ctx.cueSend('@manual intake: supplier quotation', [file], 'chat', '', '', '').chat);
  assert.strictEqual(received[0], 'supplier quotation');
  assert.strictEqual(received[1][0], file);
  assert.equal(t.log.bridge.length,0);
  assert.equal(t.log.gpt.length,0);
});

test('MI2: staging fence prevents queue or expense access, and invalid submissions fail before writing', () => {
  const t=sandbox();
  t.ctx.ScriptApp.getScriptId=()=>'production';
  assert.throws(()=>t.ctx.cueSend('@manual intake',[]),/staging only/);
  t.ctx.ScriptApp.getScriptId=()=>'1dqkCCi2PdiDYzcTjFDQQFHDT7d_2egiZgmnXJxaYXYvhDs3fbMq9wzaH';
  assert.throws(()=>t.ctx.cueSend('@manual intake',[]),/one original document/);
  assert.throws(()=>t.ctx.cueSend('@manual intake',[{name:'brief.pdf',id:'uploaded'}]),/original document/);
  assert.equal(t.log.bridge.length,0);
  assert.equal(t.log.gpt.length,0);
});

test('MI3: General attachment picker accepts any document and bypasses agent, batch and expense for manual intake', () => {
  const page=cuePage();
  const picker=page.match(/<input[^>]*id="general-picker"[^>]*>/)[0];
  assert.ok(!/\baccept=/.test(picker));
  assert.ok(page.includes('if (manualIntake(t)) return null;'));
  assert.ok(page.indexOf('reader.readAsDataURL(original)') < page.indexOf('var b = batchOf(ref);'));
  assert.ok(page.includes('(manualIntake(t) ||'));
});
