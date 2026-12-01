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
  assert.throws(()=>t.ctx.cueSend('@manual intake',[]),/not configured/);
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

function manualMailboxHarness_() {
  const t=sandbox(), sheets=new Map(), inbox=[], checks={inserts:0,reads:0,ambiguous:false,searchFails:false,body:null};
  t.ctx.cueChat_=()=>{};
  t.ctx.ScriptApp.getScriptId=()=>'1YfI_9bhIFaEntRVR8EPNSYFUH2ZmoLo-oqtkr8b-qTj-FbBgkpsExq5d';
  t.ctx.ScriptApp.AuthMode={FULL:'FULL'};
  t.ctx.ScriptApp.AuthorizationStatus={REQUIRED:'REQUIRED',NOT_REQUIRED:'NOT_REQUIRED'};
  t.ctx.ScriptApp.getAuthorizationInfo=(mode,scopes)=>{
    assert.equal(mode,'FULL');
    assert.deepStrictEqual(Array.from(scopes),['https://www.googleapis.com/auth/gmail.modify']);
    return {getAuthorizationStatus:()=>checks.permissionRequired?'REQUIRED':'NOT_REQUIRED',
      getAuthorizationUrl:()=>checks.grantUrl || 'https://accounts.google.com/o/oauth2/auth?state=synthetic'};
  };
  t.ctx.cueAccess_=()=>({checked:true,have:checks.scopeMismatch?['gmail.readonly']:['gmail.modify']});
  t.ctx.Utilities.Charset={UTF_8:'UTF-8'};
  t.ctx.SpreadsheetApp.openById=id=>{
    assert.equal(id,'1BYVoRfiOsDMEQhefnsH6m4K472vEeD7hADMtM-c9ino');
    return {getSheetByName:k=>sheets.get(k),insertSheet:k=>{
      const s={row:[],getRange(ref){
        const index=ref.charCodeAt(0)-65;
        return {getValues:()=>[this.row.slice()],setValues:v=>{s.row=v[0].slice();},getValue:()=>s.row[index],
          setValue:v=>{s.row[index]=v;},setNumberFormat:()=>{}};
      }};
      sheets.set(k,s);
      return s;
    }};
  };
  const messages={
    list(user,opts){
      assert.equal(user,'me');
      if (checks.searchFails) throw Error('Gmail search unavailable');
      return {messages:inbox.filter(m=>opts.q.includes(m.rfc)).map(m=>({id:m.id}))};
    },
    get(user,id) {
      const m=inbox.find(m=>m.id===id);
      return {id,labelIds:['INBOX'],payload:{headers:[{name:'Message-ID',value:'<'+m.rfc+'>'},{name:'X-Cue-Intake-Job',value:m.key}],
        parts:[{mimeType:'text/plain',body:{}},{filename:m.filename,mimeType:'application/pdf',body:{attachmentId:'attachment'}}]}};
    },
    Attachments:{get(user,id,attachment){
      assert.equal(attachment,'attachment');
      checks.reads++;
      return {data:checks.body || inbox.find(m=>m.id===id).data};
    }}
  };
  t.ctx.UrlFetchApp.fetch=(url,request)=>{
    assert.equal(url,'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages?uploadType=multipart&internalDateSource=receivedTime&fields=id');
    assert.equal(request.method,'post');
    assert.equal(request.followRedirects,false);
    assert.equal(request.muteHttpExceptions,true);
    assert.equal(request.headers.Authorization,'Bearer oauth-token');
    const boundary=request.contentType.match(/^multipart\/related; boundary="([^"]+)"$/)[1];
    const parts=request.payload.split('--'+boundary);
    assert.equal(parts.length,4);
    assert.equal(JSON.parse(parts[1].split('\r\n\r\n')[1]).labelIds.join(','),'INBOX');
    const source=parts[2].replace(/^\r\nContent-Type: message\/rfc822\r\n\r\n/,'');
    const rfc=source.match(/Message-ID: <([^>]+)>/)[1], key=source.match(/X-Cue-Intake-Job: (mi_[a-f0-9]+)/)[1];
    const lastPart=source.split('Content-Disposition: attachment;')[1];
    const data=lastPart.split('Content-Transfer-Encoding: base64\r\n\r\n')[1].split('\r\n--cue_')[0].replace(/\s/g,'');
    if (checks.rejection) return resp(checks.rejection,{error:{errors:[{reason:checks.reason || 'insufficientPermissions'}],message:'PRIVATE CONTENT'}});
    const filename=decodeURIComponent(source.match(/filename\*=UTF-8''([^\r]+)\r\n/)[1]);
    const id='1900000000000'+inbox.length;
    inbox.push({id,rfc,key,data,source,filename});
    checks.inserts++;
    if (checks.ambiguous) throw Error('Unknown insert result');
    return resp(200,{id});
  };
  t.ctx.Gmail={Users:{getProfile:()=>({emailAddress:'kikodacanay@blankspaceevent.com'}),Messages:messages}};
  const file={name:'Büro—brief.pdf',type:'application/pdf',data:Buffer.from('This is an event brief.').toString('base64')};
  return {ctx:t.ctx,send:()=>t.ctx.cueSend('@manual intake: Please review.',[file]),file,sheets,inbox,checks};
}

