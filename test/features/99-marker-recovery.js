for (const fault of ['malformed','unreadable','intact']) {
  test('BSE-M-1392 failed Canvas report with '+fault+' receipt',()=>{
    const t=sandbox({rfpBox:[CQ_ITEM()],rfpSentFail:1});
    t.ctx.cueRfpSendTick_();
    const key=Object.keys(t.props).find(k=>k.startsWith('CUE_RFPS_'));
    assert.ok(key);
    const original=t.props[key], ps=t.ctx.PropertiesService, get=ps.getScriptProperties;
    if (fault==='malformed') t.props[key]='{';
    if (fault==='unreadable') ps.getScriptProperties=()=>{
      const p=get.call(ps);
      return {...p,getProperty(k){if(k===key)throw Error('unavailable');return p.getProperty(k);}};
    };
    let result=t.ctx.cueRfpSendTick_();
    if(fault!=='intact'){
      assert.match(result.note,/uncertain/);
      deq([t.log.sent.length,t.log.rfpSent.length,result.reported],[1,1,0]);
      assert.strictEqual(t.props[key],fault==='malformed'?'{':original);
      ps.getScriptProperties=get;
      t.props[key]=original;
      result=t.ctx.cueRfpSendTick_();
    }
    deq([t.log.gmail.length,t.log.sent.length,t.log.rfpSent.length,result.reported],[1,1,2,1]);
    assert.deepStrictEqual(t.log.rfpSent[0],t.log.rfpSent[1]);
  });
}
test('BSE-M-1392 one held signing link does not block another document',()=>{
  const a=MSGR_DUE[0], b=msgrBox({docs:[a,{...a,id:'FSA-0102'}],props:{'CUE_MSGR_PENDING_FSA:FSA-0101':'1'}});
  assert.throws(()=>b.ctx.cueMsgrRun_(MSGR_NOW),/uncertain/);
  assert.strictEqual(b.log.fetch.length,1);
  deq(b.log.bridge.filter(x=>x[0]==='msgr_mark').map(x=>x[1].id),['FSA-0102']);
});
test('BSE-M-1392 duplicate outbox entries in one tick send only once',()=>{
  const t=sandbox({rfpBox:[RFP_ITEM(),RFP_ITEM()]});
  t.ctx.cueRfpSendTick_();
  assert.strictEqual(t.log.sent.length,1);
});
test('BSE-M-1392 incomplete Sent marker must not be reported as a verified delivery',()=>{
  const t=sandbox({rfpBox:[CQ_ITEM()],rfpSentFail:1});
  t.ctx.cueRfpSendTick_();
  const key=Object.keys(t.props).find(k=>k.startsWith('CUE_RFPS_'));
  t.props[key]=JSON.stringify({status:'Sent'});
  assert.match(t.ctx.cueRfpSendTick_().note,/uncertain/);
  assert.strictEqual(t.log.rfpSent.length,1);
});
