---
name: "mockup-review"
description: "Use inside scope-then-design after user stories are written — makes polished, brand-locked mockups of every screen a story shows, gets Kiko's approval screen by screen, and saves the approved versions so the build copies them exactly."
---

# Mockup review

Kiko asked for this on 29 Oct 2026: polished mockups from the start, one uniform Blank Space look across everything,
shown to him before anything is built.

## Brand lock

- Use only the approved Blank Space brand system: its colors, fonts, spacing and components. Never improvise a color,
  font or component.
- The canonical brand system is the **Blank Space Events** design system:
  https://claude.ai/artifact/4sHJEJj9Nin3eyh1bUgyo8, v2.0. Read its `project/README.md` and `project/tokens.json`
  before every mockup; take every color, font, spacing and radius from there.
- Colour roles and fonts live in one place: the "Brand lock for Canvas and Cue screens" section of `scope-then-design`
  (Kiko made the live Canvas look the official brand on 5 Nov 2026). Follow that table. Do not copy palette values or
  font names into this skill; where this skill and that table disagree, the table wins.
- Keep the design system's own rules: one highlight per view, the spectrum gradient only for heroes and covers, never
  yellow on white, and the required font credit.
- Load `frontend-design` for craft, and tell it the brand lock overrides its own style choices.

## Before drawing anything

1. **Source table first.** Write a table to the mockup folder with three columns: the part of the screen, where it comes from (a source file, a spec section, the Legacy Canvas form, or Kiko's message), and "own idea" for any part with no source. Read Kiko's uploaded specs and the live app's code for the screen before filling it in. A part marked "own idea" is shown to Kiko as Claude's suggestion and is never drawn in silently. stage-gate stops a mockup phase whose folder has no source table (observations 0106 and 0105; drawing from a handover without reading the sources happened twice).
2. **Logo.** Copy the app's logo verbatim from the live code or the named logo file, and record where its approval came from (date and Kiko's message). A concept image is not an approval (observation 0077).
3. **Existing app.** When the screen belongs to an app that is already live, start from that app's live stylesheet and components. Where the live look differs from the Brand lock, list each difference for Kiko instead of choosing one silently (observation 0034: Kiko judges a mockup against the app as it looks today).
4. **Full sources.** When a source is listed to find gaps, read it in full and count its entries before calling anything missing (observation 0032).
5. **Earlier mockups.** Search the mockup folders and earlier preview files for the same screen or card name, and read the README approval lines beside them. List each hit in the source table as "earlier mockup, approved on <date>", or write "none found, searched <where>". A control that exists in the live code stays in the mockup unless the source table says why it was removed (KKD observation 0064).

## What to make

- **One screen, no flow** (a card, a form, a page): a polished image.
- **A process across several steps** (sign-up, pay, approve, sign): a clickable HTML mockup that walks through every
  step.
- Every screen shows its real states: filled, empty, loading, error, and phone width. Use realistic Blank Space
  examples (real-looking project names, amounts in ₱), never lorem ipsum.
- Label each screen with its story ID.
- When the ask is to see or edit something ("show X in Admin", "let me edit X"), the mockup is the working screen (filter, list, viewer, edit state) built from the real data and real assets, not a document or review list about it (observation 0032).

## Showing Kiko

1. Publish clickable mockups as a private page; send images in the chat.
2. Ask one question per screen with `ask-kiko`: "A. Approve / B. Change (tell me what) / C. Drop this screen".
3. Kiko is the only reviewer. Approval is per screen.
4. A changed screen goes back to him; never treat a change request as approval.
5. Before the turn ends, undo any zoom, hidden header or injected style used for checking, or reload the page. Kiko sees the pane as you left it. Do the checking in a background tab where you can (KKD observation 0064).

## Saving

- Save each approved screen in CanvasWorkspace at `docs/mockups/<story-id>/` with the date and "Approved by Kiko".
- Link the folder from the story card on the Feature Board.
- The approved mockup becomes part of the story's acceptance criteria: the built screen must match it.
- A change after approval goes through this review again.