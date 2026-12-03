// Part of test/cue.test.js. Feature: MOBILE-BACK-2026-11-18 (Kiko 18 Nov 2026 02:20Z, phone screenshot: "In mobile there is no way to go
// back to the left panel. There should be a button here that does that"). Two causes: no back control on a narrow screen, and every
// pane icon drew nothing because IndexPages.html declared a second `var IC` in the same script, replacing the viewer's icon set.
const MB_PAGE = require(path.join(__dirname, 'page.js')).cuePage();
test('MB1 the page script declares the icon set IC once, and it holds the back, close and chevron icons', () => {
  deq((MB_PAGE.match(/\bvar IC = \{/g) || []).length, 1, 'one var IC in the joined script');
  const viewer = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexViewer.html'), 'utf8');
  ['back', 'x', 'chev', 'search', 'more', 'reply'].forEach(k => assert.ok(new RegExp('\\n    ' + k + ": '<").test(viewer), 'IC.' + k));
  assert.ok(/var CH_IC = \{ mail:/.test(MB_PAGE) && !/\bIC\.(mail|sms|app)\b/.test(MB_PAGE.replace(/CH_IC\./g, '')), 'channel icons renamed CH_IC');
});
test('MB2 CUE-NO-CRUMB-2026-12-03: no breadcrumb; a channel and General start with a phone-only "Channels" button that goes back to the list', () => {
  const th = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexThreads.html'), 'utf8');
  assert.ok(th.includes(`var back = '<button type="button" class="pane-back ph" data-p="pane" aria-label="Back to channels">' + icon('back') + 'Channels</button>';`));
  assert.ok(th.includes(`if (!it) h = back;`) && th.includes(`h = back + '<span class="crumb"><span class="t"`), 'a channel header starts with it');
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexStyle.html'), 'utf8');
  assert.ok(/\n  body \.pane-back\.ph \{ display:none; \}\n  @media \(max-width: 640px\) \{ body:not\(\.bar-in-canvas\) \.pane-back\.ph \{ display:inline-flex; \} #general nav \.crumb \{ display:none; \} \}/.test(css), 'shown on a phone only, never inside Canvas');
  assert.ok(css.indexOf('body .pane-back.ph { display:none; }') > css.indexOf('body.cue-stream .pane-back { display:inline-flex; }'), 'comes after the stream rule, so it wins');
  const viewer = fs.readFileSync(path.join(__dirname, '..', 'src', 'IndexViewer.html'), 'utf8');
  assert.ok(viewer.includes("if (p === 'pane') return showList();") && viewer.includes("$('gen-back').onclick = showList;"), 'back shows the list');
});
