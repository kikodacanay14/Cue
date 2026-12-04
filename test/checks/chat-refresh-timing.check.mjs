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
      const marker = 'Private Cue timing check ' + Date.now();
      await sender.locator('#box').fill(marker);
      const start = Date.now();
      await sender.locator('#send').click();
      const message = reader.getByText(marker, { exact: true });
      await message.first().waitFor({ state: 'visible', timeout: 90000 });
      console.log('Send to visible: ' + (Date.now() - start) + ' ms');
    } finally { await reader.close(); }
  }}]
};
