// Base check for a live Cue deploy (Kiko, 25 Nov 2026, decision card "Yes, draft the guard"; task-observer observation 0110).
// On 18 Nov 2026 two releases got Kiko's go a minute apart. The second, built on Version 267, ran after the first had gone
// live as Version 268, and would have shipped Version 269 without it, because deploy.mjs compares files, not history.
// A live deploy therefore names the Version it was built on (workflow input base_version), and stops if live has moved on.
// check, preview and test never move the live deployment, so they are not checked.
function baseGuard(mode, live, base) {
  if (mode !== 'deploy') return '';
  const b = String(base == null ? '' : base).trim();
  if (!/^\d+$/.test(b)) return 'give base_version: the live Version this release was built on (mode=check prints it)';
  if (Number(b) !== Number(live)) return `live is Version ${live || '(head)'}, but this release was built on Version ${b}. ` +
    'Another release went live since: rebuild on what is live and run mode=check first.';
  return '';
}

// Ship (Kiko 2 Dec 2026, CON-DEP-01). R-DEP-2 (BSE-M-1491) says Kiko's Approve is the production yes, but GitHub never lets a
// PR's author approve it and chats open PRs as kikodacanay14. Kiko chose (02:30Z) that his yes is a "ship" comment he types
// himself; a chat's comment carries the GitHub App it came through (performed_via_github_app) and does not count. R-DEP-1
// (BSE-M-1490): live deploys only from main, so the PR must be merged to main. Returns '' to deploy, else why not.
const KIKO_ = 'kikodacanay14';
const isShip = body => String(body == null ? '' : body).trim().replace(/[.!]+$/, '').trim().toLowerCase() === 'ship';
function shipGuard(c, pr) {
  if (!isShip(c.body)) return 'not a ship comment';
  if (!c.isPr) return 'not a pull request';
  if (c.login !== KIKO_ || c.app) return 'only ship typed by Kiko himself in GitHub counts (a chat cannot ship)';
  if (!pr || !pr.merged || pr.base !== 'main') return 'this pull request is not merged to main yet';
  return '';
}
// Main-only deploys are cumulative (Kiko 02:32Z: what was merged before ships too), so a ship whose merge commit is already in
// the live Version would move live backwards or redo it: stop instead.
function shipBaseGuard(alreadyLive) {
  return alreadyLive ? 'this change is already live (live includes its merge commit); nothing to ship' : '';
}
module.exports = { baseGuard, shipGuard, shipBaseGuard, isShip };
