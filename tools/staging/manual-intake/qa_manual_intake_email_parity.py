"""Replay one synthetic staging attachment as Gmail-shaped input to Email Intake."""
import argparse
import json
import re
import subprocess
from manual_intake_stage_common import SHEETS,WSL,api,get,node,sheets

parser=argparse.ArgumentParser()
parser.add_argument('job')
args=parser.parse_args()
if not re.fullmatch(r'mi_[a-f0-9]{32}',args.job):
    raise ValueError('Expected a private staging intake job')
w=get('workflows/8uJj1F1mf4rd90vk')
old={n['name']:n for n in w['nodes']}
cred=next({k:c[k] for k in ('id','name')} for c in get('credentials?limit=100')['data']
          if c['name']=='Google Drive account 2' and c['type']=='googleDriveOAuth2Api')
def code(name,js): return node(name,'code',{'jsCode':js})
nodes=[
 node('Manual comparison','manualTrigger',{},1),
 sheets('Staged QA document',{'url':SHEETS+'/values/'+args.job+'!A1:F1000?valueRenderOption=UNFORMATTED_VALUE'},cred),
 code('Plan scan window','return [{json:{start:0,end:1}}];'),
 code('Read message metadata',"""
const rows=$('Staged QA document').first().json.values;
const [state,name,mime,size,context,result]=rows[0];
const checked=JSON.parse(result);
if(!['harbor-lantern-event-brief.pdf','atlas-harbor-brief.pdf'].includes(name) || !checked.sha256)throw Error('Synthetic QA fixture required');
const id='qaemail'+checked.sha256.slice(0,23);
const headers=[{name:'from',value:'qa@example.invalid'},{name:'subject',value:context||name},{name:'message-id',value:id+'@example.invalid'}];
return [{json:{id,threadId:id,internalDate:String(Date.now()),sizeEstimate:size,labelIds:['INBOX'],
 payload:{mimeType:'multipart/mixed',headers,parts:[
 {mimeType:'text/plain',body:{data:Buffer.from(context||'').toString('base64')}},
 {filename:name,mimeType:mime,body:{attachmentId:'attachment-1',size}}]}}}];"""),
 old['Read headers'],
 code('Add sender checks',"return $input.all().map(i=>({json:{...i.json,sender_checks:{}}}));"),
 code('Noise check',"return [{json:{noise:false}}];"),
 old['Plan attachment reads'],
 code('Read attachment',"""const rows=$('Staged QA document').first().json.values;
return [{json:{data:rows.slice(1).map(r=>r[0].slice(1)).join('')}}];"""),
 old['OCR request'],old['OCR attachment (Gemini)'],old['Build intake message'],old['Messages for routing'],
 old['Read Canvas project directory'],code('No outbound Gmail thread', 'return [{json:{}}];'),
 old['Build verified project context']]
for i,n in enumerate(nodes): n['position']=[i*160,0]
flow=dict(name='Cue manual intake staging email comparator',nodes=nodes,
          connections={a['name']:{'main':[[dict(node=b['name'],type='main',index=0)]]} for a,b in zip(nodes,nodes[1:])},
          settings={'executionOrder':'v1','saveDataSuccessExecution':'none','saveDataErrorExecution':'none','saveManualExecutions':False})
ident=api('POST','workflows',flow)['id']
try:
    command=WSL[:-1]+['--user','root','--','docker','exec','-e','N8N_RUNNERS_BROKER_PORT=5711','n8n','n8n','execute','--id='+ident,'--rawOutput']
    raw=subprocess.run(command,capture_output=True,timeout=130).stdout.decode(errors='replace')
    for found in re.finditer(r'(?m)^\s*\{',raw):
        try: output=json.JSONDecoder().raw_decode(raw[found.start():].lstrip())[0]
        except ValueError: continue
        if 'resultData' in output.get('data',{}):break
    else: raise RuntimeError('Missing comparison execution evidence')
    result=output['data']['resultData']
    if result.get('error'):raise RuntimeError(result.get('lastNodeExecuted')+': '+result['error'].get('message','')[:180])
    data=result['runData']
    def final(name):return data[name][0]['data']['main'][0][0]['json']
    handoff=final('Build verified project context')
    manual=json.loads(final('Staged QA document')['values'][0][5])
    message=handoff['message']
    if message['attachments'][0]['sha256']!=manual['sha256']:
        raise ValueError('Staging email and Cue attachment hashes differ')
    route_script="""
import json,sys,tempfile,time
sys.path.insert(0,'/usr/local/libexec')
from email_intake_ledger import Ledger
from email_intake_routes import run_intake
with tempfile.TemporaryDirectory(prefix='cue-email-parity-') as d:
 r=run_intake(Ledger(d+'/email.sqlite3'),'route_v2',json.load(sys.stdin),time.time())
 print(json.dumps([[i.get('receiver'),i.get('purpose')] for i in r]))
"""
    inputs=dict(message=message,project_context=handoff['project_context'],scan={'scan_id':'staging-email-parity','window_start':0,'window_end':1})
    email_routes=json.loads(subprocess.run(WSL+['python3','-c',route_script],input=json.dumps(inputs).encode(),capture_output=True,check=True).stdout)
    if email_routes!=[[r['receiver'],r['purpose']] for r in manual['routes']]:
        raise ValueError('Email and Cue routes differ')
    print(json.dumps(dict(job=args.job,sha256=manual['sha256'],emailRoutes=email_routes,matched=True,
                         emailOcr=message['attachments'][0].get('text_read'),emailSourceVersion=w['versionId'])))
finally:
    api('DELETE','workflows/'+ident)
