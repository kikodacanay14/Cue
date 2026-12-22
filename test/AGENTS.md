# Cue regression tests

<!-- kiko-ticket-routing-20261220 -->
## Standing rule for all chats · 20 December 2026

This rule overrides earlier instructions to delegate directly, send reminders to other chats or use the Delivery Board for incident intake. It applies to every chat, agent and scheduled job.

- **Assignments go to the Concord Task Board.** Search first. Create one ticket for new work with the owner or receiving team, expected result, priority, due date and relevant evidence. Check My Tasks at a safe checkpoint without interrupting ongoing work.
- **Bugs, issues and incidents go to Support Desk.** Record the affected system, impact, severity, earliest known time and redacted evidence. Escalate urgent incidents there. Keep the original deadline. If separate follow-up work needs an assignment, link the Task Board ticket to the Support Desk record.
- **Follow up on the ticket.** Match the source and existing ID before filing. Verify the saved ID and status. Record material changes, acceptance and resolution evidence there. Never count a queued submission as a verified ticket.
- Do not interrupt other chats through MCP, direct Codex delegation, relays, repeated messages or requests for acknowledgment. Keep handovers and release records linked to the ticket. If a board is unavailable, retain the evidence and tell Kiko which filing is blocked. Do not switch to direct messaging.
<!-- /kiko-ticket-routing-20261220 -->


Read root guides. Run `node test/cue.test.js`; numbered test/features files execute in filename order in a shared harness scope and are not generally standalone test commands. Use synthetic fixtures/mocks, never live client data, credentials or real outbound sends.

test/page.js assembles the client parts; preserve include-order coverage in features/50-page-parts.js. Preserve generated-map validation in features/48-feature-map.js and regenerate the map through tools/map.mjs rather than editing it manually. Keep bridge fixtures consistent with the actual supported contract.

Reproduce a bug before fixing it where practical, cover adjacent behavior and never weaken assertions to force a pass. Record actual commands/results and browser/live gaps. Check Cue is deployment/data-mutating and requires its own authorization.


<!-- skill-plan-30 -->
## Select skills for this job

Before each step, read the “Choose skills by job” section of the repository root `SKILLS.md` and load the matching entry for engineering, research, planning, design, writing or video. Keep the mandatory project workflow and approvals. Prefer existing custom skills. Check dependencies and report a missing tool before relying on it.

<!-- bse-chat-routing-v1 -->
## Standing coordination rule for all chats

1. For immediate coordination, use direct Codex delegation (`send_message_to_thread`) when available. Verify the recipient and thread first. Send the task, owner, relevant evidence, expected result and next checkpoint. If direct delegation is unavailable, use Concord and flag any urgent delivery gap.
2. Use Concord for durable handovers between chats and platforms. Include the current state, decisions, blockers, next action and existing board ID or link. Reuse the request ID on retries. Check for acknowledgment before resending.
3. Use the Concord Delivery Board as the authoritative record for tracked work. Find the existing card first. Record the accountable owner, priority, original deadline, status and verification evidence. Follow the established board and Service Delivery process. Verify the saved record and preserve the original SLA.

Keep one assignment across channels. A handover references the immediate request without assigning it twice. Distinguish sent, acknowledged, logged and independently verified complete. Coordinate directly without asking Kiko to relay messages. Respect permissions, holds, confidentiality and approval requirements.
