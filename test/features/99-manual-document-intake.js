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

test('MI4: replay uses the saved intake result after the staging input bytes are cleared', () => {
  const t=sandbox(), jobs=new Map(), names=[];
  t.ctx.ScriptApp.getScriptId=()=>'1dqkCCi2PdiDYzcTjFDQQFHDT7d_2egiZgmnXJxaYXYvhDs3fbMq9wzaH';
  t.ctx.cueChat_=()=>{};
  t.ctx.SpreadsheetApp.openById=id=>{
    names.push(id);
    return {getSheetByName:k=>jobs.get(k),insertSheet:k=>{
      const sheet={head:[],raw:[],writes:0,getLastRow:()=>1+sheet.raw.length,getRange:(row)=>{
        if (row==='F1') return {createTextFinder:()=>({findNext:()=>({getValue:()=>JSON.stringify({status:'review',receiver:null,purpose:'Other document'})})})};
        if (row==='A1') return {getValue:()=>sheet.head[0]};
        if (row===1) return {setValues:values=>{sheet.head=values[0];}};
        return {setValues:values=>{sheet.raw=values;sheet.writes++;},clearContent:()=>{sheet.raw=[];}};
      }};
      jobs.set(k,sheet);
      return sheet;
    }};
  };
  const file={name:'=brief.pdf',type:'application/pdf',data:Buffer.from('test event brief').toString('base64')};
  const first=t.ctx.cueSend('@manual intake',[file]);
  const replay=t.ctx.cueSend('@manual intake',[file]);
  assert.equal(jobs.size,1);
  assert.equal(first.intake_job,replay.intake_job);
  assert.equal(first.route.status,'review');
  const job=jobs.get(first.intake_job);
  assert.equal(job.head[1],"'=brief.pdf");
  assert.equal(job.raw.length,0);
  assert.equal(job.writes,1);
  assert.ok(names.every(id=>id==='1VH59K6CFK9saQVMZsMf1UQdNTy9gqQz4bY39zLQ1AWc'));
  assert.equal(t.log.bridge.length,0);
});
