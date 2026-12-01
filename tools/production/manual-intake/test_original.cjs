const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function compile(file) {
  return new Function('$json', '$', 'Buffer', 'sha256', fs.readFileSync(path.join(__dirname, file), 'utf8'));
}
const identity = compile('verify_identity.js');
const original = compile('verify_original.js');
const bytes = Buffer.from('synthetic non-expense');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const query = {job:'mi_'+'a'.repeat(32),messageId:'1abcdef012345678',name:'brief.txt',mime:'text/plain',size:bytes.length,sha256:sha256(bytes)};
const headers = [{name:'Message-ID',value:'<cue-manual-'+query.job+'@blankspaceevent.com>'},{name:'X-Cue-Intake-Job',value:query.job}];
const receipt = {job:query.job,messageId:query.messageId,sha256:query.sha256,status:'review'};
function exercise(message, payload, lookup=receipt) {
  const fetch = name => ({first:()=>({json:({'Choose pending receipt':query,'Verify original identity':verified,'Check actual Email Intake receipt':lookup})[name]})});
  let verified;
  verified = identity(message,fetch,Buffer,sha256)[0].json;
  return JSON.parse(original(payload,fetch,Buffer,sha256)[0].json.values[0][0]);
}
const part = {partId:'1',filename:query.name,mimeType:query.mime,body:{size:bytes.length,attachmentId:'realAttachment1'}};
const message = {id:query.messageId,payload:{headers,parts:[part]}};
assert.equal(exercise(message,{data:bytes.toString('base64url')}).original.verified,true);
assert.throws(()=>exercise(message,{data:Buffer.from('other').toString('base64url')}),/mismatch/);
assert.throws(()=>exercise(message,{data:bytes.toString('base64url')},{...receipt,job:'elsewhere'}),/did not match/);
assert.throws(()=>exercise({...message,payload:{headers:[],parts:[part]}},{}),/identify/);
const inline={...part,body:{size:bytes.length,data:bytes.toString('base64url')}};
assert.equal(exercise({...message,payload:{headers,parts:[inline]}},{}).original.attachmentId,'part:1');
assert.throws(()=>exercise({...message,payload:{headers,parts:[inline,inline]}},{}),/exactly one/);
console.log('Original attachment integrity, duplicate parts, identity, inline and remote retrieval checks passed.');
