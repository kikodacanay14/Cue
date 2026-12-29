function manualFixture() {
  const {ctx:c} = sandbox(), file = {name:'clipboard.png',type:'image/png',data:'YWJj'};
  const row = [], id = 'abcdef1234567890', owner = 'kiko@example.com';
  const state = {ctx:c, calls:0, row, send:()=>c.cueSend('@manual intake: test',[file],'chat')};
  c.PropertiesService.getScriptProperties = ()=>({getProperty:k=>k==='MANUAL_INTAKE_BOOK'?'fixture':owner});
  const sheet = {getRange:key=>{
    const i = key.charCodeAt(0)-65;
    return {getValues:()=>[row.slice()], setValues:v=>v[0].forEach((x,k)=>{ row[i+k]=x; }), setNumberFormat:()=>{},
      getValue:()=>row[i],setValue:v=>row[i]=v};
  }};
  c.SpreadsheetApp.openById = ()=>({getSheetByName:job=>{state.job=job;return sheet;}});
  c.Utilities.Charset = {UTF_8:'UTF-8'}; c.Utilities.base64Encode = s=>Buffer.from(s).toString('base64');
  c.ScriptApp = {getOAuthToken:()=> 'fixture'};
  c.Gmail = {Users:{getProfile:()=>({emailAddress:owner}), Messages:{
    list:()=>({messages:[]}),get:()=>({id,labelIds:['INBOX'],payload:{
      headers:[{name:'Message-ID',value:'<cue-manual-'+state.job+'@blankspaceevent.com>'},{name:'X-Cue-Intake-Job',value:state.job}],
      parts:[{filename:file.name,mimeType:file.type,body:{data:file.data}}]}})
  }}};
  c.UrlFetchApp.fetch = (url,o)=>{
    state.calls++;state.payload=o.payload;
    if(state.timeout) throw Error('timeout');
    return {getResponseCode:()=>state.code||200,getContentText:()=>JSON.stringify({id})};
  };
  state.receive = ()=>{
    const route={receiver:'Accounts',eligible:true,handoff_key:'test-key'};
    const receipt={...route,state:'Acknowledged',verified:true,material:'email:'+id};
    row[5]=JSON.stringify({messageId:id,job:state.job,sha256:row[7],status:'routed',receiver:'Accounts',
      original:{verified:true,messageId:id,sha256:row[7],name:file.name,mime:file.type,size:3,attachmentId:'fixture',attachmentSource:'inline'},
      intakeReceipt:{state:'done',messageId:id,threadId:'fixture',cardLineKinds:['routed']},
      routes:[route],deliveryReceipts:[receipt]});
  };
  return state;
}
test('Manual intake preserves original and reads one synthetic acknowledgment across retry',()=>{
  const f=manualFixture();
  assert.strictEqual(f.send().route,null);
  assert.ok(f.payload.includes('YWJj') && f.payload.includes('clipboard.png'));
  f.receive();
  const first=f.send(), retry=f.send();
  assert.strictEqual(first.acknowledged,true);
  assert.strictEqual(first.intake_job,retry.intake_job);
  assert.strictEqual(f.calls,1);
  const r=JSON.parse(f.row[5]);assert.strictEqual(r.deliveryReceipts.length,1);
  r.deliveryReceipts.push(r.deliveryReceipts[0]);f.row[5]=JSON.stringify(r);
  assert.throws(f.send,/not verified/);
});
test('Manual intake holds an ambiguous import without inserting again',()=>{
  const f=manualFixture(); f.timeout=true;
  assert.throws(f.send,/did not confirm/);assert.strictEqual(f.send().route,null);assert.strictEqual(f.calls,1);
});
test('Manual intake distinguishes denied import from routing',()=>{
  const f=manualFixture(); f.code=403;assert.throws(f.send,/403/);assert.strictEqual(f.row[0],'prepared');
});
test('Manual intake enforces owner and one file',()=>{
  assert.throws(()=>sandbox({viewer:'other@example.com'}).ctx.cueSend('@manual intake',[]),/private/);
  assert.throws(()=>sandbox().ctx.cueSend('@manual intake',[]),/Attach one/);
});
test('Manual intake General skips tag rejection, keeps the draft on failure and suppresses double taps',()=>{
  const page=cuePage(), start=page.indexOf('  var manualBusy'), end=page.indexOf('\n  }',page.indexOf('  function sendFrom(',start));
  const box={value:'@manual intake: test'}, file={name:'clipboard.png',type:'image/png',data:'YWJj'};
  const calls=[], ui={pending:[file],fileHost:'files',reading:0,replyTo:'',replyQ:null,outbox:[],
    $:()=>box,tagErr:()=>{},renderChat:()=>{},unbox:()=>{},call:(...args)=>calls.push(args)};
  vm.runInNewContext(page.slice(start,end+4),ui);
  ui.sendFrom(box,'files','');ui.sendFrom(box,'files','');
  assert.strictEqual(calls.length,1);assert.strictEqual(calls[0][0],'cueSend');
  assert.strictEqual(calls[0][1][1][0].data,file.data);
  calls[0][3](Error('403'));
  assert.strictEqual(ui.pending[0],file);assert.strictEqual(box.value,'@manual intake: test');
  assert.strictEqual(box.readOnly,false);
});
test('Manual intake stops before any write or Gmail call when its settings are missing or name another mailbox',()=>{
  for (const props of [{}, {MANUAL_INTAKE_BOOK:'fixture'}, {MANUAL_INTAKE_MAILBOX:'kiko@example.com'},
    {MANUAL_INTAKE_BOOK:'fixture',MANUAL_INTAKE_MAILBOX:'other@example.com'}]) {
    const f=manualFixture();
    f.ctx.PropertiesService.getScriptProperties=()=>({getProperty:k=>props[k]||null});
    assert.throws(f.send,/not connected for this account/);
    assert.strictEqual(f.calls,0);assert.strictEqual(f.row.length,0);
  }
});
test('Manual intake saves a file name or note that looks like a formula as text',()=>{
  const f=manualFixture(), file={name:'+quote.png',type:'image/png',data:'YWJj'};
  f.code=403;
  assert.throws(()=>f.ctx.cueSend('@manual intake: -2 sets',[file],'chat'),/403/);
  assert.strictEqual(f.row[1],"'+quote.png");assert.strictEqual(f.row[4],"'-2 sets");
});
