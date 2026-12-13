export default {
  offlineChat: true,
  name: 'Current Cue private two-window fallback timing',
  steps: [{ title: 'Timing a General message across two browser windows', run: async h => {
    const sender = h.page();
    const reader = await h.openCuePage('reader');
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
        const visible = Date.now();
        const deadline = Date.now() + 120000;
        while (!h.samples.has(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve,100));
        const trace = h.samples.get(marker);
        if (!trace?.saved || !trace.aiEnd) throw new Error('Missing server timing');
        const hit = h.readerEvents.find(event => event.markers.includes(marker));
        if (!hit) throw new Error('Receiving request was not measured');
        console.log('RECEIVER ' + JSON.stringify({trial, fn:hit.fn, requestStartMinusSave:hit.start-trace.saved, request:hit.end-hit.start, render:visible-hit.end}));
        console.log('SAMPLE ' + JSON.stringify({trial, sendToSave:trace.saved-start, saveToVisible:visible-trace.saved,
          ai:trace.aiEnd-trace.aiStart, aiBeforeSave:trace.aiEnd<=trace.saved, sendToVisible:visible-start}));
        if (await message.count() !== 1) throw new Error('Duplicate test message');
      }
    } finally { await reader.close(); }
  }}]
};
