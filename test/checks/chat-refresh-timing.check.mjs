export default {
  name: 'Current Cue private two-window message timing',
  steps: [{ title: 'Timing a General message across two browser windows', run: async h => {
    const sender = h.page();
    const reader = await h.openCuePage();
    try {
      for (const page of [sender, reader]) {
        await page.locator('[data-general]').first().click();
        await page.locator('#box').waitFor({ state: 'visible' });
      }
      for (let trial = 1; trial <= 3; trial++) {
        const marker = 'Hello Cue, private timing sample ' + Date.now();
        await sender.locator('#box').fill(marker);
        const start = Date.now();
        await sender.locator('#send').click();
        const message = reader.locator('#msgs .msg.me').filter({ hasText: marker });
        await message.first().waitFor({ state: 'visible', timeout: 90000 });
        console.log('Trial ' + trial + ' send to visible: ' + (Date.now() - start) + ' ms');
        if (await message.count() !== 1) throw new Error('Duplicate test message');
      }
    } finally { await reader.close(); }
  }}]
};
