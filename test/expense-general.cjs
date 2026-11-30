const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const calls = [];
const ctx = vm.createContext({

  cueExpenseStart_(...args) { calls.push(['project', ...args]); },
  cuePersonalStart_(...args) { calls.push(['personal', ...args]); return {request_id: 'personal-review'}; },
  cueAgdTag_() { throw new Error('agent lookup'); }
});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/Cue.gs'), 'utf8'), ctx);
ctx.cueOwner_ = () => {};
const page = fs.readFileSync(path.join(__dirname, '../src/IndexThreads.html'), 'utf8');
vm.runInContext(page.slice(page.indexOf('  function tagMatch(t)'), page.indexOf('  function tagErr(')), ctx);
const files = [{name: 'receipt.pdf', data: 'YWJj', type: 'application/pdf'}];
for (const [command,kind] of [['@record Project expense','project'], ['@save personal expense','personal']]) {
  assert.equal(ctx.tagMatch(command),null);
  ctx.cueSendWith_(command + ' — Packaging', files, 'chat', '');
  assert.deepEqual(calls.pop(), [kind, 'Packaging', files, '', true]);
  assert.throws(() => ctx.cueSendWith_(command, [], 'chat', ''), /Attach a receipt/);
  assert.throws(() => ctx.cueSendWith_(command, [{}], 'chat', ''), /original receipt/);
  assert.throws(() => ctx.cueSendWith_(command + 's', files, 'chat', ''), /agent lookup/);
}
console.log('Passed both General command routes, attachment forwarding and invalid input checks.');
