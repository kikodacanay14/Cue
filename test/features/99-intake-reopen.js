// Part of test/cue.test.js. Feature: INTAKE-REOPEN-2026-12-03. Kiko, 2 Dec 2026: "i reopened a Project Intake Card but i cant
// edit this appears"; he chose "Full card back, edits update Canvas" and approved the mockup with its four rules ("Approve, build
// and ship"): a reopened card comes back whole and editable; Save edits changes the same Canvas project and never makes a new one;
// a card that never reached Canvas says so; Close again changes nothing. Canvas side: CanvasWorkspace intake_project_read/save.

function reoBox(read, saveAnswer) {
  const st = { reads: [], saves: [] };
  const card = p1Upd(51, 'AS', 'Project Intake Request 2d55a58c', { project_inquiry: P1.inquiry });
  const t = sandbox({ bridgeFn: b => {
    if (b.action === 'agent_drafts') return { drafts: [card] };
    if (b.action === 'intake_project_read') { st.reads.push(b); return read; }
    if (b.action === 'intake_project_save') {   // Canvas's plan rule (zbWrite_): only the claimed command, with the claimed payload
      const pl = (t.log.plans_ || {})[b.task_id], c = pl && JSON.parse(pl).commands.find(x => x.command_id === b.command_id);
      const h = require('crypto').createHash('sha256').update(JSON.stringify([b.action, b.project_id || '', b.expected_project_number || '', b.args])).digest('hex');
      if (!c || c.payload_hash !== h) throw new Error('no claimed plan for this task');
      st.saves.push(b); return saveAnswer; }
  } });
  delete t.props.CUE_AGD_STATE; t.ctx.cueAgdTick_();
  const id = t.tabs.Requests.rows.slice(1).map(r => { try { return JSON.parse(r.slice(10).join('')); } catch (e) { return null; } })
    .filter(s => s && s.kind === 'agentdraft')[0].id;
  const finish = () => { const L = t.ctx.cueLoad_(id); L.s.status = 'Done'; t.ctx.cueSave_(L.sh, L.row, L.s); };
  return { t, st, id, finish };
}
const REO_READ = { ok: true, project_id: 'S-31753672ZZ', name: 'ZZ TEST', client: 'Globe', event_date: '2026-12-17', event_date_text: '12/17/2026', venue: 'SMX', event_type: 'Corporate' };

test('IRO1 a reopened Project Intake card reads its Canvas project and saves edits to that same project only', () => {
  const b = reoBox(REO_READ, { saved: true, project_id: 'S-31753672ZZ', moved_from: '', now: REO_READ });
  assert.throws(() => b.t.ctx.cueAgdIntakeProject(b.id), /Reopen this card first/, 'an open card is not read this way');
  b.finish(); b.t.ctx.cueReopen(b.id);
  const r = b.t.ctx.cueAgdIntakeProject(b.id);
  assert.strictEqual(r.project_id, 'S-31753672ZZ');
  assert.strictEqual(b.st.reads[0].args.card_id, 'DRF-0051'); assert.strictEqual(bridgeCheck('intake_project_read', b.st.reads[0].args), '');
  const res = b.t.ctx.cueAgdIntakeProjectSave(b.id, 'S-31753672ZZ', { venue: { from: 'SMX', to: ' SMX Aura ' } }, '12/17/2026');
  assert.strictEqual(res.saved, true);
  const s = b.st.saves[0];
  assert.strictEqual(s.project_id, 'S-31753672ZZ', 'the save names the project it changes');
  assert.deepEqual(s.args, { card_id: 'DRF-0051', changes: { venue: { from: 'SMX', to: 'SMX Aura' } }, event_date_text: '12/17/2026' });
  assert.strictEqual(bridgeCheck('intake_project_save', s.args), '');
  assert.throws(() => b.t.ctx.cueAgdIntakeProjectSave(b.id, 'S-31753672ZZ', { status: { from: 'a', to: 'b' } }), /Only the five project details/);
  assert.throws(() => b.t.ctx.cueAgdIntakeProjectSave(b.id, 'S-31753672ZZ', {}), /No changes to save/);
  assert.strictEqual(b.st.saves.length, 1, 'a refused save sends nothing to Canvas');
});

