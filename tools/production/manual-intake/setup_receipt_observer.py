"""Install only the passive production Cue receipt observer. No sample mail or handoffs are created."""
import json
import pathlib
import secrets
import subprocess
import sys

HERE=pathlib.Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parents[1]/'staging'/'manual-intake'))
from manual_intake_stage_common import WSL,api,get,node,sheets

BOOK='1BYVoRfiOsDMEQhefnsH6m4K472vEeD7hADMtM-c9ino'
URL='https://sheets.googleapis.com/v4/spreadsheets/'+BOOK
NAME='Cue manual intake delivery receipts (production, read-only observer)'
CRED='Cue manual intake receipt observer (lookup only)'
UNIT='cue-manual-receipt-observer.service'
ROOT='/opt/cue-manual-receipt-observer'
TOKEN='/etc/cue-manual-receipt-observer.token'


def root(command,data=None,check=True):
    return subprocess.run(WSL[:-1]+['--user','root','--','bash','-c',command],input=data,capture_output=True,check=check)


def install():
    source={n['name']:n for n in get('workflows/8uJj1F1mf4rd90vk')['nodes']}
    creds=get('credentials?limit=100')['data']
    drive=next({k:c[k] for k in ('id','name')} for c in creds if c['name']=='Google Drive account 2' and c['type']=='googleDriveOAuth2Api')
    gmail=source['Read attachment']['credentials']
    auth=next((c for c in creds if c['name']==CRED and c['type']=='httpHeaderAuth'),None)
    has_token=root('test -s '+TOKEN,check=False).returncode==0
    if not auth:
        if has_token: raise RuntimeError('Existing observer key has no matching n8n credential; investigate before rotation.')
        token=secrets.token_urlsafe(40)
        root('umask 077; cat > '+TOKEN,token.encode())
        auth=api('POST','credentials',dict(type='httpHeaderAuth',name=CRED,data={'name':'X-Cue-Receipt','value':token}))
    elif not has_token:
        raise RuntimeError('Observer credential and local service must be paired before activation.')
    root('install -d -m 0755 '+ROOT+'; cat > '+ROOT+'/observer.py',(HERE/'receipt_observer.py').read_bytes())
    unit='''[Unit]
Description=Cue read-only verification of Email Intake delivery receipts
After=network-online.target bse-dashboard-ingest.service
Requires=bse-dashboard-ingest.service
[Service]
ExecStart=/usr/bin/python3 /opt/cue-manual-receipt-observer/observer.py
DynamicUser=yes
User=bse-dashboard-ingest
BindReadOnlyPaths=/var/lib/private/bse-report-outbox:/run/cue-receipt-evidence
LoadCredential=receipt-token:/etc/cue-manual-receipt-observer.token
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
NoNewPrivileges=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_UNIX
Restart=on-failure
[Install]
WantedBy=multi-user.target
'''
    root('cat > /etc/systemd/system/'+UNIT,unit.encode())
    root('systemctl daemon-reload && systemctl enable --now '+UNIT+' && systemctl restart '+UNIT+' && systemctl is-active '+UNIT)
    def code(name,js):return node(name,'code',{'jsCode':js})
    trigger=node('Check queued manual submissions','scheduleTrigger',{'rule':{'interval':[{'field':'minutes','minutesInterval':1}]}},1.2)
    list_jobs=sheets('List production receipt tabs',{'url':URL+'?fields=sheets(properties(title))'},drive)
    tabs=code('Batch receipt headers',"""
const ts=$json.sheets.map(s=>s.properties.title).filter(t=>/^mi_[a-f0-9]{32}$/.test(t));
const out=[];
for(let i=0;i<ts.length;i+=50)out.push({json:{q:ts.slice(i,i+50).map(t=>'ranges='+encodeURIComponent(t+'!A1:H1')).join('&')}});
return out;""")
    heads=sheets('Read production receipt headers',{'url':'='+URL+'/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&{{$json.q}}'},drive)
    # Rotate the pending queue so a reviewable or delayed job cannot starve another.
    choose=code('Choose pending receipt',"""
const pending=[];
for(const item of $input.all())for(const range of item.json.valueRanges||[]){
 const job=range.range.split('!')[0].replace(/^'|'$/g,''), [state,name,mime,size,context,reply,messageId,sha256]=range.values?.[0]||[];
 if(state==='ready'&&!reply&&/^mi_[a-f0-9]{32}$/.test(job)&&typeof messageId==='string'&&/^[a-f0-9]{12,32}$/.test(messageId)&&/^[a-f0-9]{64}$/.test(sha256))
   pending.push({job,name,mime,size:Number(size),messageId,sha256});
}
if(!pending.length)return [];
const m=Math.floor(Date.now()/60000);
return [{json:pending[m%pending.length]}];""")
    lookup=node('Check actual Email Intake receipt','httpRequest',dict(method='POST',url='http://172.17.0.1:18873/receipt',
           authentication='genericCredentialType',genericAuthType='httpHeaderAuth',sendBody=True,specifyBody='json',
           jsonBody='={{ {job:$json.job,messageId:$json.messageId,sha256:$json.sha256} }}',options={'timeout':15000}),4.2)
    lookup['credentials']={'httpHeaderAuth':{k:auth[k] for k in ('id','name')}}
    done=code('Wait for actual result',"return ['review','routed'].includes($json.status)?$input.all():[];")
    def gmail_node(label,url):
        n=node(label,'httpRequest',dict(url=url,authentication='predefinedCredentialType',
               nodeCredentialType='gmailOAuth2',options={'timeout':30000}),4.2)
        n['credentials']=gmail
        return n
    mail=gmail_node('Reopen original Gmail submission','=https://gmail.googleapis.com/gmail/v1/users/me/messages/{{$json.messageId}}?format=full')
    origin=code('Verify original identity',(HERE/'verify_identity.js').read_text(encoding='utf8'))
    download=gmail_node('Reopen original attachment',"={{ $json.inlineData ? 'https://gmail.googleapis.com/gmail/v1/users/me/profile' : 'https://gmail.googleapis.com/gmail/v1/users/me/messages/'+$json.messageId+'/attachments/'+$json.attachmentId }}")
    # Use the identical digest function used by Email Intake's Build intake message.
    builder=source['Build intake message']['parameters']['jsCode']
    marker='const b64 ='
    if not builder.startswith('const sha256 =') or marker not in builder:raise ValueError('Email Intake hashing code changed.')
    validate=code('Verify bytes and receipt',builder[:builder.index(marker)]+(HERE/'verify_original.js').read_text(encoding='utf8'))
    save=sheets('Save verified Cue receipt',dict(method='PUT',url='='+URL+'/values/{{$json.job}}!F1?valueInputOption=RAW',
                       sendBody=True,specifyBody='json',jsonBody='={{ {values:$json.values} }}'),drive)
    nodes=[trigger,list_jobs,tabs,heads,choose,lookup,done,mail,origin,download,validate,save]
    for i,n in enumerate(nodes):n['position']=[i*180,0]
    payload=dict(name=NAME,nodes=nodes,
        connections={a['name']:{'main':[[dict(node=b['name'],type='main',index=0)]]} for a,b in zip(nodes,nodes[1:])},
        settings=dict(timezone='Asia/Manila',executionOrder='v1',saveDataSuccessExecution='none',saveDataErrorExecution='none',saveManualExecutions=False))
    prior=next((f for f in get('workflows?limit=150')['data'] if f['name']==NAME),None)
    if prior and prior['active']:api('POST','workflows/'+prior['id']+'/deactivate',{})
    w=api('PUT','workflows/'+prior['id'],payload) if prior else api('POST','workflows',payload)
    api('POST','workflows/'+w['id']+'/activate',{})
    live=get('workflows/'+w['id'])
    print(NAME,w['id'],'active:',live['active'],'queue:',BOOK)


if __name__=='__main__':install()
