"""Read the existing Email Intake and role handoff ledgers for one submitted message."""
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import sqlite3
from contextlib import closing
from http.server import BaseHTTPRequestHandler,HTTPServer

MAILBOX='kikodacanay@blankspaceevent.com'
VALID_STATES=('Dispatched','Acknowledged','Returned')


def read_db(root,name):
    return sqlite3.connect((root/name).resolve().as_uri()+'?mode=ro',uri=True,timeout=4)


def handoff_key(mid,role,purpose):
    identity=json.dumps([MAILBOX,mid,role,purpose],ensure_ascii=False,separators=(',',':'))
    return hashlib.sha256(identity.encode()).hexdigest()


def inspect(root,q):
    mid=q.get('messageId','')
    job=q.get('job','')
    digest=q.get('sha256','')
    if not (isinstance(mid,str) and re.fullmatch('[0-9a-f]{12,32}',mid) and
            isinstance(job,str) and re.fullmatch('mi_[0-9a-f]{32}',job) and
            isinstance(digest,str) and re.fullmatch('[0-9a-f]{64}',digest)):
        raise ValueError('Invalid receipt identity.')
    base=dict(job=job,sha256=digest,messageId=mid)
    pending={**base,'status':'pending'}
    with closing(read_db(root,'email-intake.sqlite3')) as intake:
        msg=intake.execute('SELECT state,thread_id FROM messages WHERE mailbox=? AND message_id=?',(MAILBOX,mid)).fetchone()
        if not msg or msg[0]!='done':
            return pending
        lines=intake.execute('SELECT DISTINCT kind,role FROM card_lines WHERE mailbox=? AND msg_id=? AND thread_id=?',
                             (MAILBOX,mid,msg[1])).fetchall()
    if not lines:
        return pending
    reported={role for kind,role in lines if kind=='routed' and role}
    material='email:'+mid
    receipts=[]
    with closing(read_db(root,'reports.sqlite3')) as reports:
        for key,sender,receiver,stored_material,revision,state,ref,deliverable in reports.execute(
                'SELECT key,sender,receiver,material,revision,state,dispatch_ref,expected_deliverable '
                'FROM handoffs WHERE sender=? AND material=?',('EMAIL',material)):
            if state not in VALID_STATES or stored_material!=material or ref!=material or receiver not in reported:
                return pending
            purpose=(deliverable or '').split(' ',1)[0]
            if receiver=='ECII' and (deliverable or '').startswith('Supplier reply ('): purpose='supplier_reply'
            if receiver=='ECII' and (deliverable or '').startswith('Supplier quotation ('): purpose='quotation'
            if not purpose or not isinstance(revision,int) or revision<=0 or handoff_key(mid,receiver,purpose)!=key:
                return pending
            receipts.append(dict(handoff_key=key,receiver=receiver,purpose=purpose,state=state,
                                 material=material,revision=revision,verified=True))
    if reported!={r['receiver'] for r in receipts}:
        return pending
    if not reported and any(kind not in ('not_routed','held','noise') for kind,_ in lines):
        return pending
    receipts.sort(key=lambda r:(r['receiver'],r['purpose']))
    routes=[dict(receiver=r['receiver'],purpose=r['purpose'],eligible=True,handoff_key=r['handoff_key']) for r in receipts]
    purpose,receiver=(receipts[0]['purpose'],receipts[0]['receiver']) if receipts else ('review',None)
    return {**base,'status':'routed' if receipts else 'review','receiver':receiver,'purpose':purpose,
            'routes':routes,'deliveryReceipts':receipts,'intakeReceipt':{'messageId':mid,
            'threadId':msg[1],'state':msg[0],'cardLineKinds':sorted({kind for kind,_ in lines})}}


class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass

    def do_POST(self):
        if self.path!='/receipt' or not hmac.compare_digest(self.headers.get('X-Cue-Receipt',''),self.server.token):
            self.send_error(403)
            return
        try:
            size=int(self.headers['Content-Length'])
            if not 0<size<2048: raise ValueError('Invalid size')
            data=inspect(self.server.root,json.loads(self.rfile.read(size)))
        except (ValueError,TypeError,AttributeError,KeyError):
            self.send_error(400)
            return
        except sqlite3.Error:
            self.send_error(503)
            return
        content=json.dumps(data).encode()
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(content)))
        self.end_headers()
        self.wfile.write(content)


if __name__=='__main__':
    service=HTTPServer(('172.17.0.1',18873),Handler)
    service.token=(Path(os.environ['CREDENTIALS_DIRECTORY'])/'receipt-token').read_text().strip()
    service.root=Path('/run/cue-receipt-evidence')
    service.serve_forever()