test('MI4: live submission inserts one private inbox item, verifies original attachment and binds job to its real Gmail ID',()=>{
  const h=manualMailboxHarness_(), r=h.send(), s=h.sheets.get(r.intake_job);
  assert.equal(r.route,null);
  assert.match(r.reply,/queued for Email Intake/);
  assert.equal(s.row[0],'ready');
  assert.equal(s.row[6],h.inbox[0].id);
  assert.equal(s.row[7],crypto.createHash('sha256').update('This is an event brief.').digest('hex'));
  assert.equal(h.checks.reads,1);
  assert.match(h.inbox[0].source,/filename\*=UTF-8''B%C3%BCro%E2%80%94brief.pdf/);
  h.send();
  assert.equal(h.checks.inserts,1);
});

test('MI5: search failure can retry; ambiguous inbox insertion recovers the same item; mismatched bytes never mark it ready',()=>{
  const h=manualMailboxHarness_();
  h.checks.searchFails=true;
  assert.throws(h.send,/search unavailable/);
  h.checks.searchFails=false;
  h.checks.ambiguous=true;
  assert.throws(h.send,/did not confirm/);
  const sheet=Array.from(h.sheets.values())[0];
  assert.equal(sheet.row[0],'inserting');
  h.checks.body=Buffer.from('wrong').toString('base64url');
  assert.throws(h.send,/does not match/);
  assert.equal(sheet.row[0],'inserting');
  h.checks.body=null;
  assert.match(h.send().reply,/queued/);
  assert.equal(h.checks.inserts,1);
});

