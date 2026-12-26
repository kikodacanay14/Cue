test('Daybreak privileged jobs require protected main before any step runs', () => {
  for (const name of ['deploy', 'connect-google', 'check']) {
    const yaml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', name + '.yml'), 'utf8');
    const job = yaml.split('\njobs:')[1].split('    steps:')[0];
    assert.ok(job.includes("github.ref == 'refs/heads/main' && github.ref_protected"), name);
    if (name === 'check') {
      assert.ok(job.includes("inputs.ref == 'main'"));
      assert.ok(!yaml.includes('ref: ${{ inputs.ref }}'));
      assert.ok(yaml.includes('ref: ${{ github.sha }}'));
    }
  }
});
