// n8n Code node. Verify bytes via Email Intake's read-only Gmail credential.
const job = $('Verify original identity').first().json;
const encoded = job.inlineData || $json.data || '';
if (!encoded || typeof encoded !== 'string') throw Error('Gmail returned no original bytes.');
const bytes = Buffer.from(encoded.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
if (bytes.length !== job.size || sha256(bytes) !== job.sha256) throw Error('Original attachment evidence mismatch.');
const receipt = $('Check actual Email Intake receipt').first().json;
if (receipt.job !== job.job || receipt.messageId !== job.messageId || receipt.sha256 !== job.sha256)
  throw Error('Receipt did not match the original submission.');
const original = {verified:true,messageId:job.messageId,attachmentId:job.attachmentId,
  attachmentSource:job.inlineData?'inline':'attachment',name:job.name,mime:job.mime,size:job.size,sha256:job.sha256};
return [{json:{job:job.job,values:[[JSON.stringify({...receipt,original})]]}}];
