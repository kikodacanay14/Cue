"""Local n8n administration helpers for Cue's staging-only installer and QA."""
import json
import os
import pathlib
import urllib.parse
import urllib.request
import uuid

BOOK='1VH59K6CFK9saQVMZsMf1UQdNTy9gqQz4bY39zLQ1AWc'
SHEETS='https://sheets.googleapis.com/v4/spreadsheets/'+BOOK
WSL=['wsl.exe','-d','Ubuntu-24.04','--cd','/','--']


def api(method,path,body=None):
    config=os.environ
    if 'N8N_API_KEY' not in config:
        config=json.loads((pathlib.Path.home()/'.claude.json').read_text(encoding='utf-8'))['mcpServers']['n8n-mcp']['env']
    origin=config['N8N_API_URL'].rstrip('/')
    if urllib.parse.urlsplit(origin).hostname not in ('127.0.0.1','localhost'):
        raise ValueError('This installer only targets the local staging runtime.')
    request=urllib.request.Request(origin+'/api/v1/'+path,method=method,
                 data=json.dumps(body).encode() if body is not None else None,
                 headers={'Content-Type':'application/json','X-N8N-API-KEY':config['N8N_API_KEY']})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request,timeout=30) as response:
        raw=response.read()
        return json.loads(raw) if raw else None


def get(path):
    return api('GET',path)


def node(name,kind,params,version=2):
    return dict(id=str(uuid.uuid4()),name=name,type='n8n-nodes-base.'+kind,typeVersion=version,
                parameters=params,position=[0,0])


def sheets(name,params,credential):
    n=node(name,'httpRequest',dict(params,authentication='predefinedCredentialType',
                                   nodeCredentialType='googleDriveOAuth2Api',options={}),4.2)
    n['credentials']={'googleDriveOAuth2Api':credential}
    return n
