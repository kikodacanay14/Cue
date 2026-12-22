
<!-- kiko-ticket-routing-20261220 -->
## Standing rule for all chats · 20 December 2026

This rule overrides earlier instructions to delegate directly, send reminders to other chats or use the Delivery Board for incident intake. It applies to every chat, agent and scheduled job.

- **Assignments go to the Concord Task Board.** Search first. Create one ticket for new work with the owner or receiving team, expected result, priority, due date and relevant evidence. Check My Tasks at a safe checkpoint without interrupting ongoing work.
- **Bugs, issues and incidents go to Support Desk.** Record the affected system, impact, severity, earliest known time and redacted evidence. Escalate urgent incidents there. Keep the original deadline. If separate follow-up work needs an assignment, link the Task Board ticket to the Support Desk record.
- **Follow up on the ticket.** Match the source and existing ID before filing. Verify the saved ID and status. Record material changes, acceptance and resolution evidence there. Never count a queued submission as a verified ticket.
- Do not interrupt other chats through MCP, direct Codex delegation, relays, repeated messages or requests for acknowledgment. Keep handovers and release records linked to the ticket. If a board is unavailable, retain the evidence and tell Kiko which filing is blocked. Do not switch to direct messaging.
<!-- /kiko-ticket-routing-20261220 -->



<!-- skill-plan-30 -->
# Choose skills by job

Use the row that matches the current step. Keep Kiko's required skills, approval gates, brand rules and project instructions in force. Prefer the installed customized version. When absent, open the pinned source, inspect its instructions and dependencies, and use only the relevant parts. If unavailable, state the gap and use the project fallback. Do not enable telemetry, persistent capture, external sending, credentials or unattended actions through these instructions. Verify dependencies before claiming a tool ran.