test('IRO2 a save Canvas does not confirm is reported, never shown as saved', () => {
  const b = reoBox(REO_READ, { refused: 'This card is not linked to project S-1. Nothing was saved.' });
  b.finish(); b.t.ctx.cueReopen(b.id);
  assert.throws(() => b.t.ctx.cueAgdIntakeProjectSave(b.id, 'S-1', { name: { from: 'ZZ TEST', to: 'ZZ TEST 2' } }), /Canvas|not linked|Nothing was saved/);
});

test('IRO3 the reopened card draws the whole intake card with the five Canvas details, Save edits and Close again; no Approve or Reject', () => {
  const P = p1Page();
  const card = Object.assign(p1Card({ project_inquiry: P1.inquiry }, { agd: { agent: 'AS', draft_id: 'DRF-0051' }, r: { status: 'Reopened' } }), { kind: 'agentdraft' });
  const calls = []; P.call = (fn, args, ok) => { calls.push(fn); ok(REO_READ); };
  const h = P.agdReopenIntake(card), t = p1Text(h);
  assert.deepEqual(calls, ['cueAgdIntakeProject'], 'Canvas is read once');
  assert.ok(/Reopened/.test(t) && /Project details in Canvas/.test(t) && /Already in Canvas: S-31753672ZZ/.test(t), t.slice(0, 400));
  assert.ok(/No new project is made/.test(t));
  const ed = h.slice(h.indexOf('data-reopen-edit'), h.indexOf('</section>', h.indexOf('data-reopen-edit')));
  ['name', 'client', 'event_date', 'venue', 'event_type'].forEach(k => assert.ok(ed.includes('name="' + k + '"'), k));
  assert.ok(/value="SMX"/.test(h) && /value="2026-12-17"/.test(h));
  assert.ok(/data-act="agd-reopen-save"/.test(h) && /data-act="close-task"/.test(h));
  assert.ok(!/data-act="agd-(approve|reject|confirm|send)/.test(h), 'no decision buttons come back');
  P.agdReopenIntake(card); assert.strictEqual(calls.length, 1, 'a second draw uses the answer already read');
});

test('IRO4 a reopened card that never reached Canvas says so with Close again only; a card that is not an intake keeps the plain reopened text', () => {
  const P = p1Page();
  const card = Object.assign(p1Card({ project_inquiry: P1.inquiry }, { agd: { agent: 'AS', draft_id: 'DRF-0052' }, r: { id: 'cue-p1-2', status: 'Reopened' } }), { kind: 'agentdraft' });
  P.call = (fn, args, ok) => ok({ ok: false, error: 'This card did not lead to a Canvas project.' });
  const h = P.agdReopenIntake(card), t = p1Text(h);
  assert.ok(/Not in Canvas/.test(t) && /did not lead to a Canvas project/.test(t), t.slice(0, 400));
  assert.ok(!/data-act="agd-reopen-save"/.test(h) && /data-act="close-task"/.test(h));
  assert.strictEqual(P.agdReopenIntake({ id: 'x', kind: 'task', status: 'Reopened' }), '');
  const threads = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexThreads.html'), 'utf8');
  assert.ok(threads.includes("r.status === 'Reopened' ? (agdReopenIntake(r) || reopenedHtml(r)) : cardHtml(r)"), 'cardOf tries the intake card first');
});

test('IRO5 clearing a venue, date or type is sent as an empty value the bridge accepts', () => {
  const b = reoBox(REO_READ, { saved: true, project_id: 'S-31753672ZZ', moved_from: '', now: REO_READ });
  b.finish(); b.t.ctx.cueReopen(b.id);
  b.t.ctx.cueAgdIntakeProjectSave(b.id, 'S-31753672ZZ', { venue: { from: 'SMX', to: '  ' } });
  assert.deepEqual(b.st.saves[0].args.changes, { venue: { from: 'SMX', to: '' } });
  assert.strictEqual(bridgeCheck('intake_project_save', b.st.saves[0].args), '');
});

test('IRO6 the reopened-card cache does not replace the requirements approval helper agdReopen', () => {
  const page = cuePage();
  assert.ok(/function agdReopen\(ck, x\)/.test(page), 'the approval helper is still there');
  assert.ok(!/\bagdReopen\s*=|var agdReopen\b|agdReopen\[/.test(page), 'nothing assigns over agdReopen');
  assert.ok(/var agdReopenAns = \{\}, agdReopenDraft = \{\};/.test(page));
});

test('IRO7 a save Canvas only partly applied names the details it did not change', () => {
  const page = cuePage();
  assert.ok(/var rpSkip = \(res && res\.skipped \|\| \[\]\)\.join\(', '\);/.test(page), 'the save reads Canvas skipped details');
  assert.ok(page.includes("'. Canvas did not change: ' + rpSkip"), 'and shows them beside Saved');
});

test('IRO8 typed edits survive a redraw after a refused save, and a confirmed save clears them', () => {
  const P = p1Page();
  const card = Object.assign(p1Card({ project_inquiry: P1.inquiry }, { agd: { agent: 'AS', draft_id: 'DRF-0051' }, r: { status: 'Reopened' } }), { kind: 'agentdraft' });
  P.call = (fn, args, ok) => ok(REO_READ);
  P.agdReopenDraft[card.id] = { name: 'ZZ TEST', client: 'Globe', event_date: '2026-12-17', venue: 'SMX Aura', event_type: '' };
  const h = P.agdReopenIntake(card);
  assert.ok(/name="venue" type="text" maxlength="200" value="SMX Aura"/.test(h), 'the typed venue stays');
  assert.ok(/name="event_type" type="text" maxlength="200" value=""/.test(h), 'a cleared field stays cleared');
  delete P.agdReopenDraft[card.id];
  assert.ok(/name="venue" type="text" maxlength="200" value="SMX"/.test(P.agdReopenIntake(card)), 'without a draft the Canvas value shows');
  const page = cuePage();
  assert.ok(page.includes('if (Object.keys(rpKeep).length) agdReopenDraft[id] = rpKeep; else delete agdReopenDraft[id];'), 'a confirmed save drops the draft');
});

test('IRO9 typing in a reopened card is kept as it happens, before any Save tap', () => {
  const page = cuePage();
  assert.ok(page.includes('data-reopen-edit data-id="\' + id + \'"'), 'the panel names its card');
  const at = page.indexOf("e.target.closest('[data-reopen-edit]')");
  assert.ok(at > 0 && page.lastIndexOf("document.addEventListener('input'", at) > at - 200, 'an input listener catches each keystroke');
  assert.ok(page.includes('(agdReopenDraft[did] = agdReopenDraft[did] || {})[e.target.name] = e.target.value;'), 'and stores it, cleared values too');
});

test('IRO10 typing done while a save is still out is kept after Canvas confirms the save', () => {
  const page = cuePage();
  assert.ok(page.includes("rpDraft[key] = rpSent[key] = rpPanel.querySelector"), 'the save remembers what it sent');
  assert.ok(page.includes("if (String(rpLater[k]).trim() !== rpSent[k]) rpKeep[k] = rpLater[k];"), 'only values typed after the send stay');
  const P = p1Page();
  const card = Object.assign(p1Card({ project_inquiry: P1.inquiry }, { agd: { agent: 'AS', draft_id: 'DRF-0051' }, r: { status: 'Reopened' } }), { kind: 'agentdraft' });
  P.call = (fn, args, ok) => ok(REO_READ);
  P.agdReopenDraft[card.id] = { client: 'Acme' };
  const h = P.agdReopenIntake(card);
  assert.ok(/name="client" type="text" maxlength="200" value="Acme"/.test(h) && /name="venue" type="text" maxlength="200" value="SMX"/.test(h), 'a kept field shows beside fresh Canvas values');
});
