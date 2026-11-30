const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const rows = [];
let deleted = 0;
let response = JSON.stringify({text:'Verified receipt text'});
const sheet = {getName:()=>'ocr_test',getRange(row) {return {
 setValues(values) {rows.push([row,values]);},
 setNumberFormat(format) {assert.equal(format,'0');},
 createTextFinder(prefix) {
   assert.equal(row,'E1');
   assert.equal(prefix,'{');
   return {findNext:()=>++reads===1?null:{getValue:()=>response}};
 }
};}};
const book = {getId:()=>'test',insertSheet:()=>sheet,deleteSheet:()=>deleted++};
const ctx = {SpreadsheetApp:{openById:()=>book,flush(){}},Utilities:{getUuid:()=>'12345678',sleep(){}}};
let reads=0;
vm.runInNewContext(fs.readFileSync('src/CueExpense.gs','utf8'),ctx);
const receipt={name:'receipt.pdf',type:'application/pdf',size:31000,data:'A'.repeat(41336)};
const parts=ctx.cueReceiptOcrParts_([receipt]);
assert.equal(JSON.parse(parts[0].text).transcription,'Verified receipt text');
assert.equal(rows[0][1].map(c=>c[0].slice(1)).join(''),receipt.data);
assert.equal(rows[1][1][0][0],'ready');
assert.equal(deleted,1);
response=JSON.stringify({error:'Unusable transcription'});
assert.throws(()=>ctx.cueReceiptOcrParts_([receipt]),/could not transcribe/);
assert.equal(deleted,2);
console.log('Shared OCR handoff, chunk integrity, failure and cleanup passed.');