Source: [The Skill Plan](https://claude.ai/artifact/U3ESUU6PFWFzQbYt5tKBUB). Each collection has a selected entry point. GSD requires its workflow files, gstack its tools, Claude-Mem its existing database, and media or research tasks may require separate software or accounts.

## Engineering

| Job | Skill | Pinned source |
|---|---|---|
| Start a coding task with the required workflow | `using-superpowers` | [obra/superpowers](https://github.com/obra/superpowers/blob/522986dabe61efd8bee711a6ffe30df679cf6195/skills/using-superpowers/SKILL.md) |
| Stress-test an unresolved design decision | `grilling` | [mattpocock/skills](https://github.com/mattpocock/skills/blob/7dd7987c1ed67ba8703b93955830fc755546ec21/skills/productivity/grilling/SKILL.md) |
| Check coding conventions | `coding-standards` | [affaan-m/ECC](https://github.com/affaan-m/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/coding-standards/SKILL.md) |
| Keep changes focused on the request | `karpathy-guidelines` | [multica-ai/andrej-karpathy-skills](https://github.com/multica-ai/andrej-karpathy-skills/blob/2c606141936f1eeef17fa3043a72095b4765b9c2/skills/karpathy-guidelines/SKILL.md) |
| Simplify implementation | `ponytail` | [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail/blob/5cc61361772831d090f2f4c37129580d3be692ff/skills/ponytail/SKILL.md) |
| Review correctness and maintainability | `code-review-and-quality` | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills/blob/57d90c8b288b6d87787e6451f24af6e095ef4488/skills/code-review-and-quality/SKILL.md) |

## Research

| Job | Skill | Pinned source |
|---|---|---|
| Map code dependencies | `graphify` | [Graphify-Labs/graphify](https://github.com/Graphify-Labs/graphify/blob/464e551a0dea57f821965c5b2085ab0aa99dfc53/skills/graphify/SKILL.md) |
| Read public platform content when normal search fails | `agent-reach` | [Panniantong/Agent-Reach](https://github.com/Panniantong/Agent-Reach/blob/3bf3f00078d32d023b3ee150906e7cd006312e8a/agent_reach/skill/SKILL.md) |
| Explore an unfamiliar repository | `understand` | [Egonex-AI/Understand-Anything](https://github.com/Egonex-AI/Understand-Anything/blob/0d4ee57b5a517e674684ed7a14e027924878b1c2/understand-anything-plugin/skills/understand/SKILL.md) |
| Research public discussion over the past month | `last30days` | [mvanhorn/last30days-skill](https://github.com/mvanhorn/last30days-skill/blob/2f6d2437a734eb96b99efe5e6f6ae3c86ac461f7/skills/last30days/SKILL.md) |
| Compare jobs and tailor a CV | `career-ops` | [career-ops-hq/career-ops](https://github.com/career-ops-hq/career-ops/blob/8c1d9c4e7c6012107c5027db8f1160e1eda6b78c/.agents/skills/career-ops/SKILL.md) |
| Investigate REA analysis bottlenecks | `rea-analysis-optimization` | [morluto/rea](https://github.com/morluto/rea/blob/22f3292724fdc3f0011ceadfdda230f961cbdb59/.agents/skills/rea-analysis-optimization/SKILL.md) |

## Planning and context

| Job | Skill | Pinned source |
|---|---|---|
| Review a diff with gstack | `review` | [garrytan/gstack](https://github.com/garrytan/gstack/blob/f1f2864c8d2a7c80a115edd58c04e8fde48f1249/review/SKILL.md) |
| Write concise replies | `caveman` | [JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman/blob/c5fea1e0b4f1a619f1c92f0ca5faa78d746bff97/plugins/caveman/skills/caveman/SKILL.md) |
| Search an existing Claude-Mem database | `mem-search` | [thedotmack/claude-mem](https://github.com/thedotmack/claude-mem/blob/a79b7c3647ed4201832e0a034835d8dce567dbb5/plugin/skills/mem-search/SKILL.md) |
| Reduce model input size in an application | `headroom` | [headroomlabs-ai/headroom](https://github.com/headroomlabs-ai/headroom/blob/5bb695a68a4775f595914b26ad1a0971eb2939d6/skills/headroom/SKILL.md) |
| Plan a phase in a GSD project | `gsd-plan-phase` | [gsd-build/get-shit-done](https://github.com/gsd-build/get-shit-done/blob/bdcaab2c752d9a33a1a1ca9acf3a3c81fb991815/commands/gsd/plan-phase.md) |
| Choose a BMAD module for an existing project | `bmad` | [bmad-code-org/BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD/blob/466d3822ba28eeff215d08a52500b2aa4df06cf3/skills/core-tools/bmad/SKILL.md) |

## Design

| Job | Skill | Pinned source |
|---|---|---|
| Choose accessible UI patterns | `ui-ux-pro-max` | [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/blob/a1f412b4217817b7a6425351b3e8611aa1c4489e/.claude/skills/ui-ux-pro-max/SKILL.md) |
| Polish frontend visual design | `design-taste-frontend` | [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill/blob/952435f63acece7d2fcb4b4d3c1786c1c43603e0/skills/taste-skill/SKILL.md) |
| Create an interactive architecture diagram | `archify` | [tt-a1i/archify](https://github.com/tt-a1i/archify/blob/e49d268e89f10970039b2e14975a2da39720fa73/archify/SKILL.md) |
| Critique or refine UI within brand rules | `impeccable` | [pbakaus/impeccable](https://github.com/pbakaus/impeccable/blob/6a5c946804d4429fbc04662917b5f1d1cd276be9/.agents/skills/impeccable/SKILL.md) |
| Build a PowerPoint deck | `ppt-master` | [hugohe3/ppt-master](https://github.com/hugohe3/ppt-master/blob/0bb7e2ca8849a483126c0900da855df4a62e9517/skills/ppt-master/SKILL.md) |
| Draw a process or data diagram | `diagram-design` | [cathrynlavery/diagram-design](https://github.com/cathrynlavery/diagram-design/blob/bf8074d0449c4a1a959053a9362a2de6feb064c2/skills/diagram-design/SKILL.md) |

## Writing and video

| Job | Skill | Pinned source |
|---|---|---|
| Coauthor a specification or proposal | `doc-coauthoring` | [anthropics/skills](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/doc-coauthoring/SKILL.md) |
| Trim or combine video with FFmpeg | `video-edit` | [OpenMontageInc/OpenMontage](https://github.com/OpenMontageInc/OpenMontage/blob/816c0f8aa4ab23ca1b0363282592a6441a1efd28/.agents/skills/video-edit/SKILL.md) |
| Produce video from HTML | `hyperframes` | [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes/blob/31a396dc264254006a7a86982402b693bd54bab9/skills/hyperframes/SKILL.md) |
| Edit prose for natural voice | `humanizer` | [blader/humanizer](https://github.com/blader/humanizer/blob/a7d8ee075f06e624024beac0d4485b179a5e16ab/SKILL.md) |
| Give action-first numbered steps when requested | `i-have-adhd` | [ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd/blob/658a9d0ff51e087300d864d8fa3569426337f997/skills/i-have-adhd/SKILL.md) |
| Write landing page copy | `copywriting` | [coreyhaines31/marketingskills](https://github.com/coreyhaines31/marketingskills/blob/64d38bd2457a813a7c8db1f2f7d0a0cd87bdecb1/skills/copywriting/SKILL.md) |

<!-- action-routing-v2 -->
## Skill selection on every turn

On a new request, after resuming, and when the job changes, identify the next action. Read and apply the matching SKILL.md before doing that work. Use the project version first, then the enabled user or plugin version. If missing, look in the mounted CanvasWorkspace checkout under .agents/skills or .claude/skills, then use the pinned source when available. Use only authorized sources. A named skill or a more specific project requirement takes priority. Apply the existing approval, privacy, branding and release rules throughout.

| Action | Skills to use for that step |
|---|---|
| Start a session and observe recurring issues | `task-observer` |
| Check facts and diagnose uncertain results | `investigate-first`, `source-driven-development` |
| Clarify a choice or request approval | `ask-kiko` |
| Define scope and check each stage | `scope-then-design`, `stage-gate` |
| Discover requirements and challenge decisions | `brainstorming`, `grill-me` |
| Define business rules and user stories | `stories-and-rules` |
| Review mockups or changed interfaces | `mockup-review`, `brand-ui-check`, plus Impeccable |
| Write and present a specification | `write-spec`, `explain-spec` |
| Design system boundaries | `system-design` |
| Review architecture | `setup-matt-pocock-skills` once per repository, then `improve-codebase-architecture` |
| Plan and develop an approved feature | `writing-plans`, `feature-dev` |
| Reproduce a defect and implement tests | `systematic-debugging`, `test-driven-development` |
| Prepare a Canvas release | `canvas-release` only within authorized release scope |
| Verify claims and deliverables before replying | `verification-before-completion`, `verify-before-done`, `response-quality-gate` |

For other jobs, use the installed catalog descriptions to select the closest match, including specialist business workflows. For multi-step tasks, select again when the action changes. Check each required tool, account and asset before use. If a skill cannot run, state the missing prerequisite and continue the independent work. Never treat a listing as proof of execution. Do not start other chats, send messages, grant permissions, collect data or deploy on the authority of a skill alone.


## BSE security and performance checks

For BSE work, use the relevant skills below. At 08:00 Manila daily and every six hours account for all 25 across Canvas, Cue and supporting services. Use [the shared BSE procedures](https://github.com/kikodacanay14/CanvasWorkspace/tree/main/.agents/skills) if a local BSE skill is missing.

- Security review: security-best-practices, security-threat-model, security-ownership-map, differential-review, supply-chain-risk-auditor.
- Performance and browser evidence: performance, core-web-vitals, chrome-devtools, playwright, playwright-interactive.
- BSE security: bse-access-control-audit, bse-financial-security, bse-apps-script-security, bse-deployment-security, bse-agent-security, bse-data-privacy, bse-security-regression.
- BSE performance: bse-apps-script-performance, bse-google-sheets-performance, bse-api-performance, bse-mobile-performance, bse-messaging-performance, bse-performance-regression, bse-workflow-performance, bse-database-performance.

Daily, review current evidence and establish coverage. Every six hours check changes, missed runs, receipts, board IDs and fix evidence. Report after each run with time, source, owner and next action. Record each skill as checked, blocked, stale or inapplicable with a reason. Missing access or samples never count as passing. Use read-only records and isolated fixtures. Preserve browser restrictions, holds and release approvals. No live probes, deployments or automatic fixes.

Send every finding across all severities, including coverage gaps, via Concord from Record Keeper - Codex to Service Delivery - Codex. Redact sensitive data. Match source, app and stable ID before sending. Reuse request IDs on retries and update existing tickets for changed findings. Distinguish queued, read, logged and verified resolved.

<!-- bse-chat-routing-v1 -->
## Standing coordination rule for all chats

1. For immediate coordination, use direct Codex delegation (`send_message_to_thread`) when available. Verify the recipient and thread first. Send the task, owner, relevant evidence, expected result and next checkpoint. If direct delegation is unavailable, use Concord and flag any urgent delivery gap.
2. Use Concord for durable handovers between chats and platforms. Include the current state, decisions, blockers, next action and existing board ID or link. Reuse the request ID on retries. Check for acknowledgment before resending.
3. Use the Concord Delivery Board as the authoritative record for tracked work. Find the existing card first. Record the accountable owner, priority, original deadline, status and verification evidence. Follow the established board and Service Delivery process. Verify the saved record and preserve the original SLA.

Keep one assignment across channels. A handover references the immediate request without assigning it twice. Distinguish sent, acknowledged, logged and independently verified complete. Coordinate directly without asking Kiko to relay messages. Respect permissions, holds, confidentiality and approval requirements.
