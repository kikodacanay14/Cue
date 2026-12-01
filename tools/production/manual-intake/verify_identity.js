const request = $('Choose pending receipt').first().json;
const msg = $json, h = name => (msg.payload?.headers || []).filter(x=>x.name.toLowerCase()===name);
if (msg.id !== request.messageId || h('message-id').length !== 1 || h('x-cue-intake-job').length !== 1 ||
    h('message-id')[0].value !== '<cue-manual-'+request.job+'@blankspaceevent.com>' ||
    h('x-cue-intake-job')[0].value !== request.job)
  throw Error('Gmail message does not identify this Cue submission.');
const files = [];
function visit(part) {
  if (!part) return;
  if (part.filename) files.push(part);
  for (const child of part.parts || []) visit(child);
}
visit(msg.payload);
if(files.length !== 1) throw Error('Expected exactly one original document.');
const file=files[0], size=Number(file.body?.size);
if(file.filename!==request.name || file.mimeType?.toLowerCase()!==request.mime.toLowerCase() ||
   !Number.isSafeInteger(size) || size!==request.size || size<1 || size>10485760)
  throw Error('Gmail document metadata mismatch.');
const inlineData=file.body?.data;
const attachmentId=inlineData?'part:'+String(file.partId):file.body?.attachmentId;
if(!attachmentId || (!inlineData && !/^[A-Za-z0-9_-]+$/.test(attachmentId))) throw Error('Gmail attachment cannot be reopened.');
return [{json:{...request,attachmentId,inlineData:inlineData||''}}];
