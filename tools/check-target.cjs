module.exports = function checkTarget(live, env) {
  const scriptId = String(env.CUE_CHECK_SCRIPT_ID || '').trim();
  const account = String(env.CUE_CHECK_ACCOUNT || '').trim().toLowerCase();
  if (!/^[a-zA-Z0-9_-]{30,150}$/.test(scriptId) || scriptId === live.scriptId ||
      !/^[^@\s]+@[^@\s]+$/.test(account) || account === String(live.account).trim().toLowerCase()) {
    throw new Error('Configure an isolated Cue check script and test account before running checks.');
  }
  return {scriptId, account};
};
