# Cue application source

Read root guides first. Apps Script files share globals. Index.html assembles IndexStyle, IndexChat, IndexViewer, IndexThreads, IndexPages and IndexCards in that order; client parts share one JavaScript scope. Preserve include order, exposed handlers and cross-part state; check the assembled page, not isolated snippets.

Read both sides of a changed Canvas bridge contract and update matching fixtures/schema version only when justified. Retain exact approval, send, deduplication and signing boundaries, including narrowly documented automatic exceptions; do not generalize them. Apply verified BSE rules and rule-ID references from ../docs/business-rules.md. Never exercise real sends or production writes as a regression check.


<!-- skill-plan-30 -->
## Select skills for this job

Before each step, read the “Choose skills by job” section of the repository root `SKILLS.md` and load the matching entry for engineering, research, planning, design, writing or video. Keep the mandatory project workflow and approvals. Prefer existing custom skills. Check dependencies and report a missing tool before relying on it.

<!-- bse-chat-routing-v1 -->
## Standing coordination rule for all chats

1. For immediate coordination, use direct Codex delegation (`send_message_to_thread`) when available. Verify the recipient and thread first. Send the task, owner, relevant evidence, expected result and next checkpoint. If direct delegation is unavailable, use Concord and flag any urgent delivery gap.
2. Use Concord for durable handovers between chats and platforms. Include the current state, decisions, blockers, next action and existing board ID or link. Reuse the request ID on retries. Check for acknowledgment before resending.
3. Use the Concord Delivery Board as the authoritative record for tracked work. Find the existing card first. Record the accountable owner, priority, original deadline, status and verification evidence. Follow the established board and Service Delivery process. Verify the saved record and preserve the original SLA.

Keep one assignment across channels. A handover references the immediate request without assigning it twice. Distinguish sent, acknowledged, logged and independently verified complete. Coordinate directly without asking Kiko to relay messages. Respect permissions, holds, confidentiality and approval requirements.
