const {readFileSync}=require('node:fs'), vm=require('node:vm'), assert=require('node:assert/strict');
const file={name:'receipt.pdf',type:'application/pdf',data:'-_8='};
const plan=[{json:{name:file.name,mime:file.type,ocr:true}}], input=[{json:{data:file.data}}];
const [{json:{body}}]=Function('$','$input',process.env.CUE_INTAKE_OCR)(()=>({all:()=>plan}),{all:()=>input});
let status=200, transcription='Receipt 097';
const ctx={cueKey_:()=> 'test',UrlFetchApp:{fetch(url,req){
  assert.equal(url,process.env.CUE_OCR_URL);
  assert.deepEqual(JSON.parse(req.payload),body);
  return {getResponseCode:()=>status,getContentText:()=>JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:transcription}]}}]})};
}}};
vm.runInNewContext(readFileSync('src/CueExpense.gs','utf8'),ctx);
assert.equal(JSON.parse(ctx.cueReceiptOcrParts_([file])[0].text).transcription,transcription);
transcription='NO TEXT';
assert.throws(()=>ctx.cueReceiptOcrParts_([file]),/No readable/);
status=503;
assert.throws(()=>ctx.cueReceiptOcrParts_([file]),/HTTP 503/);
console.log('PASS: Cue OCR endpoint and body equal active Email Intake output. Empty OCR and HTTP failure stop processing.');
