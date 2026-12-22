---
name: "scope-then-design"
description: "Use at the start of any new task, feature, build or project for Canvas, Cue or Blank Space work, or when picking the next item from the Feature Board backlog — runs backlog pick, discovery, stress-test, stories and rules, mockups, spec and design, and plan in order, with a quality gate after each phase and Kiko's approval before any code."
---

# Scope then design

One entry point for turning an ask into an approved design before anything is built, then building and testing it. It chains skills that already exist; it adds no new tooling. Kiko asked for it on 27 Oct 2026 ("a more structured way of defining requirements and understanding of the asks. Structurally design solutions before coding and implementing").

Extended on 29 Oct 2026 at Kiko's request: epics and user stories on the Feature Board, business rules confirmed before building, polished brand-locked mockups he approves screen by screen, plain-language spec explanations, a quality gate after every phase, and clear question cards so he always knows what is being asked.

Extended again on 29 Oct 2026 at Kiko's request: the `frontend-design` skill is loaded directly for every screen (Phases 4 and 6), and the fonts for Canvas and Cue are fixed in "Brand lock" below.

Extended on 3 Nov 2026 at Kiko's request: assumptions instead of question floods, a file written at every phase, a Definition of Done record per ask, brand and voice checks on screens, and a build-and-test phase.

Extended on 5 Nov 2026 at Kiko's request: every screen is checked against the Brand Guidelines with `brand-ui-check` (Phases 4 and 8).

Extended on 7 Nov 2026 at Kiko's request: every build that changes something a person sees runs `brand-ui-check` in its Post-deploy mode, and a deploy is not done without its report.