test('MI6: live routed status requires all real receiver receipts bound to this job, document and message',()=>{
  const h=manualMailboxHarness_(), first=h.send(), sheet=h.sheets.get(first.intake_job);
  const route={receiver:'AS',purpose:'RFP',eligible:true,handoff_key:'handoff-AS-1'};
  const receipt={receiver:'AS',handoff_key:route.handoff_key,verified:true,state:'Dispatched',material:'email:'+sheet.row[6]};
  const original={verified:true,messageId:sheet.row[6],name:h.file.name,mime:h.file.type,size:sheet.row[3],sha256:sheet.row[7],attachmentId:'attachment',attachmentSource:'attachment'};
  const intakeReceipt={state:'done',messageId:sheet.row[6],threadId:'thread-1',cardLineKinds:['routed']};
  const result={job:first.intake_job,sha256:sheet.row[7],messageId:sheet.row[6],intakeReceipt,original,receiver:'AS',purpose:'RFP',routes:[route],status:'routed',deliveryReceipts:[receipt]};
  const write=(r)=>{sheet.row[5]=JSON.stringify(r);};
  for(const patch of [{messageId:'wrong'},{sha256:'other'},{original:{}},{job:'other'},{deliveryReceipts:[]},
    {deliveryReceipts:[{...receipt,state:'Prepared'}]},{deliveryReceipts:[{...receipt,material:'email:other'}]},{routes:[route,{...route,receiver:'MM'}]}]){
    write({...result,...patch});
    assert.throws(h.send,/unverified|not verified/);
  }
  write(result);
  assert.match(h.send().reply,/routed to AS/);
  const review={...result,status:'review',receiver:null,purpose:'review',routes:[],deliveryReceipts:[]};
  write(review);
  assert.throws(h.send,/not verified/);
  write({...review,intakeReceipt:{...intakeReceipt,cardLineKinds:['not_routed']}});
  assert.match(h.send().reply,/needs review/);
  assert.equal(h.checks.inserts,1);
});

test('MI7: explicit Gmail refusal is surfaced and can be retried; a 10 MiB original is preserved byte-for-byte',()=>{
  const h=manualMailboxHarness_();
  h.checks.rejection=403;
  assert.throws(h.send,/Gmail refused the inbox import \(HTTP 403 insufficientPermissions\)/);
  assert.equal(Array.from(h.sheets.values())[0].row[8],'HTTP 403 insufficientPermissions');
  assert.equal(h.inbox.length,0);
  h.checks.rejection=null;
  assert.match(h.send().reply,/queued/);
  h.file.data=Buffer.alloc(10*1024*1024,0xa7).toString('base64');
  assert.match(h.send().reply,/queued/);
  assert.equal(h.inbox[1].data,h.file.data);
  h.file.data=Buffer.alloc(10*1024*1024+1,0xa7).toString('base64');
  assert.throws(h.send,/10 MB/);
  assert.equal(h.inbox.length,2);
});

test('MI8: uncertain response and unsafe provider text preserve the original claim without leaking content',()=>{
  const h=manualMailboxHarness_();
  h.checks.rejection=503;
  h.checks.reason='Private user@example.com';
  assert.throws(h.send,/did not confirm the inbox import \(HTTP 503\)/);
  const s=Array.from(h.sheets.values())[0];
  assert.equal(s.row[0],'inserting');
  assert.equal(s.row[8],'HTTP 503');
  h.checks.rejection=null;
  assert.match(h.send().reply,/awaiting verification/);
  assert.equal(h.checks.inserts,0);
});

test('MI9: grant check retains existing permissions, only exposes Google consent URL on the targeted page and makes zero inbox changes',()=>{
  const h=manualMailboxHarness_();
  h.checks.permissionRequired=true;
  assert.equal(h.ctx.cueManualIntakePermission().status,'required');
  assert.equal(h.ctx.cueManualIntakePermission().url,undefined);
  assert.match(h.ctx.cueManualGrant_(true).url,/^https:\/\/accounts\.google\.com\//);
  h.checks.grantUrl='https://accounts.google.com.example.test/consent';
  assert.equal(h.ctx.cueManualGrant_(true).url,undefined);
  assert.throws(h.send,/Google requires your approval/);
  h.checks.permissionRequired=false;
  h.checks.scopeMismatch=true;
  assert.equal(h.ctx.cueManualIntakePermission().status,'unverified');
  assert.equal(h.ctx.cueManualGrant_(true).url,undefined);
  assert.throws(h.send,/does not allow an inbox import/);
  assert.equal(h.inbox.length,0);
  assert.equal(h.sheets.size,0);
  h.checks.scopeMismatch=false;
  assert.equal(h.ctx.cueManualIntakePermission().status,'granted');
  const page=cuePage();
  assert.ok(page.indexOf("call('cueManualIntakePermission'") < page.indexOf('reader.readAsDataURL(original)'));
});
