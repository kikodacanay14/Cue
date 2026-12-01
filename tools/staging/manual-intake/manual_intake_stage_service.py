"""Private Docker-bridge service for the isolated Cue staging role inbox."""
import base64
import hashlib
import hmac
import json
import pathlib
import re
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, '/usr/local/libexec')
from email_intake_routes import MAILBOX, run_intake
from email_intake_ledger import Ledger

ROOT = pathlib.Path.home() / '.local/state/cue-manual-intake-staging'
DB = ROOT / 'email-intake.sqlite3'


def route(q):
    p=q['upload']
    tab=p['tab']
    if not re.fullmatch(r'mi_[a-f0-9]{32}',tab):
        raise ValueError('Invalid staging job')
    data=base64.b64decode(p['data'],validate=True)
    if len(data)!=int(p['size']) or not 0<len(data)<=10485760:
        raise ValueError('Uploaded byte count does not match')
    digest=hashlib.sha256(data).hexdigest()
    context=p.get('context','')
    filename=p['name']
    if not isinstance(context,str) or len(context)>4000 or not isinstance(filename,str) or len(filename)>255:
        raise ValueError('Invalid document metadata')
    text=''
    if p['ocr']:
        c=q['ocr'].get('candidates',[{}])[0]
        if c.get('finishReason')!='STOP':
            raise ValueError('Email Intake OCR failed')
        text=''.join(part.get('text','') for part in c['content']['parts'] if not part.get('thought')).strip()
        if text.upper()=='NO TEXT':
            text=''
    # Verify exactly the directory shape the Email Intake project-context step accepts.
    directory=q['directory'].get('valueRanges',[])
    projects=[]
    complete=False
    if len(directory)==2:
        names,ids=(item.get('values',[]) for item in directory)
        if names[:1]==[['PROJECT NAME']] and ids[:1]==[['PROJECT ID']] and max(len(ids),len(names))<=3000:
            projects=[[b[0],a[0].strip()[:250]] for a,b in zip(names[1:],ids[1:]) if a and b and isinstance(a[0],str)
                      and a[0].strip() and re.fullmatch(r'S-\d{5,10}[A-Z]{0,2}',str(b[0]))]
            complete=bool(projects) and len({row[0] for row in projects})==len(projects)
    # A manual upload has no Gmail thread, classified sender or independent outbound evidence.
    m=dict(mailbox=MAILBOX,message_id=tab,thread_id=tab,rfc822_message_id='',internal_date=datetime.now(timezone.utc).isoformat(),
           from_address='Cue General staging',subject=(context or filename)[:1000],labels=[],body_ref='cue-upload:'+tab,
           body_sha256=hashlib.sha256(context.encode()).hexdigest(),
           body_text=(context+('\n\n[attachment '+filename+']\n'+text if text else ''))[:100000],
           attachments=[dict(name=filename,mime=p['mime'],size=len(data),sha256=digest,read=True,ref='cue-upload:'+tab,
                             not_read=None,text_read=(str(len(text))+' characters') if p['ocr'] else None)])
    args=dict(message=m,project_context=dict(lookup_complete=complete,projects=projects if complete else [],origin_id=None),
              scan=dict(scan_id=tab,window_start=0,window_end=0))
    ledger=Ledger(str(DB))
    with sqlite3.connect(DB,timeout=15) as conn:
        conn.execute('CREATE TABLE IF NOT EXISTS manual_routes(job TEXT PRIMARY KEY,digest TEXT,routes TEXT)')
        prior=conn.execute('SELECT digest,routes FROM manual_routes WHERE job=?',(tab,)).fetchone()
        if prior and prior[0]!=digest:
            raise ValueError('Staging job changed bytes')
        routes=json.loads(prior[1]) if prior else run_intake(ledger,'route_v2',args,time.time())
        conn.execute('INSERT OR IGNORE INTO manual_routes VALUES(?,?,?)',(tab,digest,json.dumps(routes)))
        # This JavaScript comes from the trusted active Email Intake workflow during setup only.
        gate=(ROOT/'keep-role-handoffs.js').read_text()
        js='const rows=JSON.parse(require("fs").readFileSync(0,"utf8")).map(json=>({json}));console.log(JSON.stringify((new Function("$input",'+json.dumps(gate)+'))({all:()=>rows}).map(x=>x.json.handoff_key)))'
        eligible=set(json.loads(subprocess.run(['/usr/bin/node','-e',js],input=json.dumps(routes),text=True,
                                               capture_output=True,check=True,timeout=10).stdout))
        conn.execute('CREATE TABLE IF NOT EXISTS role_inbox(handoff_key TEXT PRIMARY KEY, receiver TEXT NOT NULL, purpose TEXT NOT NULL, envelope TEXT NOT NULL)')
        receipts=[]
        for env in routes:
            key=env['handoff_key']
            if key not in eligible:
                continue
            conn.execute('INSERT OR IGNORE INTO role_inbox VALUES(?,?,?,?)',(key,env['receiver'],env['purpose'],json.dumps(env)))
            persisted=conn.execute('SELECT receiver,purpose FROM role_inbox WHERE handoff_key=?',(key,)).fetchone()
            if persisted!=(env['receiver'],env['purpose']):
                raise ValueError('Staging handoff readback mismatch')
            receipts.append(key)
    summary=[dict(receiver=r.get('receiver'),purpose=r.get('purpose'),eligible=r['handoff_key'] in eligible,handoff_key=r['handoff_key']) for r in routes]
    primary=next((r for r in summary if r['eligible']),summary[0])
    return dict(status='routed' if receipts else 'review',receiver=primary['receiver'],purpose=primary['purpose'],
                sha256=digest,job=tab,routes=summary,ocrCharacters=len(text),stagingRoleReceipts=receipts)


class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def do_POST(self):
        if self.path!='/route' or not hmac.compare_digest(self.headers.get('X-Cue-Staging',''),self.server.token):
            self.send_error(403)
            return
        try:
            n=int(self.headers['Content-Length'])
            if not 0<n<=16*1024*1024:
                raise ValueError('Invalid request size')
            result=route(json.loads(self.rfile.read(n)))
        except (ValueError,KeyError,IndexError,TypeError,sqlite3.Error,subprocess.SubprocessError):
            result={'status':'error','error':'The staging worker could not validate or route the document.'}
        out=json.dumps(result).encode()
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(out)))
        self.end_headers()
        self.wfile.write(out)


if __name__=='__main__':
    server=HTTPServer(('172.17.0.1',18872),Handler)
    server.token=(ROOT/'service.token').read_text().strip()
    server.serve_forever()