Canonical copy: `kikodacanay14/bse-apps/.agents/skills/scope-then-design/SKILL.md` (Kiko, 17 Dec 2026). Every other copy (CanvasWorkspace, Cue, Kiko's Claude account, Codex) mirrors it. Change the canonical copy first, then the others.

## Where it applies

- A new task, feature, build or project in Canvas, Cue or Blank Space operations.
- Not for: a quick question, a bug with a known cause, or work whose spec Kiko has already approved (go to Resume).

## Triage first (Kiko, 25 Nov 2026, ADR-0257)

Before Phase 0 or 1, set the ask's type (rules R-TRI1 to R-TRI12 in CanvasWorkspace `docs/business-rules.md`). Kiko's
definitions, 25 Nov 2026 02:55:07Z:

- **Bug**: "an expected action that was deployed in Production does not operate like how it should be". Not for this skill.
  Set `type` Bug and `severity` P1/P2/P3 (P1: money, a client, crew or an event is blocked, or data is lost or wrong, and Kiko
  is told at once; P2: wrong with a workaround; P3: cosmetic). Start it in For Development and fix it end to end without
  asking (answer 2 = A).
- **Incident**: "an unplanned service disruption". Not for this skill. Set `type` Incident, tell Kiko at once, roll back to
  the last good Version through the normal deploy steps, then log the cause as a Bug card (R-TRI10).
- **Feature**: "an expected action is not what the build was made to do", including "works as built but wanted different" and
  anything that needs a new rule. Set `type` Feature, start it in For Scope Definition and Design, and run every phase below. A
  new rule always goes to Kiko as a yes/no.
- Plain tasks (record a payment, send a file, answer a question) are not triaged and get no card.

## Resume first

Before Phase 1, look for this ask's existing spec, design or plan: the repo's `work-board.md` row, `handoffs/`, the project files, open branches (`git for-each-ref --sort=-committerdate refs/remotes`). Skip every phase whose output Kiko already approved, and start at the first one he has not. Never re-ask an answered question. Carry every answer Kiko already gave forward as settled. Before telling Kiko an item is new, not built, in testing or not possible, search the trackers (Feature Board, `work-board.md`, `deploy-queue.md`, release notes, PRs) and the live branch, and cite what you found (observations 0023 and 0043).

## Size the work first (Kiko, 29 Oct 2026: scale the checking to the size of the job)

Before Phase 1, name the size in one line and follow it:

| Size | What counts | Phases | Stage gate |
|---|---|---|---|
| **Small** | One page or one function, a wording, layout or bug fix, no new rule, no change to money, data or sheets | Discovery (short) and Plan. A screen change gets one mockup image and one brand check | Once, at the end, by the same Claude |
| **Medium** | Several screens or one sheet, no money or new rule | Every phase | After each phase, by the same Claude |
| **Large** | A new feature or flow, money, payments, new or changed rules, the bridge, several sheets, or anything for clients, crew or suppliers | Every phase | After each phase, in a separate agent |

Anything that touches money, a rule, people's data or a send to someone outside BSE is never Small. When unsure, take the bigger size. Kiko can change the size at any time.

## Always, in every phase

- Every question to Kiko goes through `ask-kiko` (question card at the end of the reply). Never bury a question in a long reply.
- Assumptions first. Where the sources or Kiko's answers leave a gap, state it as an assumption ("I'm assuming X, Y, Z: strike any that are wrong") rather than a question. Ask only what no assumption can settle, and never ask what Kiko already answered. Kiko's strikes and answers are recorded in the spec folder so later phases do not re-ask them.
- Run `stage-gate` as the size says. A **Stopped** gate means the next phase does not start. The gate checks that the phase's file exists and, from Phase 8, that the tests pass and `brand-ui-check` is clean; it checks the file, not just the reply.
- Every output is written to a file before the phase stops: the Feature Board, `work-board.md`, the spec file or `docs/`. Never only to chat. A phase is not complete until its file exists at its path.
- Caveman mode, if on, applies to chat replies only. Spec, design, mockup and any other file text is written in full sentences.

## Brand lock for Canvas and Cue screens

Every screen, mockup and component in Canvas, Cue and the Feature Board uses the Blank Space Events design system (https://claude.ai/artifact/4sHJEJj9Nin3eyh1bUgyo8) and Brand Guidelines v2.0: its colour tokens, colour roles, spacing, radii, alignment rules and the fonts below. On 5 Nov 2026 Kiko made the live Canvas look (the 11 Oct "Website look" in Brand.html §13) the official brand, so the design system and Brand.html now agree. When `frontend-design` pushes for a distinctive look, the brand wins: use its judgement for layout, hierarchy and restraint, never to pick new colours or new fonts.

Voice: copy on screens and in emails or messages Canvas or Cue send follows the Blank Space voice set in the brand-voice guidelines (`brand-voice:brand-voice-enforcement`). Where the voice is not yet generated, use the wording already in Canvas and flag the gap as an assumption.

Brand check: `anthropic-skills:brand-ui-check` tests each rendered screen for field alignment, font styling, header colours, table fit and link anchors. It reports; it does not fix.

### Colour roles

Use the role, not the raw colour: selected menu item yellow #F4F12C with ink #16151B text; primary action ink #16151B with white text, blue #2810DC on hover; links, focus and selected tabs blue #2810DC; headings and table headers purple #23006F; menu rail purple #23006F; status always with words (good #1E7A46 on #E5F3EA, warn #8A5300 on #FBF0D9, crit #B3261E on #FBE9E7, info #2810DC on #ECEAFD). Pink #F000AA, yellow and orange #F06A25 are decoration only. Page ground lavender #F6F2FC, cards white, lines #E3DDD0.

### Fonts

| Role | Font | Where | Rules |
|---|---|---|---|
| Display | Archivo Black | The Home greeting, announcements, document covers | Display moments only, one per screen. Never on buttons, labels, tables, forms or body text. |
| UI and body | DM Sans | Everything else: page titles, navigation, buttons, labels, forms, tables, cards, messages | Page title 34px/400; section headers 16px/700 purple; body 14px at 400 to 500; labels and buttons 700. Nothing smaller than 12px. |
| Numbers, money, IDs | DM Sans with `font-variant-numeric: tabular-nums` | Amounts, CE lines, quantities, Project IDs (S-25506500TR), REQ/SCP/ENT IDs | Money, counts and percents centred; short columns and headers centred; cells middle-aligned (Kiko's table rules, 29 and 30 Oct 2026; observation 0063). Canvas and Cue screens stay on DM Sans (Kiko, 17 Nov 2026). A newer design document that names other fonts does not replace this table unless Kiko says so (observation 0073). |
| Print and patterns only | Steagal, Steagal Rough | Kept in the design system for print pieces and pattern artwork | Never on Canvas, Cue or Feature Board screens. Where Steagal appears, keep the credit "Fonts by OnlineWebFonts.com (CC BY 4.0)". |

Fallback stacks: display `"Archivo Black", "DM Sans", system-ui, sans-serif`; UI `"DM Sans", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`.

Loading:

- DM Sans and Archivo Black: Google Fonts link in the page head (Canvas is an Apps Script HtmlService app; Google Fonts loads there), or the files in the design system's `fonts/` folder.
- Emails: email clients do not load web fonts, so email HTML uses `'DM Sans', Arial, Helvetica, sans-serif` and is checked as it renders in Arial.
- Cue: any screen Cue renders itself (web view, approval page, email) follows the same table. Text Cue sends into ChatGPT or Claude cannot carry fonts; there only the wording and structure apply.
- Cue emails follow Kiko's BSE Message Templates Revised Google Doc (approved 6 Nov 2026): one banner layout for every audience, used as the image files in the design system Email group (client cyan #55D7E5 with black logo, supplier orange #CD5023 and crew magenta #B00C98 with white logo). Body white, 600px, 15px/1.55 ink. Action button: yellow #E9D151 pill, bold ink text, label from the doc, linking to the recipient's authorised Canvas record. "Step into Canvas": bold magenta #B00C98 link. Wording, subjects, variables and sign-offs come from the doc exactly.

### Patterns

Kiko, 5 Nov 2026: keep the patterns. The disc texture stays in the empty lower part of the menu rail, the diamond row stays in document headers, and the email banner keeps its planned diamond-and-orbit pattern. Reading surfaces (menu items, page header, tables, forms, windows) stay solid: no pattern behind text.

Adding or replacing a font or colour is Kiko's decision. Ask with `ask-kiko`.

## Phases

Each phase names the skill to load. Load it by the name the session's skill listing shows (for example `superpowers:brainstorming` in Claude Code, a plugin-prefixed name such as `frontend-design:frontend-design` in claude.ai). If a skill is not installed, do that phase by hand with the same output.

### Phase 0: Backlog pick (only when Kiko asks what to work on next)

Source: the Feature Board's Backlog column. Kiko is the product manager and picks by need. Claude never picks. Rank up to four candidates and present them as one `ask-kiko` card: for each, the business need it meets, what it unblocks, its size (small, medium, large), and anything it waits on. Recommend one. Move the chosen card to "For Scope Definition and Design" and start Phase 1.

### Phase 1: Discovery

Skill: brainstorming (superpowers). Read the sources in Kiko's order first: canonical docs, master tracker, approved specs, Drive files, code, then the conversation. Then reply with:

1. **What I understand**: the objective in two sentences.
2. **Assumptions**: the gaps the sources do not settle, each stated as an assumption Kiko can strike.
3. **Open questions**: only what no assumption can settle, at most five, each in a question card.
4. **Proposed Definition of Done**: a checklist of what the finished work must include.

Write the output to the spec folder file for this ask (see Phase 5). Stop. Wait for Kiko's answers and strikes.

### Phase 2: Stress-test

Skill: grill-me. Run it on Kiko's answers and struck assumptions to surface gaps and conflicts. Ask only what changes the design, batched in one message, and skip anything already answered. Write the result to the same file. Stop until answered.

### Phase 3: Stories and rules

Skill: stories-and-rules. Break the ask into Epics and User Stories on the Feature Board, and pull every business rule into the Rules register as Waiting for Kiko. Stop until every rule a story needs is Approved or Kiko has dropped it.

### Phase 4: Mockups

Skills: frontend-design (load it directly, every time), then mockup-review if it is installed. Check each mockup against the brand with `design:design-system` (colour, type and spacing from the Brand lock table), check copy against the brand voice with `brand-voice:brand-voice-enforcement`, and run `anthropic-skills:brand-ui-check` on each rendered mockup at the three default widths. Follow frontend-design's two passes: write a short design plan (colour from the brand tokens, type from the Brand lock table, layout, principles), check it against the brief, then build. Polished, brand-locked mockups of every screen the stories show: images for single screens, clickable HTML for processes. Use real Blank Space content (real project names, ID formats, peso amounts) rather than filler. Take a screenshot and critique each screen before showing it. Save the mockups, the brand-check report and the brand-voice result to the spec folder. Kiko approves each screen. Skip only when no story shows anything to a person.

### Phase 5: Spec

Skill: write-spec (product-management). Write the requirements, scope and out-of-scope, and acceptance criteria tied to the story IDs and approved mockups. Before writing, read `work-board.md` in CanvasWorkspace and follow its rules (overlap check, add the card). Save the spec where the repo's CLAUDE.md says specs live (Cue: `canvas-integration/specs/` in the project files; handoffs between Cue and Canvas: `handoffs/` in CanvasWorkspace). If no location is named, ask Kiko once.

Present it to Kiko with explain-spec, then stop. Kiko approves the spec before any build.

### Phase 6: Design

Skill: system-design (engineering), plus frontend-design and ui-consistency:design for anything the end user sees. Record the components, data flow, bridge calls, data each part reads and writes, and the decisions with their trade-offs. For screens, record the type scale and font loading from the Brand lock. Put the design in the spec file or next to it, never only in chat.

Present it with explain-spec. Stop. Kiko approves the design.

The approval card for scope and design is its own card, asked once both are final, and says what the yes covers:
"Approve this scope and design? Yes = Claude builds, tests, merges and ships it live without asking again" (Kiko's
8 Nov 2026 rule in CanvasWorkspace CLAUDE.md "Deploying", confirmed by Kiko on a card 17 Nov 2026). Only a yes to that
card starts the build. A yes to any earlier question (one design option, one numbered question) does not
(observations 0090, 0092).

### Phase 7: Plan

Skill: writing-plans (superpowers). Turn the approved design into ordered tasks with IDs and dependencies in the project's tracker. Move each ready story to "For Development". Then hand off to Phase 8.

### Phase 8: Build and test

Run in Claude Code on Kiko's PC. Skills: ponytail (minimal-change edits, after-reply summaries), then the build workflow already in the repo's CLAUDE.md. Build one task at a time in dependency order; each task's output is written to the tracker and the spec before the next task starts.

Test the build with `engineering:testing-strategy` for the test plan and coverage, and `agent-protocols:browser-testing-with-devtools` for every screen. Run `anthropic-skills:brand-ui-check` in its Post-deploy mode on every changed screen, window, email or rendering function, on the repo render at all three widths, and link its report in the PR. Any fail is fixed in the build and re-checked. A deploy without a linked brand-check report is not done, whatever the size of the ask. A task is not done until its tests pass, its brand check is clean, and its acceptance criteria in the spec are checked off, with `anthropic-skills:verify-before-done` run before any "done" claim. Failures are debugged in the build, not handed back to Kiko unless a decision is needed. Record the results in the tracker and the Definition of Done record.

### Definition of Done record

One file per ask in the spec folder, updated at every phase: task ID and title, objective and scope, decisions with trade-offs, assumptions and Kiko's answers to them, acceptance criteria, brand-check result, dependencies, artifact or PR, verification performed and result, known limitations, unresolved risks, completion date, next-task handoff. Chat messages alone do not count as documentation.

## Rules this skill carries (all are Kiko's own)

- No code before Kiko approves the spec (Cue CLAUDE.md, "Working style").
- Kiko's yes to the scope-and-design approval card covers build, test, merge and live deploy (8 Nov 2026 rule,
  confirmed 17 Nov 2026). The older 3 Nov rule that every build waits for a separate yes is superseded.
- Discovery answer first, deliverable after his answers (Kiko's account preferences).
- Never invent a new rule, guard or block; ask Kiko yes/no first (CanvasWorkspace CLAUDE.md, "Never").
- Durable outputs go to shared files that Claude and ChatGPT/Codex both read, not chat.
- Questions to Kiko are question cards: headline, plain meaning, why it matters, options with pros and cons, recommendation (Kiko, 29 Oct 2026).
- Stop on big problems, note small ones (Kiko's choice for the stage gate, 29 Oct 2026).
- All UI uses the Blank Space design system and the Brand lock fonts; frontend-design is loaded for every screen (Kiko, 29 Oct 2026).
- List assumptions rather than asking many questions; do not repeat answered questions (Kiko's account preferences, 3 Nov 2026).
- Every build that changes what a person sees gets a brand-ui-check report before its deploy is done (Kiko, 7 Nov 2026).

## For ChatGPT and Codex

They cannot load Claude skills. `AGENTS.md` at the repo root points them to this file; they follow the phases by hand, including the Brand lock table and the brand-ui-check steps.