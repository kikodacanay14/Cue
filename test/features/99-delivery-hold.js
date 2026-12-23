test('BSE-M-1392 Messenger ambiguous acceptance holds next tick',()=>{
  const b=msgrBox({code:()=>503});
  for(const at of [MSGR_NOW,MSGR_NOW+900000]) assert.throws(()=>b.ctx.cueMsgrRun_(at),/uncertain/);
  assert.strictEqual(b.log.fetch.length,1);
  assert.ok(!b.log.bridge.some(x=>x[0]==='msgr_mark'));
});
test('BSE-M-1392 RFQ storage loss after Gmail acceptance survives lease expiry',()=>{
  const c=sandbox().ctx;
  let now=1000000, sends=0, saved={phase:4,status:'Needs you',notes:[],proposal:{rfqs:[
    {state:'open',suppliers:[{email:'qa@example.test'}],keys:[],draft_id:'test-draft'}]}};
  c.cueNow_=()=>now;
  c.cueLoad_=()=>({s:JSON.parse(JSON.stringify(saved))});
  c.cueSave_=(sh,row,s)=>{if(sends)throw Error('lost result');saved=JSON.parse(JSON.stringify(s));};
  c.cueGmailSend_=()=>{sends++;return 'receipt';};
  c.cueBridge_=c.cueChat_=c.cuePhDone_=()=>{};
  const send=()=>c.cuePhRfq_('qa',0,'send');
  assert.throws(send,/lost result/);
  now+=121000;
  assert.throws(send,/uncertain/);
  assert.strictEqual(sends,1);
});
test('BSE-M-1392 Messenger lost marker after acceptance blocks duplicate link',()=>{
  const b=msgrBox(),p=b.ctx.PropertiesService.getScriptProperties(),save=p.setProperty;
  p.setProperty=(k,v)=>{if(k.startsWith('CUE_MSGR_SENT_')) throw Error('lost marker');save(k,v);};
  b.ctx.PropertiesService.getScriptProperties=()=>p;
  assert.throws(()=>b.ctx.cueMsgrRun_(MSGR_NOW),/uncertain/);
  assert.throws(()=>b.ctx.cueMsgrRun_(MSGR_NOW+900000),/uncertain/);
  assert.strictEqual(b.log.fetch.length,1);
});
test('BSE-M-1392 Messenger missing receipt cannot count as delivery',()=>{
  const b=msgrBox();
  b.ctx.UrlFetchApp.fetch=()=>({getResponseCode:()=>200,getContentText:()=>'{}'});
  assert.throws(()=>b.ctx.cueMsgrRun_(MSGR_NOW),/uncertain/);
  assert.ok(!b.log.bridge.some(x=>x[0]==='msgr_mark'));
});
