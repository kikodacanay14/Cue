import { writeFileSync } from 'node:fs';
export default {
  name: 'Read-only Likha RFP thread review',
  steps: [{
    title: 'Review sent requests and replies for AMI Group Likha',
    async run(h) {
      const prompt = 'Use Gmail read tools only. Find sent RFPs and matching replies for AMI Group Likha 2.0 (Project 095). Read the threads. Identify the requested deliverables, supplier organizations who replied, and verifiable pending replies. Distinguish intake, drafts and mailbox tests. Exclude unrelated projects. List missing evidence. Only return business findings, without addresses, IDs, keys, links or private contact details. Do not draft, write, send or schedule anything.';
      const response = await h.door('check_call', {fn: 'cueSend', args: [prompt, [], 'chat']});
      if (!response.ok || !response.result?.reply) throw new Error('Cue returned no chat answer');
      writeFileSync('check-out/likha-review.txt', response.result.reply.replace(/[\w.+-]+@[\w.-]+/g, '[email omitted]'));
    }
  }]
};
