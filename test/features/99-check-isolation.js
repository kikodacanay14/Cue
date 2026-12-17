test('Cloud checks have no production credential or default target', () => {
  const yaml = fs.readFileSync(path.join(__dirname, '..', '.github/workflows/check.yml'), 'utf8');
  assert.ok(!yaml.includes('DEPLOY_KEY') && !yaml.includes('.deploy/clasprc.enc'));
  const source = fs.readFileSync(path.join(__dirname, '..', 'tools/check.mjs'), 'utf8');
  assert.ok(!source.includes('${cfg.account}') && !source.includes('${who.email}'));
  const target = require(path.join(__dirname, '..', 'tools/check-target.cjs'));
  const live = {scriptId:'a'.repeat(50), account:'live@example.invalid'};
  const isolated = {CUE_CHECK_SCRIPT_ID:'b'.repeat(50), CUE_CHECK_ACCOUNT:'check@example.invalid'};
  for (const env of [{}, {...isolated,CUE_CHECK_SCRIPT_ID:live.scriptId}, {...isolated,CUE_CHECK_ACCOUNT:'LIVE@example.invalid'}, {...isolated,CUE_CHECK_SCRIPT_ID:'bad/target'}]) {
    assert.throws(() => target(live, env), /isolated/);
  }
  assert.equal(target(live, isolated).scriptId, isolated.CUE_CHECK_SCRIPT_ID);
});
