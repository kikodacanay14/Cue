// Part of test/cue.test.js. Feature: DEPLOY-BASE-GUARD (tools/deploy-guard.cjs, used by tools/deploy.mjs). Kiko 25 Nov 2026, decision
// card "Should I draft the Cue deploy guard (stop deploy when live is newer)?": "Yes, draft the guard". Task-observer observation 0110:
// two releases got the go a minute apart, and the second, built on Version 267, would have replaced Version 268.
test('DBG1 a live deploy built on the live Version goes ahead; one built on an older Version stops and says to rebuild', () => {
  const { baseGuard } = require(path.join(__dirname, '..', 'tools', 'deploy-guard.cjs'));
  assert.strictEqual(baseGuard('deploy', 268, '268'), '');
  assert.match(baseGuard('deploy', 268, '267'), /live is Version 268, but this release was built on Version 267\. .*rebuild/);
  assert.match(baseGuard('deploy', 268, ''), /give base_version/, 'no base given stops a live deploy');
  assert.match(baseGuard('deploy', 268, undefined), /give base_version/);
  assert.match(baseGuard('deploy', 268, 'v268'), /give base_version/, 'only a plain number counts');
  assert.match(baseGuard('deploy', undefined, '268'), /live is Version \(head\)/);
});
test('DBG2 check, preview and test never need a base, since they do not move the live deployment', () => {
  const { baseGuard } = require(path.join(__dirname, '..', 'tools', 'deploy-guard.cjs'));
  ['check', 'preview', 'test'].forEach(m => assert.strictEqual(baseGuard(m, 268, ''), '', m));
});
test('DBG3 deploy.mjs runs the base check after check mode exits and before anything is pushed; the workflow passes base_version', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'deploy.mjs'), 'utf8');
  const exitCheck = src.indexOf("if (mode === 'check')"), guard = src.indexOf('deployGuard.baseGuard(mode, live, process.env.BASE_VERSION)'), push = src.indexOf("clasp(pushDir, 'push'");
  assert.ok(exitCheck > 0 && guard > exitCheck && push > guard, 'order: check exit, base check, push');
  const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'deploy.yml'), 'utf8');
  assert.match(wf, /base_version:/); assert.match(wf, /BASE_VERSION: \$\{\{ inputs\.base_version \}\}/);
});

// SHIP (Kiko 2 Dec 2026, CON-DEP-01): R-DEP-1 (BSE-M-1490) production deploys only from main, one at a time, auto-rollback
// on a failed check; R-DEP-2 (BSE-M-1491) as Kiko chose 02:30Z: his go is a "ship" comment he types himself on the merged PR
// (chats act as kikodacanay14 but GitHub marks their comments with the app they came through). 02:32Z: everything merged
// before that PR ships with it.
test('SHIP1 only "ship" typed by Kiko himself on a PR merged to main starts a live deploy', () => {
  const { shipGuard } = require(path.join(__dirname, '..', 'tools', 'deploy-guard.cjs'));
  const kiko = { login: 'kikodacanay14', app: null, body: 'ship', isPr: true }, pr = { merged: true, base: 'main' };
  assert.strictEqual(shipGuard(kiko, pr), '');
  ['Ship', ' SHIP \n', 'ship.', 'ship!'].forEach(b => assert.strictEqual(shipGuard({ ...kiko, body: b }, pr), '', b));
  assert.match(shipGuard({ ...kiko, app: 'claude' }, pr), /typed by Kiko himself/, 'a chat acting as Kiko does not count');
  assert.match(shipGuard({ ...kiko, login: 'someone' }, pr), /typed by Kiko himself/);
  assert.match(shipGuard({ ...kiko, isPr: false }, pr), /not a pull request/);
  assert.match(shipGuard(kiko, { merged: false, base: 'main' }), /not merged to main/);
  assert.match(shipGuard(kiko, { merged: true, base: 'dev' }), /not merged to main/);
});
test('SHIP2 other comments never deploy and say nothing', () => {
  const { shipGuard } = require(path.join(__dirname, '..', 'tools', 'deploy-guard.cjs'));
  const pr = { merged: true, base: 'main' };
  ["don't ship", 'shipping later', 'test', '', null].forEach(b =>
    assert.strictEqual(shipGuard({ login: 'kikodacanay14', app: null, body: b, isPr: true }, pr), 'not a ship comment', String(b)));
});
test('SHIP3 a ship whose change is already live, or older than live, stops instead of moving live backwards', () => {
  const { shipBaseGuard } = require(path.join(__dirname, '..', 'tools', 'deploy-guard.cjs'));
  assert.strictEqual(shipBaseGuard(false), '');
  assert.match(shipBaseGuard(true), /already live/);
});
test('SHIP4 a live deploy whose after-deploy check fails rolls back to the Version that was live, and says so', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'deploy.mjs'), 'utf8');
  const upd = src.indexOf("clasp(pushDir, 'update-deployment', cfg.deploymentId"), back = src.indexOf('ROLLED BACK');
  assert.ok(upd > 0 && back > upd, 'rollback comes after the live update');
  assert.match(src, /'update-deployment', cfg\.deploymentId, '--versionNumber', String\(live\)/);
});
test('SHIP5 the Ship Cue workflow: comment trigger, shared one-at-a-time lane, tests first, ships the PR merge commit', () => {
  const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ship.yml'), 'utf8');
  assert.match(wf, /issue_comment:\s*\n\s*types: \[created\]/);
  assert.match(wf, /concurrency: deploy-cue/);
  assert.match(wf, /performed_via_github_app/);
  assert.match(wf, /node test\/cue\.test\.js[\s\S]*node tools\/deploy\.mjs deploy/);
  assert.match(wf, /SHIP_SHA/);
});
test('SHIP6 Deploy Cue refuses a live deploy started from any branch but main', () => {
  const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'deploy.yml'), 'utf8');
  assert.match(wf, /\$MODE" = deploy \] && \[ "\$GITHUB_REF" != refs\/heads\/main/);
});
