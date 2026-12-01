"""Install/update the bounded Cue staging consumer. No production deployment."""
import json
import pathlib
import secrets
import subprocess
from manual_intake_stage_common import SHEETS,WSL,node,sheets,api,get

NAME='Cue General manual intake (staging only)'
CRED='Cue manual intake staging role inbox'
ROOT='.local/state/cue-manual-intake-staging'
SERVICE='cue-manual-intake-staging.service'


def shell(script,data=None,check=True):
    return subprocess.run(WSL+['bash','-c',script],input=data,capture_output=True,check=check)


live=get('workflows/8uJj1F1mf4rd90vk')
source={n['name']:n for n in live['nodes']}
creds=get('credentials?limit=100')['data']
drive=next({k:c[k] for k in ('id','name')} for c in creds if c['name']=='Google Drive account 2' and c['type']=='googleDriveOAuth2Api')
secret=next((c for c in creds if c['name']==CRED and c['type']=='httpHeaderAuth'),None)
shell('umask 077; mkdir -p ~/'+ROOT+' ~/.config/systemd/user')
token_path='~/'+ROOT+'/service.token'
if not secret:
    token=secrets.token_urlsafe(40)
    shell('umask 077; cat > '+token_path,token.encode())
    secret=api('POST','credentials',dict(type='httpHeaderAuth',name=CRED,data={'name':'X-Cue-Staging','value':token}))
if shell('test -s '+token_path,check=False).returncode:
    raise RuntimeError('Scoped staging credential exists but its service token is missing.')
shell('umask 077; cat > ~/'+ROOT+'/service.py',pathlib.Path(__file__).with_name('manual_intake_stage_service.py').read_bytes())
shell('umask 077; cat > ~/'+ROOT+'/keep-role-handoffs.js',source['Keep role handoffs']['parameters']['jsCode'].encode())
unit='''[Unit]
Description=Cue isolated manual intake staging role inbox
After=network-online.target
[Service]
ExecStart=/usr/bin/python3 %h/.local/state/cue-manual-intake-staging/service.py
Restart=on-failure
UMask=0077
[Install]
WantedBy=default.target
'''
shell('cat > ~/.config/systemd/user/'+SERVICE,unit.encode())
shell('systemctl --user daemon-reload && systemctl --user enable --now '+SERVICE+' && systemctl --user restart '+SERVICE+' && systemctl --user is-active '+SERVICE)

def code(name,src): return node(name,'code',{'jsCode':src})
poll=node('Check staging queue','scheduleTrigger',{'rule':{'interval':[{'field':'seconds','secondsInterval':30}]}},1.2)
list_tabs=sheets('List staging sheets',{'url':SHEETS+'?fields=sheets(properties(title))'},drive)
tabs=code('Select staging queue tabs',"""
const tabs=$json.sheets.map(s=>s.properties.title).filter(t=>/^mi_[a-f0-9]{32}$/.test(t));
const groups=[];
for(let i=0;i<tabs.length;i+=50){
 const batch=tabs.slice(i,i+50);
 groups.push({json:{tabs:batch,query:batch.map(t=>'ranges='+encodeURIComponent(t+'!A1:F1')).join('&')}});
}
return groups;""")
heads=sheets('Read stage statuses',{'url':'='+SHEETS+'/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&{{$json.query}}'},drive)
pending=code('Next staging job',"""
for(const row of $input.all()){
 for(const range of row.json.valueRanges||[]){
  const tab=range.range.split('!')[0].replace(/^'|'$/g,''),h=range.values?.[0]||[];
  if(/^mi_[a-f0-9]{32}$/.test(tab)&&h[0]==='ready'&&!h[5])return [{json:{tab}}];
 }
}
return [];""")
read=sheets('Read staging bytes',{'url':'='+SHEETS+'/values/{{$json.tab}}!A1:F1000?valueRenderOption=UNFORMATTED_VALUE'},drive)
plan=code('Plan attachment reads',"""
const rows=$json.values,[state,name,mime,size,context,done]=rows[0];
if(state!=='ready'||done||!name||size<=0||size>10485760)throw Error('Invalid staging file');
const chunks=rows.slice(1).map(r=>String(r[0]||''));
if(chunks.some(c=>!c.startsWith('.')))throw Error('Incomplete staging file');
const data=chunks.map(c=>c.slice(1)).join('');
if(data.length!==4*Math.ceil(size/3))throw Error('Staging size mismatch');
const tab=$('Next staging job').first().json.tab;
const ocr=size<=4194304&&['application/pdf','image/png','image/jpeg','image/webp'].includes(mime);
return [{json:{k:0,tab,data,name,mime,size,context:context||'',ocr,message_id:tab,attachment_id:tab}}];""")
request=source['OCR request']
branch=source['Any OCR?']
gemini=source['OCR attachment (Gemini)']
gemini['onError']='continueRegularOutput'
directory=source['Read Canvas project directory']
directory['onError']='continueRegularOutput'
envelope=code('Prepare staging classifier request',"""
const upload=$('Plan attachment reads').first().json;
let ocr={};
if(upload.ocr) ocr=$('OCR attachment (Gemini)').first().json;
return [{json:{upload,ocr,directory:$json}}];""")
route=node('Classify and deliver to staging role inbox','httpRequest',dict(method='POST',
 url='http://172.17.0.1:18872/route',authentication='genericCredentialType',genericAuthType='httpHeaderAuth',
 sendBody=True,specifyBody='json',jsonBody='={{ $json }}',options={'timeout':30000}),4.2)
route['credentials']={'httpHeaderAuth':{k:secret[k] for k in ('id','name')}}
result=sheets('Save staging route receipt',dict(method='PUT',
 url="="+SHEETS+"/values/{{ $('Next staging job').first().json.tab }}!F1?valueInputOption=RAW",
 sendBody=True,specifyBody='json',jsonBody='={{ {values:[[JSON.stringify($json)]]} }}'),drive)
nodes=[poll,list_tabs,tabs,heads,pending,read,plan,request,branch,gemini,directory,envelope,route,result]
def target(n): return {'node':n['name'],'type':'main','index':0}
connections={a['name']:{'main':[[target(b)]]} for a,b in zip(nodes,nodes[1:])}
connections[branch['name']]={'main':[[target(gemini)],[target(directory)]]}
for i,n in enumerate(nodes):
    n['position']=[i*180,0]
payload=dict(name=NAME,nodes=nodes,connections=connections,settings=dict(executionOrder='v1',timezone='Asia/Manila',
             saveDataSuccessExecution='none',saveDataErrorExecution='none',saveManualExecutions=False))
w=next((w for w in get('workflows?limit=150')['data'] if w['name']==NAME),None)
if w and w['active']:
    api('POST','workflows/'+w['id']+'/deactivate',{})
w=api('PUT','workflows/'+w['id'],payload) if w else api('POST','workflows',payload)
api('POST','workflows/'+w['id']+'/activate',{})
confirmed=get('workflows/'+w['id'])
print('Staging runtime:',w['id'],'active:',confirmed['active'],'service: active','Email Intake source:',live.get('versionId'))
