/* ---------- ZAP-BRIDGE-DRAFT-2026-10-20 (Claude, for Kiko's review; not in src/, not released, not deployed) ----------
 * The one way Zapier reaches Canvas. Same shape as acctBridge: a library entry the main app exposes to a small web app
 * (doPost) that holds no logic of its own. Checked against live V178 src/Code.gs.
 *
 * - Every request is signed: HMAC-SHA256(ZAD_SECRET, ts + "." + body). Secret in this project's Script Properties only.
 * - Refuses when a Google user is signed in, so it only answers the library path, never the Workspace page.
 * - Runs as the identity in Script Property ZAD_ACT_AS, the way acctBridge runs as the Accountant. So the app's own checks
 *   (hasFullAccess_, requireOwner_, project-done locks) still apply to every call. Reviewed recommendation (05:13Z; not yet approved): a dedicated identity
 *   (zapier-bridge@blankspaceevent.com), never Kiko. It must be a Users-tab Manager row: Manager is the lowest Canvas role
 *   that addProject, addRequirementLines and updateCeSaveSteps accept. A Manager row opens every page and can change roles,
 *   so the restriction to the actions below comes from this bridge (signature + ZB_ACTIONS_), not from the role. Keep
 *   the address a sheet row with no Google account behind it, so nobody can sign in as it.
 * - Only the actions in ZB_ACTIONS_ run, with strict arguments. Nothing sets project status, files a CE, changes the
 *   active CE, awards, books, pays, or deletes. Status stays a person's decision in Canvas.
 *   One exception (CUE-EXPENSE-2026-10-21): record_expense, for one expense Kiko approved on Cue's card, may add its supplier
 *   entry, award it when the scope has no award yet, and record the payment Kiko already made. It never moves an award.
  },
 *   CUE-SUPPLIER-2026-10-21: register_supplier adds one NEW supplier Kiko approved on Cue's card (row, contacts, accreditation
 *   row); it never edits or deletes an existing supplier and never sets Accreditation Status or a verification column.
 * - A durable ledger (sheet in ZAD_LEDGER_ID, tab "_Zap Commands") keyed by command_id. Replays return the stored
 *   answer. add_project is also keyed by intake_key, so one inquiry arriving by Gmail and by HubSpot makes one project.
 * - A write whose outcome is unknown is recorded Uncertain. Retries reconcile first; non-idempotent writes
 *   (addRequirementLines) never auto-retry and go to manual review.
 *
 * Request:  { command_id, task_id, action, project_id?, expected_project_number?, args:{}, ts }
 * Answer:   { ok, action_ok, completes_intake: false, status, command_id, action, result?, steps?, evidence?, error?,
 *             original_status?, original_at? }
 *   status: Completed | Replayed | Partial | Blocked | Rejected | Uncertain
 *   ok and action_ok mean only that this one action succeeded. completes_intake is always false: the bridge never decides
 *   that an intake is finished. Zapier's completion gates do (REVIEW.md §6).
 *   Writes need a claimed plan first (claim_plan, review 05:36Z): one plan per task, taken under the app's lock; only its
 *   commands, with their exact payloads, can run.
 *   Replayed (review 05:14Z): a repeat of a command that already finished. It carries the stored original outcome
 *   (original_status, result, steps, evidence, error, original_at). action_ok is true only when the original was Completed.
 * Review 07:57Z:
 *   - The ledger never cuts JSON. An outcome too large for one cell is stored as valid JSON that keeps status, time, error
 *     and steps; the large parts become {omitted, chars, sha256} markers (result_bounded on a replay).
 *   - Arguments are checked recursively, keys as own properties only, against the Canvas contracts (updateCeSaveSteps
 *     and the three steps it runs, CE Desk's own payloads). Empty writes are refused.
 *   - One recovery procedure (REVIEW.md §3): a Partial save_ce_requirements may be retried with the same command, which
 *     re-sends only its failed steps. Anything else, including a changed payload, needs a recovery task
 *     (<task>-recovery-<n>) whose claim_plan names recovers: <task>. That claim supersedes the original plan, so nothing
 *     of the original task can write afterwards. Plans stay immutable.
 */

const ZB_VERSION_ = 'zap-bridge-2026-10-20-draft';
const ZB_SKEW_MS_ = 5 * 60 * 1000;
const ZB_STALE_MS_ = 10 * 60 * 1000;
const ZB_TAB_ = '_Zap Commands';
const ZB_HEAD_ = ['command_id', 'action', 'project_id', 'intake_key', 'body_hash', 'status', 'result', 'task_id', 'created', 'updated'];
const ZB_PID_RE_ = /^S-\d{3,12}[A-Z0-9]{2}$/;   // addProject's ID rule (Code.gs 12298): 'S-' + digits + 2 letters
const ZB_PNO_RE_ = /^\d{3}$/;                   // Project Number Registry: 3 digits, e.g. 047

const ZB_FORBIDDEN_ = {
  file_ce: 'Filing a CE needs Kiko\'s separate approval.', set_active_ce: 'Changing the active CE needs Kiko\'s separate approval.',
  set_project_status: 'Project status is set by a person in Canvas.',
  delete_ce_lines: 'Deleting CE lines is not exposed.', // GPT-SCOPE-ENTRY-2026-11-11 (Kiko Q1 yes): save_entry is no longer blocked; quotes are added and edited with entry_add and entry_edit
  award: 'Award needs approval.', book: 'Booking needs approval.', pay: 'Payment needs approval.'
};

// Files Cue may put in a project folder: what Cue accepts as attachments, into a Files-tab type folder.
const ZB_FILE_MIMES_ = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', 'text/plain', 'text/csv', 'message/rfc822'];
const ZB_FILE_TYPES_ = ['Brief & Planning', 'Client Documents', 'Designs & Visuals', 'Visual Materials', 'Other Documents'];
// Supplier Database columns Cue may fill on a new supplier (AIS_FIELDS_ in canvas-ai/AiSupplier.gs) and the accreditation documents (ACCR_DOC_ labels).
const ZB_SUP_FIELDS_ = ['Supplier', 'Common / Display Name', 'Address', 'City', 'Province', 'Owner/Manager', 'Website/Social Media', 'Main Service',
  'Secondary Service', 'Supplier Type', 'Business Type', 'TIN', 'TIN Status', 'Company Email', 'Bank', 'Account Name', 'AccountNumber']
  .reduce((o, h) => { o[h] = { type: 'string', max: h === 'Address' ? 500 : 200 }; return o; }, {});
ZB_SUP_FIELDS_['Supplier'] = { type: 'string', required: true, nonBlank: true, max: 200 };
const ZB_SUP_DOCS_ = ['DTI permit', 'SEC certificate', 'Business Permit', 'Sample invoice', 'Government ID 1', 'Government ID 2'];
// CUE-ADMIN-MOVE-2026-10-29: Send a notice's kinds (SendNotice.gs SN_KINDS_, written out: that file may load after this one).
const ZB_SN_KINDS_ = ['final', 'paid', 'ar', 'invoice', 'accr', 'access', 'invite', 'welcome', 'announce', 'own'];
const ZB_ACTIONS_ = {
  claim_plan: {
    // Review 05:36Z: an atomic claim of one task's plan, under the app's lock. The first plan for a task wins; a second,
    // different plan for the same task is refused, so two concurrent Zap runs can't mint and run different plans.
    // command_id must be 'plan:' + task_id. Every later write must be one of the claimed commands, with the claimed payload.
    kind: 'write', needsProject: false, retrySafe: true, plan: true,
    schema: {
      plan_hash: { type: 'string', required: true, re: /^[0-9a-f]{64}$/ },
      commands: { type: 'array', required: true, minItems: 1, maxItems: 20 },
      recovers: { type: 'string', re: /^[A-Za-z0-9:_-]{1,100}$/ }   // a recovery task's original task (review 07:57Z)
    },
    run: (r) => ({ plan_hash: r.args.plan_hash, commands: r.args.commands, recovers: r.args.recovers || undefined }),
    check: (r, res) => ({ ok: true, evidence: { plan_hash: res.plan_hash, commands: res.commands.length } })
  },
  /* CANVAS-AI-2026-10-20 (Kiko 16:57Z: the Intake Zap, Zapier as the stand-in until Cue Builder). Three AI Queue actions.
   * They touch only the AI Queue (canvas-ai/AiQueue.gs); apply_intake writes the project only for a request already
   * "Waiting for Kiko", from the proposal Canvas stored, and only once (the queue row is its ledger, so no claim_plan). */
  queue_request: {
    kind: 'queue', needsProject: false,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      kind: { type: 'string', required: true, oneOf: ['task', 'issue', 'risk', 'analysis', 'intake', 'other'] },
      project_id: { type: 'string', re: /^S-\d{3,12}[A-Z0-9]{2}$/ }, text: { type: 'string', required: true, nonBlank: true, max: 4000 } },
    run: (r) => aiQueueAdd_({ request_id: r.args.request_id, kind: r.args.kind, project_id: r.args.project_id || '', text: r.args.text }, 'zapier')
  },
  queue_status: {
    kind: 'read', needsProject: false, schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ } },
    run: (r) => aiQueueGet_(r.args.request_id) || { request_id: r.args.request_id, status: 'Unknown' }
  },
  apply_intake: {
    kind: 'queue', needsProject: false, schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ } },
    run: (r) => aiIntakeApply_(r.args.request_id, 'zap_' + r.command_id)
  },
  /* CUE-2026-10-21 (Kiko 02:29Z: start in Cue, GPT reads, Claude studies, Canvas writes after Kiko approves in Cue).
   * intake_evidence: read-only Canvas evidence for Claude's study. submit_intake: Canvas re-checks Cue's proposal and
   * stores it "Waiting for Kiko"; apply_intake (above) then writes it once. */
  intake_evidence: {
    kind: 'read', needsProject: false,
    schema: { requirements: { type: 'array', required: true, minItems: 1, maxItems: 40, items: {
      key: { type: 'string', required: true, re: /^R\d{1,3}$/ }, search_terms: { type: 'string', max: 80 }, category: { type: 'string', max: 200 },
      description: { type: 'string', required: true, nonBlank: true, max: 2000 } } } },
    run: (r) => aiIntakeEvidenceFor_(r.args.requirements, { suppliers: true })
  },
  /* CUE-PHASED-2026-10-21 (Kiko 14:57Z "build", specs/phased-intake.md): the phased intake. Each phase writes only what Kiko
   * approved on that phase's card. The AI Queue row is the ledger (canvas-ai/AiIntake.gs aiIntakePhase*_), so phases 1 and 2
   * write once and a repeat returns the stored outcome; phase 3 overwrites; phase 4 only records RFQs Kiko's Gmail sent. */
  intake_add_project: {
    kind: 'queue', needsProject: false,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      project: { type: 'object', required: true, fields: {
        client: { type: 'object', required: true, fields: { company: { type: 'string', max: 200 }, contact: { type: 'string', max: 200 },
          email: { type: 'string', max: 200 }, phone: { type: 'string', max: 60 },
          contacts: { type: 'array', maxItems: 10, items: { name: { type: 'string', max: 200 }, role: { type: 'string', max: 100 },
            email: { type: 'string', max: 200 }, phone: { type: 'string', max: 60 } } }, industry: { type: 'string', max: 100 } } },
        event: { type: 'object', required: true, fields: { name: { type: 'string', max: 200 }, type: { type: 'string', max: 100 },
          date: { type: 'string', max: 10, re: /^\d{4}-\d{2}-\d{2}$/ }, deadline: { type: 'string', max: 10, re: /^\d{4}-\d{2}-\d{2}$/ },
          schedule: { type: 'object', fields: { ingress: { type: 'string', max: 100 }, hours: { type: 'string', max: 100 }, egress: { type: 'string', max: 100 } } },
          venue: { type: 'string', max: 200 }, city: { type: 'string', max: 100 },
          pax: { type: 'number', min: 0 }, budget: { type: 'string', max: 100 }, date_tbc: { type: 'boolean' } } } } } },
    run: (r) => aiIntakePhaseProject_(r.args.request_id, r.args.project, 'zap_' + r.command_id)
  },
  /* CUE-CLIENT-REG-2026-10-24 (Kiko 13:36Z, specs/bid-contacts-reminder.md part B): what phase 1 Approve will do in Client Desk, shown on
   * Cue's phase 1 card before the tap. Read only: is the company in P0, and how many of the contacts P0 Contacts does not list yet. */
  client_check: {
    kind: 'read', needsProject: false,
    schema: { company: { type: 'string', required: true, nonBlank: true, max: 200 },
      contacts: { type: 'array', maxItems: 10, items: { name: { type: 'string', max: 200 }, email: { type: 'string', max: 200 } } } },
    run: (r) => { if (!aiIntakeClientDeskOn_()) return { ok: false, error: 'Client Desk registration is off (Script Property CLIENT_DESK)' };
      return aiIntakeClientDesk_(aiIntakeClient_({ company: r.args.company, contacts: r.args.contacts || [] }), '', true); }
  },
  intake_add_lines: {
    kind: 'queue', needsProject: false,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      lines: { type: 'array', required: true, minItems: 1, maxItems: 40, items: {
        key: { type: 'string', required: true, re: /^R\d{1,3}$/ }, category: { type: 'string', max: 200 },
        description: { type: 'string', required: true, nonBlank: true, max: 2000 }, search_terms: { type: 'string', max: 80 },
        quantity: { type: 'number', required: true, positive: true }, occurrence: { type: 'number', positive: true },
        status: { type: 'string', oneOf: ['included', 'optional'] } } } },
    run: (r) => aiIntakePhaseLines_(r.args.request_id, r.args.lines)
  },
  intake_save_costs: {
    kind: 'queue', needsProject: false,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      lines: { type: 'array', required: true, minItems: 1, maxItems: 40, items: {
        key: { type: 'string', required: true, re: /^R\d{1,3}$/ },
        execution: { type: 'string', required: true, oneOf: ['In House', 'Outsourced'] }, why: { type: 'string', max: 600 },
        unit_cost: { type: 'number', min: 0 }, cost_basis: { type: 'string', required: true, oneOf: ['past quotes', 'owned stock', 'none', 'set by Kiko', 'market research'] },
        price_source: { type: 'string', max: 60 }, unit_price: { type: 'number', min: 0 },
        price_basis: { type: 'string', oneOf: ['BSE package', 'BSE price list', 'past CE prices', 'market research', 'set by Kiko', 'none'] },
        price_sources: { type: 'array', maxItems: 8 }, sources: { type: 'array', maxItems: 8 }, note: { type: 'string', max: 600 } } },
      totals: { type: 'object', required: true, fields: { known_cost: { type: 'number', min: 0 }, known_price: { type: 'number', min: 0 } } } },
    run: (r) => aiIntakePhaseCosts_(r.args.request_id, { lines: r.args.lines, totals: r.args.totals })
  },
  intake_log_rfqs: {
    kind: 'queue', needsProject: false,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      rfqs: { type: 'array', required: true, minItems: 1, maxItems: 40, items: {
        supplier: { type: 'string', required: true, nonBlank: true, max: 200 }, email: { type: 'string', max: 200 },
        keys: { type: 'array', maxItems: 40 }, subject: { type: 'string', max: 200 },
        state: { type: 'string', required: true, oneOf: ['sent', 'draft', 'cancelled'] }, gmail_id: { type: 'string', max: 100 } } } },
    run: (r) => aiIntakePhaseRfqs_(r.args.request_id, r.args.rfqs)
  },
  /* CUE-UNDO-2026-10-21 (Kiko 16:53Z): a cancelled intake takes back what it wrote (AiIntake.gs aiIntakeRemove_). Cue asks Kiko first. */
  intake_remove: {
    kind: 'queue', needsProject: false,
    schema: { request_id: { type: 'string', re: /^[A-Za-z0-9:_-]{8,80}$/ }, project_id: { type: 'string', re: /^S-\d{3,12}[A-Z0-9]{2}$/ } },
    run: (r) => aiIntakeRemove_(r.args.request_id, r.args.project_id)
  },
  find_similar_projects: {
    kind: 'read', needsProject: false,
    schema: { client: { type: 'string', max: 200 }, date: { type: 'string', max: 10 }, name: { type: 'string', max: 200 } },
    run: (r) => aiIntakeSimilar_(r.args)
  },
  /* CUE-LINKS-2026-10-21 (Kiko "Go" 19:46Z, specs/open-in-canvas.md). canvas_link: Canvas's own web address, so Cue needs no setup.
   * handoff_put: bank details for one Add supplier / edit supplier page, kept in the script cache for 10 minutes under a
   * one-time code. The link Cue opens carries only the code (&h=); SupportDesk swaps it once (cueHandoffTake). A read: nothing
   * goes in the command ledger, so the details are never written to a sheet. */
  canvas_link: {
    kind: 'read', needsProject: false, schema: {},
    run: () => ({ url: zbCanvasUrl_() })
  },
  handoff_put: {
    kind: 'read', needsProject: false,
    schema: { bank: { type: 'string', max: 200 }, acctName: { type: 'string', max: 200 }, acctNo: { type: 'string', max: 60 } },
    run: (r) => cueHandoffPut_(r.args)
  },
  /* LISTENER-OPEN-PROJECTS-2026-12-02 (Kiko 2 Dec 2026 09:10:21Z, option "A: Everything not closed" for the Call Listener's project
   * dropdown): every project the Project board puts in Initiation, Planning, Execution or Closure (not Complete, On Hold, Cancelled
   * or Not Awarded), as id, name, account, event date and status, soonest event first. Read only. */
  open_projects: {
    kind: 'read', needsProject: false, schema: {},
    run: () => zbOpenProjects_()
  },
  search_projects: {
    kind: 'read', needsProject: false,
    schema: { query: { type: 'string', required: true, nonBlank: true, max: 200 }, limit: { type: 'number', min: 1, max: 10 } },
    run: (r) => aiProjectSearch_(r.args)
  },
  submit_intake: {
    kind: 'queue', needsProject: false,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      proposal: { type: 'object', required: true, fields: {
        // C1 (Kiko approved the intake spec 07:46Z): every contact (G2), the proposal deadline and schedule (G1, G3), and an
        // empty date for a Date TBC project (G4). Canvas cleans and re-checks all of it in aiIntakeSubmit_.
        client: { type: 'object', required: true, fields: { company: { type: 'string', max: 200 }, contact: { type: 'string', max: 200 },
          email: { type: 'string', max: 200 }, phone: { type: 'string', max: 60 },
          contacts: { type: 'array', maxItems: 10, items: { name: { type: 'string', max: 200 }, role: { type: 'string', max: 100 },
            email: { type: 'string', max: 200 }, phone: { type: 'string', max: 60 } } } } },
        event: { type: 'object', required: true, fields: { name: { type: 'string', max: 200 }, type: { type: 'string', max: 100 },
          date: { type: 'string', max: 10, re: /^\d{4}-\d{2}-\d{2}$/ }, deadline: { type: 'string', max: 10, re: /^\d{4}-\d{2}-\d{2}$/ },
          schedule: { type: 'object', fields: { ingress: { type: 'string', max: 100 }, hours: { type: 'string', max: 100 }, egress: { type: 'string', max: 100 } } },
          venue: { type: 'string', max: 200 }, city: { type: 'string', max: 100 },
          pax: { type: 'number', min: 0 }, budget: { type: 'string', max: 100 }, date_tbc: { type: 'boolean' } } },
        lines: { type: 'array', required: true, minItems: 1, maxItems: 40, items: {
          key: { type: 'string', required: true, re: /^R\d{1,3}$/ }, category: { type: 'string', max: 200 },
          description: { type: 'string', required: true, nonBlank: true, max: 2000 }, search_terms: { type: 'string', max: 80 },
          quantity: { type: 'number', required: true, positive: true }, occurrence: { type: 'number', positive: true },
          execution: { type: 'string', required: true, oneOf: ['In House', 'Outsourced'] }, why: { type: 'string', max: 600 },
          unit_cost: { type: 'number', min: 0 }, cost_basis: { type: 'string', required: true, oneOf: ['past quotes', 'owned stock', 'none', 'set by Kiko', 'market research'] },
          price_source: { type: 'string', max: 60 }, status: { type: 'string', oneOf: ['included', 'optional', 'excluded'] },
          unit_price: { type: 'number', min: 0 }, price_basis: { type: 'string', oneOf: ['BSE package', 'BSE price list', 'past CE prices', 'market research', 'set by Kiko', 'none'] },
          price_sources: { type: 'array', maxItems: 8 },
          sources: { type: 'array', maxItems: 8 }, note: { type: 'string', max: 600 } } },
        rfqs: { type: 'array', maxItems: 20, items: { category: { type: 'string', max: 200 }, keys: { type: 'array', required: true, maxItems: 40 },
          subject: { type: 'string', max: 200 }, body: { type: 'string', required: true, max: 5000 }, suppliers: { type: 'array', maxItems: 10 } } },
        study: { type: 'string', max: 12000 }, risks: { type: 'array', maxItems: 15 }, questions: { type: 'array', maxItems: 15 } } } },
    run: (r) => aiIntakeSubmit_(r.args.request_id, r.args.proposal)
  },
  make_rfq_drafts: {
    // RFQ drafts in info@ for an Applied intake (canvas-ai/AiIntake.gs aiIntakeDrafts_). Drafts only, never sent.
    kind: 'queue', needsProject: false, schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ } },
    run: (r) => aiIntakeDrafts_(r.args.request_id)
  },
  make_project_folders: {
    // C1 G6 "Make folders again": Canvas's own pfEnsure_ (the folders Add New Project makes) for a project whose folders are
    // missing, then every folder link read back. It only adds missing folders and fills empty link cells; nothing is moved.
    kind: 'queue', needsProject: true, schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ } },
    run: (r) => { const x = zbProject_(r); return x.error ? { ok: false, error: x.error } : aiIntakeMakeFolders_(r.project_id); }
  },
  get_project: {
    kind: 'read', needsProject: true, schema: { parts: { type: 'array', maxItems: 10 } },
    run: (r) => { ZB_KEEP_CE_ = true; try { return getProject(r.project_id, r.args.parts || ['admin']); } finally { ZB_KEEP_CE_ = false; } } // CE-VALUE-KIKO-2026-11-05: Kiko's own tools keep the CE prices
  },
  list_project_files: {
    // CUE-2026-10-21 (Kiko 04:48Z: "i want to see the files in the project folders"). The matched project's folder and its
    // first level of subfolders, newest first, for Cue's change card. Read only; names and links, never file contents.
    kind: 'read', needsProject: true, schema: {},
    run: (r) => { const o = listProjectFiles(r.project_id); return { folder_url: o.folderUrl || '', own: !!o.own, more: !!o.more || (o.files || []).length > 60,
      files: (o.files || []).slice(0, 60).map(f => ({ name: f.name, url: f.url, mime: f.mime, size: f.size, modified: f.modified, folder: f.folder })) }; }
  },
  /* CUE-CECOST-2026-10-22 (Kiko 02:37Z "it should be able to update CE with my approval"). Cue's "update CE costs for <project>
   * from <person>'s email": ce_lines reads the project's CE lines (Requirements rows) for Cue's old-to-new card; ce_update_costs
   * writes only the unit costs Kiko approved on that card, through updateCeRequirementLines (CE Desk's own save, with its audit
   * log and project-done lock). A line whose cost changed since the card was read is refused, not overwritten. Nothing else on
   * the CE changes: no price, quantity, line, filed CE version or active CE. */
  ce_lines: {
    kind: 'read', needsProject: true, schema: { include_active_links: { type: 'boolean' } },
    run: (r) => {
      const result = zbCeLines_(r.project_id);
      if (r.args && r.args.include_active_links) result.active_links = zbActiveCeLinks_(r.project_id);
      return result;
    }
  },
  ce_update_costs: {
    kind: 'queue', needsProject: true,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      lines: { type: 'array', required: true, minItems: 1, maxItems: 100, items: {
        req_id: { type: 'string', required: true, re: /^[A-Za-z0-9._-]{1,60}$/ },
        unit_cost: { type: 'number', required: true, min: 0 }, was: { type: 'number', min: 0 } } } },
    run: (r) => { const x = zbProject_(r); return x.error ? { ok: false, error: x.error } : zbCeUpdateCosts_(r.project_id, r.args.lines); }
  },
  status_digest: {
    // CUE-STATUS-2026-10-22 (Kiko 15:56Z approved specs/status-reports.md). Cue's Monday digest and client updates: per active
    // project (For Production Start or later, event no more than past_days ago; or the project_ids asked for), its open tasks,
    // issues and risks (TRI Tracker), scope completion, CE vs payment requests, billings past due, the main client contact, and
    // the project's supplier names (so Cue keeps them out of client emails). Read only.
    kind: 'read', needsProject: false,
    schema: { project_ids: { type: 'array', maxItems: 10 }, past_days: { type: 'number', min: 0 } },
    run: (r) => {
      const ids = r.args.project_ids || [];
      if (ids.some(x => typeof x !== 'string' || !ZB_PID_RE_.test(x))) throw new Error('project_ids must be Canvas project IDs');
      return zbStatusDigest_(ids, r.args.past_days == null ? 7 : Math.min(r.args.past_days, 60));
    }
  },
  client_status: {
    // STATUS-FRIDAY-2026-10-29 (Kiko 29 Oct 12:57Z: "lets reopen status updates - sent every Friday"). Cue's Friday client status
    // emails: per active project (as status_digest picks them) or the project_ids asked for, the client-safe view the Canvas
    // Client site shows: requirements and their stage, the Project timeline, the readiness score of the last checklist run,
    // open risks, issues and tasks, the main client contact and the site link. email: true adds the branded email. Read only.
    kind: 'read', needsProject: false,
    schema: { project_ids: { type: 'array', maxItems: 25 }, past_days: { type: 'number', min: 0 }, email: { type: 'boolean' }, ids_only: { type: 'boolean' } },
    run: (r) => {
      const ids = r.args.project_ids || [];
      if (ids.some(x => typeof x !== 'string' || !ZB_PID_RE_.test(x))) throw new Error('project_ids must be Canvas project IDs');
      return zbClientStatus_(ids, r.args.past_days == null ? 7 : Math.min(r.args.past_days, 60), !!r.args.email, !!r.args.ids_only);
    }
  },
  add_tri_items: {
    // CUE-STATUS-2026-10-22: the tasks, issues and risks Kiko approved on Cue's status cards, added to TRI Tracker › TRI the
    // way the Canvas page adds one (saveProjectRow), then read back. A row with the same description already in the project
    // is left as it is and reported, so a retry adds nothing twice. Never edits or deletes an existing row.
    kind: 'queue', needsProject: true,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      items: { type: 'array', required: true, minItems: 1, maxItems: 20, items: {
        key: { type: 'string', required: true, re: /^[A-Za-z0-9_-]{1,20}$/ },
        type: { type: 'string', required: true, oneOf: ['Task', 'Issue', 'Risk'] },
        description: { type: 'string', required: true, nonBlank: true, max: 1000 },
        assigned_to: { type: 'string', max: 200 }, deadline: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ },
        likelihood: { type: 'string', max: 40 }, impact: { type: 'string', max: 40 },
        mitigation: { type: 'string', max: 1000 }, action_items: { type: 'string', max: 1000 } } } },
    run: (r) => { const x = zbProject_(r); return x.error ? { ok: false, error: x.error } : zbAddTri_(r.project_id, r.args.items); }
  },
  get_readiness: {
    // CUE-2026-10-21 (Kiko 07:32Z approved specs/project-readiness.md). The project's readiness checklist exactly as the
    // Checklist tab computes it (getChecklist: Canvas's own rules, counts and auto checks), for Cue's readiness card.
    // Read only: no item, review, exception or gate approval is written. gate 'auto' (default) = Closeout once the event
    // date has passed or the project is in Closure; Pre-Event Readiness before that.
    kind: 'read', needsProject: true, schema: { gate: { type: 'string', oneOf: ['auto', 'pre', 'close'] },
      max_age_minutes: { type: 'number', min: 0, max: 360 } },
    run: (r) => zbRdCached_(r.project_id, r.args.gate || 'auto', r.args.max_age_minutes)   // GPT-READINESS-CACHE-2026-10-23
  },
  supplier_lookup: {
    // CUE-VENDOR-2026-10-21 (Kiko 07:54Z approved specs/vendor-management.md). Cue's "Find, compare or assess suppliers":
    // Supplier Database matches (Preferred first), past quotes for the item, named suppliers' history and a project's quotes
    // (canvas-ai/AiVendor.gs). Read only; no bank details or TINs.
    kind: 'read', needsProject: false,
    // SUP-SEARCH-EASY-2026-11-13 (Kiko 08:08:53Z): type, accreditation and city work alone; limit up to 20 (AiVendor.gs).
    schema: { item: { type: 'string', max: 120 }, city: { type: 'string', max: 100 }, names: { type: 'array', maxItems: 5 },
      project_id: { type: 'string', re: ZB_PID_RE_ }, type: { type: 'string', max: 80 }, accreditation: { type: 'string', max: 40 },
      limit: { type: 'number', min: 1 } },   // more than 20 shows 20
    run: (r) => {
      const names = r.args.names || [];
      if (names.some(x => typeof x !== 'string' || !x.trim() || x.length > 120)) throw new Error('names must be supplier names (120 characters at most)');
      return aiVendorLookup_({ item: r.args.item || '', city: r.args.city || '', names: names, project_id: r.args.project_id || '',
        type: r.args.type || '', accreditation: r.args.accreditation || '', limit: r.args.limit || 0 });
    }
  },
  accreditation_gaps: {
    // CUE-2026-10-21 (Kiko approved specs/accreditation-chasers.md 08:22Z). Supplier Accreditation rows that still miss
    // something (awarded or newly registered), for Cue's morning chaser. Read only (AiAccr.gs accrGaps_).
    kind: 'read', needsProject: false, schema: {},
    run: () => accrGaps_()
  },
  log_accreditation_reminder: {
    // CUE-2026-10-21 (same spec; Kiko 07:31Z: "Accreditation emails should be sent from my email"). Cue sends from Kiko's
    // Gmail after Kiko approves; 'check' first (still missing anything?), then 'sent' records it on the supplier's row.
    // Writes only the Supplier Accreditation tab and the activity log. Never sends email, never touches supplier records.
    kind: 'queue', needsProject: false,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      supplier: { type: 'string', required: true, nonBlank: true, max: 200 }, stage: { type: 'string', required: true, oneOf: ['check', 'sent'] },
      to: { type: 'string', max: 500 }, thread_id: { type: 'string', max: 100, re: /^[A-Za-z0-9_-]{1,100}$/ } },
    run: (r) => accrLogReminder_(r.args)
  },
  save_project_file: {
    // CUE-2026-10-21 (Kiko 06:45Z: "the files should be in the Project Folder - that's a critical part of the intake").
    // One file Kiko attached in Cue, into <project folder>/<type> through saveProjectFile_ (the Files tab's own save).
    // A repeat with the same name and size returns the file already there, so a retry never makes a second copy.
    kind: 'queue', needsProject: true,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      name: { type: 'string', required: true, nonBlank: true, max: 150 },
      mime: { type: 'string', required: true, oneOf: ZB_FILE_MIMES_ }, type: { type: 'string', required: true, oneOf: ZB_FILE_TYPES_ },
      data: { type: 'string', required: true, nonBlank: true, max: 14000000, re: /^[A-Za-z0-9+/=]+$/ } },
    run: (r) => zbSaveFile_(r)
  },
  /* CUE-AR-2026-10-21 (Kiko 07:42Z approved specs/supplier-ars.md): Cue's "Prepare ARs" command. Canvas's own AR generator
   * (arPeople, arMake, arEmail_) does all the work; these only expose it to Cue, one receipt per call, after Kiko ticks it. */
  ar_list: {
    // The Generate window's list: who can get a receipt, the current one if made, and why the rest can't. No bank details.
    kind: 'read', needsProject: true, schema: {},
    run: (r) => zbArList_(r.project_id)
  },
  ar_make: {
    // One receipt. A repeat returns the receipt already there, so a retry never makes a second PDF. remake (Kiko's tick
    // only) makes a new one and keeps a signed copy, like the page's Remake; a remake retried within 10 minutes is a repeat.
    kind: 'queue', needsProject: true,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      key: { type: 'string', required: true, nonBlank: true, max: 300, re: /^[RQ]\|[^\u0000-\u001f]+$/ }, remake: { type: 'boolean' } },
    run: (r) => zbArMake_(r)
  },
  ar_email: {
    // Emails a supplier or talent their current receipt through arEmail_: from AccountsPayables@ only, Event Specialist and
    // Kiko in CC. Sent once: a receipt already marked "Sent to" is not sent again. Freelancer receipts are never emailed.
    kind: 'queue', needsProject: true,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      key: { type: 'string', required: true, nonBlank: true, max: 300, re: /^[RQ]\|[^\u0000-\u001f]+$/ } },
    run: (r) => zbArEmail_(r)
  },
  /* CREW-DOCS-2026-10-26 (Kiko 13:22Z-13:25Z): Cue's "Generate FSAs / ARs for <project>". Canvas Client has no Docs scope, so
   * crew_docs_make only writes a job; main's documents run makes the files (AutoDocs.gs adJobsRun_). Nothing is emailed until
   * Kiko taps Send in Cue, then one crew_docs_send per person, sent once. No bank details in any reply. */
  crew_docs: {
    // Who can get an FSA (kind fsa) or AR (kind ar), the current document, and whether a sign email can go to them.
    kind: 'read', needsProject: true, schema: { kind: { type: 'string', required: true, oneOf: ['fsa', 'ar'] } },
    run: (r) => zbCrewDocs_(r.project_id, r.args.kind)
  },
  crew_docs_make: {
    // The ticked people, made one at a time by main. A repeat of the same request_id returns the job already there.
    kind: 'queue', needsProject: true,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ }, kind: { type: 'string', required: true, oneOf: ['fsa', 'ar'] },
      keys: { type: 'array', required: true, minItems: 1, maxItems: 60 } },
    run: (r) => zbCrewMake_(r)
  },
  crew_docs_job: {
    // How far the job is: per person waiting, made (with the document ID) or failed (with why).
    kind: 'read', needsProject: false, schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ } },
    run: (r) => { const j = adJobGet_(r.args.request_id); return j || { missing: true }; }
  },
  crew_docs_send: {
    // One person's sign email (crew: registered with a crew sign-in only), or a supplier's or talent's receipt. Sent once.
    kind: 'queue', needsProject: true,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ }, kind: { type: 'string', required: true, oneOf: ['fsa', 'ar'] },
      key: { type: 'string', required: true, nonBlank: true, max: 300, re: /^[^\u0000-\u001f]+$/ }, intro: { type: 'string', max: 2000 } },
    run: (r) => adCrewSend_(r.project_id, r.args.kind, r.args.key, String(r.args.intro || '').trim())
  },
  finance_snapshot: {
    // CUE-FINANCE-2026-10-21 (Kiko 07:41Z approved specs/cfo-advisor.md). Cue's CFO Advisor: CE, billings, collections and
    // payment requests per project (canvas-ai/AiFinance.gs). Read only; no bank details, payees' accounts or personal expenses.
    kind: 'read', needsProject: false,
    schema: { project_ids: { type: 'array', maxItems: 50 }, account: { type: 'string', max: 200 },
      from: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ }, to: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ } },
    run: (r) => {
      const ids = r.args.project_ids || [];
      if (ids.some(x => typeof x !== 'string' || !ZB_PID_RE_.test(x))) throw new Error('project_ids must be Canvas project IDs');
      return aiFinanceSnapshot_({ project_ids: ids, account: r.args.account || '', from: r.args.from || '', to: r.args.to || '' });
    }
  },
  /* CUE-EXPENSE-2026-10-21 (Kiko 07:34Z approved specs/c3-project-expense.md). expense_evidence reads; record_expense writes one
   * expense Kiko approved on Cue's card, through Canvas's own functions (canvas-ai/AiExpense.gs). save_entry, award and pay stay
   * forbidden as actions of their own: record_expense adds an entry, awards it or records a payment only for that one card. */
  expense_evidence: {
    kind: 'read', needsProject: false,
    schema: { project_id: { type: 'string', re: ZB_PID_RE_ }, project_hint: { type: 'string', max: 200 },
      fields: { type: 'object', required: true, fields: { kind: { type: 'string', max: 40 }, amount: { type: 'number', min: 0 }, date: { type: 'string', max: 10 },
        ref: { type: 'string', max: 120 }, payee: { type: 'string', max: 200 }, supplier: { type: 'string', max: 200 }, item: { type: 'string', max: 300 },
        category: { type: 'string', max: 200 }, text: { type: 'string', max: 4000 },
        account_no: { type: 'string', max: 40 } } } },   // EI07-ACCOUNT-MATCH-2026-11-18: compared server-side, never returned
    run: (r) => aiExpenseEvidence_(r.args)
  },
  record_expense: {
    kind: 'queue', needsProject: true,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      plan: { type: 'object', required: true, fields: {
        kind: { type: 'string', required: true, oneOf: ['Proof of transfer', 'Payment confirmation', 'Receipt'] }, amount: { type: 'number', required: true, positive: true },
        date: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ }, ref: { type: 'string', max: 120 }, payee: { type: 'string', max: 200 },
        paid: { type: 'string', required: true, oneOf: ['proof', 'cash', 'no'] },
        request_id: { type: 'string', re: /^AP-[A-Za-z0-9-]{3,40}$/ }, scope_id: { type: 'string', re: /^SCP\d{2}-\d{3,}-\d{2,}$/ },
        entry_id: { type: 'string', re: /^ENT-\d{2,}-\d{2,}-\d{1,4}$/ }, award: { type: 'boolean' },
        new_scope: { type: 'object', fields: { requirement_id: { type: 'string', required: true, nonBlank: true, max: 60 },
          category: { type: 'string', required: true, nonBlank: true, max: 200 }, description: { type: 'string', required: true, nonBlank: true, max: 500 },
          quantity: { type: 'number', positive: true }, occurrence: { type: 'number', positive: true }, expense_type: { type: 'string', max: 100 } } },
        new_entry: { type: 'object', fields: { supplier: { type: 'string', required: true, nonBlank: true, max: 200 },
          description: { type: 'string', max: 500 }, amount: { type: 'number', positive: true } } },
        cost_type: { type: 'string', max: 40 }, expense_type: { type: 'string', max: 100 }, item: { type: 'string', max: 300 },
        stage: { type: 'string', oneOf: ['Initial Deposit', 'Progress Payment', 'Final Balance', 'Full Payment'] } } },
      files: { type: 'array', maxItems: 4, items: { name: { type: 'string', required: true, nonBlank: true, max: 150 },
        mime: { type: 'string', required: true, oneOf: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'] },
        role: { type: 'string', required: true, oneOf: ['proof', 'receipt'] },
        data: { type: 'string', required: true, nonBlank: true, max: 14000000, re: /^[A-Za-z0-9+/=]+$/ } } } },
    run: (r) => { const p = r.args.plan, f = r.args.files || [];
      if (f.filter(x => x.role === 'proof').length > 1 || f.filter(x => x.role === 'receipt').length > 1) return { ok: false, error: 'one proof and one receipt at most' };
      if (!p.request_id && !p.scope_id && !p.new_scope) return { ok: false, error: 'plan needs request_id, scope_id or new_scope' };
      if (p.request_id && (p.scope_id || p.new_scope || p.entry_id || p.new_entry)) return { ok: false, error: 'an existing request takes evidence only' };
      if ((p.scope_id && p.new_scope) || (p.entry_id && p.new_entry)) return { ok: false, error: 'pick an existing record or a new one, not both' };
      const x = zbProject_(r); if (x.error) return { ok: false, error: x.error };
      return aiExpenseRecord_(r.args.request_id, r.project_id, p, f); }
  },
  /* CUE-SUPPLIER-2026-10-21 (Kiko 07:55Z approved specs/supplier-registration.md). supplier_check reads; register_supplier adds
   * one new supplier through saveRecord_ (canvas-ai/AiSupplier.gs); save_supplier_file puts one document, or a shortcut to a
   * shared-drive file, into that supplier's folder. Values are text only, and AiSupplier.gs keeps them from becoming formulas. */
  supplier_check: {
    kind: 'read', needsProject: false,
    schema: { name: { type: 'string', required: true, nonBlank: true, max: 200 }, display_name: { type: 'string', max: 200 },
      tin: { type: 'string', max: 40 }, emails: { type: 'array', maxItems: 10, items: { email: { type: 'string', required: true, max: 200 } } },
      business_type: { type: 'string', max: 100 },
      phones: { type: 'array', maxItems: 10, items: { phone: { type: 'string', required: true, max: 40 } } } },   // SUPPLIER-MERGE-2026-11-26 (R37)
    run: (r) => aiSupplierCheck_(Object.assign({}, r.args, { emails: (r.args.emails || []).map(e => e.email), phones: (r.args.phones || []).map(p => p.phone) }))
  },
  register_supplier: {
    kind: 'queue', needsProject: false,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      record: { type: 'object', required: true, fields: ZB_SUP_FIELDS_ },
      contacts: { type: 'array', maxItems: 10, items: { person: { type: 'string', required: true, nonBlank: true, max: 200 },
        number: { type: 'string', max: 60 }, email: { type: 'string', max: 200 }, position: { type: 'string', max: 120 } } },
      docs: { type: 'array', maxItems: 10, items: { label: { type: 'string', required: true, oneOf: ZB_SUP_DOCS_ } } } },
    run: (r) => aiSupplierRegister_(r.args.request_id, r.args.record, r.args.contacts || [], r.args.docs || [])
  },
  save_supplier_file: {
    kind: 'queue', needsProject: false,
    schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
      supplier_id: { type: 'string', required: true, nonBlank: true, max: 40, re: /^[A-Za-z0-9#._-]+$/ },
      name: { type: 'string', max: 150 }, mime: { type: 'string', oneOf: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'] },
      data: { type: 'string', nonBlank: true, max: 14000000, re: /^[A-Za-z0-9+/=]+$/ },
      drive_id: { type: 'string', re: /^[A-Za-z0-9_-]{15,80}$/ } },
    run: (r) => { const a = r.args;
      if (a.drive_id ? (a.data || a.name || a.mime) : !(a.data && a.name && a.mime)) return { ok: false, error: 'send a file (name, mime, data) or a drive_id, not both' };
      return aiSupplierFile_(a.supplier_id, a.drive_id ? { drive_id: a.drive_id } : { name: a.name, mime: a.mime, data: a.data, request_id: a.request_id }); }
  },
  overdue_billings: {
    // CUE-2026-10-21 (Kiko 08:16Z approved specs/payment-chasers.md). Client billing invoices past due and not fully
    // collected, worked out the way Finance Desk does (BI and PA tabs of the 2026 Project Tracker), with the contact to
    // chase (billing contact first, then the invoice's contact) and the info@ thread that sent the BI. Read only.
    kind: 'read', needsProject: false, schema: { min_days_late: { type: 'number', min: 0 } },
    run: (r) => zbOverdueBillings_(r.args.min_days_late == null ? 7 : r.args.min_days_late)
  },
  pay_day_due: {
    // PAY-DAYS-2026-11-07 (spec docs/specs/payment-days.md, Kiko 7 Nov 2026 13:11Z "yes"; 12:45Z "Cue's 8 AM Mon and Wed report lists
    // what's due next day"): the payment requests whose pay day (Tue or Thu, PayDays.gs payDay_) is `day` (default tomorrow,
    // Manila) and that still have a balance. Returns { day, requests: [{ request_id, project_id, project, payee, approval, amount,
    // balance, due, urgent }], total }. Read only.
    kind: 'read', needsProject: false, schema: { day: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ } },
    run: (r) => payDayDue_(r.args.day)
  },
  send_payment_chasers: {
    // CUE-2026-10-21 (Kiko 08:08-08:09Z): payment chasers go FROM info@ with Kiko on CC, one email per approved line, only
    // after Kiko approves it in Cue (Cue holds it until 09:00 PH). Canvas re-checks that every BI is still open and that the
    // balance is the one the email states, then sends (or saves an info@ draft) as a reply in the BI's own thread.
    // The key makes it once-only: a repeat returns the first outcome, and a try whose outcome is unknown is never resent.
    // Never changes a BI, a collection or any other finance record.
    kind: 'queue', needsProject: false,
    schema: { key: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{6,160}$/ }, mode: { type: 'string', required: true, oneOf: ['send', 'draft'] },
      bis: { type: 'array', required: true, minItems: 1, maxItems: 10 }, balance: { type: 'number', required: true, positive: true },
      to: { type: 'string', required: true, max: 200, re: /^[^\s@,;<>"]{1,64}@[^\s@,;<>"]{1,190}\.[a-z]{2,}$/i },
      subject: { type: 'string', required: true, nonBlank: true, max: 200 }, body: { type: 'string', required: true, nonBlank: true, max: 6000 },
      thread_id: { type: 'string', re: /^[A-Za-z0-9]{6,40}$/ } },
    run: (r) => zbPaySend_(r.args)
  },
  inbox_new: {
    // CUE-NEW-MAIL-2026-10-27 (Kiko 09:32Z tapped Yes on "Build New mail for your BSE inbox and info@, sorted by Claude?"; Cue spec
    // specs/new-mail-check.md). The newest message of each info@ inbox thread that got mail after `since` (ms), for Cue's New mail
    // thread: sender, subject, a few headers for Cue's junk rules, and the message's own text (quotes cut, 1,500 characters). Canvas
    // runs as info@, so this is the only way Cue sees info@ mail. Promotions, Social and Forums are left out by the search. Read only:
    // nothing is labelled, marked read, archived or sent. Replies go from Kiko's own Gmail, never from info@.
    kind: 'read', needsProject: false,
    schema: { since: { type: 'number', required: true, min: 0 }, max: { type: 'number', min: 1 } },
    run: (r) => zbInboxNew_(r.args)
  },
  mail_waiting: {
    // CUE-REPLY-DRAFTS-2026-10-26 (Kiko 04:49Z "if its an Emails waiting... shouldnt there be a draft already that we need to
    // review and send?"; 05:58Z "Draft every waiting email"; 06:04Z "just me"; 06:09Z "Yes, Cue drafts them"; spec
    // specs/email-reply-drafts.md). Kiko's client and supplier emails still waiting for his reply: the same list as his
    // Emails waiting cards (cueMail_: his email-check file, known senders only, emails he marked Done left out). Headers only:
    // no email text passes here. Cue reads the thread in Kiko's own Gmail and drafts the reply there. Read only.
    kind: 'read', needsProject: false, schema: {},
    run: () => zbMailWaiting_()
  },
  rfp_outbox: {
    // RFP-FROM-KIKO-2026-10-28 (Kiko 07:35Z "i want it to send it when i click send", 07:45Z "from me"): the RFPs and RFP
    // follow-ups Kiko pressed Send on in Canvas, queued for his Cue to send from his own Gmail (Code.gs rfpOutbox_). Only rows
    // Kiko queued, oldest first, at most 20. Read only.
    kind: 'read', needsProject: false, schema: {},
    run: () => rfpOutbox_()
  },
  rfp_sent: {
    // RFP-FROM-KIKO-2026-10-28: Cue reports one queued email Sent (its Gmail thread and message id) or Failed. Marks the RFP
    // Outbox row and, for an RFP, its RFP Log row. A repeat for a row already reported changes nothing.
    kind: 'queue', needsProject: false,
    schema: { key: { type: 'string', required: true, re: /^[a-z]+:[A-Za-z0-9-]{3,40}:[a-z0-9ñ]{0,80}:[a-z0-9]{1,20}$/ },
      status: { type: 'string', required: true, oneOf: ['Sent', 'Failed'] }, thread_id: { type: 'string', re: /^[A-Za-z0-9]{6,40}$/ },
      message_id: { type: 'string', re: /^[A-Za-z0-9]{6,40}$/ }, note: { type: 'string', max: 300 } },
    run: (r) => rfpOutboxDone_(r.args)
  },
  service_desk_new: {
    // BUG-REPORT-2026-11-07 (Kiko 7 Nov 2026 11:59Z, how Kiko hears of a new bug report: "can be thru Cue"): the 20 newest Service
    // Desk reports, oldest first (ServiceDeskData.gs sdNewForCue_): ID, status, time, sender, page, Project ID, the first 300
    // characters of the description and a link that opens it in Service Desk. No picture passes here. Cue tells Kiko about each ID
    // above the highest one it already told him about. Read only.
    kind: 'read', needsProject: false, schema: {},
    run: () => sdNewForCue_()
  },
  run_now_list: {
    // CUE-ADMIN-MOVE-2026-10-29 (Kiko 29 Oct 03:43Z "lets move the AR, Incoice, Payment sent, Final Reminder Admin configs to Cue
    // Admin"): Cue Admin > Jobs > Chasers reads the same lists Canvas Admin > Run now showed (Code.gs runNowList). Read only.
    kind: 'read', needsProject: false, schema: {},
    run: () => runNowList()
  },
  run_now_send: {
    // CUE-ADMIN-MOVE-2026-10-29: Kiko ticks lines in Cue Admin and presses Send; his press is the approval for those emails, as it
    // was on Canvas's page. Each line goes through Send a notice (runNowSend: snPrepare / snSend), same senders, files and logs.
    // No ledger: Cue sends each press once and never retries it. Returns { results, list }.
    kind: 'queue', needsProject: false,
    schema: { lines: { type: 'array', required: true, minItems: 1, maxItems: 50, items: {
      kind: { type: 'string', required: true, oneOf: ['ar', 'invoice', 'paid', 'final'] },
      pid: { type: 'string', required: true, nonBlank: true, max: 40 }, item: { type: 'string', max: 80 } } } },
    run: (r) => runNowSend(r.args.lines)
  },
  sn_board: {
    // CUE-ADMIN-MOVE-2026-10-29 (Kiko 03:44Z "agree lets put that in Cue Admin"): Send a notice moves to Cue Admin. The screen's
    // lists (SendNotice.gs snBoard): what can be sent and the projects. Read only.
    kind: 'read', needsProject: false, schema: {},
    run: () => snBoard()
  },
  sn_items: {
    // CUE-ADMIN-MOVE-2026-10-29: the payments, receipts, suppliers or people of one notice and project to pick from (snItems).
    kind: 'read', needsProject: false,
    schema: { kind: { type: 'string', required: true, oneOf: ZB_SN_KINDS_ }, pid: { type: 'string', max: 40 } },
    run: (r) => snItems(r.args.kind, r.args.pid || '')
  },
  sn_prepare: {
    // CUE-ADMIN-MOVE-2026-10-29: what the send would be (snPrepare): people, subject, email words, text. Reads only.
    kind: 'read', needsProject: false,
    schema: { kind: { type: 'string', required: true, oneOf: ZB_SN_KINDS_ }, pid: { type: 'string', max: 40 }, item: { type: 'string', max: 200 } },
    run: (r) => snPrepare(r.args.kind, r.args.pid || '', r.args.item || '')
  },
  sn_send: {
    // CUE-ADMIN-MOVE-2026-10-29: Kiko's Send in Cue Admin > Send a notice (snSend, the words he typed). His press is the approval.
    // "Send a test to me" is not here: Canvas would send it to the bridge account, so Cue sends the test from Kiko's own Gmail.
    // No ledger: Cue sends each press once and never retries it.
    kind: 'queue', needsProject: false,
    schema: { kind: { type: 'string', required: true, oneOf: ZB_SN_KINDS_ }, pid: { type: 'string', max: 40 }, item: { type: 'string', max: 200 },
      people: { type: 'array', required: true, minItems: 1, maxItems: 100, items: {
        name: { type: 'string', required: true, max: 200 }, kind: { type: 'string', oneOf: ['supplier', 'crew', 'staff'] }, part: { type: 'string', max: 500 },
        contact: { type: 'string', max: 200 }, email: { type: 'string', max: 200 }, mobile: { type: 'string', max: 40 }, key: { type: 'string', max: 300 },
        on: { type: 'boolean' }, last: { type: 'string', max: 100 } } },
      email: { type: 'boolean' }, text: { type: 'boolean' }, subject: { type: 'string', max: 250 }, body: { type: 'string', max: 20000 },
      sms: { type: 'string', max: 1000 }, edited: { type: 'boolean' } },
    run: (r) => snSend(Object.assign({}, r.args, { test: false }))
  },
  get_project_board: {
    // CUE-2026-10-21 CE award chasers (Kiko approved 08:11Z): projects in For Client Awarding also carry `awaiting`.
    kind: 'read', needsProject: false, schema: {},
    run: () => zbBoardAwaiting_(getProjectBoard())
  },
  list_unsigned_docs: {
    // CUE-SIGNATURES-2026-10-21 (Kiko 08:16Z "build", spec 06-freelancer-signatures.md): every freelancer FSA and AR still
    // "Waiting for signature", with the project's event dates, for Cue's signature chaser. Read only. Supplier ARs are left out.
    kind: 'read', needsProject: false, schema: {},
    run: () => zbUnsignedDocs_()
  },
  send_doc_reminder: {
    // CUE-SIGNATURES-2026-10-21: one reminder Kiko approved in Cue, to one freelancer, from freelancers@ (Kiko 08:09Z).
    // Sends only for docs still unsigned under that email; never changes a doc's status. reminder_id is the ledger key
    // (Doc Reminders tab), so a retry never sends twice.
    kind: 'queue', needsProject: false,
    schema: { reminder_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{8,120}$/ },
      email: { type: 'string', required: true, max: 200, re: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ },
      docs: { type: 'array', required: true, minItems: 1, maxItems: 20, items: {
        doc: { type: 'string', required: true, oneOf: ['FSA', 'AR'] }, id: { type: 'string', required: true, re: /^[A-Za-z0-9._-]{1,60}$/ } } },
      subject: { type: 'string', required: true, nonBlank: true, max: 200 },
      body: { type: 'string', required: true, nonBlank: true, max: 4000 } },
    run: (r) => zbDocReminder_(r.args)
  },
  add_project: {
    // addProject (12289): Business Lead/Manager only; refuses a second project with the same name and date; makes folders
    // after its lock and reports folderError. It does not issue a project number (that happens on first requirement write).
    kind: 'write', needsProject: false, retrySafe: true,
    schema: {
      intake_key: { type: 'string', required: true, max: 200 },     // 'gmail:<threadId>' or 'hubspot:<dealId>'
      'project name': { type: 'string', required: true, max: 200 },
      'event date': { type: 'string', required: true, max: 10, re: /^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})$/ },
      account: { type: 'string', max: 200 }, contact: { type: 'string', max: 200 }, 'account owner': { type: 'string', max: 200 },
      'event specialist': { type: 'string', max: 200 }, 'event type': { type: 'string', max: 100 }, scale: { type: 'string', max: 50 },
      'client project id': { type: 'string', max: 100 }
    },
    find: (r) => zbFindProject_(r.args['project name'], r.args['event date']),
    run: (r) => {
      const v = Object.assign({}, r.args); delete v.intake_key;          // never 'project status' or 'admin status'
      const res = addProject(v, { opKey: 'zap_' + r.command_id });
      return { project_id: res.created || '', folderError: res.folderError || '', skipped: res.skipped || [] };
    },
    check: (r, res) => {
      if (!res.project_id) return { ok: false, error: 'addProject returned no project id' };
      const p = getProject(res.project_id, ['admin']).project || {};
      if (res.folderError) return { ok: false, partial: true, error: 'project made, folders failed: ' + res.folderError, evidence: { project: p } };
      return { ok: true, evidence: { project_id: p.id, project_number: p.number || '(issued on first requirement write)', name: p.name } };
    }
  },
  add_requirement_lines: {
    // addRequirementLines (5406): appends to Requirements and the Requirement ID Registry. Not idempotent, so an
    // Uncertain outcome is never retried automatically.
    kind: 'write', needsProject: true, retrySafe: false,
    schema: { lines: { type: 'array', required: true, minItems: 1, maxItems: 100, items: {
      item: { type: 'string', required: true, nonBlank: true, max: 200 }, description: { type: 'string', max: 2000 },
      unit_cost: { type: 'number', min: 0 }, discounted: { type: 'number', min: 0 }, qty: { type: 'number', positive: true },
      occurrence: { type: 'number', positive: true }, price: { type: 'number', min: 0 }, section: { type: 'string', max: 100 }
    } } },
    // REQ-BLANK-QTY-2026-11-25 (Kiko: a line "can be approved as blank", "saves as blank and then we update later on"; "yes" to
    // building it, n8n2 chat 25 Nov 2026): qty may be left out, and the Quantity cell is then saved blank, never 1.
    run: (r, proj) => {
      const t = proj.title || proj.name || '';
      const rows = r.args.lines.map(l => [r.project_id, t, '', l.item, l.description || '', zbNum_(l.unit_cost), zbNum_(l.discounted),
        l.qty == null ? '' : l.qty, zbNum_(l.occurrence, 1), zbNum_(l.price), l.section || '']);
      return addRequirementLines(rows, rows.map(() => null), rows.map(() => []));
    },
    check: (r, res) => (res && res.reqIds && res.reqIds.length === r.args.lines.length)
      ? { ok: true, evidence: { reqIds: res.reqIds, firstRow: res.firstRow } }
      : { ok: false, error: 'line count did not match: asked ' + r.args.lines.length + ', got ' + ((res && res.reqIds) || []).length }
  },
  save_ce_requirements: {
    // updateCeSaveSteps (5343) runs lines / subs / links in order and answers each step {ok} or {err}; earlier steps stay
    // written when a later one fails. Each of these three steps is safe to repeat (overwrite, or matched by key), so a
    // retry re-sends only the failed steps. Filed CE versions are separate copies (fileCe) and are not touched.
    kind: 'write', needsProject: true, retrySafe: true, resumable: true,
    // Nested shapes are the ones CE Desk sends (CEDesk.html 1650-1760) and the step functions read (Code.gs 2288, 5465,
    // 13382). Narrower on purpose: no new keys, no editing an existing scope (scopeId), no clearing a link (link: null).
    schema: {
      lines: { type: 'array', minItems: 1, maxItems: 200, items: {      // updateCeRequirementLines: [{reqId, set}]
        reqId: { type: 'string', required: true, re: /^[A-Za-z0-9._-]{1,60}$/ },
        set: { type: 'object', required: true, minKeys: 1, fields: {
          category: { type: 'string', nonBlank: true, max: 200 }, description: { type: 'string', max: 2000 },
          quantity: { type: 'number', min: 0 }, occurence: { type: 'number', min: 0 },   // 'occurence' is the sheet's spelling
          'ce section': { type: 'string', max: 50 }, 'unit cost': { type: 'number', min: 0, clearable: true },
          'discounted cost': { type: 'number', min: 0, clearable: true }, 'unit price': { type: 'number', min: 0 } } } } },
      subs: { type: 'array', minItems: 1, maxItems: 200, items: {       // addCeSubScopes items: new sub-items only
        key: { type: 'string', required: true, re: /^[A-Za-z0-9_.-]{1,60}$/ },   // its idempotency key (cesub_<key>)
        reqId: { type: 'string', required: true, re: /^[A-Za-z0-9._-]{1,60}$/ },
        category: { type: 'string', required: true, nonBlank: true, max: 200 }, description: { type: 'string', max: 2000 },
        quantity: { type: 'number', min: 0 }, occurrence: { type: 'number', min: 0 }, cost: { type: 'number', min: 0 },
        link: { type: 'string', re: /^((pkg|inv):)?[A-Za-z0-9._-]{1,60}$/i } } },
      links: { type: 'array', minItems: 1, maxItems: 500, items: {      // ceSetRequirementLinks: [{reqId, link: {kind, id}}]
        reqId: { type: 'string', required: true, re: /^[A-Za-z0-9._-]{1,60}$/ },
        link: { type: 'object', required: true, fields: {
          kind: { type: 'string', required: true, oneOf: ['pkg', 'inv'] }, id: { type: 'string', required: true, re: /^[A-Za-z0-9._-]{1,60}$/ } } } } }
    },
    needsOne: ['lines', 'subs', 'links'],
    run: (r, proj, prior) => {
      const q = {};
      ['lines', 'subs', 'links'].forEach(k => { if (r.args[k] && !(prior && prior[k] && prior[k].ok)) q[k] = k === 'subs' ? [r.args.subs, []] : r.args[k]; });
      return Object.keys(q).length ? updateCeSaveSteps(r.project_id, q) : {};
    },
    check: (r, res, prior) => {
      const steps = Object.assign({}, prior || {});
      ['lines', 'subs', 'links'].forEach(k => { if (res && res[k]) steps[k] = res[k].err ? { ok: false, err: String(res[k].err).slice(0, 500) } : { ok: true }; });
      if (res && res.subs && res.subs.ok && res.subs.ok.problems && res.subs.ok.problems.length) steps.subs = { ok: false, err: 'problems: ' + JSON.stringify(res.subs.ok.problems).slice(0, 300) };
      const want = ['lines', 'subs', 'links'].filter(k => r.args[k]);
      const bad = want.filter(k => !(steps[k] && steps[k].ok));
      return bad.length ? { ok: false, partial: true, steps, error: 'steps not done: ' + bad.join(', ') } : { ok: true, steps };
    }
  }
};

/* ---------- library entry (called by the adapter web app's doPost) ---------- */
// Unlike other public functions, guestGate_ runs only after the signature is checked (in zbHandle_), so an unsigned
// caller reaches no Canvas code at all: not even the save stopwatch or the open-cache bump guestGate_ does.
function zapBridge(raw, sig) {
  if (String(activeEmail_() || '')) throw new Error('This is only for the Zapier adapter.');
  const s = String(sig || '');   // GPT-DOOR-2026-10-23: no signature = a ChatGPT call, checked by its key instead
  if (!s && zbDeskCall_(raw)) return JSON.stringify(zbDeskDoor_(String(raw || ''), Date.now()));   // SERVICE-DESK-DOOR-2026-11-07
  if (s && ciCall_(raw)) return JSON.stringify(ciDoor_(String(raw || ''), s, Date.now()));   // CHARTER-INCOMING-2026-11-16 (CharterIncoming.gs)
  return JSON.stringify(s ? zbHandle_(String(raw || ''), s, Date.now(), false) : zbGptDoor_(String(raw || ''), Date.now()));
}

/* GPT-DOOR-2026-10-23 (Kiko 05:26Z "Let chatgpt access and edit the backend"). A custom GPT Action can't compute the HMAC or a
 * plan's payload hashes, so it sends the ChatGPT key (Admin > System Config > API keys, GPT_DOOR_KEY) in the body instead.
 * Only ZB_GPT_ACTIONS_ are open. Everything after the key check is the same bridge path as Cue's: strict arguments, the
 * bridge identity's role checks, the ledger, replays. Each write gets a one-command plan the door claims itself, keyed by
 * its command_id, so a repeat with the same payload replays and a changed payload under the same command_id is refused. */
const ZB_GPT_ACTIONS_ = ['search_projects', 'get_project', 'find_similar_projects', 'canvas_link', 'list_project_files',
  'ce_lines', 'ce_update_costs', 'add_requirement_lines', 'save_ce_requirements',
  'make_project_folders', 'intake_add_project', 'intake_add_lines', 'intake_save_costs', 'intake_remove',
  'expense_evidence', 'expense_add', 'expense_edit', 'save_project_file'];   // GPT-EXPENSES-2026-10-23
ZB_GPT_ACTIONS_.push('get_readiness', 'status_digest', 'gpt_guide');   // GPT-READINESS-2026-10-23 (Kiko 06:55Z): Cue's read-only readiness + digest
/* GPT-GUIDE-2026-10-23 (Kiko 07:33Z "Build": stop re-pasting the GPT's instructions). The GPT's skills are text files in Drive
 * folder "_ChatGPT Guide" (Accounts): 00-index.md plus one <part>.md per skill (instructions + reference). gpt_guide returns one
 * of them; when two files share a name the newest wins, so a skill is updated by uploading a new file. Read only. Script
 * Property GPT_GUIDE_FOLDER_ID overrides the folder. The pasted GPT prompt keeps the hard rules; the guide never loosens them. */
const ZB_GPT_GUIDE_FOLDER_ = '1TtvYNx6zoxWEK1WuAbIIOavBTzceImwj', ZB_GPT_GUIDE_MAX_ = 60000;
ZB_ACTIONS_.gpt_guide = {
  kind: 'read', needsProject: false, schema: { part: { type: 'string', re: /^[a-z0-9-]{1,40}$/ } },
  run: (r) => zbGptGuide_(r.args.part || 'index')
};
function zbGptGuide_(part) {
  const id = String(PropertiesService.getScriptProperties().getProperty('GPT_GUIDE_FOLDER_ID') || ZB_GPT_GUIDE_FOLDER_);
  const it = DriveApp.getFolderById(id).getFiles(), best = {};
  while (it.hasNext()) {
    const f = it.next(), m = String(f.getName()).match(/^(?:\d+-)?([a-z0-9-]+)\.(?:md|txt)$/i);
    if (!m || f.isTrashed()) continue;
    const k = m[1].toLowerCase(), t = f.getLastUpdated().getTime();
    if (!best[k] || t > best[k].t) best[k] = { f, t };
  }
  const parts = Object.keys(best).filter(k => k !== 'index').sort(), b = best[part];
  if (!b) throw new Error('no guide part "' + part + '"; parts: ' + (parts.join(', ') || 'none'));
  const text = b.f.getBlob().getDataAsString('UTF-8');
  return { part, parts, updated: new Date(b.t).toISOString(), text: text.slice(0, ZB_GPT_GUIDE_MAX_), cut: text.length > ZB_GPT_GUIDE_MAX_ };
}
/* GPT-READ-KEY-2026-11-13 (Kiko 13 Nov 2026 15:12Z: "a separate credential restricted to read-only access for initial testing"
 * for local Docker agents; card "Build read-only key" 15:13:11Z). A second door key, Script Property GPT_DOOR_READ_KEY, saved in
 * Admin > System Config > API keys. It opens only the door actions whose kind is 'read'; every save is refused here, in Canvas,
 * so it stays read only whatever the client sends. It starts with "ro-" so the connector can show read tools only. */
const ZB_GPT_RO_PROP_ = 'GPT_DOOR_READ_KEY', ZB_GPT_RO_PREFIX_ = 'ro-';
/** 'full' (the ChatGPT key), 'read' (the read-only key), 'board', 'role:<role>' (AGENT-ROLE-KEYS-2026-12-15) or '' (none).
 * Keys under 24 characters never match. roles = { accounts: key, events: key, admin: key, finance: key }. */
function zbGptKeyKind_(key, full, ro, board, roles) {
  if (typeof key !== 'string' || !key) return '';
  const h = zbHash_(key);
  if (String(full || '').length >= 24 && zbSafeEq_(h, zbHash_(full))) return 'full';
  if (String(ro || '').length >= 24 && zbSafeEq_(h, zbHash_(ro))) return 'read';
  if (String(board || '').length >= 24 && zbSafeEq_(h, zbHash_(board))) return 'board';   // BOARD-KEY-2026-11-17
  const R = roles || {};
  for (const k of Object.keys(R)) if (String(R[k] || '').length >= 24 && zbSafeEq_(h, zbHash_(R[k]))) return 'role:' + k;   // AGENT-ROLE-KEYS-2026-12-15
  return '';
}
/* BOARD-KEY-2026-11-17 (Kiko 17 Nov 2026 13:55Z, test only: "a SEPARATE least-privilege read-only dashboard credential ... Scope
 * is board reads only: project identity/status and required requirement/pricing fields"). A third door key, Script Property
 * GPT_DOOR_BOARD_KEY (starts with "bd-"), for the KKD dashboard's Project board. It opens one action, board_intake, and nothing
 * else; board_intake is not open to the ChatGPT key or the read-only key. Not live until Kiko approves the release and saves
 * the key in Admin > System Config > API keys. */
const ZB_GPT_BOARD_PROP_ = 'GPT_DOOR_BOARD_KEY', ZB_GPT_BOARD_PREFIX_ = 'bd-', ZB_BOARD_ONLY_ = ['board_intake'];
/** True when a door action only reads (a fixed kind 'read'; an action that decides its kind per call counts as a save). */
function zbGptIsRead_(action) {
  const a = zbOwn_(ZB_ACTIONS_, action) ? ZB_ACTIONS_[action] : null;
  return !!a && typeof a.kindOf !== 'function' && a.kind === 'read';
}
const ZB_GPT_KEYS_ = ['key', 'command_id', 'task_id', 'action', 'project_id', 'expected_project_number', 'args', 'openaiFileIdRefs'];
const ZB_GPT_LOG_TAB_ = '_ChatGPT Door Log';
const ZB_GPT_LOG_HEAD_ = ['Time', 'Action', 'Project ID', 'Command ID', 'Status', 'OK', 'Record IDs', 'Drive links', 'Error'];
function zbGptDoor_(raw, now) {   // every call is logged, refusals too (a bad key is logged without the key)
  const seen = {}, out = zbGptDoorRun_(raw, now, seen);
  const who = seen.ro ? 'read-only key' : seen.role ? zbGptRoleName_(seen.role) + ' key' : '';   // AGENT-ROLE-KEYS-2026-12-15: the log names the role key
  zbGptLog_(seen.q || { action: String(seen.action || '').slice(0, 60), command_id: '' }, out, who ? who + (seen.task ? ', ' + seen.task : '') : seen.task, seen.pid);
  return out;
}
function zbGptDoorRun_(raw, now, seen) {
  let r; try { r = JSON.parse(raw); } catch (e) { return zbOut_('Rejected', {}, { error: 'body is not JSON' }); }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return zbOut_('Rejected', {}, { error: 'body must be a JSON object' });
  seen.action = r.action;
  if (bsIsBoardKey_(r.key)) { seen.task = 'board store'; return bsDoor_(r, now); }   // BOARD-STORE-2026-11-25 (src/BoardStore.gs): per-chat board keys
  const props = PropertiesService.getScriptProperties();
  const secret = String(props.getProperty('GPT_DOOR_KEY') || ''), roKey = String(props.getProperty(ZB_GPT_RO_PROP_) || '');
  const boardKey = String(props.getProperty(ZB_GPT_BOARD_PROP_) || '');   // BOARD-KEY-2026-11-17
  const roles = {}; Object.keys(ZB_GPT_ROLE_PROPS_).forEach(k => { roles[k] = String(props.getProperty(ZB_GPT_ROLE_PROPS_[k]) || ''); });   // AGENT-ROLE-KEYS-2026-12-15
  if (secret.length < 24 && roKey.length < 24 && boardKey.length < 24 && !Object.keys(roles).some(k => roles[k].length >= 24)) return zbOut_('Rejected', {}, { error: 'The ChatGPT door is off. Kiko saves a ChatGPT key in Admin > System Config > API keys.' });
  const which = zbGptKeyKind_(r.key, secret, roKey, boardKey, roles);
  if (!which) return zbOut_('Rejected', {}, { error: 'bad key' });
  if (which.indexOf('role:') === 0) seen.role = which.slice(5);   // AGENT-ROLE-KEYS-2026-12-15
  const extra = Object.keys(r).filter(k => ZB_GPT_KEYS_.indexOf(k) < 0);
  if (extra.length) return zbOut_('Rejected', r, { error: 'unexpected field: ' + extra[0].slice(0, 40) });
  if (which === 'board') {   // BOARD-KEY-2026-11-17: the board key opens board_intake only
    seen.task = 'board key';
    if (ZB_BOARD_ONLY_.indexOf(String(r.action)) < 0) return zbOut_('Rejected', r, { error: 'this key opens board_intake only' });
    if (r.project_id || r.expected_project_number) return zbOut_('Rejected', r, { error: 'board_intake takes no project' });
    const bq = { command_id: 'board-' + Utilities.getUuid(), task_id: 'board', action: 'board_intake', args: {} };
    seen.q = bq;
    return zbGptMask_(zbHandle_(JSON.stringify(bq), '', now, true));
  }
  if (ZB_GPT_ACTIONS_.indexOf(String(r.action)) < 0) return zbOut_('Rejected', r, { error: 'this action is not open to ChatGPT' });
  if (which !== 'full' && GML_FULL_KEY_ONLY_.indexOf(String(r.action)) >= 0) { seen.ro = which === 'read'; return zbOut_('Rejected', r, { error: String(r.action).slice(0, 60) + ' is open to the ChatGPT key only' }); }   // GPT-MAIL GM1
  if (which === 'read' && !zbGptIsRead_(r.action)) { seen.ro = true; return zbOut_('Rejected', r, { error: 'this key is read only: ' + String(r.action).slice(0, 60) + ' is a save' }); }
  if (seen.role) {   // AGENT-ROLE-KEYS-2026-12-15 (R-AGT-1): a role key opens every read and its own role's saves
    if (!zbGptIsRead_(r.action) && (ZB_GPT_ROLE_SAVES_[seen.role] || []).indexOf(String(r.action)) < 0)
      return zbOut_('Rejected', r, { error: "This key's role (" + zbGptRoleName_(seen.role) + ") can't use " + String(r.action).slice(0, 60) + '. Nothing was saved.' });
    const argBad = zbGptRoleArgsBad_(seen.role, String(r.action), r.args);   // AGENT-RESTRICTIONS-2026-12-16 (R-AGT-18)
    if (argBad) return zbOut_('Rejected', r, { error: argBad });
  }
  seen.ro = which === 'read';
  const fbad = zbGptFiles_(r); if (fbad) return zbOut_('Rejected', r, { error: fbad });
  const cid = r.command_id == null || r.command_id === '' ? 'gpt-' + Utilities.getUuid() : String(r.command_id);
  // task_id is ChatGPT's own grouping and only labels the log row; each write gets its own plan under 'gpt:' + command_id.
  const q = { command_id: cid, task_id: 'gpt:' + cid, action: r.action, args: r.args == null ? {} : r.args };
  /* GPT-PID-2026-11-03 (bug fix): the @Canvas connector offers project_id as a top-level field on every read. An action that
   * takes no project at that level (canvas_link, expense_evidence) refused it with "project_id not allowed for this action",
   * and ChatGPT retried 2 or 3 times at 30 to 60 s each. On the ChatGPT door only, that project_id now goes into args when the
   * action names one there (expense_evidence) and is left out otherwise (canvas_link). Cue's signed bridge is unchanged. */
  const act = zbOwn_(ZB_ACTIONS_, r.action) ? ZB_ACTIONS_[r.action] : null;
  if (r.project_id && act && !act.needsProject && typeof act.kindOf !== 'function') {
    const a = q.args;
    if (a && typeof a === 'object' && !Array.isArray(a) && act.schema && zbOwn_(act.schema, 'project_id') && !zbOwn_(a, 'project_id')) a.project_id = r.project_id;
  } else if (r.project_id) q.project_id = r.project_id;
  if (r.expected_project_number) q.expected_project_number = r.expected_project_number;
  seen.q = q; seen.task = r.task_id;
  seen.pid = r.project_id ? String(r.project_id).slice(0, 60) : '';   // GPT-PID-LOG-2026-11-03: the log shows the project ChatGPT sent, even when the envelope drops it
  return zbGptMask_(zbHandle_(JSON.stringify(q), '', now, true)); // SITE-ACCESS-1-2026-10-28 F3: ChatGPT gets masked numbers
}

/* SERVICE-DESK-DOOR-2026-11-07 (Kiko 7 Nov 2026, service desk chat: "the fact that i sent it here its should be approved";
 * "check out quick actions and see how things are done. so u can replicate it when i give that command to you"; "yes" to
 * building this door; spec docs/specs/service-desk-quick-actions.md, Feature Board card sd-1-receipts-door).
 * Kiko's service desk (a Claude session) runs the same bridge actions the ChatGPT door opens, which call the functions behind
 * Canvas's quick actions, so every save keeps Canvas's own checks, lock, IDs, audit log and notices.
 * No key: each call carries a ticket, a small file the service desk saves in Kiko's own Drive folder through his Google sign-in,
 * whose text is the SHA-256 of the request. The door takes the call only when that file is in the service desk folder, is owned
 * by Kiko, was made in the last 5 minutes, and its text equals the hash of the request it came with. Kiko turns the door off by
 * removing info@'s access to the folder. Answers are masked as for ChatGPT, and every call, refusals too, is logged to the
 * ledger book's tab _Service Desk Log. */
const ZB_DESK_FOLDER_ = '1yJ_CE9OXWrZZQPd-xdmYqVZ3sAuyElkB';   // Kiko's My Drive: "Service desk (Canvas tickets and receipts)"
const ZB_DESK_OWNER_ = 'kikodacanay@blankspaceevent.com';
const ZB_DESK_TICKET_MS_ = 5 * 60 * 1000, ZB_DESK_SKEW_MS_ = 60 * 1000;
const ZB_DESK_KEYS_ = ['desk', 'ticket', 'req'];
const ZB_DESK_REQ_KEYS_ = ['command_id', 'action', 'project_id', 'expected_project_number', 'args'];
const ZB_DESK_LOG_TAB_ = '_Service Desk Log';
/** PURE: true when a raw body is a service desk call ({"desk":1,...}); anything else goes on to the ChatGPT door as before. */
function zbDeskCall_(raw) {
  let r; try { r = JSON.parse(String(raw || '')); } catch (e) { return false; }
  return !!r && typeof r === 'object' && !Array.isArray(r) && r.desk === 1;
}
function zbDeskDoor_(raw, now) {
  const seen = {}, out = zbDeskDoorRun_(raw, now, seen);
  zbGptLog_(seen.q || { action: String(seen.action || '').slice(0, 60), command_id: '' }, out, 'desk', seen.pid, ZB_DESK_LOG_TAB_);
  return out;
}
/** The ticket check. '' = good; otherwise why it was refused. f is the Drive file (tests pass a stand-in). */
function zbDeskTicketCheck_(f, req, now) {
  if (!f || f.isTrashed()) return 'ticket not found';
  let owner = ''; try { owner = String(f.getOwner().getEmail() || '').toLowerCase(); } catch (e) { owner = ''; }
  if (owner !== ZB_DESK_OWNER_) return 'ticket is not Kiko\'s';
  let inFolder = false; const ps = f.getParents();
  while (ps.hasNext()) if (ps.next().getId() === ZB_DESK_FOLDER_) inFolder = true;
  if (!inFolder) return 'ticket is not in the service desk folder';
  const age = now - f.getDateCreated().getTime();
  if (age > ZB_DESK_TICKET_MS_ || age < -ZB_DESK_SKEW_MS_) return 'ticket is too old';
  const text = String(f.getBlob().getDataAsString('UTF-8') || '').trim().toLowerCase();
  return zbSafeEq_(text, zbHash_(req)) ? '' : 'ticket does not match the request';
}
function zbDeskDoorRun_(raw, now, seen) {
  let r; try { r = JSON.parse(raw); } catch (e) { return zbOut_('Rejected', {}, { error: 'body is not JSON' }); }
  const extra = Object.keys(r).filter(k => ZB_DESK_KEYS_.indexOf(k) < 0);
  if (extra.length) return zbOut_('Rejected', {}, { error: 'unexpected field: ' + extra[0].slice(0, 40) });
  if (typeof r.ticket !== 'string' || !/^[\w-]{20,80}$/.test(r.ticket)) return zbOut_('Rejected', {}, { error: 'ticket missing' });
  if (typeof r.req !== 'string' || !r.req) return zbOut_('Rejected', {}, { error: 'req missing' });
  let o; try { o = JSON.parse(r.req); } catch (e) { return zbOut_('Rejected', {}, { error: 'req is not JSON' }); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return zbOut_('Rejected', {}, { error: 'req must be a JSON object' });
  seen.action = o.action;
  const oextra = Object.keys(o).filter(k => ZB_DESK_REQ_KEYS_.indexOf(k) < 0);
  if (oextra.length) return zbOut_('Rejected', o, { error: 'unexpected field: ' + oextra[0].slice(0, 40) });
  let f = null; try { f = DriveApp.getFileById(r.ticket); } catch (e) { f = null; }
  const bad = zbDeskTicketCheck_(f, r.req, now);
  if (bad) return zbOut_('Rejected', o, { error: bad });
  if (ZB_GPT_ACTIONS_.indexOf(String(o.action)) < 0 && ZB_DESK_ONLY_.indexOf(String(o.action)) < 0) return zbOut_('Rejected', o, { error: 'this action is not open to the service desk' });
  if (GML_FULL_KEY_ONLY_.indexOf(String(o.action)) >= 0) return zbOut_('Rejected', o, { error: 'this action is open to the ChatGPT key only' });   // GPT-MAIL GM1
  const fr = { args: o.args }, fbad = zbGptFiles_(fr); if (fbad) return zbOut_('Rejected', o, { error: fbad });
  const cid = o.command_id == null || o.command_id === '' ? 'desk-' + Utilities.getUuid() : String(o.command_id);
  const q = { command_id: cid, task_id: 'desk:' + cid, action: o.action, args: fr.args == null ? {} : fr.args };
  // Same rule as the ChatGPT door (GPT-PID-2026-11-03): a top-level project_id goes into args when the action takes it there.
  const act = zbOwn_(ZB_ACTIONS_, o.action) ? ZB_ACTIONS_[o.action] : null;
  if (o.project_id && act && !act.needsProject && typeof act.kindOf !== 'function') {
    const a = q.args;
    if (a && typeof a === 'object' && !Array.isArray(a) && act.schema && zbOwn_(act.schema, 'project_id') && !zbOwn_(a, 'project_id')) a.project_id = o.project_id;
  } else if (o.project_id) q.project_id = o.project_id;
  if (o.expected_project_number) q.expected_project_number = o.expected_project_number;
  seen.q = q; seen.pid = o.project_id ? String(o.project_id).slice(0, 60) : '';
  return zbGptMask_(zbHandle_(JSON.stringify(q), '', now, true));
}

/* SITE-ACCESS-1-2026-10-28 F3 (Kiko 28 Oct 04:44Z "yes"; spec site-access-audit/SPEC.md R4: "Answers to ChatGPT (GPT door and
 * @Canvas connector) carry bank and GCash numbers as the last 4 only, TINs masked, and no personal phones or home addresses").
 * The door runs as the bridge's Manager identity, so results can carry full account numbers (getProject payBank, Transfers bank
 * columns, Payment Request rows). They are cut here, on the server, before the answer leaves Apps Script; the GPT prompt rule stays
 * as a second layer. GPT door path only: the HMAC-signed Cue bridge (zbHandle_ called from zapBridge with a signature) is
 * unchanged. A ChatGPT task that needs a full number asks Canvas to match (expense_evidence already matches on the server).
 *   - account / GCash number fields (and "no" beside a "bank"): every run of 6 or more digits becomes "•••• " + its last 4;
 *   - TIN fields: "•••-•••-•••-" + the last 3 digits;
 *   - birthday, emergency contact (name and number) and home address: removed wherever they appear;
 *   - mobile, phone, contact number and address: removed from records that carry bank details (payees and freelancers), so a
 *     client's business phone on a project contact still goes through. */
const ZB_GPT_ACCT_RE_ = /(^|\s)(account ?(no|numbers?|num|#)|accountnumbers?|acct|acc no|bank account|bank (no|number)|gcash)(\s|$)/;
// Bank and account name cells sometimes carry the number too ("GCash 0917 ..."): their digit runs are masked, the words stay.
const ZB_GPT_BANKTXT_RE_ = /^(bank|bank name|preferred bank|(bank )?(account|acct) name)$/;
const ZB_GPT_TIN_RE_ = /^(tin|tin (no|number|#)|tax id|tax id (no|number)|tax identification number|billed tin)$/;
const ZB_GPT_DROP_RE_ = /^(birthday|birth ?date|date of birth|emergency contact.*|ecn|home address|permanent address)$/;
const ZB_GPT_PAYEE_DROP_RE_ = /^(mobile|mobile (no|number)|contact (no|number)|phone|phone (no|number)|address|ec)$/;
const zbGptKey_ = k => String(k).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim();
function zbGptMaskNo_(v) {
  if (v == null || v === '' || typeof v === 'boolean') return v;
  return String(v).replace(/\+?\d[\d\s.\-]{4,}\d/g, run => { const n = run.replace(/\D/g, ''); return n.length >= 6 ? '•••• ' + n.slice(-4) : run; });
}
function zbGptMaskTin_(v) {
  if (v == null || v === '' || typeof v === 'boolean') return v;
  const n = String(v).replace(/\D/g, ''); return n.length > 3 ? '•••-•••-•••-' + n.slice(-3) : n ? '•••' : String(v);
}
/** PURE (unit-tested). A masked copy of a door answer; the original object (it may be a kept page copy) is never changed. */
function zbGptMask_(v, depth) {
  depth = depth || 0;
  if (v == null || typeof v !== 'object' || depth > 30 || v instanceof Date) return v;
  if (Array.isArray(v)) return v.map(x => zbGptMask_(x, depth + 1));
  const keys = Object.keys(v), K = keys.map(zbGptKey_), hasBank = K.indexOf('bank') >= 0;
  const payee = hasBank || K.some(k => ZB_GPT_ACCT_RE_.test(k));
  const out = {};
  keys.forEach((k, i) => {
    const n = K[i], x = v[k];
    if (ZB_GPT_DROP_RE_.test(n) || (payee && ZB_GPT_PAYEE_DROP_RE_.test(n))) return;
    const acct = ZB_GPT_ACCT_RE_.test(n) || ZB_GPT_BANKTXT_RE_.test(n) || (n === 'no' && hasBank), tin = ZB_GPT_TIN_RE_.test(n);
    if ((acct || tin) && x && typeof x === 'object') out[k] = zbGptMaskAll_(x, tin ? zbGptMaskTin_ : zbGptMaskNo_, depth + 1);
    else out[k] = acct ? zbGptMaskNo_(x) : tin ? zbGptMaskTin_(x) : zbGptMask_(x, depth + 1);
  });
  return out;
}
// Every plain value under a number field (a list of accounts, say) gets the same mask.
function zbGptMaskAll_(v, f, depth) {
  if (v == null || depth > 30) return v;
  if (Array.isArray(v)) return v.map(x => zbGptMaskAll_(x, f, depth + 1));
  if (typeof v === 'object') { const o = {}; Object.keys(v).forEach(k => { o[k] = zbGptMaskAll_(v[k], f, depth + 1); }); return o; }
  return f(v);
}
// One row per ChatGPT call in the ledger book (tab _ChatGPT Door Log), for the read-only write check. Never blocks the answer.
function zbGptLog_(q, out, task, pid, tab) {   // tab: the service desk door logs to its own tab (SERVICE-DESK-DOOR-2026-11-07)
  try {
    const id = PropertiesService.getScriptProperties().getProperty('ZAD_LEDGER_ID'); if (!id) return;
    tab = tab || ZB_GPT_LOG_TAB_;
    const ss = SpreadsheetApp.openById(id), sh = ss.getSheetByName(tab) || ss.insertSheet(tab);
    if (sh.getLastRow() === 0) sh.appendRow(ZB_GPT_LOG_HEAD_);
    const t = JSON.stringify([out.result, out.steps, out.evidence]) || '', uniq = a => a.filter((x, i) => a.indexOf(x) === i);
    const ids = uniq(t.match(/\b(REQ\d{2}-[\w-]+|SCP\d{2}-[\w-]+|S-\d{3,12}[A-Z0-9]{2}|AP-[A-Z0-9]{1,6}-[A-Z0-9]{1,6}-\d{1,4}|ENT-\d{2,}-\d{2,}-\d{1,4})\b/g) || []);
    const links = uniq(t.match(/https:\/\/(drive|docs)\.google\.com\/[^"\s\\]+/g) || []);
    const cell = v => { const s = String(v == null ? '' : v).slice(0, 5000); return /^[=+\-@]/.test(s) ? "'" + s : s; };   // never a formula
    sh.appendRow([new Date(), q.action, q.project_id || (q.args && q.args.project_id) || pid || '', q.command_id + (task ? ' (' + task + ')' : ''), out.status, out.ok ? 'yes' : 'no',
      ids.join(', '), links.join(' '), out.error || ''].map((v, i) => i === 0 ? v : cell(v)));
  } catch (e) { /* the log never fails the call */ }
}
// The one-command plan for a ChatGPT write, claimed through the normal claim_plan path. null = claimed (or already claimed).
function zbGptPlan_(r, now) {
  const body = zbPayloadHash_(r);
  const out = zbWrite_({ command_id: 'plan:' + r.task_id, task_id: r.task_id, action: 'claim_plan', args: { plan_hash: zbHash_(body),
    commands: [{ command_id: r.command_id, payload_hash: body }] } }, ZB_ACTIONS_.claim_plan, now);
  if (out.status === 'Completed' || (out.status === 'Replayed' && out.original_status === 'Completed')) return null;
  return zbOut_(out.status === 'Rejected' ? 'Rejected' : 'Blocked', r, { error: 'plan: ' + (out.error || out.status) });
}

/* GPT-EXPENSES-2026-10-23 (Kiko 05:47Z: "allow chatgpt to add, modify project expenses thru the backend and attach screenshots
 * of images - proof of transfer, receipt, and other files"). Files: in args, {file: "<name of a file Kiko attached in the chat>"}
 * or {drive_url: "<Drive link>"} stands for one file. The door fetches it (openaiFileIdRefs' download_link, or the Drive file as
 * this script's owner) and puts {name, mime, data} in its place, so the action gets the file the way Cue sends it. */
const ZB_GPT_MAX_FILE_ = 10 * 1024 * 1024;   // saveProjectFile_'s limit (QUOTE_MAX_BYTES_)
function zbGptFiles_(r) {
  const a = r.args, refs = r.openaiFileIdRefs == null ? [] : r.openaiFileIdRefs;
  if (!Array.isArray(refs)) return 'openaiFileIdRefs must be a list';
  if (!a || typeof a !== 'object' || Array.isArray(a)) return '';
  const slots = [a].concat(Array.isArray(a.files) ? a.files.filter(f => f && typeof f === 'object' && !Array.isArray(f)) : []);
  for (const o of slots) {
    if (!zbOwn_(o, 'file') && !zbOwn_(o, 'drive_url')) continue;
    let got;
    try { got = zbOwn_(o, 'file') ? zbGptFetchRef_(String(o.file || ''), refs) : zbGptFetchDrive_(String(o.drive_url || '')); }
    catch (e) { return zbErr_(e); }
    if (got.bytes.length > ZB_GPT_MAX_FILE_) return '"' + got.name.slice(0, 80) + '" is over 10 MB. Save it to Drive and send its link instead.';
    delete o.file; delete o.drive_url;
    o.name = String(o.name || got.name).slice(0, 150); o.mime = got.mime; o.data = Utilities.base64Encode(got.bytes);
  }
  return '';
}
const zbGptMime_ = m => { m = String(m || '').toLowerCase().split(';')[0].trim(); return m === 'image/jpg' ? 'image/jpeg' : m; };
function zbGptFetchRef_(name, refs) {
  const hit = refs.filter(x => x && typeof x === 'object' && (String(x.name || '') === name || String(x.id || '') === name));
  if (!name || !hit.length) throw new Error('No attached file named "' + name.slice(0, 80) + '". Attach it in the chat and send its exact name.');
  const ref = hit[0], url = String(ref.download_link || '');
  if (!/^https:\/\//i.test(url)) throw new Error('"' + name.slice(0, 80) + '" came with no download link. Attach it again.');
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  if (res.getResponseCode() !== 200) throw new Error('Could not download "' + name.slice(0, 80) + '" (' + res.getResponseCode() + '). Attach it again.');
  const blob = res.getBlob();
  return { name: String(ref.name || name), mime: zbGptMime_(ref.mime_type || blob.getContentType()), bytes: blob.getBytes() };
}
function zbGptFetchDrive_(url) {
  const m = url.match(/\/d\/([\w-]{20,})/) || url.match(/[?&]id=([\w-]{20,})/) || url.match(/^([\w-]{20,})$/);
  if (!m) throw new Error('That is not a Drive file link.');
  let f; try { f = DriveApp.getFileById(m[1]); f.getName(); } catch (e) { throw new Error('Canvas can\'t open that Drive file. Share it with info@blankspaceevent.com.'); }
  const blob = f.getBlob();
  return { name: f.getName(), mime: zbGptMime_(f.getMimeType()), bytes: blob.getBytes() };
}
// A Canvas refusal ("... Nothing was saved.") saved nothing, so the door reports it Rejected; anything else stays an error.
function zbGptRefusal_(e) { const m = zbErr_(e); if (/Nothing was saved\.?\s*$/.test(m)) return { refused: m }; throw e; }

// expense_add: Cue's record_expense under the ledger. request_id is the command's own, so AiExpense.gs's step memory and the
// ledger agree. A retry of a Partial save puts the steps that landed back into that memory first, so it never redoes them.
ZB_ACTIONS_.expense_add = {
  kind: 'write', needsProject: true, resumable: true,
  schema: { plan: ZB_ACTIONS_.record_expense.schema.plan, files: ZB_ACTIONS_.record_expense.schema.files },
  run: (r, proj, prior) => {
    const rid = 'gpt-' + String(r.command_id).replace(/[^A-Za-z0-9:_-]/g, '').slice(0, 70);
    const steps = prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : null;
    if (steps) { const key = 'cx_' + rid.replace(/[^\w-]/g, '').slice(0, 60), cache = CacheService.getScriptCache();
      if (!cache.get(key)) { const ok = {}; Object.keys(steps).forEach(k => { if (steps[k] && steps[k].ok) ok[k] = steps[k]; });
        cache.put(key, JSON.stringify({ steps: ok }), 21600); } }
    return ZB_ACTIONS_.record_expense.run(Object.assign({}, r, { args: { request_id: rid, plan: r.args.plan, files: r.args.files || [] } }));
  },
  check: (r, res) => {
    if (!res || res.ok === false) return { ok: false, rejected: true, error: String((res && res.error) || 'refused') };
    if (res.recorded) return { ok: true };
    const wrote = Object.keys(res.steps || {}).some(k => k !== 'check' && res.steps[k] && res.steps[k].ok);
    return wrote ? { ok: false, partial: true, steps: res.steps, error: 'stopped at ' + res.stopped_at + ': ' + (res.error || '') }
      : { ok: false, rejected: true, error: String(res.error || 'refused') };
  }
};
// transfer_move_proof: PROOF-MOVE-2026-11-07 (Kiko 7 Nov 2026 15:47Z "fix it now!!!!!"): a proof saved on the wrong person's line goes
// to a new Paid line for the right person (transferMoveProof_ in Code.gs). Service desk only.
ZB_ACTIONS_.transfer_move_proof = {
  kind: 'write', needsProject: true,
  schema: { request_id: { type: 'string', required: true, re: /^AP-[A-Za-z0-9-]{3,40}$/ }, from_name: { type: 'string', required: true, max: 120 },
    from_confirmation: { type: 'string', required: true, max: 120 }, to_name: { type: 'string', required: true, max: 120 },
    amount: { type: 'number', required: true, positive: true }, date: { type: 'string', required: true, max: 10, re: /^\d{4}-\d{2}-\d{2}$/ },
    confirmation: { type: 'string', required: true, max: 120 } },
  run: (r) => { try { return transferMoveProof_(r.project_id, r.args); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => res && res.moved ? { ok: true } : { ok: false, rejected: true, error: String((res && (res.refused || res.error)) || 'refused') }
};
const ZB_DESK_ONLY_ = ['transfer_move_proof']; // PROOF-MOVE-2026-11-07: the service desk door only, never the ChatGPT door
// expense_edit: Canvas's Edit request (editPaymentRequest): unpaid requests only, and each change carries the value it replaces.
const ZB_GPT_EDIT_ = { amount: 'amount', cost_type: 'cost type', expense_type: 'expense type', payee: 'payee', payment_stage: 'payment stage',
  payment_date_required: 'payment date required', supplier_quotation: 'supplier quotation' };
const zbFromTo_ = (t) => ({ type: 'object', fields: { from: { type: t, max: 500 }, to: { type: t, required: true, max: 500 } } });
ZB_ACTIONS_.expense_edit = {
  kind: 'write', needsProject: true,
  schema: { request_id: { type: 'string', required: true, re: /^AP-[A-Za-z0-9-]{3,40}$/ }, scope_id: { type: 'string', required: true, re: /^SCP\d{2}-\d{3,}-\d{2,}$/ },
    changes: { type: 'object', required: true, minKeys: 1, fields: { amount: { type: 'object', fields: { from: { type: 'number' }, to: { type: 'number', required: true, positive: true } } },
      cost_type: zbFromTo_('string'), expense_type: zbFromTo_('string'), payee: zbFromTo_('string'), payment_stage: zbFromTo_('string'),
      payment_date_required: zbFromTo_('string'), supplier_quotation: zbFromTo_('string') } } },
  run: (r) => {
    const ch = {}, a = r.args, cols = Object.keys(ZB_GPT_EDIT_).map(k => ZB_GPT_EDIT_[k]);
    // AGENT-TOOLS-R3-2026-12-15 (R-AGT-14): the bridge runs as a Manager, and Canvas lets a Manager fix a paid request's payee,
    // stage, date or cost type. An agent asks Kiko instead (paid_expense_fix_request, a Cue card).
    const row = () => { const P = table_(SRC.SCOPES, 'Payment Request');
      return objects_(P, ['request id', 'scope id'].concat(cols), x => norm_(x[col_(P, 'request id')]) === norm_(a.request_id) && String(x[col_(P, 'scope id')]).trim() === a.scope_id)[0] || {}; };
    // One lock holds the paid check and the edit (editPaymentRequest's own locked_ joins it), so a transfer recorded in between
    // can't let an agent change a request that is now Paid.
    let res; try { res = locked_(() => {
      if (paidOf_(paidByRequest_(), a.request_id).rows.length) return { refused: a.request_id + ' is Paid. Ask Kiko with paid_expense_fix_request. Nothing was saved.' };
      // A change sent without its was-value takes the value Canvas holds now (the page does the same from what it loaded).
      const was = row();
      Object.keys(a.changes).forEach(k => { const c = a.changes[k], h = ZB_GPT_EDIT_[k];
        ch[h] = { from: c.from != null ? c.from : String(was[h] == null ? '' : was[h]), to: c.to }; });
      if (!Object.keys(ch).length) return { refused: 'Nothing to change. Nothing was saved.' };
      return { out: editPaymentRequest(r.project_id, a.scope_id, a.request_id, ch) };
    }); } catch (e) { return zbGptRefusal_(e); }
    if (res.refused) return res;
    const out = res.out;
    const now = row();
    return { saved: true, request_id: a.request_id, scope_id: a.scope_id, skipped: (out && out.skipped) || [],
      was: Object.keys(a.changes).reduce((o, k) => { o[k] = ch[ZB_GPT_EDIT_[k]].from; return o; }, {}),
      now: { amount: num_(now.amount), cost_type: now['cost type'] || '', expense_type: now['expense type'] || '', payee: now.payee || '', payment_stage: now['payment stage'] || '' } };
  },
  check: (r, res) => {
    if (res && res.refused) return { ok: false, rejected: true, error: res.refused };
    const c = r.args.changes, n = (res && res.now) || {}, off = [];
    if (c.amount && Math.abs(Number(n.amount) - c.amount.to) > 0.005) off.push('amount reads ' + n.amount);
    ['cost_type', 'expense_type', 'payee', 'payment_stage'].forEach(k => { if (c[k] && String(n[k]).trim() !== String(c[k].to).trim() && (res.skipped || []).indexOf(ZB_GPT_EDIT_[k]) < 0) off.push(k + ' reads ' + n[k]); });
    return off.length ? { ok: false, error: 'read back differs: ' + off.join('; ') } : { ok: true };
  }
};

function zbHandle_(raw, sig, now, gpt) {
  let r; try { r = JSON.parse(raw); } catch (e) { return zbOut_('Rejected', {}, { error: 'body is not JSON' }); }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return zbOut_('Rejected', {}, { error: 'body must be a JSON object' });
  const props = PropertiesService.getScriptProperties();
  if (r.action === 'save_correction_receipt' || r.action === 'save_replacement_outcome')
    return zbSignedCorrection_(raw, sig, r, now, gpt, props);
  const auth = gpt ? '' : zbAuth_(raw, sig, r, now, props.getProperty('ZAD_SECRET'));   // a ChatGPT call was checked by its key
  if (auth) return zbOut_('Rejected', r, { error: auth });
  try { guestGate_('zapBridge', []); } catch (e) { return zbOut_('Blocked', r, { error: zbErr_(e) }); }
  if (SW_.fn === 'zapBridge') SW_.fn = 'zapBridge ' + String(r.action || '').slice(0, 60); // PAY-SAVE-LAPS-2026-11-06: Save Timings names the action
  const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);   // no 'constructor', '__proto__'
  if (own(ZB_FORBIDDEN_, r.action)) return zbOut_('Rejected', r, { error: ZB_FORBIDDEN_[r.action] });
  // GPT-PROJECT-STATUS-FIX-2026-11-13 (Codex review of #640): a signed Cue call picks its own task_id, so a 'gpt:' prefix alone
  // does not prove the ChatGPT door. Only the doors (gpt true) may reach a ChatGPT-only action; zbPstatSet_ then keeps out the desk.
  if (!gpt && ZB_GPT_ONLY_.indexOf(String(r.action)) >= 0) return zbOut_('Rejected', r, { error: ZB_FORBIDDEN_.set_project_status });
  const a = own(ZB_ACTIONS_, r.action) ? ZB_ACTIONS_[r.action] : null;
  if (!a) return zbOut_('Rejected', r, { error: 'unknown action' });
  r.args = r.args == null ? {} : r.args;
  const bad = zbEnvelope_(r, a) || zbValidate_(r.args, a.schema, '')
    || (a.needsOne && !a.needsOne.some(k => zbOwn_(r.args, k) && Array.isArray(r.args[k]) && r.args[k].length) ? 'nothing to write: send at least one of ' + a.needsOne.join(', ') : '');
  if (bad) return zbOut_('Rejected', r, { error: bad });
  const actAs = String(props.getProperty('ZAD_ACT_AS') || '').trim().toLowerCase();
  if (!actAs) return zbOut_('Blocked', r, { error: 'adapter identity not configured' });
  if (isKiko_(actAs)) return zbOut_('Blocked', r, { error: 'adapter identity must be the dedicated bridge account, not an owner' });
  ACCT_AS_ = actAs; ACCT_ROLE_ = null; GUEST_ROLE_ = null; GUEST_OK_ = false;   // run as that user, like acctBridge
  try {
    // Exactly Manager: not Business Lead (more than the bridge needs) and not Accountant (acctRole_ maps it to Business Lead).
    if (roleOf_(actAs) !== 'Manager' || !hasFullAccess_()) return zbOut_('Blocked', r, { error: 'adapter identity must be a Manager row in Settings > Users' });
    // CUE-GENERIC-BRIDGE-2026-10-27: run_function is a read or a write as the allow-list says (kindOf); every other action is fixed.
    const kind = typeof a.kindOf === 'function' ? a.kindOf(r) : a.kind;
    if (gpt && kind === 'write' && !a.plan) { const pl = zbGptPlan_(r, now); if (pl) return pl; }
    return kind === 'read' ? zbRead_(r, a) : kind === 'queue' ? zbQueue_(r, a) : zbWrite_(r, a, now);
  } catch (e) {
    return zbOut_('Blocked', r, { error: zbErr_(e) });
  } finally { ACCT_AS_ = ''; ACCT_ROLE_ = null; GUEST_ROLE_ = null; GUEST_OK_ = false; }
}

/* ---------- checks ---------- */
function zbAuth_(raw, sig, r, now, secret) {
  if (!secret) return 'adapter not configured';
  const ts = Number(r.ts);
  if (!ts || Math.abs(now - ts) > ZB_SKEW_MS_) return 'stale or missing ts';
  const want = zbHex_(Utilities.computeHmacSha256Signature(String(r.ts) + '.' + raw, secret));
  return zbSafeEq_(want, sig.toLowerCase()) ? '' : 'bad signature';
}

// The dedicated correction signer is restricted to two already-bound writes.
function zbSignedCorrection_(raw, sig, r, now, gpt, props) {
  const reject = error => zbOut_('Rejected', r, {error});
  const key = props.getProperty('ZAD_CORRECTION_SECRET');
  if (gpt || !/^[a-f0-9]{64}$/.test(key || '') || key === props.getProperty('ZAD_SECRET') ||
      !/^[a-f0-9]{64}$/.test(sig || '') || !Number.isSafeInteger(r.ts) ||
      zbAuth_(raw, sig, r, now, key)) return reject('correction signer unauthorized');
  const record = x => x && typeof x === 'object' && !Array.isArray(x);
  if (raw.length > 16000 || Object.keys(r).sort().join(',') !== 'action,args,ts' || !record(r.args))
    return reject('invalid correction request');
  const receiptAction = r.action === 'save_correction_receipt';
  if (receiptAction && Object.keys(r.args).join(',') !== 'receipt') return reject('invalid correction receipt');
  const value = receiptAction ? r.args.receipt : r.args;
  if (!record(value) || !/^DRF-\d+$/.test(value.reply_id || '')) return reject('invalid correction binding');
  const allowed = receiptAction
    ? 'card_id reply_id number msg_id handoff_key revision action to_role copy_roles decline_id note status received_at'
    : 'card_id reply_id number msg_id original_handoff_key original_revision replacement_handoff_key replacement_revision receiver dispatch wake pickup';
  if (Object.keys(value).some(k => !allowed.split(' ').includes(k))) return reject('invalid correction fields');
  try {
    const result = receiptAction ? agdSaveCorrectionReceipt_(value) : agdSaveReplacementOutcome_(value);
    return result.ok ? zbOut_('Completed', r, {result}) : reject(result.error);
  } catch (e) {
    return zbOut_('Blocked', r, {error:'correction storage unavailable'});
  }
}

function zbEnvelope_(r, a) {
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(String(r.command_id || ''))) return 'command_id missing or malformed';
  if (!String(r.task_id || '')) return 'task_id missing';
  if (a.needsProject && !ZB_PID_RE_.test(String(r.project_id || ''))) return 'project_id missing or malformed';
  if (!a.needsProject && r.project_id) return 'project_id not allowed for this action';
  if (r.expected_project_number && !ZB_PNO_RE_.test(String(r.expected_project_number))) return 'expected_project_number malformed';
  if (typeof r.args !== 'object' || Array.isArray(r.args)) return 'args must be an object';
  if (a.plan) {
    if (r.command_id !== 'plan:' + r.task_id) return 'a plan claim must use command_id plan:<task_id>';
    const cs = Array.isArray(r.args.commands) ? r.args.commands : [];
    if (!cs.length) return 'a plan needs at least one command';
    const ids = {};
    for (const c of cs) {
      if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(c).sort().join(',') !== 'command_id,payload_hash') return 'each plan command is exactly {command_id, payload_hash}';
      if (!/^[A-Za-z0-9:_-]{8,120}$/.test(String(c.command_id)) || /^plan:/.test(String(c.command_id))) return 'plan command_id malformed';
      if (!/^[0-9a-f]{64}$/.test(String(c.payload_hash))) return 'plan payload_hash malformed';
      if (ids[c.command_id]) return 'duplicate command_id in plan'; ids[c.command_id] = 1;
    }
    if (r.args.recovers != null && !new RegExp('^' + String(r.args.recovers).replace(/[^A-Za-z0-9:_-]/g, '') + '-recovery-[1-9]$').test(String(r.task_id)))
      return 'a recovery task must be named <recovered task>-recovery-<1..9>';
  }
  return '';
}

// Strict, recursive argument check (review 07:57Z). Schema keys are matched as own properties only, so 'constructor',
// 'toString' or '__proto__' is an unexpected argument, never a schema hit.
const zbOwn_ = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
function zbValidate_(args, schema, at) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return (at ? at.slice(0, -1) : 'args') + ' must be an object';
  for (const k of Object.keys(args)) if (!zbOwn_(schema, k)) return 'unexpected argument: ' + at + k;
  for (const k of Object.keys(schema)) { const bad = zbCheck_(zbOwn_(args, k) ? args[k] : undefined, schema[k], at + k); if (bad) return bad; }
  return '';
}
function zbCheck_(v, s, name) {
  // Review 08:08Z: an explicit null is never a value, so {lines: null} or set: {category: null} can't pass as "absent".
  // '' is a value only for a plain text field, or a number field marked clearable (CE Desk sends '' to clear a cost).
  if (v === undefined) return s.required ? 'missing argument: ' + name : '';
  // nullable first (Codex review, PR 911): a from that echoes a read's null, or a to of null that clears a CE line value.
  if (v === null) return s.nullable ? '' : s.required ? 'missing argument: ' + name : name + ' must not be null';
  if (v === '') {
    if (s.required) return 'missing argument: ' + name;
    if (s.nonBlank) return name + ' is blank';
    return s.type === 'string' || s.clearable ? '' : name + ' must be ' + s.type;
  }
  const t = Array.isArray(v) ? 'array' : typeof v;
  if (t !== s.type) return name + ' must be ' + s.type;
  if (t === 'string') {
    if (s.max && v.length > s.max) return name + ' is too long';
    if (s.nonBlank && !v.trim()) return name + ' is blank';
    if (s.re && !s.re.test(v)) return name + ' is not in the expected format';
    if (s.oneOf && s.oneOf.indexOf(v) < 0) return name + ' must be one of ' + s.oneOf.join(', ');
  } else if (t === 'number') {
    if (!isFinite(v)) return name + ' must be a finite number';
    if (s.min != null && v < s.min) return name + ' must be at least ' + s.min;
    if (s.positive && !(v > 0)) return name + ' must be more than 0';
  } else if (t === 'array') {
    if (s.minItems && v.length < s.minItems) return name + ' is empty';
    if (s.maxItems && v.length > s.maxItems) return name + ' has too many items';
    if (s.items) for (let i = 0; i < v.length; i++) { const bad = zbValidate_(v[i], s.items, name + '[' + i + '].'); if (bad) return bad; }
  } else if (t === 'object') {
    if (s.fields) { const bad = zbValidate_(v, s.fields, name + '.'); if (bad) return bad; }
    if (s.minKeys && Object.keys(v).length < s.minKeys) return name + ' has nothing to write';
  }
  return '';
}

/**
 * Cue's CE award chasers: each project in For Client Awarding gets awaiting = { since, ce_total, ce_no }. since (YYYY-MM-DD,
 * Manila) is the latest Changes-tab entry that set PROJECT STATUS to For Client Awarding, the same log the Timeline reads
 * (tsEnter_); '' when the log has none (Cue then uses the CE email date). ce_total and ce_no come from the active CE
 * (ceActiveTotals_). Read only; any failure leaves the board as it was.
 */
/* ---------- CUE-CECOST-2026-10-22: CE line costs ---------- */
const ZB_CE_COLS_ = { req_id: 'requirement id', category: 'category', description: 'description', qty: 'quantity', occurrence: 'occurence',
  unit_cost: 'unit cost', discounted: 'discounted cost', unit_price: 'unit price', section: 'ce section' };
function zbCeNum_(v) { if (v === '' || v == null) return null; const n = Number(String(v).replace(/[,\u20b1\s]/g, '')); return isFinite(n) ? Math.round(n * 100) / 100 : null; }
/** The project's Requirements rows (its CE lines), one per Requirement ID, and its active CE number. Read only. */
function zbCeLines_(pid) {
  const R = table_(SRC.SCOPES, 'Requirements'), mine = by_(R, 'project id', pid), c = {};
  Object.keys(ZB_CE_COLS_).forEach(k => { c[k] = col_(R, ZB_CE_COLS_[k]); });
  if (c.req_id < 0 || c.unit_cost < 0) throw new Error('The Requirements tab has no Requirement ID or Unit Cost column.');
  const seen = {}, lines = [];
  const rmc = col_(R, 'removed from ce'); // REQ-CANCEL-2026-10-30
  R.rows.forEach(r => {
    if (!mine(r)) return;
    if (rmc >= 0 && /requirement is never deleted/i.test(String(r[rmc] || ''))) return; // REQ-CANCEL-2026-10-30: kept as Cancelled, off the CE
    const id = String(r[c.req_id] || '').trim(); if (!id || seen[id]) return; seen[id] = 1;
    const v = k => c[k] >= 0 ? r[c[k]] : '';
    lines.push({ req_id: id, category: String(v('category') || '').trim().slice(0, 200), description: String(v('description') || '').trim().slice(0, 600),
      qty: zbCeNum_(v('qty')), occurrence: zbCeNum_(v('occurrence')), unit_cost: zbCeNum_(v('unit_cost')), discounted: zbCeNum_(v('discounted')),
      unit_price: zbCeNum_(v('unit_price')), section: String(v('section') || '').trim().slice(0, 50) });
  });
  const ce = getCheckCe(pid) || {};
  return { project_id: pid, ce_no: ce.ceNo || '', ce_url: ce.url || '', lines: lines.slice(0, 200), more: lines.length > 200 };
}
// The ordinary ce_lines result describes Requirements rows. Independent checklist
// audits can also request the stable links saved in the exact active CE version.
function zbActiveCeLinks_(projectId) {
  const source = ckcSources_(projectId);
  const ce = source.ce();
  if (!ce) return {ce_no: '', status: 'no_active_ce', items: []};
  const version = source.ceVer(ce);
  if (version.none) return {ce_no: ce.ceNo, status: 'unavailable', items: []};
  const lines = version.lines.filter(line => line && line.section !== 'unc');
  return {ce_no: ce.ceNo, status: 'available', more: lines.length > 200,
    items: lines.slice(0, 200).map(line => ({
      item_id: ckcId_(line.id), requirement_id: ckcId_(line.reqId)
    }))};
}
/** Writes the approved unit costs. Each line's cost must still be what Cue showed Kiko (was), else that line is refused.
 * Every line is read back after the save. Returns { ok, saved, lines: [{req_id, before, after, ok, why}] }. */
function zbCeUpdateCosts_(pid, list) {
  const now = zbCeLines_(pid), by = {}; now.lines.forEach(l => { by[l.req_id] = l; });
  const out = [], set = [];
  list.forEach(o => {
    const l = by[o.req_id], want = Math.round(Number(o.unit_cost) * 100) / 100;
    if (!l) { out.push({ req_id: o.req_id, ok: false, why: 'not a CE line of this project' }); return; }
    const was = l.unit_cost == null ? 0 : l.unit_cost;
    if (Math.abs(was - want) < 0.005) { out.push({ req_id: o.req_id, before: was, after: was, ok: true, why: 'already this cost' }); return; }   // a retry after a save
    if (o.was != null && Math.abs(was - o.was) >= 0.005) { out.push({ req_id: o.req_id, before: was, after: was, ok: false, why: 'its cost changed in Canvas to ' + was + ' since Cue read it' }); return; }
    set.push({ reqId: o.req_id, set: { 'unit cost': want } });
    out.push({ req_id: o.req_id, before: was, want, ok: false });
  });
  const res = set.length ? updateCeRequirementLines(pid, set) : { skipped: [] };
  const back = {}; if (set.length) zbCeLines_(pid).lines.forEach(l => { back[l.req_id] = l; });
  out.forEach(x => { if (x.want == null) return;
    const after = back[x.req_id] && back[x.req_id].unit_cost != null ? back[x.req_id].unit_cost : 0;
    x.after = after; x.ok = Math.abs(after - x.want) < 0.005;
    if (!x.ok) x.why = ((res.skipped || []).find(s => s.indexOf(x.req_id) === 0)) || 'Canvas did not take it (the Unit Cost cell may be a formula)';
    delete x.want; });
  return { ok: true, saved: out.filter(x => x.ok && x.before !== x.after).length, lines: out, ce_no: now.ce_no };
}

/* ---------- CUE-STATUS-2026-10-22: status digest and approved TRI items ---------- */
const ZB_ST_MAX_ = { projects: 25, items: 15 };
const ZB_ST_PHASES_ = ['Execution', 'Closure'];                     // For Production Start or later, not Completed
const ZB_ST_SCOPE_OFF_ = /cancel|not awarded|dropped|removed|void/i, ZB_ST_SCOPE_DONE_ = /done|complete|closed|liquidat/i;
const ZB_ST_MAIN_RE_ = /main|primary|point|poc|project|event|lead|owner|head|manager/i;
/** The projects a status read covers: the project_ids asked for, else every active one (For Production Start or later, not BSE's own
 * accounts, event no more than past days ago), soonest event first. STATUS-FRIDAY-2026-10-29: shared by status_digest and client_status. */
function zbStPick_(ids, past) {
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const from = Utilities.formatDate(new Date(Date.parse(today + 'T12:00:00Z') - past * 864e5), 'UTC', 'yyyy-MM-dd');
  const want = {}; ids.forEach(x => { want[x] = 1; });
  let own = []; try { own = sysOwnKeys_(); } catch (e) { own = []; }
  const ownKey = a => String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const seen = {}, list = [];
  getProjectsAll_().forEach(p => {
    const id = String(p.id || '').trim(); if (!id || /^#/.test(id) || seen[id]) return; seen[id] = 1;
    const date = aifIso_(p.date);
    if (ids.length) { if (!want[id]) return; }
    else if (ZB_ST_PHASES_.indexOf(phaseOfStatus_(p.status)) < 0 || own.indexOf(ownKey(p.account)) >= 0 || (date && date < from)) return;
    list.push({ id, name: String(p.name || '').slice(0, 200), account: String(p.account || '').slice(0, 200), status: String(p.status || ''), date });
  });
  list.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
  return { today, from, list };
}
function zbStatusDigest_(ids, past) {
  const pk = zbStPick_(ids, past), today = pk.today, from = pk.from;
  const list = pk.list.map(p => Object.assign(p, { contact: null, tri: { open: 0, closed: 0, overdue: [], risks: [], issues: [], tasks: [] }, scope: { done: 0, total: 0 }, money: null, suppliers: [], overdue_bills: [] }));
  const keep = list.slice(0, ZB_ST_MAX_.projects), by = {}, missing = [];
  keep.forEach(p => { by[p.id] = p; });
  if (!keep.length) return { today, from, projects: [], more: 0, missing };
  const txt = (v, n) => zbPayTxt_(v).slice(0, n || 300);
  // TRI Tracker › TRI: open and closed counts; open items with their deadline (late ones first).
  try {
    objects_(table_(SRC.TRI, 'TRI'), ['project id', 'id', 'type', 'description', 'assigned to', 'deadline', 'status', 'likelihood', 'impact']).forEach(t => {
      const p = by[String(t['project id'] || '').trim()]; if (!p || !String(t.description || '').trim()) return;
      if (CKC_OPEN_RE_.test(String(t.status || ''))) { p.tri.closed++; return; }
      p.tri.open++;
      const type = /risk/i.test(t.type) ? 'Risk' : /issue/i.test(t.type) ? 'Issue' : 'Task', due = aifIso_(t.deadline);
      const it = { id: txt(t.id, 20), type, description: txt(t.description, 300), assigned_to: txt(t['assigned to'], 120), deadline: due,
        status: txt(t.status, 40) || 'Open', likelihood: txt(t.likelihood, 40), impact: txt(t.impact, 40), late: !!due && due < today };
      if (it.late) p.tri.overdue.push(it);
      (type === 'Risk' ? p.tri.risks : type === 'Issue' ? p.tri.issues : p.tri.tasks).push(it);
    });
    keep.forEach(p => { ['overdue', 'risks', 'issues', 'tasks'].forEach(k => {
      p.tri[k].sort((a, b) => (b.late - a.late) || (a.deadline || '9999').localeCompare(b.deadline || '9999'));
      p.tri[k + '_n'] = p.tri[k].length; p.tri[k] = p.tri[k].slice(0, ZB_ST_MAX_.items); }); });
  } catch (e) { missing.push('TRI Tracker: ' + zbErr_(e)); }
  // Scope completion (Scope Categories): cancelled scopes do not count.
  try {
    objects_(table_(SRC.SCOPES, 'Scope Categories'), ['event id', 'status']).forEach(x => {
      const p = by[String(x['event id'] || '').trim()]; if (!p || ZB_ST_SCOPE_OFF_.test(String(x.status || ''))) return;
      p.scope.total++; if (ZB_ST_SCOPE_DONE_.test(String(x.status || ''))) p.scope.done++;
    });
  } catch (e) { missing.push('Scope Categories: ' + zbErr_(e)); }
  // CE vs payment requests, billed and collected (the CFO Advisor's own read).
  try {
    const f = aiFinanceSnapshot_({ project_ids: keep.map(p => p.id) });
    (f.missing || []).forEach(m => missing.push(String(m).slice(0, 200)));
    (f.projects || []).forEach(x => { const p = by[x.id]; if (!p) return;
      const sum = (a, k) => Math.round((a || []).reduce((s, o) => s + (Number(o[k]) || 0), 0) * 100) / 100;
      p.money = { ce_no: x.ce ? x.ce.ce_no : '', ce_cost: x.ce ? x.ce.cost : null, ce_total: x.ce ? x.ce.total : null,
        requested: sum(x.costs, 'amount'), paid: sum(x.costs, 'paid'), billed: sum(x.billed, 'amount'), collected: sum(x.collected, 'net') };
      { const cm = x.cost_management || {}; // BRIDGE-COST-FIGURES-2026-10-26: the Cost Management box's EAC, ETC and Variance
        Object.assign(p.money, { etc: cm.etc, eac: cm.eac, budget: cm.budget, budget_ce: cm.budget_ce, variance: cm.variance, variance_basis: cm.variance_basis }); }
      // Supplier names, so Cue can keep them out of client emails.
      p.suppliers = (x.costs || []).map(c => String(c.supplier || '').trim()).filter((n, i, a) => n && a.indexOf(n) === i).slice(0, 30); });
  } catch (e) { missing.push('money: ' + zbErr_(e)); }
  // Client billings past due and not fully collected (Finance Desk's rule, as in overdue_billings).
  try {
    zbPayBills_(today).forEach(b => { const p = by[b.pid];
      if (p && b.days_late != null && b.days_late > 0 && b.balance != null && b.balance > 0.005)
        p.overdue_bills.push({ no: b.no, balance: b.balance, due: b.due, days_late: b.days_late }); });
  } catch (e) { missing.push('billings: ' + zbErr_(e)); }
  // The main client contact: a project contact (main or primary first), else the account's Client Desk contact.
  try { zbStContacts_(keep); } catch (e) { missing.push('contacts: ' + zbErr_(e)); }
  return { today, from, projects: keep, more: list.length - keep.length, missing: missing.slice(0, 10) };
}

/** Sets p.contact on each project: a project contact (main or primary first), else the account's Client Desk contact; null when
 * neither has a client email. Throws when the contact tabs can't be read. STATUS-FRIDAY-2026-10-29: shared by both status reads. */
function zbStContacts_(keep, all) {   // all: also p.contacts, every usable contact of the event (client_status's To list)
  const P = table_(SRC.ADMIN, 'PROJ Contacts'), K = table_(CD.sheetId, CD.contactsTab);
  const g = (T, r, n) => { const i = col_(T, n); return i < 0 ? '' : zbPayTxt_(r[i]); };
  const ok = e => ZB_PAY_EMAIL_RE_.test(e) && !ZB_PAY_OWN_RE_.test(e);
  const proj = (P.missing ? [] : P.rows).map(r => ({ pid: g(P, r, 'project id'), name: g(P, r, 'contact name'), role: g(P, r, 'role / title'), email: g(P, r, 'email').toLowerCase() })).filter(c => ok(c.email));
  const co = (K.missing ? [] : K.rows).map(r => ({ company: norm_(g(K, r, 'company')), name: g(K, r, 'contact name'), email: g(K, r, 'email address').toLowerCase(),
    role: [g(K, r, 'position / title'), g(K, r, 'relationship'), g(K, r, 'role group')].join(' '), gone: !!g(K, r, 'exception date') || g(K, r, 'email / contact status') === CD.bounced }))
    .filter(c => !c.gone && ok(c.email));
  const best = a => a.filter(c => ZB_ST_MAIN_RE_.test(c.role))[0] || a[0] || null;
  keep.forEach(p => {
    const pc = best(proj.filter(c => c.pid === p.id)), cc = pc ? null : best(co.filter(c => c.company && c.company === norm_(p.account)));
    const c = pc || cc;
    p.contact = c ? { name: c.name.slice(0, 120), email: c.email, role: c.role.slice(0, 120), source: pc ? 'project contacts' : 'Client Desk' } : null;
    if (!all) return;
    const seen = {}, mine = proj.filter(x => x.pid === p.id).map(x => Object.assign({ source: 'project contacts' }, x))
      .concat(co.filter(x => x.company && x.company === norm_(p.account)).map(x => Object.assign({ source: 'Client Desk' }, x)));
    p.contacts = (c ? [Object.assign({ source: p.contact.source }, c)] : []).concat(mine).filter(x => !seen[x.email] && (seen[x.email] = 1)).slice(0, 12)
      .map(x => ({ name: String(x.name || '').slice(0, 120), email: x.email, role: String(x.role || '').trim().slice(0, 120), source: x.source }));
  });
}

/* CLIENT-TEXT-HIDE-2026-10-29, copied for client_status (STATUS-FRIDAY-2026-10-29) from Canvas Client Code.gs (C208), names prefixed zb.
   Keep the two in step: the Friday status email must cut the same text the client site cuts.
   (Kiko 29 Oct 09:23Z, F9 spec R1-R8, /mnt/project-files/client-text-hide/SPEC.md).
   Project text typed by staff is cleaned on the way to the site; the sheets are never changed.
   R1 clients: a supplier name in the text is shown as "supplier" ("Safelift's" -> "supplier's").
   R2 clients and crew: a peso amount is cut. A peso amount has P, PHP, Php or the peso sign before it, or PHP / pesos after it,
      and 3+ digits, a comma or a "k" (P12,000, P500, PHP 12000, Php12k, 12,000 PHP). "P1", "200 pax", "1,200 chairs" stay.
   R3 names: Supplier Database > Main > Supplier, and Common / Display Name when it is a name (60 characters or less, not a note).
      Whole words, capitals ignored.
   R4 a supplier's first word counts as its name when it is 6+ letters, no other supplier name starts with it, and it is not an
      everyday word or a person's first name (Q7). Those words are listed in ZB_TH_FIRST_ (Safelift); the list is in the report.
   R5 venues and talents stay (Main Service: Venue / Event Space, Singer / Band, Talent / Host, Dancers, DJ / Music,
      Drag Performer, Influencer / Content Creator). R6 Business Type National Chain stays.
   R7 crew who are not on the project's client account keep names; only R2 applies to them.
   R8 a supplier name that is also the project's client account is never cut.
   The name list is kept in the script cache for up to 1 hour. If the Supplier Database can't be read, names are not cut
   (amounts still are) and the page still opens. */
const ZB_TH_SUPPLIER_DB_ = '10yrvrc61ZZGYJaYaAW-QVl1pLCJzFkfW4A6awZpxBjo'; // same book as PAY_SUPPLIERS_
const ZB_TH_KEEP_SERVICE_ = /^(venue \/ event space|singer \/ band|talent \/ host|dancers|dj \/ music|drag performer|influencer \/ content creator)$/;
const ZB_TH_KEEP_TYPE_ = /^national chain$/;
const ZB_TH_FIRST_ = [ // R4 first words, checked by hand on 29 Oct 2026 against the live Supplier Database (no everyday words, no first names)
  'blaksand', 'bluelemon', 'brandbuilders', 'ceramikhaus', 'cityhoops', 'coftea', 'colorata', 'desprintify', 'dexact',
  'ecooil', 'filtra', 'flipfun', 'funlimited', 'greenpak', 'herbies', 'hipive', 'iclickmo', 'intermatrix', 'intuit',
  'jklcamo', 'johner', 'johnstones', 'kayleatwork', 'kaylebsky', 'keiken', 'lightview', 'lunavida', 'magiccarpet',
  'manlapaz', 'mastertech', 'momentomp', 'momentoshot', 'monteza', 'multiplay', 'neoprint', 'onehny', 'optimaxx',
  'packtica', 'paoheiah', 'photographia', 'photoparty', 'piksel', 'praiselight', 'primedia', 'printad', 'printhub',
  'prontotek', 'safelift', 'seashell', 'snaptech', 'snapzap', 'spandi', 'spectroom', 'threecolors', 'topcoms',
  'transcare', 'trimazel', 'ubales', 'uniqueverse', 'urbanart', 'verberry', 'verliz', 'wilvereen', 'xentro',
  'zairanna', 'zeravla'];
const ZB_TH_KEEP_ = []; // names or R4 first words Kiko strikes from the pre-release report (they stay visible), lower case
const ZB_TH_WORD_ = 'A-Za-z0-9\u00C0-\u024F';
const ZB_TH_NUM_ = '\\d[\\d,]*(?:\\.\\d+)?\\s?[kK]?';
const ZB_TH_MONEY_ = new RegExp('(?:\u20b1|(?<![' + ZB_TH_WORD_ + '])(?:PHP|Php|php|P)\\.?)\\s?(' + ZB_TH_NUM_ + ')(?:\\s?(?:-|\u2013|to)\\s?(?:\u20b1|PHP|Php|php|P)?\\.?\\s?' + ZB_TH_NUM_ + ')?(?![' + ZB_TH_WORD_ + '])'
  + '|(?<![' + ZB_TH_WORD_ + ',.])(' + ZB_TH_NUM_ + ')(?:\\s?(?:-|\u2013|to)\\s?' + ZB_TH_NUM_ + ')?\\s?(?:PHP|Php|php|pesos?|Pesos?)(?![' + ZB_TH_WORD_ + '])', 'g');
const zbThIsAmount_ = n => { const s = String(n || ''); return /,/.test(s) || /k\s*$/i.test(s) || (s.replace(/\..*$/, '').replace(/\D/g, '').length >= 3); };
const zbThEsc_ = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The names to cut: [{ name, first }] where first marks an R4 first word.
function zbThNames_() {
  const cache = CacheService.getScriptCache();
  try { const hit = cache.get('zbth.names.1'); if (hit) return JSON.parse(hit); } catch (e) { /* read again */ }
  let out;
  try {
    const t = table_(ZB_TH_SUPPLIER_DB_, 'Main'), iN = col_(t, 'supplier'), iD = col_(t, 'common / display name'), iT = col_(t, 'business type'), iS = col_(t, 'main service');
    const at = (r, i) => i >= 0 ? String(r[i] || '').trim() : '';
    const hide = {}, firsts = {}, firstHide = {};
    t.rows.forEach(r => {
      const name = at(r, iN); if (!name) return;
      const first = (name.match(/^[A-Za-z\u00C0-\u024F]+/) || [''])[0].toLowerCase();
      if (first) firsts[first] = (firsts[first] || 0) + 1;
      if (ZB_TH_KEEP_SERVICE_.test(norm_(at(r, iS))) || ZB_TH_KEEP_TYPE_.test(norm_(at(r, iT)))) return; // R5, R6
      const disp = at(r, iD), names = [name].concat(disp && disp.length <= 60 && !/[.!?]\s/.test(disp) ? [disp] : []);
      names.forEach(n => {
        if (ZB_TH_KEEP_.indexOf(n.toLowerCase()) < 0) hide[n.toLowerCase()] = n;
        const bare = n.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/[\s,]+(inc\.?|corp\.?|corporation|opc|co\.)\s*$/i, '').replace(/\s+/g, ' ').trim();
        if (bare.length >= 3 && ZB_TH_KEEP_.indexOf(bare.toLowerCase()) < 0) hide[bare.toLowerCase()] = bare;
      });
      if (first.length >= 6 && ZB_TH_FIRST_.indexOf(first) >= 0) firstHide[first] = 1;
    });
    out = Object.keys(hide).filter(k => k.length >= 2).map(k => ({ name: hide[k] }))
      .concat(Object.keys(firstHide).filter(f => firsts[f] === 1 && ZB_TH_KEEP_.indexOf(f) < 0 && !hide[f]).map(f => ({ name: f, first: true })));
    try { cache.put('zbth.names.1', JSON.stringify(out), 3600); } catch (e) { /* too big for the cache: read each time */ }
  } catch (e) { out = []; }
  return out;
}

// One cleaner per site open: clean(text, client, account).
function zbThCleaner_() {
  let re; // built on the first client text only: crew text needs no names
  const names = () => { if (re === undefined) { const list = zbThNames_().slice().sort((a, b) => b.name.length - a.name.length);
    re = list.length ? new RegExp('(?<![' + ZB_TH_WORD_ + '])(' + list.map(x => zbThEsc_(x.name).replace(/\s+/g, '\\s+').replace(/&/g, '(?:&|and)')).join('|') + ')(?![' + ZB_TH_WORD_ + '])', 'gi') : null; }
    return re; };
  const tidy = s => s.replace(/\(\s*\)/g, '').replace(/\s+([,.;:!?)])/g, '$1').replace(/([(])\s+/g, '$1').replace(/[ \t]{2,}/g, ' ')
    .replace(/(^|\n)[ \t]*[-\u2013:,@\/x]?[ \t]*(?=\n|$)/g, '$1').replace(/[ \t]*(?:[-\u2013:,@\/]|\bat|\bx)[ \t]*$/gim, '').trim();
  return (text, client, account) => {
    if (text == null || text === '') return text;
    let s = String(text), cut = false;
    s = s.replace(ZB_TH_MONEY_, (m, a, b) => zbThIsAmount_(a || b) ? (cut = true, ' ') : m); // R2
    if (client && names()) { // R1, R8
      const w = v => ' ' + norm_(v).replace(/[^a-z0-9]+/g, ' ').trim() + ' ', acct = w(account);
      s = s.replace(re, m => { const k = w(m);
        if (acct.trim() && (acct.indexOf(k) >= 0 || k.indexOf(acct) >= 0)) return m;
        cut = true; return 'supplier'; });
      s = s.replace(/\bsupplier(?:\s+supplier)+\b/gi, 'supplier');
    }
    return cut ? tidy(s) : s;
  };
}

/* ---------- STATUS-FRIDAY-2026-10-29: Cue's Friday client status emails (client_status) ----------
 * Kiko 29 Oct 12:57Z: "lets reopen status updates - sent every Friday. provide an update on the progress of each requirement,
 * show progress based on timeline, Project Readiness score - run first Project Readiness scan before sending, Open Risks and
 * Issues, Task Update. If they want to see more details about the project > Go to Canvas".
 * Per project, the client-safe view the Canvas Client site shows (Code.gs there: clientData0_, clientTimeline, stage_):
 *   - requirements: Scope Categories cards with their stage (Planning, In production, For delivery, Done); a card the CE removed
 *     or a cancelled one is left out, Day manpower cards too (crew only on the site).
 *   - timeline: the workbook's Project timeline table (TASK, START, END, KEY MILESTONE?, COMPLETE?): tasks done, due by today,
 *     late (due and not complete) and the next ones coming up.
 *   - readiness: the Pre-Event Readiness score of the project's last checklist run (ckScoreGet_). Cue runs get_readiness first,
 *     so that run is the fresh scan.
 *   - TRI: open risks and issues with their plan (Mitigation), open tasks, and how many tasks are closed.
 *   - the main client contact (zbStContacts_) and the client site link that opens the project.
 * Text staff typed is cleaned as on the site (zbThCleaner_: supplier names and peso amounts cut). email: true adds the branded
 * email (subject, text, html, the Canvas logo once as logo). Read only: nothing is written or sent. */
const ZB_CS_MAX_ = { projects: 25, reqs: 40, late: 8, next: 5, tri: 12 };
const ZB_CS_GONE_ = /cancel|not awarded|dropped|removed|void/i;        // CCU_GONE_ on the site
const ZB_CS_YES_ = /^(true|yes|y|1|✓|done|complete|completed)$/i;     // tlYes on the site
const ZB_CS_STAGES_ = ['Planning', 'In production', 'For delivery', 'Done'];
// The site's stage_: scope statuses in words a client reads (no sourcing, awarding or payment steps).
function zbCsStage_(status) {
  const s = norm_(status);
  if (/complete|done|closed|liquidat/.test(s)) return 'Done';
  if (/deliver/.test(s)) return 'For delivery';
  if (/production|payment/.test(s)) return 'In production';
  return 'Planning';
}
const zbCsName_ = v => String(v == null ? '' : v).split(/[,;]/).map(x => x.replace(/[^\s<>()]+@[^\s<>()]+/g, '').replace(/[<>()]/g, '').replace(/\s+/g, ' ').trim())
  .filter(Boolean).join(', ');                                       // nameOnly_ on the site: names, never emails
// A timeline date as yyyy-MM-dd; "Oct 24" without a year takes the event's year.
function zbCsDay_(v, year) {
  const s = String(v == null ? '' : v).trim(); if (!s) return '';
  const iso = aifIso_(/\d{4}/.test(s) || !year ? s : s + ' ' + year);
  return /^20\d\d-/.test(iso) ? iso : '';
}

function zbClientStatus_(ids, past, email, idsOnly) {
  const pk = zbStPick_(ids, past), today = pk.today, keep = pk.list.slice(0, ZB_CS_MAX_.projects), by = {}, missing = [];
  // ids_only: the cheap list Cue scans readiness for first (no sheets read beyond the project list).
  if (idsOnly) return { today, from: pk.from, projects: keep.map(p => ({ id: p.id, name: p.name, date: p.date })), more: pk.list.length - keep.length, missing };
  if (!keep.length) return { today, from: pk.from, projects: [], more: 0, missing };
  keep.forEach(p => { by[p.id] = Object.assign(p, { contact: null, contacts: [], link: CLIENT_ONE_LINK_ + '?v=project&p=' + encodeURIComponent(p.id),
    requirements: [], progress: { done: 0, total: 0 }, timeline: null, readiness: null, risks: [], issues: [], tasks: [], tasks_done: 0 }); });
  const clean = zbThCleaner_(), txt = (p, v, n) => String(clean(zbPayTxt_(v), true, p.account) || '').slice(0, n || 300);
  // Requirements: Scope Categories, as the site's Deliverables tab lists them.
  try {
    objects_(table_(SRC.SCOPES, 'Scope Categories'), ['event id', 'category', 'description', 'status', 'removed from ce', 'manpower', 'expense type']).forEach(x => {
      const p = by[String(x['event id'] || '').trim()]; if (!p) return;
      if (String(x['removed from ce'] || '').trim() || ZB_CS_GONE_.test(String(x.status || ''))) return;
      if (/^day\s*\(/i.test(String(x.manpower || '').trim()) && /manpower/i.test(String(x['expense type'] || ''))) return;
      const r = { name: txt(p, x.category, 120), detail: txt(p, x.description, 200), stage: zbCsStage_(x.status) };
      if (!r.name && !r.detail) return;
      p.progress.total++; if (r.stage === 'Done') p.progress.done++;
      if (p.requirements.length < ZB_CS_MAX_.reqs) p.requirements.push(r);
    });
    keep.forEach(p => { p.requirements.sort((a, b) => ZB_CS_STAGES_.indexOf(a.stage) - ZB_CS_STAGES_.indexOf(b.stage)); });
  } catch (e) { missing.push('Scope Categories: ' + zbErr_(e)); }
  // Timeline: the Project timeline table on each project's workbook Timeline tab (or its tab in BSE Project Timelines).
  let urls = {};
  try { objects_(table_(SRC.ADMIN, 'Directory'), ['project id', 'workbook url']).forEach(d => { urls[String(d['project id'] || '').trim()] = d['workbook url']; }); }
  catch (e) { urls = {}; missing.push('Directory: ' + zbErr_(e)); }
  keep.forEach(p => {
    let w; try { w = workbookTimeline_(urls[p.id] || '', p.id, true); } catch (e) { w = { error: zbErr_(e) }; }
    if (w && w.error) { missing.push(p.id + ' timeline: ' + String(w.error).slice(0, 160)); return; }
    const t = ((w && w.tables) || []).filter(x => x.title === 'Project timeline')[0]; if (!t) return;
    const year = (p.date || today).slice(0, 4), tl = { total: 0, done: 0, due: 0, late: [], next: [] };
    t.rows.filter(r => !r._group && String(r.task || '').trim()).forEach(r => {
      const end = zbCsDay_(r.end || r['end date'] || r['stop'] || r.deadline, year), start = zbCsDay_(r.start || r['start date'], year);
      const done = ZB_CS_YES_.test(String(r['complete?'] || r.complete || r.status || '').trim()), mile = ZB_CS_YES_.test(String(r['key milestone?'] || '').trim());
      const it = { task: txt(p, r.task, 160), start, end, milestone: mile };
      tl.total++; if (done) tl.done++;
      if (end && end <= today) { tl.due++; if (!done && tl.late.length < ZB_CS_MAX_.late) tl.late.push(it); }
      else if (!done) tl.next.push(it);
    });
    if (!tl.total) return;
    tl.next = tl.next.sort((a, b) => (b.milestone - a.milestone) || (a.end || a.start || '9999').localeCompare(b.end || b.start || '9999')).slice(0, ZB_CS_MAX_.next)
      .sort((a, b) => (a.end || a.start || '9999').localeCompare(b.end || b.start || '9999'));
    tl.pct = Math.round(tl.done * 100 / tl.total);
    p.timeline = tl;
  });
  // Readiness: the score of the last checklist run (6 hours in the script cache; Cue's get_readiness call just made it).
  try { const sc = ckScoreGet_(keep); keep.forEach(p => { const x = sc[p.id]; if (x && x.total) p.readiness = { ready: x.ready, total: x.total, pct: x.pct }; }); }
  catch (e) { missing.push('readiness: ' + zbErr_(e)); }
  // Risks, issues and tasks: TRI Tracker › TRI, open ones; closed tasks are counted.
  try {
    objects_(table_(SRC.TRI, 'TRI'), ['project id', 'type', 'description', 'mitigation', 'assigned to', 'deadline', 'status', 'likelihood', 'impact']).forEach(t => {
      const p = by[String(t['project id'] || '').trim()]; if (!p || !String(t.description || '').trim()) return;
      const kind = /risk/i.test(t.type) ? 'risks' : /task|action/i.test(t.type) ? 'tasks' : 'issues', closed = CKC_OPEN_RE_.test(String(t.status || ''));
      if (closed) { if (kind === 'tasks') p.tasks_done++; return; }
      const due = aifIso_(t.deadline);
      p[kind].push({ item: txt(p, t.description, 300), plan: txt(p, t.mitigation, 300), assigned: zbCsName_(t['assigned to']).slice(0, 120), deadline: due,
        late: !!due && due < today, status: txt(p, t.status, 40) || 'Open', impact: txt(p, t.impact, 40) });
    });
    keep.forEach(p => ['risks', 'issues', 'tasks'].forEach(k => {
      p[k].sort((a, b) => (b.late - a.late) || (a.deadline || '9999').localeCompare(b.deadline || '9999'));
      p[k] = p[k].slice(0, ZB_CS_MAX_.tri);
    }));
  } catch (e) { missing.push('TRI Tracker: ' + zbErr_(e)); }
  try { zbStContacts_(keep, true); } catch (e) { missing.push('contacts: ' + zbErr_(e)); }
  if (email) keep.forEach(p => Object.assign(p, zbCsMail_(p, today)));
  return Object.assign({ today, from: pk.from, projects: keep, more: pk.list.length - keep.length, missing: missing.slice(0, 10) }, email ? { logo: NTF_LOGO_PNG_ } : {});
}

/* The Friday email, in the BSE look (bseMailTop_: the Canvas logo head, white card, DM Sans or Arial) and the brand voice guide
 * (first name, "event" not "project", no emoji, one exclamation mark at most, "Thank you," then Blank Space Events). */
const ZB_CS_PILL_ = { 'Done': ['#E3F3E8', '#1E6B34'], 'For delivery': ['#E8E5FF', '#2810DC'], 'In production': ['#FFF2D1', '#7A5A00'], 'Planning': ['#F1EFEA', '#5C5866'] };
function zbCsMail_(p, today) {
  const e = ntfEsc_, D = iso => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? Utilities.formatDate(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 4)), 'Asia/Manila', 'EEE, d MMM') : ''; };
  const first = (p.contact && String(p.contact.name || '').trim().split(/\s+/)[0]) || '', hello = 'Hi' + (first ? ' ' + first : '') + ',';
  const days = p.date ? Math.round((Date.parse(p.date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 864e5) : null;
  const when = days == null ? '' : days > 1 ? days + ' days to go until ' + D(p.date) + '.' : days === 1 ? 'Your event is tomorrow, ' + D(p.date) + '.'
    : days === 0 ? 'Your event is today.' : 'Your event was on ' + D(p.date) + ', and we\'re wrapping up.';
  const nextWeek = new Date(Date.parse(today+'T00:00:00Z')+7*86400000).toISOString().slice(0,10);
  const next = ((p.timeline && p.timeline.next) || []).filter(t=>(t.end || t.start)>today && (t.end || t.start)<=nextWeek);
  const approved = mtNoticeCopy_('C8 Friday event update',{
    first_name:first || 'there',event:p.name,update_date:D(today),
    completed_items:'Completed to date: '+p.progress.done+' of '+p.progress.total+' requirements.',
    next_week_items:next.map(t=>t.task+' ('+D(t.end || t.start)+')').join('\n') || 'No upcoming milestone listed.',
    client_actions_with_deadlines_or_nothing_at_the_moment:'Please review the open items below.',
    client_project_url:p.link
  },p.link);
  const subject=approved.subject, intro=when;
  const S = t => '<p style="margin:14px 0 6px;font-size:14px"><b>' + e(t) + '</b></p>';
  const H = t => '<p style="margin:22px 0 8px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;font-weight:bold;color:#B3107C">' + e(t) + '</p>';
  const P = (t, c) => '<p style="margin:0 0 10px;font-size:14px;line-height:1.5;color:' + (c || '#16151B') + '">' + t + '</p>';
  const pill = st => { const c = ZB_CS_PILL_[st] || ZB_CS_PILL_.Planning; return '<span style="display:inline-block;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:bold;white-space:nowrap;background:' + c[0] + ';color:' + c[1] + '">' + e(st) + '</span>'; };
  const bar = pct => '<div style="background:#F1EFEA;border-radius:999px;height:8px;margin:4px 0 10px"><div style="background:#B3107C;border-radius:999px;height:8px;width:' + Math.max(0, Math.min(100, pct)) + '%"></div></div>';
  const rows = (list, cells) => '<table style="border-collapse:collapse;width:100%;font-size:14px">' + list.map(x => '<tr>' + cells(x).map((c, i) => '<td style="padding:7px 0;border-top:1px solid #EFEAE0;vertical-align:top;' + (i ? 'text-align:right;padding-left:12px;white-space:nowrap' : '') + '">' + c + '</td>').join('') + '</tr>').join('') + '</table>';
  const stat = (label, big, small) => '<td style="width:33%;padding:12px;border:1px solid #E3DDD0;border-radius:8px;vertical-align:top"><div style="font-size:12px;color:#5C5866">' + e(label) + '</div><div style="font-size:22px;font-weight:bold;margin:2px 0">' + e(big) + '</div><div style="font-size:12px;color:#5C5866">' + e(small) + '</div></td>';
  const R = p.readiness, G = p.progress, T = p.timeline, text = [approved.text, '', intro, ''];
  let h = bseMailTop_('Friday update', 600) + approved.html + P(e(intro));
  h += '<table style="border-collapse:separate;border-spacing:8px 0;width:100%;margin:14px -8px 4px"><tr>'
    + stat('Readiness score', R ? R.pct + '%' : 'Not yet', R ? R.ready + ' of ' + R.total + ' checks ready' : 'Checklist not started')
    + stat('Requirements', G.total ? G.done + ' of ' + G.total : 'None yet', G.total ? 'done' : 'listed')
    + stat('Timeline', T ? T.done + ' of ' + T.total : 'Not yet', T ? 'tasks done' : 'shared') + '</tr></table>';
  text.push('Readiness score: ' + (R ? R.pct + '% (' + R.ready + ' of ' + R.total + ' checks ready)' : 'not yet'),
    'Requirements: ' + (G.total ? G.done + ' of ' + G.total + ' done' : 'none listed yet'), 'Timeline: ' + (T ? T.done + ' of ' + T.total + ' tasks done' : 'not shared yet'), '');
  // Progress of each requirement
  h += H('Progress of each requirement');
  if (p.requirements.length) {
    h += rows(p.requirements, r => ['<b>' + e(r.name || r.detail) + '</b>' + (r.name && r.detail ? '<br><span style="color:#5C5866;font-size:13px">' + e(r.detail) + '</span>' : ''), pill(r.stage)]);
    if (G.total > p.requirements.length) h += P(e('And ' + (G.total - p.requirements.length) + ' more on Canvas.'), '#5C5866');
    text.push('PROGRESS OF EACH REQUIREMENT'); p.requirements.forEach(r => text.push('- ' + (r.name || r.detail) + (r.name && r.detail ? ' (' + r.detail + ')' : '') + ': ' + r.stage)); text.push('');
  } else { h += P('We are still listing your requirements.', '#5C5866'); text.push('PROGRESS OF EACH REQUIREMENT', 'We are still listing your requirements.', ''); }
  // Progress on the timeline
  h += H('Progress on the timeline'); text.push('PROGRESS ON THE TIMELINE');
  if (T) {
    const line = T.done + ' of ' + T.total + ' tasks done. ' + (T.late.length ? T.late.length + ' of the ' + T.due + ' due by today ' + (T.late.length === 1 ? 'is' : 'are') + ' still open.' : T.due ? 'Everything due by today is done.' : 'Nothing was due yet.');
    h += P(e(line)) + bar(T.pct); text.push(line);
    if (T.late.length) { h += S('Catching up') + rows(T.late, x => [e(x.task), '<span style="color:#B3107C">was due ' + e(D(x.end)) + '</span>']);
      text.push('Catching up:'); T.late.forEach(x => text.push('- ' + x.task + ' (was due ' + D(x.end) + ')')); }
    if (T.next.length) { h += S('Coming up') + rows(T.next, x => [e(x.task) + (x.milestone ? ' <span style="color:#5C5866;font-size:12px">· milestone</span>' : ''), e(D(x.end || x.start))]);
      text.push('Coming up:'); T.next.forEach(x => text.push('- ' + x.task + (x.milestone ? ' (milestone)' : '') + ': ' + D(x.end || x.start))); }
  } else { h += P('Your event timeline is not on Canvas yet.', '#5C5866'); text.push('Your event timeline is not on Canvas yet.'); }
  text.push('');
  // Open risks and issues
  const ri = p.risks.map(x => Object.assign({ kind: 'Risk' }, x)).concat(p.issues.map(x => Object.assign({ kind: 'Issue' }, x)));
  h += H('Open risks and issues'); text.push('OPEN RISKS AND ISSUES');
  if (ri.length) { h += rows(ri, x => ['<b>' + e(x.kind) + ':</b> ' + e(x.item) + (x.plan ? '<br><span style="color:#5C5866;font-size:13px">Our plan: ' + e(x.plan) + '</span>' : ''), e(x.status)]);
    ri.forEach(x => text.push('- ' + x.kind + ': ' + x.item + (x.plan ? ' Our plan: ' + x.plan : '') + ' (' + x.status + ')')); }
  else { h += P('No open risks or issues this week.', '#5C5866'); text.push('No open risks or issues this week.'); }
  text.push('');
  // Task update
  h += H('Task update'); text.push('TASK UPDATE');
  const tl = p.tasks.length ? p.tasks.length + ' open' + (p.tasks_done ? ', ' + p.tasks_done + ' done so far.' : '.') : p.tasks_done ? 'All ' + p.tasks_done + ' tasks are done.' : 'No tasks listed yet.';
  h += P(e(tl)); text.push(tl);
  if (p.tasks.length) { h += rows(p.tasks, x => [e(x.item) + (x.assigned ? '<br><span style="color:#5C5866;font-size:13px">' + e(x.assigned) + '</span>' : ''), x.deadline ? (x.late ? '<span style="color:#B3107C">' : '<span>') + 'due ' + e(D(x.deadline)) + '</span>' : '']);
    p.tasks.forEach(x => text.push('- ' + x.item + (x.assigned ? ' (' + x.assigned + ')' : '') + (x.deadline ? ', due ' + D(x.deadline) : ''))); }
  text.push('');
  h += '</div></div>';
  return { subject, text: text.join('\n'), html: h };
}

/** Adds the approved TRI items (type, description, assignee, deadline...) and reads them back. One saveProjectRow per item. */
function zbAddTri_(pid, items) {
  const iso2mdy = d => { const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? (+m[2]) + '/' + (+m[3]) + '/' + m[1] : ''; };
  const rows = () => objects_(table_(SRC.TRI, 'TRI'), ['project id', 'id', 'type', 'description'], by_(table_(SRC.TRI, 'TRI'), 'project id', pid));
  const have = {}; rows().forEach(t => { have[norm_(t.description)] = String(t.id || ''); });
  const out = [];
  items.forEach(o => {
    const k = norm_(o.description);
    if (have[k] != null) { out.push({ key: o.key, ok: true, id: have[k], why: 'already in Canvas' }); return; }
    const v = { type: o.type, description: String(o.description).trim() };
    if (o.assigned_to) v['assigned to'] = o.assigned_to;
    if (o.deadline) v.deadline = iso2mdy(o.deadline);
    if (o.likelihood) v.likelihood = o.likelihood;
    if (o.impact) v.impact = o.impact;
    if (o.mitigation) v.mitigation = o.mitigation;
    if (o.action_items) v['action items'] = o.action_items;
    try { saveProjectRow('tri', pid, { values: v }); out.push({ key: o.key, ok: false, want: k }); have[k] = ''; }
    catch (e) { out.push({ key: o.key, ok: false, why: zbErr_(e) }); }
  });
  const back = {}; rows().forEach(t => { back[norm_(t.description)] = String(t.id || ''); });
  out.forEach(x => { if (x.want == null) return;
    x.id = back[x.want] || ''; x.ok = !!x.id; if (!x.ok) x.why = 'Canvas did not keep the row'; delete x.want; });
  return { ok: true, added: out.filter(x => x.ok && !x.why).length, items: out };
}

/* CUE-REPLY-DRAFTS-2026-10-26: Kiko's waiting emails for Cue's reply drafts (bridge action mail_waiting). Kiko only. */
function zbMailWaiting_() {
  const me = String(OWNER_EMAILS[0] || '').toLowerCase(), r = cueMail_(me) || {};
  return { on: !!r.on, stale: !!r.stale, checked: Number(r.checked) || 0,
    items: (r.items || []).map(i => ({ id: i.id, from: i.from, email: i.email, subject: i.subject, at: i.at, unread: !!i.unread,
      who: i.who, name: i.name || '', pid: i.pid || '', project: i.project || '' })) };
}
/* CUE-NEW-MAIL-2026-10-27: info@'s new inbox mail for Cue's New mail thread (bridge action inbox_new). Read only. */
const ZB_INBOX_NEW_ = { max: 40, text: 1500 };
function zbInboxNew_(a) {
  const since = Math.max(0, Number(a.since) || 0), max = Math.min(Math.max(1, Number(a.max) || ZB_INBOX_NEW_.max), ZB_INBOX_NEW_.max), until = Date.now();
  const me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase(), addr = f => String((String(f || '').match(/<([^>]+)>/) || [0, f])[1] || '').trim().toLowerCase();
  const q = 'in:inbox -in:chats -category:promotions -category:social -category:forums after:' + Math.floor(since / 1000);
  const items = [];
  GmailApp.search(q, 0, max).forEach(t => {
    const msgs = t.getMessages().filter(m => !m.isDraft()), m = msgs[msgs.length - 1];
    if (!m || m.getDate().getTime() <= since || addr(m.getFrom()) === me) return;   // already answered from info@, or older than the window
    const head = h => { try { return String(m.getHeader(h) || '').slice(0, 300); } catch (e) { return ''; } };
    const body = String(m.getPlainBody() || '').split(/\r?\n(?:On .{5,200} wrote:|-{2,} ?Original Message ?-{2,}|From: .{3,200}\r?\nSent: )/)[0]
      .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    items.push({ id: m.getId(), thread_id: t.getId(), ms: m.getDate().getTime(), from: addr(m.getFrom()),
      name: String(m.getFrom() || '').replace(/\s*<[^>]*>\s*/, '').replace(/"/g, '').slice(0, 120), subject: String(m.getSubject() || '').slice(0, 300),
      snippet: body.slice(0, 300), text: body.slice(0, ZB_INBOX_NEW_.text), message_id: head('Message-ID'),
      h: { 'List-Unsubscribe': head('List-Unsubscribe'), 'List-Id': head('List-Id'), Precedence: head('Precedence'), 'Auto-Submitted': head('Auto-Submitted') } });
  });
  return { until, items };
}
function zbBoardAwaiting_(b) {
  const list = ((b && b.projects) || []).filter(p => p && /^for client awarding$/i.test(String(p.status || '').trim()));
  if (!list.length) return b;
  const key = v => String(v == null ? '' : v).trim().toLowerCase(), want = {}, since = {};
  list.forEach(p => { want[key(p.id)] = 1; });
  try {
    const sh = logSheet_().getParent().getSheetByName(CHANGES_TAB_);
    if (sh && sh.getLastRow() > 1) {
      const last = sh.getLastRow(), n = Math.min(last - 1, 20000), v = sh.getRange(last - n + 1, 1, n, CHANGES_HEAD_.length).getValues();
      v.forEach(r => {
        const id = key(r[9]);
        if (!want[id] || key(r[11]) !== 'project status' || key(String(r[13]).replace(/^'/, '')) !== 'for client awarding') return;
        const t = String(r[0]).trim(), m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
        const d = Object.prototype.toString.call(r[0]) === '[object Date]' ? Utilities.formatDate(r[0], 'Asia/Manila', 'yyyy-MM-dd')
          : m ? m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0') : (t.match(/^\d{4}-\d{2}-\d{2}/) || [''])[0];
        if (d && (!since[id] || d > since[id])) since[id] = d;
      });
    }
  } catch (e) { /* the log is optional */ }
  let ce = {};
  try { ce = ceActiveTotals_(book_(TRACKER_ID)) || {}; } catch (e) { ce = {}; }
  list.forEach(p => {
    const c = ce[String(p.id).trim()] || {};
    p.awaiting = { since: since[key(p.id)] || '', ce_total: typeof c.total === 'number' ? c.total : null, ce_no: String(c.ceNo || '') };
  });
  return b;
}

// Closure statuses (PROJECT_PHASES_ in Code.gs) and Completed get the Closeout gate.
const ZB_CLOSE_RE_ = /invoic|project review|billing|payment advice|^complete/i;
function zbReadiness_(pid, want) {
  const p = ckProject_(pid), m = String(p.date || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const iso = m ? m[3] + '-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2) : '';
  const gate = want === 'pre' || want === 'close' ? want : (iso && iso < today) || ZB_CLOSE_RE_.test(String(p.status || '').trim()) ? 'close' : 'pre';
  const st = getChecklist(pid, gate), ev = st.eval || {}, t = (v, n) => String(v == null ? '' : v).slice(0, n);
  const live = (st.items || []).filter(it => !it.auto);
  const check = c => !c ? 'manual' : c.manual ? 'manual' : c.skip ? 'skipped' : c.err ? 'unknown' : c.met === true ? (c.reviewed ? 'met' : 'met, waiting for review') : 'not met';
  const open = live.filter(it => !it.clear).slice(0, 120).map(it => ({ id: t(it.id, 20), section: t(it.cat, 80), requirement: t(it.req, 300),
    criticality: t(it.crit, 10), applicability: t(it.eappl || it.appl, 12), status: t(it.status, 30), owner: t(it.owner, 80), due: t(it.due, 10),
    follow_up: t(it.fu, 10), next_action: t(it.next, 300), evidence: /^https:\/\//i.test(String(it.ev || '')) ? t(it.ev, 500) : '',
    check: check(it.chk), why: t(it.chk && (it.chk.err || it.chk.why), 300),
    // AGENT-CK-REVIEW-2026-12-15 (Codex review, PR #901): what Canvas found, fingerprinted as the Review button sends it; checklist_review sends it back
    ...(it.chk && it.chk.met === true && !it.chk.reviewed && it.chk.fp ? { review_fp: t(it.chk.fp, 40) } : {}) }));
  return { gate, gate_name: t(st.name, 60), target_status: t(st.target, 60), today,
    project: { id: pid, name: t(p.name, 200), event_date: iso, status: t(p.status, 60) },
    counts: { blockers_open: ev.blockers || 0, blockers_total: ev.blockersTotal || 0, warnings_open: ev.warnings || 0, warnings_total: ev.warningsTotal || 0,
      waiting_on_others: ev.waiting || 0, needs_kiko: ev.needsKiko || 0, to_review: ev.toReview || 0, unchecked: ev.unchecked || 0, clear: live.length - live.filter(it => !it.clear).length },
    score: (() => { try { const sc = ckScoreOf_(st.items || []); return { ready: sc.ready, total: sc.total, pct: sc.pct }; } catch (e) { return null; } })(), // STATUS-FRIDAY-2026-10-29: the Readiness score
    ready: !!ev.ready, unchecked_items: (ev.uncheckedItems || []).slice(0, 20).map(x => t(x, 300)),
    auto: (ev.auto || []).map(a => ({ key: t(a.key, 30), label: t(a.label, 120), open: (a.ids || []).length, items: (a.ids || []).slice(0, 10).map(x => t(x, 80)), error: t(a.error, 300) })),
    items: open };
}

/* GPT-READINESS-CACHE-2026-10-23. A full readiness run takes minutes and ChatGPT stops waiting after about one, but the call
 * still finishes here. Each finished result is kept 6 hours (script cache, per project and gate); a result under 15 minutes
 * old (or under max_age_minutes) is returned at once with as_of. Read only: no trigger, schedule or sheet write (READINESS-SPEED-2026-10-29:
 * apart from its one Save Timings row). */
const ZB_RD_FRESH_MIN_ = 15, ZB_RD_TTL_ = 21600;
const zbRdKey_ = (pid, gate) => 'gptrd:' + pid + ':' + gate;
/* READINESS-SPEED-2026-10-29 (Friday status check 29 Oct: one get_readiness took 301 s). The checklist's parts each read
 * some of the same whole tabs (project, scopes, automatic checks, rules); inside tmemo_ each of these is read once per call.
 * Every fresh run also writes one Save Timings row ("Open: Bridge get_readiness ...") with the slowest sources, so the next
 * fix aims at what is measured. */
const ZB_RD_TABS_ = () => [[SRC.ADMIN, 'Directory'], [SRC.SCOPES, 'Scope Categories'], [SRC.SCOPES, 'Payment Request'], [SRC.SCOPES, 'Transfers'],
  [SRC.SCOPES, 'Supplier Entries'], [SRC.SCOPES, 'Requirements'], [SRC.TRI, 'TRI']];
function zbRdTime_(pid, gate, ms) {
  try {
    const sh = ocQuiet_(logSheet_).getParent().getSheetByName(SW_TAB_); if (!sh) return;
    const top = Object.keys(CKC_SW_.t).map(k => [k, CKC_SW_.t[k]]).sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(x => x[0] + ' ' + (x[1] / 1000).toFixed(1)).join(' · ');
    const what = 'Open: Bridge get_readiness ' + pid + ' ' + gate + ' (open ' + (PM_.open / 1000).toFixed(1) + ' · read ' + (PM_.read / 1000).toFixed(1)
      + ' in ' + PM_.n + ' · ' + top + ')';
    sh.appendRow([new Date(), 'Cue bridge', what.slice(0, 900), '', '', '', '', '', Math.round(ms / 100) / 10]);
  } catch (e) { console.error('Readiness timings: ' + e); }
}
function zbRdCached_(pid, gate, maxAge) {
  const lim = (maxAge == null ? ZB_RD_FRESH_MIN_ : maxAge) * 60000;
  let c = null; try { const s = CacheService.getScriptCache().get(zbRdKey_(pid, gate)); c = s ? JSON.parse(s) : null; } catch (e) { c = null; }
  if (lim > 0 && c && Date.now() - Date.parse(c.as_of) < lim)
    return Object.assign(c, { cached: true, stale: Date.now() - Date.parse(c.as_of) >= ZB_RD_FRESH_MIN_ * 60000 });
  const t0 = Date.now(); CKC_SW_.t = {};
  const out = Object.assign(tmemo_(ZB_RD_TABS_(), () => zbReadiness_(pid, gate)), { as_of: new Date().toISOString(), cached: false });
  zbRdTime_(pid, out.gate || gate, Date.now() - t0); // READINESS-SPEED-2026-10-29
  try {
    let s = JSON.stringify(out);
    if (s.length > 95000) { const k = Object.assign({}, out, { items: (out.items || []).slice(0, 40), items_cut: true }); s = JSON.stringify(k); }
    CacheService.getScriptCache().put(zbRdKey_(pid, gate), s, ZB_RD_TTL_);
  } catch (e) { /* the cache never fails the answer */ }
  return out;
}

/* ---------- payment chasers (CUE-2026-10-21, specs/payment-chasers.md) ---------- */
// Same rules as Finance Desk (Playbook.html derive): a PA row counts against the BI whose number is its Invoice reference
// (same project first; a project with one BI takes its unmatched PA rows); collected = received + WHT; the due date is
// Date filed + terms, else the BI tab's TARGET PAYMENT DATE. A BI whose Status starts with Paid, or says Cancelled/Void, is closed.
const ZB_PAY_CC_ = 'kikodacanay@blankspaceevent.com';      // Kiko 08:08Z: "copy me". Script Property PAY_CHASER_CC overrides it.
const ZB_PAY_OWN_RE_ = /@blankspaceevent\.com$/i;
const ZB_PAY_BILL_RE_ = /bill|financ|accounts? payable|\bap\b|accounting|treasur|disburs|payable|collection/i;
const ZB_PAY_TAB_ = '_Payment Chasers';
const ZB_PAY_MAX_ = 20;                                    // most BIs per read (the most overdue first; each one is a Gmail search); Cue shows 15 a day
const ZB_PAY_EMAIL_RE_ = /^[^\s@,;<>"]{1,64}@[^\s@,;<>"]{1,190}\.[a-z]{2,}$/i;

function zbPayTxt_(v) { const s = String(v == null ? '' : v).trim(); return /^#(REF!|N\/A|VALUE!|DIV\/0!|NAME\?|ERROR!|NUM!|NULL!)/.test(s) ? '' : s; }
function zbPayNum_(v) { const m = zbPayTxt_(v).replace(/[,₱\s]|PHP/gi, '').match(/^-?\d+(\.\d+)?$/); return m ? Number(m[0]) : null; }
function zbPayDay_(v) {
  if (v instanceof Date) return isNaN(v) ? '' : Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const s = zbPayTxt_(v); if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[0];
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return y + '-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2); }
  const d = new Date(s); return isNaN(d) ? '' : d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
}
const zbPayPlus_ = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const zbPayDiff_ = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
const zbPayRef_ = v => { const s = zbPayTxt_(v); return /^\d+$/.test(s) ? String(Number(s)) : s.toUpperCase(); };
const zbPayTerm_ = t => { const s = String(t || ''), m = s.match(/\d+/); return m ? +m[0] : /receipt|immediate|\bcod\b|cash/i.test(s) ? 0 : null; };
const zbPayMoney_ = n => 'PHP ' + Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** Every open BI with what is still owed: [{ no, pid, project, company, ..., total, collected, balance, due, days_late }]. */
function zbPayBills_(today) {
  const B = table_(TRACKER_ID, 'BI'), A = table_(TRACKER_ID, 'PA');
  if (B.missing || !B.head.length) throw new Error('The BI tab was not found in the 2026 Project Tracker.');
  const g = (T, r, n) => { const i = col_(T, n); return i < 0 ? '' : zbPayTxt_(r[i]); };
  const bis = B.rows.filter(r => g(B, r, 'bi number')).map((r, i) => ({ row: B.rowNums ? B.rowNums[i] : 0, no: g(B, r, 'bi number'), pid: g(B, r, 'project id'),
    project: g(B, r, 'project name'), company: g(B, r, 'billed legal name') || g(B, r, 'company name'), account: g(B, r, 'account'), client: g(B, r, 'client'),
    total: zbPayNum_(g(B, r, 'total bi')), term: g(B, r, 'term'), submitted: zbPayDay_(g(B, r, 'date submitted')), filed: zbPayDay_(g(B, r, 'date filed')),
    sheet_due: zbPayDay_(g(B, r, 'target payment date')), status: g(B, r, 'status'), sent: g(B, r, 'sent to client'), pas: [] }));
  const byNo = {}; bis.forEach(b => { (byNo[zbPayRef_(b.no)] = byNo[zbPayRef_(b.no)] || []).push(b); });
  (A.missing ? [] : A.rows).forEach(r => {
    const pid = g(A, r, 'project id'), ref = g(A, r, 'invoice reference'); if (!pid && !ref) return;
    const gross = zbPayNum_(g(A, r, 'gross amount')), net = zbPayNum_(g(A, r, 'net amount paid')), wht = zbPayNum_(g(A, r, 'wht')) || 0;
    const got = (gross != null && net != null ? Math.min(gross, net) : (net != null ? net : (gross || 0))) + wht;
    const noBi = /^(no\s*(bi|invoice)|soa\b.*)$/i.test(ref), c = noBi ? [] : byNo[zbPayRef_(ref)] || [];
    let bi = c.filter(b => b.pid === pid)[0] || (c.length === 1 ? c[0] : null);
    if (!bi && !noBi) { const same = bis.filter(b => b.pid === pid); if (same.length === 1) bi = same[0]; }
    if (bi) bi.pas.push(got);
  });
  return bis.filter(b => !/^paid/i.test(b.status) && !/cancel|void/i.test(b.status)).map(b => {
    const collected = Math.round(b.pas.reduce((s, x) => s + x, 0) * 100) / 100, n = zbPayTerm_(b.term);
    const due = b.filed && n != null ? zbPayPlus_(b.filed, n) : b.sheet_due;
    const balance = b.total == null ? null : Math.max(Math.round((b.total - collected) * 100) / 100, 0);
    return Object.assign(b, { collected, balance, due, days_late: due ? zbPayDiff_(today, due) : null });
  });
}

/** The people to chase per BI: billing contact first (Client Desk P0 Contacts, then project contacts), then the invoice's own contact. */
function zbPayContacts_() {
  const P = table_(SRC.ADMIN, 'PROJ Contacts'), K = table_(CD.sheetId, CD.contactsTab);
  const g = (T, r, n) => { const i = col_(T, n); return i < 0 ? '' : zbPayTxt_(r[i]); };
  const proj = (P.missing ? [] : P.rows).map(r => ({ pid: g(P, r, 'project id'), name: g(P, r, 'contact name'), role: g(P, r, 'role / title'), email: g(P, r, 'email').toLowerCase() }));
  const co = (K.missing ? [] : K.rows).map(r => ({ company: norm_(g(K, r, 'company')), name: g(K, r, 'contact name'), email: g(K, r, 'email address').toLowerCase(),
    role: [g(K, r, 'position / title'), g(K, r, 'department / function'), g(K, r, 'relationship'), g(K, r, 'role group')].join(' '),
    gone: !!g(K, r, 'exception date') || g(K, r, 'email / contact status') === CD.bounced }))
    .filter(c => !c.gone);
  const ok = c => ZB_PAY_EMAIL_RE_.test(c.email) && !ZB_PAY_OWN_RE_.test(c.email);
  return b => {
    const names = [b.company, b.account].filter(String).map(norm_), mine = co.filter(c => names.indexOf(c.company) >= 0 && ok(c)), pc = proj.filter(c => c.pid === b.pid && ok(c));
    const pick = (c, how) => ({ to: c.email, to_name: c.name, to_source: how });
    const bill = mine.filter(c => ZB_PAY_BILL_RE_.test(c.role))[0]; if (bill) return pick(bill, 'billing contact (Client Desk)');
    const pbill = pc.filter(c => ZB_PAY_BILL_RE_.test(c.role))[0]; if (pbill) return pick(pbill, 'billing contact (project contacts)');
    const who = norm_(String(b.client || '').split(/\r?\n/)[0]);
    const inv = who && (pc.concat(mine).filter(c => norm_(c.name) === who)[0]); if (inv) return pick(inv, 'invoice contact');
    return { to: '', to_name: String(b.client || '').split(/\r?\n/)[0].slice(0, 120), to_source: '' };
  };
}

/** The info@ thread that sent this BI to the client, and whether the client wrote back after BSE's last message. */
function zbPayThread_(b) {
  const me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase(), own = a => a === me || ZB_PAY_OWN_RE_.test(a);
  const addrs = s => (String(s || '').match(/[^\s<>,;"']+@[^\s<>,;"']+/g) || []).map(x => x.toLowerCase());
  const word = new RegExp('(^|[^0-9A-Za-z])' + b.no.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^0-9A-Za-z]|$)');
  const threads = GmailApp.search('in:sent "' + b.no.replace(/"/g, '') + '" newer_than:400d', 0, 10);
  for (const t of threads) {
    const msgs = t.getMessages();
    const first = msgs.filter(m => own(addrs(m.getFrom())[0] || '') && addrs(m.getTo() + ',' + m.getCc()).some(a => !own(a))
      && word.test(m.getSubject() + '\n' + m.getPlainBody().slice(0, 20000)) && /\b(BI|billing|invoice|SOA|statement)\b/i.test(m.getSubject() + ' ' + m.getPlainBody().slice(0, 4000)))[0];
    if (!first) continue;
    const i = msgs.indexOf(first), later = msgs.slice(i), lastOwn = later.filter(m => own(addrs(m.getFrom())[0] || '')).pop();
    const reply = later.filter(m => m.getDate() > lastOwn.getDate() && !own(addrs(m.getFrom())[0] || '')).pop();
    return { thread_id: t.getId(), message_id: String(first.getHeader('Message-ID') || ''), subject: String(first.getSubject() || '').slice(0, 200),
      sent_on: zbPayDay_(first.getDate()), to: addrs(first.getTo()).filter(a => !own(a)), cc: addrs(first.getCc()).filter(a => !own(a)),
      last_from_bse: zbPayDay_(lastOwn.getDate()),
      client_replied: reply ? { on: zbPayDay_(reply.getDate()), from: addrs(reply.getFrom())[0] || '', snippet: String(reply.getPlainBody() || '').replace(/\s+/g, ' ').slice(0, 240) } : null };
  }
  return null;
}

function zbOverdueBillings_(minLate) {
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const open = zbPayBills_(today), skipped = [];
  const late = open.filter(b => b.days_late != null && b.days_late >= minLate && (b.balance == null || b.balance > 0.005));
  late.forEach(b => { if (b.balance == null) skipped.push({ no: b.no, project: b.project, why: 'The BI has no total, so the amount owed is unknown.' }); });
  const list = late.filter(b => b.balance != null).sort((a, b) => b.days_late - a.days_late), use = list.slice(0, ZB_PAY_MAX_);
  let who = null; try { who = zbPayContacts_(); } catch (e) { who = null; skipped.push({ no: '', project: '', why: 'Contacts could not be read: ' + zbErr_(e) }); }
  return { today, min_days_late: minLate, more: list.length - use.length, skipped: skipped.slice(0, 20), bis: use.map(b => {
    let th = null, thErr = ''; try { th = zbPayThread_(b); } catch (e) { thErr = zbErr_(e); }
    const c = who ? who(b) : { to: '', to_name: '', to_source: '' };
    if (!c.to && th && th.to.length) Object.assign(c, { to: th.to[0], to_source: 'original BI email' });
    return { no: b.no, project_id: b.pid, project: b.project.slice(0, 200), company: (b.company || b.account).slice(0, 200), client: String(b.client || '').split(/\r?\n/)[0].slice(0, 120),
      total: b.total, collected: b.collected, balance: b.balance, total_text: zbPayMoney_(b.total), balance_text: zbPayMoney_(b.balance),
      submitted: b.submitted, filed: b.filed, terms: b.term.slice(0, 60), due: b.due, days_late: b.days_late, sent_to_client: b.sent.slice(0, 60),
      to: c.to, to_name: c.to_name, to_source: c.to_source, thread: th, thread_error: thErr };
  }) };
}

/** Sends (or drafts) one approved payment chaser from info@, CC Kiko. Once only per key. */
function zbPaySend_(a) {
  const bis = a.bis.map(String), bad = bis.filter(x => !/^[A-Za-z0-9-]{1,30}$/.test(x));
  if (bad.length) return { ok: false, error: 'BI number not in the expected format: ' + bad[0] };
  if (ZB_PAY_OWN_RE_.test(a.to)) return { ok: false, error: 'A payment chaser goes to the client, not to a BSE address.' };
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const open = zbPayBills_(today), by = {}; open.forEach(b => { by[zbPayRef_(b.no)] = b; });
  let owed = 0;
  for (const no of bis) {
    const b = by[zbPayRef_(no)];
    if (!b || b.balance == null || b.balance <= 0.005) return { ok: false, error: 'BI ' + no + ' is no longer open (paid, cancelled or fully collected). Nothing was sent.' };
    owed += b.balance;
  }
  owed = Math.round(owed * 100) / 100;
  if (Math.abs(owed - a.balance) > 0.005) return { ok: false, error: 'The balance changed from ' + zbPayMoney_(a.balance) + ' to ' + zbPayMoney_(owed) + ' since the batch was built. Nothing was sent; run the sweep again.' };
  // Code, not ChatGPT, guarantees the figures: the email must name every BI and state the balance (in total, or per BI).
  const flat = String(a.body).replace(/,/g, '');
  const says = n => flat.indexOf(Number(n).toFixed(2)) >= 0 || (Math.round(n) === n && new RegExp('(^|[^0-9.])' + n + '([^0-9]|$)').test(flat));
  const missing = bis.filter(no => !new RegExp('(^|[^0-9A-Za-z])' + no + '([^0-9A-Za-z]|$)').test(a.body));
  if (missing.length) return { ok: false, error: 'The email does not mention BI ' + missing.join(', ') + '. Nothing was sent.' };
  if (!says(owed) && !bis.every(no => says(by[zbPayRef_(no)].balance))) return { ok: false, error: 'The email must state the balance (' + zbPayMoney_(owed) + '). Nothing was sent.' };
  const cc = String(PropertiesService.getScriptProperties().getProperty('PAY_CHASER_CC') || ZB_PAY_CC_).trim();
  // Once only: the key's row is claimed under the lock before anything goes out.
  const L = zbPayLedger_();
  const was = locked_(() => { const row = L.get(a.key, a.mode); if (!row) L.put(a, 'Sending', '', ''); return row; });
  if (was && (was.status === 'Sent' || was.status === 'Drafted')) return { ok: true, replayed: true, id: was.id, mode: a.mode, to: a.to, cc };
  if (was && was.status === 'Sending') return { ok: false, error: 'An earlier try of this chaser may have gone out. Check info@\'s Sent mail; nothing was sent now.' };
  let th = null;
  if (a.thread_id) {
    try { th = GmailApp.getThreadById(a.thread_id); } catch (e) { th = null; }
    // Only a thread that is about one of these BIs: Cue can't point Canvas at any other info@ thread.
    if (th && !th.getMessages().some(m => bis.some(no => new RegExp('(^|[^0-9A-Za-z])' + no + '([^0-9A-Za-z]|$)').test(m.getSubject() + '\n' + m.getPlainBody().slice(0, 20000))))) th = null;
  }
  try {
    const out = zbPayMail_(a, cc, th);
    L.put(a, a.mode === 'send' ? 'Sent' : 'Drafted', out.id, '');
    try { logEvent(a.mode === 'send' ? 'Sent payment chaser' : 'Drafted payment chaser', 'Cue', 'BI ' + bis.join(', ') + ' to ' + a.to + ' (' + zbPayMoney_(owed) + ')'); } catch (e) { /* logging never blocks */ }
    return { ok: true, id: out.id, threaded: out.threaded, mode: a.mode, to: a.to, cc, balance: owed };
  } catch (e) {
    // Gmail answered with an error, so nothing went out: the key may be tried again.
    L.put(a, 'Failed', '', zbErr_(e));
    return { ok: false, error: 'Gmail did not ' + (a.mode === 'send' ? 'send' : 'save') + ' it: ' + zbErr_(e) };
  }
}

/** A reply in the BI's own thread when there is one (Gmail advanced service keeps it threaded for the client too). */
function zbPayMail_(a, cc, th) {
  const last = th ? th.getMessages().pop() : null, ref = last ? String(last.getHeader('Message-ID') || '') : '';
  const subj = th ? (/^re:/i.test(th.getFirstMessageSubject()) ? '' : 'Re: ') + th.getFirstMessageSubject() : String(a.subject).replace(/[\r\n]+/g, ' ');
  if (typeof Gmail !== 'undefined' && Gmail.Users) {
    const enc = s => /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + Utilities.base64Encode(s, Utilities.Charset.UTF_8) + '?=';
    const head = ['To: ' + a.to, 'Cc: ' + cc, 'Subject: ' + enc(subj.slice(0, 250)), 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64']
      .concat(ref ? ['In-Reply-To: ' + ref, 'References: ' + ref] : []);
    const raw = Utilities.base64EncodeWebSafe(head.join('\r\n') + '\r\n\r\n' + Utilities.base64Encode(String(a.body), Utilities.Charset.UTF_8), Utilities.Charset.UTF_8);
    const msg = th ? { raw, threadId: th.getId() } : { raw };
    if (a.mode === 'send') return { id: Gmail.Users.Messages.send(msg, 'me').id, threaded: !!th };
    return { id: Gmail.Users.Drafts.create({ message: msg }, 'me').id, threaded: !!th };
  }
  // No advanced service: same subject, so it threads in info@ and usually for the client.
  if (a.mode === 'send') { GmailApp.sendEmail(a.to, subj, String(a.body), { cc }); return { id: 'sent', threaded: false }; }
  return { id: GmailApp.createDraft(a.to, subj, String(a.body), { cc }).getId(), threaded: false };
}

function zbPayLedger_() {
  const id = PropertiesService.getScriptProperties().getProperty('ZAD_LEDGER_ID');
  if (!id) throw new Error('ledger not configured');
  const ss = SpreadsheetApp.openById(id), sh = ss.getSheetByName(ZB_PAY_TAB_) || ss.insertSheet(ZB_PAY_TAB_);
  const HEAD = ['key', 'mode', 'bis', 'to', 'balance', 'status', 'id', 'error', 'updated'];
  if (sh.getLastRow() === 0) sh.appendRow(HEAD);
  const all = () => sh.getLastRow() < 2 ? [] : sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues();
  return {
    get: (key, mode) => { const v = all().filter(x => String(x[0]) === key && String(x[1]) === mode && String(x[5]) !== 'Failed')[0]; return v ? { status: String(v[5]), id: String(v[6]) } : null; },
    put: (a, status, mid, err) => {
      const rows = all(), i = rows.findIndex(x => String(x[0]) === a.key && String(x[1]) === a.mode);
      const vals = [a.key, a.mode, a.bis.join(', '), a.to, a.balance, status, mid, String(err || '').slice(0, 300), new Date().toISOString()];
      if (i >= 0) sh.getRange(i + 2, 1, 1, vals.length).setValues([vals]); else sh.appendRow(vals);
    }
  };
}

function zbSaveFile_(r) {
  const x = zbProject_(r); if (x.error) return { ok: false, error: x.error };
  const a = r.args, bytes = Utilities.base64Decode(a.data);
  // own = the project's real Drive folder; otherwise paRoot_ falls back to Canvas Files/<id> (a project with no folder yet, e.g. no event date).
  const root = paRoot_(r.project_id, true), dest = childFolder_(root.folder, a.type), own = !!root.own;
  const want = r.project_id + ' · ' + String(a.name).trim().replace(/[\\/:*?"<>|]+/g, '-').slice(0, 150);
  for (const it = dest.getFilesByName(want); it.hasNext();) {
    const f = it.next(); if (!f.isTrashed() && f.getSize() === bytes.length) return { ok: true, url: f.getUrl(), name: f.getName(), type: a.type, existed: true, in_project_folder: own };
  }
  const up = saveProjectFile_(r.project_id, a.type, a.name, a.mime, a.data, dest.getUrl());
  try { up.file.setDescription('Linked to: Project · Added by: Cue (' + a.request_id + ')'); } catch (e) { /* the note is optional */ }
  try { logEvent('Uploaded document', 'Projects', r.project_id + ': ' + up.name + ' (' + a.type + ', from Cue)'); } catch (e) { /* logging never blocks */ }
  return { ok: true, url: up.url, name: up.name, type: a.type, existed: false, in_project_folder: own };
}

/* ---------- CUE-AR-2026-10-21: acknowledgement receipts ---------- */
const zbArView_ = a => a ? { ar_id: a.id, status: a.status, url: a.url, generated: a.generated, emailed: a.emailed, signed_at: a.signedAt || '', signed_url: a.signedUrl || '' } : null;
// CREW-DOCS-2026-10-26: Cue's Generate FSAs / ARs list. Crew rows carry has_email, registered, can_sign and send_why (AutoDocs adSendTo_).
function zbCrewDocs_(pid, kind) {
  // CREW-DOCS-SPEED-2026-10-27 (Cue PC check 02:07Z: the AR list took 272 s for 59 rows): one arItems_ pass instead of two
  // (arPeople, then again for the emails), with each tab it reads read once. Same rows and fields as arPeople gave.
  if (kind === 'ar') return tmemo_(ZB_AR_TABS_(), () => {
    const all = zbArFlags_(arItems_(pid)), items = all.slice(0, 200), cur = {};
    arStatus_(pid).forEach(a => { cur[a.key] = a; });
    return { draft: adDraft_('ar', ntfProject_(pid).name), more: all.length > 200, items: items.map(p => { const ar = arCovers_(arCur_(cur, p), p) ? arCur_(cur, p) : null;
      return Object.assign({ key: p.key, kind: p.kind, name: p.name, role: p.role, amount: p.amount, paid_on: p.paidOn || '', why: p.why || '', doc: zbArView_(ar) },
        p.kind === 'Resource' ? zbSendView_(adSendTo_(p.name, null, p.email || ''))
        : { has_email: !!p.email, registered: true, can_sign: false, send_why: p.email ? '' : 'No email on file.' }); }) };
  });
  const cur = {}, sent = {}, inv = {}; fsaStatus_(pid).forEach(f => { cur[f.key] = f; });
  fsaRows_(fsaTab_(false)).forEach(o => { if (norm_(o.r[FSA_C_['Project ID']]) !== norm_(pid) || /replaced/i.test(o.r[FSA_C_['Status']])) return;
    const fp = adFpOf_(o.r[FSA_C_['Fingerprint']]); sent[fsaKey_(o.r[FSA_C_['Name']], o.r[FSA_C_['Role']])] = fp.sent ? 'Sent ' + (fp.at || '') : ''; inv[fsaKey_(o.r[FSA_C_['Name']], o.r[FSA_C_['Role']])] = fp.inv ? 'Invited ' + fp.inv : ''; });
  const all = fsaPeople_(pid);
  return { draft: adDraft_('fsa', ntfProject_(pid).name), more: all.length > 200, items: all.slice(0, 200).map(p => { const f = cur[p.key];
    return Object.assign({ key: p.key, kind: 'Resource', name: p.name, role: p.role, why: p.why || (p.person && p.person.unlisted ? 'Not in the Freelancers database yet.' : ''),
      doc: f ? { id: f.id, status: f.status, url: f.url, generated: f.generated, signed_at: f.signedAt || '', sent: sent[p.key] || '', invited: inv[p.key] || '' } : null }, // FSA-INVITE-2026-11-13: invited
      zbSendView_(adSendTo_(p.name, p.person, p.person && p.person.email))); }) };
}
/* CREW-DOCS-AR-FLAGS-2026-10-27 (Cue PC check 02:13Z on Hiraya): Cue's AR list keeps two kinds of payment out of Make, with the
 * reason on the row. Canvas's own Generate window is unchanged.
 *  - A rounding fix (Cost Item says rounding, e.g. "Combined-transfer rounding variance", ₱4): not a payment for work.
 *    AR-FLAGS-NARROW-2026-10-27 (Cue PC recheck 03:06Z): only the Cost Item is read. "Do not pay again" is the standard note
 *    on every historical paid row (Maxicom, Jollibee/McDonald's, Lalamove, Transportify), not a no-AR mark, and a real payment
 *    can mention a rounding in its Service Provided note (Mariana's ₱4,936 food row), so neither blocks Make any more.
 *  - A group payment whose request names crew who also have their own Resources row on this project (e.g. "Jerry Palo and
 *    Batangas Crew", listing each person's share): making it and their crew ARs would receipt the same money twice. Their
 *    crew ARs stay tickable; the group one can still be made from Canvas's Generate window if that is the one Kiko wants. */
const ZB_AR_ODD_ = /\brounding\b/i;
function zbArFlags_(all) {
  const crew = all.filter(p => p.kind === 'Resource').map(p => ({ name: p.name, w: normName_(p.name).split(' ').filter(x => x.length > 1 && !/^(jr|sr|ii|iii|iv)$/.test(x)) })).filter(c => c.w.length >= 2);
  return all.map(p => {
    if (p.kind === 'Resource' || p.why || !p.req) return p;
    const q = p.req;
    if (ZB_AR_ODD_.test(normName_(q.item))) return Object.assign({}, p, { why: 'A rounding fix, not a payment for work, so no AR.' });
    // AR-GROUP-NARROW-2026-10-27 (Cue PC recheck 03:25Z): a group payment is a breakdown that lists at least two crew, each
    // name followed by an amount ("Jerry Mercado Palo ₱2,500; Cesar Marasigan Jr ₱1,500"), in Cost Item or Service Provided.
    // The payee and supplier names are not read: Maxicom and the dancer meals were paid through Mariana, who is crew here.
    // A merged installment item (arMergeInstallments_) carries its requests in members; each one's breakdown is read.
    const listed = ' ' + normName_((p.members || [p]).map(m => [m.req.item, m.req.service].join(' ; ')).join(' ; ')) + ' ', esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const named = crew.filter(c => new RegExp('\\s' + esc(c.w[0]) + '(\\s\\S+){0,3}?\\s' + esc(c.w[c.w.length - 1])
      + '(\\s(jr|sr|ii|iii|iv))?\\s*[:\\-\u2013\u2014]?\\s*(\u20b1|php|p)?\\s*\\d').test(listed)).map(c => c.name);
    return named.length >= 2 ? Object.assign({}, p, { why: 'Group payment that names crew with their own rows here (' + named.slice(0, 4).join(', ') + (named.length > 4 ? ' and ' + (named.length - 4) + ' more' : '')
      + '). Make their crew ARs, or make this one in Canvas if that is the receipt you want.' }) : p;
  });
}
// The tabs one AR list reads (arItems_, arRequests_, arPerson_ and the roles table), each read once inside tmemo_.
const ZB_AR_TABS_ = () => [[SRC.TRI, 'Resource'], [SRC.SCOPES, 'Payment Request'], [SRC.SCOPES, 'Transfers'], [SRC.SCOPES, 'Supplier Entries'],
  [SRC.SCOPES, 'Scope Categories'], [SRC.SUPPLIERS, 'Main'], [SRC.ROCKETEERS, 'QRY'], [AR_.rolesBook, AR_.rolesTab]];
const zbSendView_ = t => ({ has_email: t.has_email, registered: t.registered, can_sign: t.can_sign, send_why: t.send_why, invite: !!t.invite }); // FSA-INVITE-2026-11-13: invite = gets the register-to-sign email
function zbCrewMake_(r) {
  const x = zbProject_(r); if (x.error) return { ok: false, error: x.error };
  const keys = r.args.keys.map(String).filter((v, i, l) => v.trim() && v.length <= 300 && l.indexOf(v) === i);
  try { return Object.assign({ ok: true }, adJobAdd_(r.args.request_id, r.project_id, r.args.kind, keys)); } catch (e) { return { ok: false, error: zbErr_(e) }; }
}
function zbArList_(pid) {
  const o = arPeople(pid), items = (o.items || []).slice(0, 200);
  return { more: (o.items || []).length > 200, items: items.map(p => ({ key: p.key, kind: p.kind, name: p.name, role: p.role, amount: p.amount,
    paid_on: p.paidOn || '', request_id: p.requestId || '', has_email: !!p.hasEmail, why: p.why || '', ar: zbArView_(p.ar) })) };
}
// A receipt made in the last 10 minutes (the AR Receipts tab's "Generated", script time zone).
function zbArFresh_(generated, now) {
  let d = null; try { d = Utilities.parseDate(String(generated || ''), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'); } catch (e) { return false; }
  return !!d && (now || Date.now()) - d.getTime() < 10 * 60 * 1000;
}
function zbArItem_(r) {
  const x = zbProject_(r); if (x.error) return { error: x.error };
  const p = arFind_(arItems_(r.project_id), r.args.key);
  if (!p) return { error: 'That person or payment is no longer on this project. Refresh the list.' };
  return { p };
}
function zbArMake_(r) {
  const it = zbArItem_(r); if (it.error) return { ok: false, error: it.error };
  const p = it.p, pid = r.project_id;
  if (p.why) return { ok: false, error: p.name + ': ' + p.why };
  const cur = arStatus_(pid).filter(a => arMine_(p, a.key))[0];
  if (cur && arCovers_(cur, p) && (!r.args.remake || zbArFresh_(cur.generated))) return { ok: true, existed: true, name: p.name, kind: p.kind, ar: zbArView_(cur) };
  const res = arMake(pid, p.key, { redo: !!r.args.remake });
  // Read back: the new row must be on the AR Receipts tab as the current receipt.
  const made = (res.ar || []).filter(a => a.id === res.made.id)[0];
  if (!made) return { ok: false, error: 'Canvas made ' + res.made.file + ' but it is not on the AR Receipts tab. Check the project in Canvas.' };
  return { ok: true, existed: false, name: p.name, kind: p.kind, ar: zbArView_(made), folder_url: res.folderUrl || '' };
}
function zbArEmail_(r) {
  const it = zbArItem_(r); if (it.error) return { ok: false, error: it.error };
  const p = it.p, pid = r.project_id;
  if (p.kind === 'Resource') return { ok: false, error: 'Freelancer receipts are signed in Canvas Client, not emailed.' };
  let out = null;
  locked_(() => {   // under the app's lock, so two taps can't both send
    const sh = arTab_(false), o = arRows_(sh).filter(v => norm_(v.r[AR_C_['Project ID']]) === norm_(pid) && arMine_(p, v.r[AR_C_['Key']])
      && !/replaced/i.test(v.r[AR_C_['Status']]))[0];
    if (!o) { out = { ok: false, error: 'No receipt for ' + p.name + ' yet. Make it first.' }; return; }
    const g = h => o.r[AR_C_[h]];
    if (!arCovers_({ reqs: g('Request ID') }, p)) { out = { ok: false, error: p.name + ' was paid again since this receipt was made. Make it again first.' }; return; }
    if (/^Sent to /.test(g('Emailed'))) { out = { ok: true, existed: true, name: p.name, ar_id: g('AR ID'), emailed: g('Emailed') }; return; }
    if (!g('PDF ID')) { out = { ok: false, error: 'This receipt has no PDF. Make it again.' }; return; }
    // AR-INTRO-LINK-2026-11-01 (bug: the intro Kiko edited in Cue was dropped and the link went to the crew Payments page): the
    // receipt's own AR ID makes the one-document sign link, and the intro replaces the opening line.
    const sent = arEmail_(p, Object.assign({}, arEvent_(pid), { arId: g('AR ID') }), DriveApp.getFileById(g('PDF ID')), String(((r.args || {}).intro) || '').trim().slice(0, 2000));
    sh.getRange(o.row, AR_C_['Emailed'] + 1).setValue(safe_(sent));
    out = /^Sent to /.test(sent) ? { ok: true, existed: false, name: p.name, ar_id: g('AR ID'), emailed: sent } : { ok: false, error: sent };
  });
  if (out.ok && !out.existed) try { logEvent('Emailed AR', 'Projects', pid + ': ' + p.name + ' (from Cue)'); } catch (e) { /* logging never blocks */ }
  return out;
}

/* CUE-SIGNATURES-2026-10-21: unsigned freelancer documents and their reminders.
 * Chasing starts the day after the event's last day (Kiko 08:08Z); Cue decides that from event_end. The last day is the
 * Directory event date plus the highest "Day N" anyone on the project's Resources rows worked, less one. */
const ZB_SIGN_URL_ = 'https:' + '/' + '/' + 'canvas.blankspaceevent.com/crew';   // where freelancers sign (Canvas Client)
const ZB_REMIND_TAB_ = 'Doc Reminders';
const ZB_REMIND_HEAD_ = ['Reminder ID', 'Sent at', 'To', 'Docs', 'Subject', 'From', 'By'];
const ZB_WAITING_RE_ = /^waiting for signature$/i;
function zbUnsignedDocs_() {
  const docs = [];
  fsaRows_(fsaTab_(false)).forEach(o => { const x = o.r, g = h => String(x[FSA_C_[h]] || '').trim();
    if (ZB_WAITING_RE_.test(g('Status'))) docs.push({ doc: 'FSA', id: g('FSA ID'), project_id: g('Project ID'), project: g('Project'), name: g('Name'),
      email: g('Email').toLowerCase(), role: g('Role'), generated: g('Generated') }); });
  arRows_(arTab_(false)).forEach(o => { const x = o.r, g = h => String(x[AR_C_[h]] || '').trim();
    if (g('Kind') === 'Resource' && ZB_WAITING_RE_.test(g('Status'))) docs.push({ doc: 'AR', id: g('AR ID'), project_id: g('Project ID'), project: g('Project'),
      name: g('Name'), email: g('Email').toLowerCase(), role: g('Role or Scope'), generated: g('Generated') }); });
  if (!docs.length) return { sign_url: ZB_SIGN_URL_, docs: [] };
  const P = {}; getProjectsAll_().forEach(p => { P[norm_(p.id)] = p; });
  const res = table_(SRC.TRI, 'Resource'), pc = col_(res, 'project id'), last = {};
  const days = dayCols_(res).filter(d => d !== PROD_DAY_).map(d => ({ c: col_(res, d), n: Number(d.replace(/\D/g, '')) }));
  res.rows.forEach(r => { const k = norm_(r[pc]); days.forEach(d => { if (num_(r[d.c]) > 0 && d.n > (last[k] || 0)) last[k] = d.n; }); });
  const tz = Session.getScriptTimeZone(), iso = d => d ? Utilities.formatDate(d, tz, 'yyyy-MM-dd') : '';
  return { sign_url: ZB_SIGN_URL_, docs: docs.map(d => {
    const k = norm_(d.project_id), p = P[k] || {}, start = toDate_(p.date), n = last[k] || 1;
    const end = start ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + n - 1) : null;
    return Object.assign(d, { event_date: iso(start), event_days: n, event_end: iso(end), project_status: p.status || '', admin_status: p.adminStatus || '' });
  }) };
}
function zbRemindTab_() {
  const ss = logSheet_().getParent();
  let sh = ss.getSheetByName(ZB_REMIND_TAB_);
  if (!sh) { sh = ss.insertSheet(ZB_REMIND_TAB_); sh.getRange(1, 1, 1, ZB_REMIND_HEAD_.length).setValues([ZB_REMIND_HEAD_]); sh.setFrozenRows(1); }
  return sh;
}
function zbDocReminder_(a) {
  const to = a.email.toLowerCase();
  const open = {}; zbUnsignedDocs_().docs.forEach(d => { open[d.doc + '|' + d.id] = d; });
  const want = a.docs.map(x => open[x.doc + '|' + x.id]);
  const wrong = a.docs.filter((x, i) => want[i] && want[i].email !== to);
  if (wrong.length) return { ok: false, error: wrong.map(x => x.doc + ' ' + x.id).join(', ') + ' is not for ' + to + '. Nothing was sent.' };
  const live = want.filter(Boolean);
  if (!live.length) return { ok: true, sent: false, reason: 'already signed or replaced', docs: [] };
  const from = String(mbx_('docs', 'from', 'freelancers@blankspaceevent.com')).toLowerCase();
  let can = from === deployer_(); try { can = can || GmailApp.getAliases().map(x => String(x).toLowerCase()).indexOf(from) >= 0; } catch (e) { /* no Gmail access */ }
  if (!can) return { ok: false, error: from + ' is not set up to send from yet. Nothing was sent.' };
  const ids = live.map(d => d.doc + ' ' + d.id).join(', '), me = me_() || 'cue';
  return locked_(() => {
    const sh = zbRemindTab_(), n = sh.getLastRow();
    const seen = n > 1 ? sh.getRange(2, 1, n - 1, ZB_REMIND_HEAD_.length).getDisplayValues().filter(x => x[0] === a.reminder_id)[0] : null;
    if (seen) return { ok: true, sent: true, existed: true, sent_at: seen[1], to: seen[2], docs: seen[3].split(', ') };
    const opts = { from, name: mbx_('docs', 'name', 'Blank Space Events – Freelancers') }, bcc = mbx_('docs', 'bcc', '');
    if (bcc) opts.bcc = bcc;
    mailSendLabeled_(['Signature Reminder Sent'], to, a.subject, a.body, opts);
    const at = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
    sh.getRange(n + 1, 1, 1, ZB_REMIND_HEAD_.length).setValues([[a.reminder_id, at, to, ids, a.subject, from, me].map(safe_)]);
    try { logEvent('Signature reminder sent', 'Projects', to + ': ' + ids + ' (from Cue)'); } catch (e) { /* logging never blocks */ }
    return { ok: true, sent: true, existed: false, sent_at: at, to, from, docs: live.map(d => d.doc + ' ' + d.id) };
  });
}

// The project must exist in the Admin Directory and, when the caller names a number, carry it.
function zbProject_(r) {
  let p; try { p = getProject(r.project_id, ['admin']).project; } catch (e) { return { error: zbErr_(e) }; }
  if (!p || p.id !== r.project_id) return { error: 'project not found' };
  if (r.expected_project_number && String(p.number || '') !== String(r.expected_project_number)) return { error: 'project number mismatch' };
  return { p };
}

/* ---------- read / write ---------- */
function zbRead_(r, a) {
  if (a.needsProject) { const x = zbProject_(r); if (x.error) return zbOut_('Blocked', r, { error: x.error }); }
  return zbOut_('Completed', r, { result: a.run(r), evidence: { read_at: new Date().toISOString() } });
}

// AI Queue actions: no command ledger (request_id is the key). A refused request is Rejected; a Canvas error is Blocked.
function zbQueue_(r, a) {
  let res; try { res = a.run(r); } catch (e) { return zbOut_('Blocked', r, { error: zbErr_(e) }); }
  if (res && res.ok === false) return zbOut_('Rejected', r, { error: String(res.error || 'refused') });
  return zbOut_('Completed', r, { result: res });
}

function zbWrite_(r, a, now) {
  const body = zbPayloadHash_(r);
  const ik = r.action === 'add_project' ? String(r.args.intake_key) : '';
  // 1. Claim under the app's lock, so two claims can't both start.
  const claim = locked_(() => {
    const led = zbLedger_(), row = led.get(r.command_id);
    if (row && row.body_hash !== body && a.plan) return { out: zbOut_('Rejected', r, { error: 'this task already has a different plan', original_status: row.status, result: row.result && row.result.result }) };
    if (row && row.body_hash !== body) return { out: zbOut_('Rejected', r, { error: 'command_id reused with different content' }) };
    if (row && row.status === 'Completed') return { out: zbReplay_(r, row) };   // a replay writes nothing, so it needs no live plan
    if (row && row.status === 'Superseded') return { out: zbOut_('Rejected', r, { error: 'this plan was superseded by recovery task ' + ((row.result || {}).superseded_by || '?'), original_status: 'Superseded' }) };
    if (a.plan && r.args.recovers && !row) { const bad = zbSupersede_(led, r, now); if (bad) return { out: bad }; }
    if (!a.plan) {   // every write must be a command of this task's claimed plan, with exactly the claimed payload
      const pl = led.get('plan:' + r.task_id), cmds = pl && pl.status === 'Completed' && pl.result && pl.result.result ? pl.result.result.commands || [] : null;
      if (pl && pl.status === 'Superseded') return { out: zbOut_('Rejected', r, { error: 'this task\'s plan was superseded by recovery task ' + ((pl.result || {}).superseded_by || '?') + '; nothing of it can write now' }) };
      if (!cmds) return { out: zbOut_('Rejected', r, { error: 'no claimed plan for this task' }) };
      const c = cmds.find(x => x.command_id === r.command_id);
      if (!c) return { out: zbOut_('Rejected', r, { error: 'command is not in the claimed plan for this task' }) };
      if (c.payload_hash !== body) return { out: zbOut_('Rejected', r, { error: 'command payload differs from the claimed plan' }) };
    }
    if (row && row.status === 'Claimed' && now - row.updated < ZB_STALE_MS_) return { out: zbOut_('Blocked', r, { error: 'in progress' }) };
    // A repeat that may not run again says what the first attempt left behind (original_status and its stored outcome).
    const was = (error) => ({ out: zbOut_('Blocked', r, { error, original_status: row.status, original_at: row.result && row.result.at,
      result: row.result && row.result.result, steps: row.result && row.result.steps, evidence: row.result && row.result.evidence }) });
    if (row && row.status === 'Claimed' && !a.retrySafe) return was('earlier attempt never reported back; needs manual review');
    if (row && row.status === 'Partial' && !a.resumable) return was('earlier attempt partly succeeded; needs manual review');
    if (row && row.status === 'Partial' && !(row.result && row.result.steps && !row.result.steps.omitted)) return was('earlier steps are not readable; needs manual review');
    if (row && row.status === 'Uncertain' && !a.retrySafe) return was('earlier attempt is uncertain; needs manual review');
    if (ik) {
      const twin = led.byIntake(ik, r.command_id);
      if (twin) return { out: twin.status === 'Completed' ? zbReplay_(r, twin, twin.command_id)
        : zbOut_('Blocked', r, { error: 'same inquiry is ' + twin.status + ' under ' + twin.command_id, original_status: twin.status, result: twin.result && twin.result.result }) };
    }
    led.put(r, ik, body, 'Claimed', row && row.result, now);
    return { had: !!row, prior: row && row.result ? (row.result.steps ? { steps: row.result.steps } : row.result.result) : null };
  });
  if (claim.out) return claim.out;
  const led = zbLedger_();
  // The whole outcome is stored, so a replay can return exactly what happened the first time.
  const done = (status, extra) => { const at = Date.now();
    locked_(() => led.put(r, ik, body, status, { status, result: extra.result, steps: extra.steps, evidence: extra.evidence, error: extra.error, at: new Date(at).toISOString() }, at));
    return zbOut_(status, r, extra); };

  // 2. Identity check for writes on an existing project.
  let proj = null;
  if (a.needsProject) { const x = zbProject_(r); if (x.error) return done('Rejected', { error: x.error }); proj = x.p; }

  // 3. Reconcile: an earlier claim with no recorded outcome may have landed.
  if (claim.had && a.find) { const f = a.find(r); if (f) return done('Completed', { result: f, evidence: { reconciled: true } }); }
  // A first attempt: a matching project that already exists is someone else's, not ours to claim.
  if (!claim.had && a.find) { const f = a.find(r); if (f) return done('Blocked', { result: f, error: 'a project with this name and date already exists; link it or send an amendment' }); }

  // 4. Run, then read back.
  let res;
  try { res = a.run(r, proj, claim.prior && claim.prior.steps ? claim.prior.steps : claim.prior); }
  catch (e) {
    const msg = zbErr_(e);
    if (/Another save is in progress/.test(msg)) return done('Blocked', { error: 'busy, retry later' });   // locked_ refused: nothing written
    if (a.find) { const f = a.find(r); if (f) return done('Completed', { result: f, evidence: { reconciled: true } }); }
    return done('Uncertain', { error: msg });
  }
  const c = a.check(r, res, claim.prior && claim.prior.steps);
  if (c.ok) return done('Completed', { result: c.steps ? { steps: c.steps } : res, steps: c.steps, evidence: c.evidence });
  return done(c.rejected ? 'Rejected' : c.partial ? 'Partial' : 'Uncertain', { result: c.steps ? { steps: c.steps } : res, steps: c.steps, error: c.error, evidence: c.evidence });
}

// A repeat of a finished command: the stored original, never a fresh "Completed".
function zbReplay_(r, row, under) {
  const o = row.result || {};
  return zbOut_('Replayed', r, { original_status: row.status, original_at: o.at, result: o.result, steps: o.steps, evidence: o.evidence,
    error: o.error, replay_of: under, result_bounded: o.bounded || o.unreadable || undefined });
}

// Recovery (review 07:57Z). Runs under the lock, inside the recovery task's first claim_plan. The original plan must be
// claimed, have at least one command that didn't complete, and have nothing in progress. It is then marked Superseded,
// so no command of the original task can write again (replays of finished ones still answer).
function zbSupersede_(led, r, now) {
  const rec = String(r.args.recovers), orig = led.get('plan:' + rec);
  if (!orig || orig.status !== 'Completed') return zbOut_('Rejected', r, { error: 'the task being recovered has no claimed plan' });
  const cmds = (orig.result && orig.result.result && orig.result.result.commands) || [], rows = led.byTask(rec);
  if (rows.some(x => x.status === 'Claimed' && now - x.updated < ZB_STALE_MS_)) return zbOut_('Blocked', r, { error: 'a command of ' + rec + ' is in progress' });
  const open = cmds.filter(c => { const x = rows.find(y => y.command_id === c.command_id); return !x || x.status !== 'Completed'; });
  if (!open.length) return zbOut_('Rejected', r, { error: 'every command of ' + rec + ' completed; nothing to recover' });
  led.put({ command_id: 'plan:' + rec, action: 'claim_plan', project_id: '', task_id: rec }, '', orig.body_hash, 'Superseded',
    Object.assign({}, orig.result, { superseded_by: r.task_id, superseded_at: new Date(now).toISOString(), open: open.map(c => c.command_id) }), now);
  return null;
}

// add_project reconcile: the Directory already has a project with this name and date (addProject refuses a second one).
function zbFindProject_(name, date) {
  const want = (s) => String(s || '').trim().toLowerCase(), d = zbDate_(date);
  const hit = (getProjectBoard().projects || []).filter(p => want(p.name) === want(name) && zbDate_(p.date) === d);
  return hit.length === 1 ? { project_id: hit[0].id, reconciled: true } : null;
}

/* ---------- ledger ---------- */
function zbLedger_() {
  const id = PropertiesService.getScriptProperties().getProperty('ZAD_LEDGER_ID');
  if (!id) throw new Error('ledger not configured');
  const ss = SpreadsheetApp.openById(id), sh = ss.getSheetByName(ZB_TAB_) || ss.insertSheet(ZB_TAB_);
  if (sh.getLastRow() === 0) sh.appendRow(ZB_HEAD_);
  const all = () => sh.getLastRow() < 2 ? [] : sh.getRange(2, 1, sh.getLastRow() - 1, ZB_HEAD_.length).getValues();
  const parse = (t) => { try { return JSON.parse(t || 'null'); } catch (e) { return { unreadable: true }; } };   // rows cut by older drafts
  const rowOf = (v) => ({ command_id: String(v[0]), body_hash: v[4], status: v[5], result: parse(v[6]), task_id: String(v[7]), updated: new Date(v[9]).getTime() });
  return {
    get: (cid) => { const v = all().find(x => String(x[0]) === cid); return v ? rowOf(v) : null; },
    byTask: (task) => all().filter(x => String(x[7]) === task).map(rowOf),
    byIntake: (ik, cid) => { const v = all().find(x => String(x[3]) === ik && String(x[0]) !== cid && String(x[5]) !== 'Rejected'); return v ? rowOf(v) : null; },
    put: (r, ik, body, status, result, now) => {
      const rows = all(), i = rows.findIndex(x => String(x[0]) === r.command_id), iso = new Date(now).toISOString();
      const vals = [r.command_id, r.action, r.project_id || '', ik, body, status, zbCell_(result),
        r.task_id, i >= 0 ? rows[i][8] : iso, iso];
      if (i >= 0) sh.getRange(i + 2, 1, 1, vals.length).setValues([vals]); else sh.appendRow(vals);
    }
  };
}

// Review 07:57Z: never cut JSON. Sheets holds at most 50,000 characters in a cell. An outcome over ZB_CELL_MAX_ keeps
// status, time, error, steps and the plan's commands, and its large parts become {omitted, chars, sha256} markers.
const ZB_CELL_MAX_ = 45000;
function zbCell_(o) {
  const s = JSON.stringify(o == null ? null : o);
  if (s.length <= ZB_CELL_MAX_) return s;
  const fit = (v, n) => { if (v === undefined) return undefined; const t = JSON.stringify(v); return t.length <= n ? v : { omitted: true, chars: t.length, sha256: zbHash_(t) }; };
  const keep = o.result && o.result.commands ? { plan_hash: o.result.plan_hash, commands: o.result.commands, recovers: o.result.recovers } : null;
  const b = Object.assign({}, o, { bounded: true, error: o.error == null ? undefined : String(o.error).slice(0, 1000),
    steps: fit(o.steps, 8000), evidence: fit(o.evidence, 8000), result: keep || fit(o.result, 20000) });
  const t = JSON.stringify(b);
  return t.length <= ZB_CELL_MAX_ ? t : JSON.stringify({ status: o.status, at: o.at, bounded: true, result: { omitted: true, chars: s.length, sha256: zbHash_(s) } });
}

/* ---------- helpers ---------- */
function zbOut_(status, r, extra) {
  const okNow = status === 'Completed' || (status === 'Replayed' && (extra || {}).original_status === 'Completed');
  const o = Object.assign({ ok: okNow, action_ok: okNow, completes_intake: false, status, adapter: ZB_VERSION_,
    command_id: String((r && r.command_id) || '').slice(0, 120), action: String((r && r.action) || '').slice(0, 60) }, extra || {});
  Object.keys(o).forEach(k => o[k] === undefined && delete o[k]);
  return o;
}
function zbNum_(v, dflt) { return typeof v === 'number' && isFinite(v) ? v : (dflt == null ? '' : dflt); }
function zbDate_(s) {
  const t = String(s || '').trim(); let m;
  if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/))) return +m[1] + '-' + +m[2] + '-' + +m[3];
  if ((m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return +m[3] + '-' + +m[1] + '-' + +m[2];
  return t;
}
function zbErr_(e) { return String((e && e.message) || e).slice(0, 300); }
function zbHex_(b) { return b.map(x => ('0' + (x & 255).toString(16)).slice(-2)).join(''); }
// The payload a command is bound to. zap-steps.js computes the same hash before the plan is claimed.
function zbPayloadHash_(r) { return zbHash_(JSON.stringify([r.action, r.project_id || '', r.expected_project_number || '', r.args])); }
function zbHash_(s) { return zbHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s))); }
function zbSafeEq_(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

/* ---------- CUE-LINKS-2026-10-21: Canvas address and the one-time bank-details handoff ---------- */
const ZB_CANVAS_URL_ = 'https://script.google.com/a/macros/blankspaceevent.com/s/AKfycbxZuZDGY0AkT87oYsTR3Yj151O2fa1x0BuALO7z1kQFpxi11SRceNKpIA_AWT9Z6mW6Rw/exec';
const CUE_HANDOFF_SECS_ = 600;
function zbCanvasUrl_() {
  let u = ''; try { u = ScriptApp.getService().getUrl() || ''; } catch (e) {}
  return /^https:\/\/script\.google\.com\/(a\/macros\/[A-Za-z0-9.-]+|macros)\/s\/AKfycbxZuZ[A-Za-z0-9_-]+\/exec$/.test(u) ? u : ZB_CANVAS_URL_;
}
function cueHandoffPut_(a) {
  const v = { bank: String(a.bank || '').trim(), acctName: String(a.acctName || '').trim(), acctNo: String(a.acctNo || '').trim() };
  if (!v.bank && !v.acctName && !v.acctNo) throw new Error('nothing to hand off');
  const code = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  CacheService.getScriptCache().put('cuehand:' + code, JSON.stringify(v), CUE_HANDOFF_SECS_);
  return { code: code, expires_in: CUE_HANDOFF_SECS_ };
}
/** Support Desk swaps a handoff code for the bank details, once. Same access as editing a supplier. */
function cueHandoffTake(code) { guestGate_('cueHandoffTake', arguments);
  assertAdmin_();
  code = String(code || '');
  if (!/^[0-9a-f]{40}$/.test(code)) throw new Error('That bank-details code is not valid.');
  const c = CacheService.getScriptCache(), k = 'cuehand:' + code, raw = c.get(k);
  if (!raw) throw new Error('The bank details expired (10 minutes) or were already used. Copy them from Cue\'s card.');
  c.remove(k);
  return JSON.parse(raw);
}

/* GPT-CE-VERSION-2026-10-23 (Kiko 07:33Z: the CE as Canvas's own PDF in the BSE template, "already saved in Canvas as a version";
 * 07:59Z "Fully in ChatGPT"). ce_save_version runs CE Desk's Save on the server (GptCe.gs): the CE is saved as a version in CE
 * Desk, filed in "CE <client>" and the central CE tab, and its PDF (CE Desk's own layout and libraries) is saved to the project's
 * Admin folder; the answer carries the PDF link. Kiko asked for the filing himself, so ZB_FORBIDDEN_.file_ce stays for Cue's
 * signed calls only. The Active CE is never changed (a project's first version becomes Active, as in CE Desk). One call per
 * Kiko "go"; not retried by itself, since each run makes a version. ce_versions lists the saved versions and their PDFs. */
ZB_ACTIONS_.ce_save_version = {
  kind: 'write', needsProject: true, retrySafe: false,
  schema: { new_version: { type: 'boolean' }, ce_key: { type: 'string', re: /^[A-Za-z0-9_-]{1,60}$/ } },
  run: (r) => { try {
    if (!/^(gpt|desk):/.test(String(r.task_id || ''))) throw new Error('ce_save_version is only open to the ChatGPT door and the service desk door. Nothing was saved.');   // DESK-PREFIX-2026-11-07 (Codex review of #571)
    return gceSaveVersion_(r.project_id, r.args); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : res && res.ok ? { ok: true, evidence: { ce_no: res.ce_no, version: res.version, pdf_url: res.pdf ? res.pdf.url : '', filed_url: res.filed ? res.filed.url : '' } }
    : { ok: false, error: 'the version save gave no answer' }
};
ZB_ACTIONS_.ce_versions = {
  kind: 'read', needsProject: true, schema: {},
  run: (r) => gceVersions_(r.project_id)
};
ZB_GPT_ACTIONS_.push('ce_save_version', 'ce_versions');
// Sub-items ChatGPT adds become Scopes right away; the door also notes them so the next version save puts them on the CE.
(function () {
  const a = ZB_ACTIONS_.save_ce_requirements, run0 = a.run;
  a.run = (r, proj, prior) => { const res = run0(r, proj, prior);
    if (/^(gpt|desk):/.test(String(r.task_id || '')) && r.args.subs) {   // DESK-PREFIX-2026-11-07: desk-made sub-items are noted too
      try { gceNoteSubs_(r.project_id, r.args.subs, res); } catch (e) { /* never fails the save */ } }
    return res; };
})();

/* GPT-GATE-PASS-2026-10-23 (Kiko 10:29Z: "Teach the skill to CanvasGPT - i intend to copy and paste details from suppliers - their
 * names and equipment should be copied and pasted in the gate pass document"). Reads and saves the Gate Pass supplier rows that
 * Project documents > Gate Pass > Generate edits (Code.gs GATE-PASS: Activity sheet > Gate Pass Suppliers). gate_pass_save
 * changes only the suppliers it names (matched by name, any case and spacing) and keeps every other row. Same clean-up as
 * Generate (gpText_ / gpList_: peso amounts taken out). A blank field keeps what is there. mode "add" keeps the lines already
 * there and adds the new ones; "replace" (default) puts the sent text in place. It never makes the PDF: Generate in Canvas does,
 * with these rows filled in. Completed projects are locked, as in Generate (projectDoneLock_). */
const zbGpKey_ = s => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toLowerCase();
// The project's awarded suppliers and their scopes, as the Generate window's dropdown and Scope prefill (gpAwarded / gpScopeOf).
function zbGpAwarded_(pid) {
  const E = table_(SRC.SCOPES, 'Supplier Entries'), S = table_(SRC.SCOPES, 'Scope Categories'), by = {}, sc = {};
  const yes = v => ['true', 'yes', 'y', '1', '✓'].indexOf(norm_(v)) >= 0;
  objects_(S, ['scope id', 'category', 'description'], by_(S, 'event id', pid))
    .forEach(s => { sc[String(s['scope id'] || '').trim()] = String(s.category || s.description || '').trim(); });
  objects_(E, ['supplier', 'scope id', 'awarded'], by_(E, 'event id', pid)).forEach(e => {
    const n = String(e.supplier || '').trim().replace(/\s+/g, ' '); if (!n || !yes(e.awarded)) return;
    const x = by[zbGpKey_(n)] || (by[zbGpKey_(n)] = { supplier: n, scopes: [] }), c = sc[String(e['scope id'] || '').trim()];
    if (c && x.scopes.indexOf(c) < 0) x.scopes.push(c);
  });
  return Object.keys(by).map(k => ({ supplier: by[k].supplier, scope: by[k].scopes.join(', ') })).sort((a, b) => a.supplier.localeCompare(b.supplier));
}
function zbGpPdf_(pid) {
  try { const D = table_(SRC.ADMIN, 'Directory'), row = D.rows.find(by_(D, 'project id', pid)), c = col_(D, 'gate pass');
    const u = row && c >= 0 ? String(row[c] || '').trim() : ''; return /^https:\/\//.test(u) ? u : ''; } catch (e) { return ''; }
}
const ZB_GP_NOTE_ = 'The PDF is made in Canvas: Projects > the project > Project documents > Gate Pass > Generate. These supplier rows are already filled in there.';
function zbGpRead_(pid) {
  const rows = gpRows_(gpTab_(false)).filter(r => norm_(r[0]) === norm_(pid))
    .map(r => ({ supplier: r[1], scope: r[2], names: r[3], equipment: r[4], updated: r[5], updated_by: r[6] }));
  return { project_id: pid, suppliers: rows, awarded: zbGpAwarded_(pid), gate_pass_pdf: zbGpPdf_(pid), note: ZB_GP_NOTE_ };
}
function zbGpSave_(pid, lines) {
  projectDoneLock_(pid);
  const merge = (old, add) => { const have = old.split('\n').map(zbGpKey_);
    return old.split('\n').concat(add.split('\n').filter(x => have.indexOf(zbGpKey_(x)) < 0)).filter(Boolean).join('\n'); };
  let aw = null; const awScope = n => { aw = aw || zbGpAwarded_(pid); const h = aw.filter(a => zbGpKey_(a.supplier) === zbGpKey_(n))[0]; return h ? h.scope : ''; };
  const saved = locked_(() => {
    const sh = gpTab_(true), all = gpRows_(sh), n0 = all.length, touched = {}, out = [];
    const who = me_() || 'chatgpt', at = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
    lines.forEach(l => {
      const name = gpText_(l.supplier, 120), add = l.mode === 'add';
      if (!name) { out.push({ supplier: String(l.supplier).slice(0, 120), result: 'skipped', why: 'no supplier name left after taking out amounts' }); return; }
      const sc = gpText_(l.scope, 300), nm = gpList_(l.names), eq = gpList_(l.equipment);
      let i = all.findIndex(x => norm_(x[0]) === norm_(pid) && zbGpKey_(x[1]) === zbGpKey_(name));
      const was = i >= 0 ? { scope: all[i][2], names: all[i][3], equipment: all[i][4] } : null;
      if (i < 0) {
        if (!nm && !eq) { out.push({ supplier: name, result: 'skipped', why: 'no names or equipment to save' }); return; }
        all.push([pid, name, sc || awScope(name), '', '', '', '']); i = all.length - 1;
      }
      const r = all[i], before = r.slice(2, 5).join('\u0001');
      if (sc) r[2] = sc;
      if (nm) r[3] = add ? merge(r[3], nm).slice(0, 3000) : nm;
      if (eq) r[4] = add ? merge(r[4], eq).slice(0, 3000) : eq;
      const changed = !was || r.slice(2, 5).join('\u0001') !== before;
      if (changed) { r[5] = at; r[6] = who; touched[i] = 1; }
      out.push({ supplier: r[1], result: !was ? 'added' : changed ? 'updated' : 'unchanged', was, now: { scope: r[2], names: r[3], equipment: r[4] } });
    });
    Object.keys(touched).map(Number).forEach(i => sh.getRange(i + 2, 1, 1, GP_HEAD_.length).setValues([all[i].map(safe_)]));
    return { out, n0 };
  });
  // Read back what the tab now holds for each supplier.
  const now = gpRows_(gpTab_(false)).filter(r => norm_(r[0]) === norm_(pid));
  saved.out.forEach(x => { if (!x.now) return;
    const h = now.filter(r => zbGpKey_(r[1]) === zbGpKey_(x.supplier))[0];
    x.readback = !!h && h[2] === x.now.scope && h[3] === x.now.names && h[4] === x.now.equipment; });
  const done = saved.out.filter(x => x.result === 'added' || x.result === 'updated').map(x => x.supplier);
  if (done.length) try { logEvent('Gate pass suppliers saved', 'Projects', pid + ': ' + done.join(', ') + ' (from ChatGPT)'); } catch (e) { /* logging never blocks */ }
  return { project_id: pid, saved: saved.out, suppliers_on_gate_pass: now.length, gate_pass_pdf: zbGpPdf_(pid), note: ZB_GP_NOTE_ };
}
ZB_ACTIONS_.gate_pass = {
  kind: 'read', needsProject: true, schema: {},
  run: (r) => zbGpRead_(r.project_id)
};
ZB_ACTIONS_.gate_pass_save = {
  // Safe to repeat: "replace" writes the same text again and "add" skips lines already there.
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { lines: { type: 'array', required: true, minItems: 1, maxItems: 60, items: {
    supplier: { type: 'string', required: true, nonBlank: true, max: 200 }, scope: { type: 'string', max: 300 },
    names: { type: 'string', max: 3000 }, equipment: { type: 'string', max: 3000 }, mode: { type: 'string', oneOf: ['replace', 'add'] } } } },
  run: (r) => { try { return zbGpSave_(r.project_id, r.args.lines); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => {
    if (res && res.refused) return { ok: false, rejected: true, error: res.refused };
    const off = ((res && res.saved) || []).filter(x => x.now && x.readback === false).map(x => x.supplier);
    return off.length ? { ok: false, error: 'read back differs for: ' + off.join(', ') }
      : { ok: true, evidence: { saved: ((res && res.saved) || []).map(x => x.supplier + ': ' + x.result) } };
  }
};
ZB_GPT_ACTIONS_.push('gate_pass', 'gate_pass_save');

/* CRM-IN-CANVAS-2026-10-25 (Kiko "Build it all"): ChatGPT can log a call or note, add a follow-up and add an inquiry as a deal
 * in Accounts. Same saves as the page (crmLog_, crmFollow0_, crmLead_ in Code.gs). request_id keeps a repeat from adding twice. */
const ZB_CRM_RID_ = { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ }, ZB_CRM_DAY_ = { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ };
const zbCrmCheck_ = (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused } : { ok: true, evidence: { id: res && (res.ID || (res.act && res.act.ID)) } };
ZB_ACTIONS_.crm_log = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, kind: { type: 'string', oneOf: ['Call', 'Meeting', 'Note', 'Email'] }, company: { type: 'string', max: 120 },
    contact: { type: 'string', max: 120 }, email: { type: 'string', max: 200 }, summary: { type: 'string', required: true, nonBlank: true, max: 1000 },
    date: ZB_CRM_DAY_, follow_up_date: ZB_CRM_DAY_, follow_up: { type: 'string', max: 500 } },
  run: (r) => crmDoor_(() => crmLog_({ kind: r.args.kind, company: r.args.company, contact: r.args.contact, email: r.args.email, summary: r.args.summary,
    when: r.args.date, follow: r.args.follow_up_date ? { due: r.args.follow_up_date, what: r.args.follow_up || r.args.summary } : null }, crmDoorByRid_(r.args.request_id), 'gpt:' + r.args.request_id)),
  check: zbCrmCheck_
};
/* CRM-FUNNEL-2026-10-28: Cue's "Do these today" and weekly funnel review. Step counts, stuck rows and follow-ups due by
 * tomorrow. Never amounts, CE numbers or lost reasons (Cue shows these to Kiko only through Canvas). Read only, quiet. */
ZB_ACTIONS_.crm_funnel = {
  kind: 'read', needsProject: false,
  schema: { fresh: { type: 'boolean' }, winback: { type: 'boolean' } },
  run: (r) => {
    const f = crmFunnelCached_(!!r.args.fresh);
    return { today: f.today, limits: f.limits, steps: f.steps.map(s => ({ step: s.step, count: s.count, stuck: s.stuck, limit: s.limit, median_days: s.median_days })),
      stuck: f.rows.filter(x => x.stuck).slice(0, 40).map(x => ({ kind: x.kind, id: x.id, name: x.name, client: x.client, step: x.step, status: x.status, date: x.date, days: x.days, quiet: x.quiet, limit: x.limit,
        email: x.email || '', contact: x.contact || '' })),   // CRM-FUNNEL-REST-2026-10-28: the client's newest known email, for Cue's chaser drafts
      due: f.due.slice(0, 40), winback: r.args.winback ? zbCrmWinback_() : undefined,
      // CRM-13-2026-10-29 (Cue #235): every open Inquiry and CE sent row, nearest event first, for Cue's pipeline review (HubSpot is
      // frozen since V328). priced (true or false) only, never the amount.
      open: f.rows.filter(x => x.step === 'Inquiry' || x.step === 'CE sent').sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999')).slice(0, 60)
        .map(x => ({ kind: x.kind, id: x.id, name: x.name, client: x.client, step: x.step, status: x.status, date: x.date, days: x.days, quiet: x.quiet, limit: x.limit,
          email: x.email || '', contact: x.contact || '', priced: x.amount != null && x.amount > 0 })) };
  }
};
/* CRM-FUNNEL-REST-2026-10-28 (F6): clients to win back (no open deal, last event older than the win-back months), with the newest known
 * email from Activity or deals, for Cue's win-back drafts in Kiko's Gmail. At most 15. */
function zbCrmWinback_() {
  const mail = {}, key = s => crmNk_(s), at = {};
  const seen = (c, e, k, t) => { e = String(e || '').trim().toLowerCase(); if (!c || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || (at[key(c)] || -1) > t) return; mail[key(c)] = { email: e, contact: String(k || '').slice(0, 120) }; at[key(c)] = t; };
  crmRows_('deal').forEach(x => seen(x.Company, x.Email, x.Contact, crmIso_(x.Updated)));
  crmRows_('act').forEach(a => seen(a.Company, a.Email, a.Contact, crmIso_(a.When)));
  return crmWinbackList_().slice(0, 15).map(w => ({ client: w.company, last: w.last, what: String(w.what || '').slice(0, 200), email: (mail[key(w.company)] || {}).email || '', contact: (mail[key(w.company)] || {}).contact || '' }));
}
/* CRM-FUNNEL-REST-2026-10-28 (F8): the Reports numbers for Cue's Monday funnel review. Counts only, no amounts. */
/* CRM-TIMER-KIKO-2026-10-29 (Kiko 29 Oct 02:11:02Z "Make all Cue and CRM related timers to my account"): Cue's timer calls this every 15
 * minutes from Kiko's account. It runs the same CRM work as info@'s old crmTick trigger (crmTick0_ in Code.gs: Accounts cache,
 * deal award stages, win-back, Auto add) and notes the time, so the old trigger removes itself. No arguments, no ledger row. */
ZB_ACTIONS_.crm_tick = {
  kind: 'queue', needsProject: false, schema: {},
  run: () => { PropertiesService.getScriptProperties().setProperty('CRM_TICK_CUE_AT', String(Date.now()));
    guestGate_('crmTick', []); return Object.assign({ ran: true }, crmTick0_() || {}); }
};
ZB_ACTIONS_.crm_report = {
  kind: 'read', needsProject: false,
  schema: { fresh: { type: 'boolean' } },
  run: (r) => crmReportCached_(!!r.args.fresh)
};
ZB_ACTIONS_.crm_followup = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, due: { type: 'string', required: true, re: /^\d{4}-\d{2}-\d{2}$/ }, what: { type: 'string', required: true, nonBlank: true, max: 500 },
    company: { type: 'string', max: 120 }, contact: { type: 'string', max: 120 }, email: { type: 'string', max: 200 }, owner: { type: 'string', max: 200 } },
  run: (r) => crmDoor_(() => locked_(() => crmPlain_(crmFollow0_({ due: r.args.due, what: r.args.what, company: r.args.company, contact: r.args.contact, email: r.args.email,
    owner: r.args.owner }, crmDoorBy_(), 'gpt:' + r.args.request_id)))),
  check: zbCrmCheck_
};
ZB_ACTIONS_.crm_lead = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, name: { type: 'string', required: true, nonBlank: true, max: 160 }, company: { type: 'string', max: 120 },
    contact: { type: 'string', max: 120 }, email: { type: 'string', max: 200 }, event_date: ZB_CRM_DAY_, source: { type: 'string', max: 60 }, notes: { type: 'string', max: 800 } },
  run: (r) => crmDoor_(() => crmLead_(r.args, r.args.request_id)),
  check: zbCrmCheck_
};
ZB_GPT_ACTIONS_.push('crm_log', 'crm_followup', 'crm_lead');

/* GPT-FIND-SUPPLIERS-2026-10-28 (Kiko 07:41Z "didnt we have integration already with ChatGPT?", 07:43Z picked "1"): ChatGPT finds
 * stores for a scope on the web and Kiko picks which to save. supplier_add puts one in the Supplier Database (Supplier, Main
 * Service, Supplier Type, City, Province, Website/Social Media: the same add as Support Desk and the RFP window's New supplier)
 * and saves its contact through addQuoteContact (Supplier Quotes' add). A supplier already in the database only gets the contact.
 * No person listed: the contact is "<Store> Sales", position "Sales". No email: the contact is saved with its phone only (the RFP
 * window then has no address to tick for it). A repeat adds nothing twice: the supplier is found, and a contact with the same email
 * (or, without one, the same name) is skipped. */
ZB_ACTIONS_.supplier_add = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, name: { type: 'string', required: true, nonBlank: true, max: 150 },
    main_service: { type: 'string', required: true, nonBlank: true, max: 150 }, supplier_type: { type: 'string', max: 200 },
    city: { type: 'string', max: 80 }, province: { type: 'string', max: 80 }, link: { type: 'string', max: 500 },
    contact_name: { type: 'string', max: 120 }, position: { type: 'string', max: 80 }, phone: { type: 'string', max: 60 }, email: { type: 'string', max: 200 } },
  run: (r) => { try { return zbSupplierAdd_(r.args); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : { ok: true, evidence: { supplier: res && res.supplier, added: !!(res && res.added), contact: res && res.contact } }
};
ZB_GPT_ACTIONS_.push('supplier_add');
// SUPPLIER-MERGE-2026-11-26 (SupplierMerge.gs; rules R27, R32, R33, R39; Kiko "A" 26 Nov 2026): the Admin agent merges two records of one
// supplier, and can undo a merge. Until Kiko switches it to the real sheets it writes only the test copies in SUPM_BOOKS_.
ZB_ACTIONS_.supplier_merge = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, keep: { type: 'string', required: true, nonBlank: true, max: 40 }, drop: { type: 'string', required: true, nonBlank: true, max: 40 },
    details: { type: 'object', fields: { 'Company Email': { type: 'string', max: 200 }, 'Common / Display Name': { type: 'string', max: 150 }, 'Main Service': { type: 'string', max: 150 },
      'Supplier Type': { type: 'string', max: 200 }, City: { type: 'string', max: 80 }, Province: { type: 'string', max: 80 }, 'Website/Social Media': { type: 'string', max: 500 } } } },
  run: (r) => supmMerge_(r.args),
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused } : { ok: true, evidence: res }
};
ZB_ACTIONS_.supplier_merge_undo = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, merge_request_id: ZB_CRM_RID_ },
  run: (r) => supmUndo_(r.args),
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused } : { ok: true, evidence: res }
};
ZB_GPT_ACTIONS_.push('supplier_merge', 'supplier_merge_undo');

/* GPT-CLIENT-ADD-2026-11-17 (Kiko 17 Nov 2026 07:37Z "check and add" to "does the connector support adding contacts for supplier,
 * client, crew?"; 07:47Z "go ahead" to the scope, project files connector-contacts/scope.md, card connector-client-add).
 * client_add is Accounts › "+ Add client" / "+ Add contact" through the connector: the same save (accountsAdd_, AccountsAdd.gs),
 * so the same rules and no new ones. A company already on the list (name, legal name, business style or alias) is used; a new one
 * gets a P0 row at p_stage (P0 unless sent). A contact whose email (or, with no email, name in that company) is already in P0
 * Contacts is not added again, so a repeat adds nothing twice. Every row goes to CRM Auto Added with Source "ChatGPT", so Accounts
 * › Auto add lists it with Undo. A write, so the read-only key is refused at the door; not open to Cue's signed bridge. */
const ZB_CLIENT_PERSON_ = { name: { type: 'string', required: true, nonBlank: true, max: 120 }, email: { type: 'string', max: 160 },
  mobile: { type: 'string', max: 40 }, position: { type: 'string', max: 120 } };
ZB_ACTIONS_.client_add = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, company: { type: 'string', required: true, nonBlank: true, max: 160 },
    p_stage: { type: 'string', oneOf: ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9'] },
    contacts: { type: 'array', maxItems: 20, items: ZB_CLIENT_PERSON_ } },
  run: (r) => {
    const a = r.args;
    let res; try {
      res = accountsAdd_({ co: a.company, p: a.p_stage || 'P0', contacts: (a.contacts || []).map(k => ({ n: k.name, e: k.email, ph: k.mobile, t: k.position })) },
        'ChatGPT', ACC_VIA_.chatgpt);
    } catch (e) {   // the window's own checks run before anything is written; any other error is not a refusal
      const m = zbErr_(e); if (/^(Fill in |Enter a full email|Add up to )/.test(m)) return { refused: m + ' Nothing was saved.' }; throw e;
    }
    return { saved: true, company: res.co, new_company: res.newCo, p_stage: res.p || '',
      added: res.added.map(o => ({ name: o.n, email: o.e, mobile: o.ph, position: o.t })), already_on_list: res.known.map(o => ({ name: o.n, email: o.e })) };
  },
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : res && res.saved ? { ok: true, evidence: { company: res.company, new_company: res.new_company, added: res.added.length } } : { ok: false, error: 'not saved' }
};
ZB_GPT_ACTIONS_.push('client_add');   // ZB_GPT_ONLY_ gets it after its declaration, next to the freelancer actions

/* SUP-AGENT-FINDINGS-2026-11-13 (Kiko 13 Nov 2026 05:26:59Z: "can you add a read only field in Supplier Database so that agent
 * can put its findings? It will include Accreditation details"; 05:29Z: "zapier thru connector", "yes" (lookups return it), "free
 * text"; 05:32Z approved the mockup). supplier_findings_add puts one dated entry at the top of the supplier's Agent Findings cell
 * (Supplier Database > Main); older entries are kept. The column is added at the end of the header row on the first save. It never
 * changes any other field, Accreditation Status included. Findings never hold phone numbers, TINs or account numbers (approved
 * with the mockup), so text with such a number is refused. Support Desk shows the cell read only (lockedHeaders). */
const ZB_AF_HEAD_ = 'Agent Findings', ZB_AF_MAX_ = 45000;
/* SUP-AGENT-REVIEW-2026-11-13 (Kiko 13 Nov 2026 06:34:08Z: "it also needs access to this": Agent Last Reviewed, Agent Review
 * Status, Agent Missing Documents, Agent Next Action; 06:35:55Z approved the mockup and that the lookup lists the documents on file
 * by name). The same save writes them, under the same rules as Agent Findings: connector only, read only in Support Desk, no phone,
 * TIN or account numbers. They hold the latest review, so each save overwrites the ones it sends. Canvas stamps Agent Last Reviewed
 * itself when a save sets the status to Needs Review or Complete (a finished review); the agent never types that date. Nothing here
 * changes Accreditation Status. */
const ZB_AR_STATUS_ = ['Pending', 'In Progress', 'Needs Review', 'Complete'], ZB_AR_DONE_ = ['Needs Review', 'Complete'];
const ZB_AR_HEAD_ = { status: 'Agent Review Status', last: 'Agent Last Reviewed', missing: 'Agent Missing Documents', next: 'Agent Next Action' };
const ZB_AF_NUM_RE_ = /(\+?63[\s-]?9\d{2}|\b09\d{2})[\s-]?\d{3}[\s-]?\d{4}\b|\b\d{3}-\d{3}-\d{3}(-\d{3,5})?\b|\d{10,}/;
ZB_ACTIONS_.supplier_findings_add = {
  kind: 'write', needsProject: false, retrySafe: false,
  schema: { request_id: ZB_CRM_RID_, supplier: { type: 'string', required: true, nonBlank: true, max: 150 },
    findings: { type: 'string', max: 3000 }, agent: { type: 'string', max: 40 },
    // SUP-AGENT-REVIEW-2026-11-13: the four review fields, each optional; the latest save overwrites them.
    status: { type: 'string', oneOf: ZB_AR_STATUS_ }, missing_documents: { type: 'string', max: 1500 }, next_action: { type: 'string', max: 500 } },
  run: (r) => { try { return zbFindingsAdd_(r.args); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : res && res.saved ? { ok: true, evidence: { supplier: res.supplier, entry: res.entry, saved_fields: res.saved_fields } } : { ok: false, error: 'the findings save gave no answer' }
};
ZB_GPT_ACTIONS_.push('supplier_findings_add');
function zbFindingsAdd_(a, now) {
  const clean = v => String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const text = clean(a.findings), agent = clean(a.agent).replace(/\n/g, ' ').replace(/·/g, '-').slice(0, 40) || 'Agent';
  const has = k => a[k] !== undefined && a[k] !== null;
  const status = has('status') ? clean(a.status) : '', missing = has('missing_documents') ? clean(a.missing_documents) : null;
  const nextAct = has('next_action') ? clean(a.next_action).replace(/\n+/g, ' ') : null;
  if (!text && !status && missing === null && nextAct === null) throw new Error('Send findings, a status, missing documents or a next action. Nothing was saved.');
  if (status && ZB_AR_STATUS_.indexOf(status) < 0) throw new Error('Status must be one of: ' + ZB_AR_STATUS_.join(', ') + '. Nothing was saved.');
  const noNums = [text, missing || '', nextAct || ''].join('\n').replace(/https?:\/\/\S+/g, ' ');
  if (ZB_AF_NUM_RE_.test(noNums)) throw new Error('Findings must not hold phone numbers, TINs or account numbers. Take them out and send it again. Nothing was saved.');
  const p = supplierProfile(clean(a.supplier).slice(0, 150));
  if (!p.found) throw new Error('"' + clean(a.supplier) + '" is not in the Supplier Database. Add it with supplier_add first. Nothing was saved.');
  const when = Utilities.formatDate(now || new Date(), 'Asia/Manila', 'd MMM yyyy, h:mm a');
  // A line in the text that looks like an entry heading would split the entry when shown, so it gets a leading "- ".
  const body = text.split('\n').map(l => /^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2} [AP]M · /.test(l) ? '- ' + l : l).join('\n');
  const entry = when + ' · ' + agent + '\n' + body;   // the cell always starts with the date, so Sheets never reads it as a formula
  const writes = {};                                    // header -> value
  if (status) writes[ZB_AR_HEAD_.status] = status;
  if (ZB_AR_DONE_.indexOf(status) >= 0) writes[ZB_AR_HEAD_.last] = when;
  // One document per line, bullets as "• "; text Sheets would read as a formula gets a leading apostrophe (it stays text).
  const asText = v => /^[=+@-]/.test(v) ? "'" + v : v;
  if (missing !== null) writes[ZB_AR_HEAD_.missing] = asText(missing.split('\n').map(l => l.replace(/^\s*[-*•]\s*/, '• ')).join('\n'));
  if (nextAct !== null) writes[ZB_AR_HEAD_.next] = asText(nextAct);
  const cfg = CONFIG.ENTITIES.suppliers, lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = getSheet_(cfg), hr = cfg.headerRow;
    let lastCol = sh.getLastColumn();
    const head = sh.getRange(hr, 1, 1, lastCol).getDisplayValues()[0].map(h => String(h).trim());
    // A column this save needs that is not there yet is added at the end of the header row.
    const col = h => { let c = head.indexOf(h) + 1; if (!c) { c = ++lastCol; head[c - 1] = h; sh.getRange(hr, c).setValue(h); } return c; };
    const k = head.indexOf(cfg.keyHeader);
    if (k < 0) throw new Error('No "' + cfg.keyHeader + '" column in the Supplier Database. Nothing was saved.');
    const ids = sh.getRange(hr + 1, k + 1, Math.max(sh.getLastRow() - hr, 1), 1).getDisplayValues().map(x => String(x[0]).trim());
    const at = ids.indexOf(String(p.id).trim());
    if (!p.id || at < 0) throw new Error('"' + p.name + '" has no Supplier ID # row to write to. Nothing was saved.');
    const row = hr + 1 + at;
    let next = null, cell = null;
    if (text) {
      cell = sh.getRange(row, col(ZB_AF_HEAD_));
      const old = String(cell.getValue() == null ? '' : cell.getValue()).trim();
      next = old ? entry + '\n\n' + old : entry;
      if (next.length > ZB_AF_MAX_) throw new Error('The Agent Findings cell for ' + p.name + ' is full (' + ZB_AF_MAX_ + ' characters). Nothing was saved.');
    }
    if (cell) cell.setValue(next);
    // Agent Last Reviewed is plain text (the same date format as the findings), so Sheets never turns it into another format.
    Object.keys(writes).forEach(h => { const r = sh.getRange(row, col(h)); if (h === ZB_AR_HEAD_.last) r.setNumberFormat('@'); r.setValue(writes[h]); });
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  const what = [text ? 'findings' : '', status ? 'status ' + status : '', missing !== null ? 'missing documents' : '', nextAct !== null ? 'next action' : ''].filter(String).join(', ');
  try { logEvent('Agent findings added', 'Suppliers', p.name + ' (' + agent + '): ' + what); } catch (e) { /* logging never blocks */ }
  const out = { saved: true, supplier: p.name, supplier_id: p.id, entry: text ? entry.split('\n')[0] : '', saved_fields: what };
  if (status) out.review_status = status;
  if (writes[ZB_AR_HEAD_.last]) out.last_reviewed = when;
  return out;
}
function zbSupplierAdd_(a) {
  const clean = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const name = clean(a.name).slice(0, 150), email = clean(a.email).toLowerCase();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error(email + ' is not an email address. Nothing was saved.');
  let p = supplierProfile(name), added = false;
  if (!p.found) {
    const cfg = CONFIG.ENTITIES.suppliers, rec = {};
    rec[cfg.nameHeader] = name; rec[cfg.serviceHeader] = clean(a.main_service).slice(0, 150);
    if (clean(a.supplier_type)) rec[cfg.typeHeader] = clean(a.supplier_type);
    if (clean(a.city)) rec[cfg.cityHeader] = clean(a.city);
    if (clean(a.province)) rec[cfg.provinceHeader] = clean(a.province);
    if (clean(a.link)) rec['Website/Social Media'] = clean(a.link);
    const res = (addSuppliers([rec]).results || [])[0] || {};
    if (!res.ok) throw new Error((res.error || name + ' was not added') + '. Nothing was saved.');
    try { logEvent('Added supplier', 'Projects', name + ' (from ChatGPT)'); } catch (e) { /* logging never blocks */ }
    p = supplierProfile(name); added = true;
    if (!p.found) return { supplier: name, added, contact: 'not saved: the new supplier could not be read back yet' };
  }
  const person = clean(a.contact_name) || p.name + ' Sales', pos = clean(a.position) || 'Sales', phone = clean(a.phone);
  if (!email && !phone) return { supplier: p.name, added, contact: 'none: no email or phone found' };
  const rows = ((p.contacts || {}).rows || []).map(x => JSON.stringify(x).toLowerCase());
  if (rows.some(x => email ? x.indexOf(email) >= 0 : x.indexOf(person.toLowerCase()) >= 0)) return { supplier: p.name, added, contact: 'already saved' };
  addQuoteContact(p.name, [person, phone, email, pos]);
  return { supplier: p.name, added, contact: person + (email ? ' · ' + email : '') + (phone ? ' · ' + phone : '') };
}

/* GPT-SCOPE-ENTRY-2026-11-11 (Kiko 11 Nov 2026 18:38Z "Yes" to the scope in thread "Build Canvas connector for scopes and
 * suppliers": Q1 take save_entry off the blocked list; Q2 an awarded or partly paid quote's locked fields are done in Canvas; Q3 every
 * field the Entry tab edits; Q4 ChatGPT and Claude). ChatGPT adds and edits scopes and supplier entries (quotes) through Canvas's own
 * saves: addScope, saveScopeFields and saveEntry. Every lock those saves have applies unchanged: duplicate and similar scopes,
 * Complete, award, In House, and PAID-ENTRY-RULES-2026-10-25 (a paid card stays open, but its cost never goes below what was paid,
 * and no new quote is added to a paid scope). The bridge runs as a Manager, so an awarded quote's Supplier, Amount and Quote file
 * are refused here. Status, award, payment and deletes stay out. Review 12 Nov 2026: the read back no longer passes text as a
 * number, and compares dates and times the way Sheets stores them. */
const ZB_GPT_SCOPE_ = { category: 'category', description: 'description', quantity: 'quantity', occurrence: 'occurrence', execution: 'execution',
  cost_type: 'cost type', expense_type: 'expense type' };
const ZB_GPT_ENTRY_ = { supplier: 'supplier', description: 'description', supplier_quotation: 'supplier quotation', amount: 'amount',
  contact_person: 'contact person', delivery_date: 'delivery date', order_id: 'order id', driver: 'driver', contact_number: 'contact number',
  plate_number: 'plate number', ordered_by: 'ordered by', pick_up: 'pick up', drop_off: 'drop off', vehicle_type: 'vehicle type',
  quote_set_up: 'quote set-up', quote_event_date: 'quote event date', quote_pull_out: 'quote pull-out', quote_venue: 'quote venue', quote_terms: 'quote terms' };
const ZB_SID_RE_ = /^SCP\d{2}-\d{3,}-\d{2,}$/, ZB_EID_RE_ = /^ENT-\d{2,}-\d{2,}-\d{1,4}$/;
const zbFields_ = (map, num) => Object.keys(map).reduce((o, k) => { o[k] = num.indexOf(k) >= 0 ? { type: 'number', positive: true } : { type: 'string', max: 1000 }; return o; }, {});
const zbChanges_ = (map, num) => ({ type: 'object', required: true, minKeys: 1, fields: Object.keys(map).reduce((o, k) => {
  o[k] = num.indexOf(k) >= 0 ? { type: 'object', fields: { from: { type: 'number' }, to: { type: 'number', required: true, positive: true } } }
    : k === 'execution' ? { type: 'object', fields: { from: { type: 'string', max: 500 }, to: { type: 'string', required: true, oneOf: ['In House', 'Outsourced'] } } }
    : zbFromTo_('string'); return o; }, {}) });
const zbOpKey_ = (r) => 'gpt-' + String(r.project_id || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 30) + '-' + String(r.command_id || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 70);
// A Date reads as yyyy-MM-dd, with HH:mm when it has a time; a time-only cell (Sheets keeps it on 30 Dec 1899) reads as HH:mm.
const zbTxt_ = v => { if (Object.prototype.toString.call(v) !== '[object Date]') return String(v == null ? '' : v).trim();
  const f = p => Utilities.formatDate(v, 'Asia/Manila', p); if (v.getFullYear() < 1900) return f('HH:mm');
  return f('HH:mm') === '00:00' ? f('yyyy-MM-dd') : f('yyyy-MM-dd HH:mm'); };
function zbScopeNow_(pid, sid) { const S = sheet_(SRC.SCOPES, 'Scope Categories'), row = S.v[scopeRow_(S, pid, sid) - 1] || [];
  return Object.keys(ZB_GPT_SCOPE_).concat(['status', 'requirement id']).reduce((o, k) => { const h = ZB_GPT_SCOPE_[k] || k, c = S.head.indexOf(h); o[k.replace(' ', '_')] = c < 0 ? '' : zbTxt_(row[c]); return o; }, {}); }
function zbEntryRow_(pid, eid) { const S = sheet_(SRC.SCOPES, 'Supplier Entries'), at = entryAt_(S, 0, pid, eid); return { S, at, row: at ? S.v[at - 1] : null }; }
function zbEntryNow_(pid, eid) { const x = zbEntryRow_(pid, eid); if (!x.row) return {};
  return Object.keys(ZB_GPT_ENTRY_).concat(['scope id', 'awarded']).reduce((o, k) => { const h = ZB_GPT_ENTRY_[k] || k, c = x.S.head.indexOf(h); o[k.replace(' ', '_')] = c < 0 ? '' : zbTxt_(x.row[c]); return o; }, {}); }
// What did not read back as sent: fields Canvas skipped (a formula column) are named apart, never counted as a failure.
/* A number reads back as the same only when the cell holds a real number: blank, text or NaN never match (Number('') is 0 and
   NaN - x > 0.005 is false, so the old check passed them). Commas and the peso sign are allowed, as Sheets may show them. */
function zbSameNum_(got, want) { const t = String(got).replace(/[,\u20b1\s]/g, ''); if (!/^-?\d+(\.\d+)?$/.test(t)) return false;
  return Math.abs(Number(t) - want) <= 0.005; }
// Text sent to a cell Sheets turns into a number, date or time reads back changed; it matches when it is the same value.
function zbSameText_(got, want) { if (got === want) return true;
  const n = String(want).replace(/[,\u20b1\s]/g, ''); if (/^-?\d+(\.\d+)?$/.test(n)) return zbSameNum_(got, Number(n));
  const tm = s => { const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?m?\.?$/i.exec(String(s).trim()); if (!m) return null;
    let h = Number(m[1]) % (m[3] ? 12 : 24); if (m[3] && /p/i.test(m[3])) h += 12; return ('0' + h).slice(-2) + ':' + m[2]; };
  if (/^\d{2}:\d{2}$/.test(got)) return tm(want) === got;
  if (/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(got)) { const d = new Date(want); if (isNaN(d.getTime())) return false;
    return Utilities.formatDate(d, 'Asia/Manila', got.length > 10 ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd') === got; }
  return false; }
function zbReadBack_(sent, now, skipped, map) { const off = [];
  Object.keys(sent).forEach(k => { const want = String(sent[k] == null ? '' : sent[k]).trim(), got = String(now[k] == null ? '' : now[k]).trim();
    if ((skipped || []).map(norm_).indexOf(norm_(map[k])) >= 0) return;
    if (typeof sent[k] === 'number' ? !zbSameNum_(got, sent[k]) : !zbSameText_(got, want)) off.push(k + ' reads ' + (got || 'blank')); });
  return off.length ? { ok: false, error: 'read back differs: ' + off.join('; ') } : { ok: true }; }
const zbRefusedOr_ = (res, then) => res && res.refused ? { ok: false, rejected: true, error: res.refused } : then();
const zbSimilar_ = (e) => { const m = zbErr_(e); if (!/^SIMILAR: /.test(m)) return zbGptRefusal_(e);
  return { refused: m.replace(/^SIMILAR: /, '').replace(/ Press Save anyway.*$/, '') + ' Send it again with allow_similar: true to add it as another scope. Nothing was saved.' }; };

ZB_ACTIONS_.scope_add = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { requirement_id: { type: 'string', required: true, nonBlank: true, max: 60 }, category: { type: 'string', required: true, nonBlank: true, max: 200 },
    description: { type: 'string', max: 1000 }, quantity: { type: 'number', positive: true }, occurrence: { type: 'number', positive: true },
    execution: { type: 'string', oneOf: ['In House', 'Outsourced'] }, cost_type: { type: 'string', max: 40 }, expense_type: { type: 'string', max: 100 },
    allow_similar: { type: 'boolean' } },
  run: (r) => { const a = r.args, v = { 'requirement id': String(a.requirement_id).trim() };
    Object.keys(ZB_GPT_SCOPE_).forEach(k => { if (a[k] != null && String(a[k]).trim() !== '') v[ZB_GPT_SCOPE_[k]] = typeof a[k] === 'number' ? a[k] : String(a[k]).trim(); });
    let out; try { out = addScope(r.project_id, v, { opKey: zbOpKey_(r), allowSimilar: a.allow_similar === true }); } catch (e) { return zbSimilar_(e); }
    const sid = String((out && (out.created || out.repeatOf)) || '').trim();
    if (!sid) return { refused: 'Canvas made no Scope ID. Nothing was saved.' };
    return { saved: true, scope_id: sid, repeat: !!(out && out.repeatOf), skipped: (out && out.skipped) || [], now: zbScopeNow_(r.project_id, sid) }; },
  check: (r, res) => zbRefusedOr_(res, () => { const sent = {}; Object.keys(ZB_GPT_SCOPE_).forEach(k => { if (r.args[k] != null) sent[k] = r.args[k]; });
    sent.requirement_id = String(r.args.requirement_id).trim();
    return res.repeat ? { ok: true } : zbReadBack_(sent, res.now || {}, res.skipped, Object.assign({ requirement_id: 'requirement id' }, ZB_GPT_SCOPE_)); })
};
ZB_ACTIONS_.scope_edit = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { scope_id: { type: 'string', required: true, re: ZB_SID_RE_ }, changes: zbChanges_(ZB_GPT_SCOPE_, ['quantity', 'occurrence']) },
  run: (r) => { const a = r.args, ch = {}; let was;
    try { was = zbScopeNow_(r.project_id, a.scope_id); } catch (e) { return zbGptRefusal_(e); }
    Object.keys(a.changes).forEach(k => { const c = a.changes[k]; ch[ZB_GPT_SCOPE_[k]] = { from: c.from != null ? c.from : was[k], to: c.to }; });
    let out; try { out = saveScopeFields(r.project_id, a.scope_id, ch); } catch (e) { return zbGptRefusal_(e); }
    return { saved: true, scope_id: a.scope_id, skipped: (out && out.skipped) || [],
      was: Object.keys(a.changes).reduce((o, k) => { o[k] = ch[ZB_GPT_SCOPE_[k]].from; return o; }, {}), now: zbScopeNow_(r.project_id, a.scope_id) }; },
  check: (r, res) => zbRefusedOr_(res, () => zbReadBack_(Object.keys(r.args.changes).reduce((o, k) => { o[k] = r.args.changes[k].to; return o; }, {}),
    res.now || {}, res.skipped, ZB_GPT_SCOPE_))
};
ZB_ACTIONS_.entry_add = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { scope_id: { type: 'string', required: true, re: ZB_SID_RE_ }, values: { type: 'object', required: true, minKeys: 1, fields: zbFields_(ZB_GPT_ENTRY_, ['amount']) } },
  run: (r) => { const a = r.args, v = {};
    Object.keys(a.values).forEach(k => { v[ZB_GPT_ENTRY_[k]] = typeof a.values[k] === 'number' ? a.values[k] : String(a.values[k]).trim(); });
    let out; try { out = saveEntry(r.project_id, { scopeId: a.scope_id, values: v, opKey: zbOpKey_(r), noReload: true }); } catch (e) { return zbGptRefusal_(e); }
    const eid = String((out && (out.created || out.repeatOf)) || '').trim();
    if (!eid) return { refused: 'Canvas made no Entry ID. Nothing was saved.' };
    return { saved: true, scope_id: a.scope_id, entry_id: eid, repeat: !!(out && out.repeatOf), skipped: (out && out.skipped) || [], now: zbEntryNow_(r.project_id, eid),
      execution: zbScopeNow_(r.project_id, a.scope_id).execution }; },
  check: (r, res) => zbRefusedOr_(res, () => { if (res.repeat) return { ok: true };
    const sent = Object.assign({}, r.args.values); // In House: Canvas makes the supplier Inrush, so only an In House scope skips that check
    if ((res.now || {}).supplier === 'Inrush' && res.execution === 'In House') delete sent.supplier;
    return zbReadBack_(sent, res.now || {}, res.skipped, ZB_GPT_ENTRY_); })
};
ZB_ACTIONS_.entry_edit = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { entry_id: { type: 'string', required: true, re: ZB_EID_RE_ }, changes: zbChanges_(ZB_GPT_ENTRY_, ['amount']) },
  run: (r) => { const a = r.args, before = { 'entry id': a.entry_id }, v = {}; let x;
    try { x = zbEntryRow_(r.project_id, a.entry_id); } catch (e) { return zbGptRefusal_(e); }
    if (!x.row) return { refused: a.entry_id + ' is not a supplier entry in this project. Nothing was saved.' };
    const was = zbEntryNow_(r.project_id, a.entry_id);
    // A change sent with the value it replaces is checked against the sheet; one sent without it takes the value Canvas holds now.
    Object.keys(a.changes).forEach(k => { const c = a.changes[k], h = ZB_GPT_ENTRY_[k]; v[h] = c.to; if (c.from != null) before[h] = c.from; });
    let out; try { out = saveEntry(r.project_id, { _row: x.at, before, values: v, noReload: true }); } catch (e) { return zbGptRefusal_(e); }
    return { saved: true, entry_id: a.entry_id, scope_id: was.scope_id, skipped: (out && out.skipped) || [],
      was: Object.keys(a.changes).reduce((o, k) => { o[k] = a.changes[k].from != null ? a.changes[k].from : was[k]; return o; }, {}), now: zbEntryNow_(r.project_id, a.entry_id) }; },
  check: (r, res) => zbRefusedOr_(res, () => zbReadBack_(Object.keys(r.args.changes).reduce((o, k) => { o[k] = r.args.changes[k].to; return o; }, {}),
    res.now || {}, res.skipped, ZB_GPT_ENTRY_))
};
ZB_GPT_ACTIONS_.push('scope_add', 'scope_edit', 'entry_add', 'entry_edit');

/* PROJECT-LOG-2026-10-27 (Kiko 10:34Z: everything about a project done in other threads is also written in the project's thread;
 * "include the mails that i receive"). Cue sends log lines: emails in and out (headers only), Ask Cue task summaries and
 * chasers sent. Canvas files each under its project (project_id, else the sender's contact project or a project named in the
 * subject) and skips the rest. A line's key makes a repeat a no-op. A log line changes no Canvas record. Cue only. */
ZB_ACTIONS_.project_log = {
  kind: 'queue', needsProject: false,
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ }, lines: { type: 'array', required: true, minItems: 1, maxItems: 50, items: {
    key: { type: 'string', required: true, re: /^[A-Za-z0-9:_.@-]{6,120}$/ }, kind: { type: 'string', required: true, oneOf: ['Email in', 'Email out', 'Ask Cue', 'Chaser', 'Canvas change', 'Note'] },   // PLOG_KINDS_ (ProjectLog.gs may load after this file)
    title: { type: 'string', required: true, nonBlank: true, max: 300 }, details: { type: 'string', max: 500 }, project_id: { type: 'string', re: ZB_PID_RE_ },
    email: { type: 'string', max: 200 }, subject: { type: 'string', max: 300 }, at: { type: 'string', max: 40 }, link: { type: 'string', max: 500 }, from: { type: 'string', max: 60 } } } },
  run: (r) => plogAdd_(r.args.lines, 'Cue')
};

/* RELEASE-NOTES-2026-10-27 (spec daily-release-notes.md, Kiko 02:34Z "ok"): Cue posts the day's release notes as one Canvas
 * announcement after Kiko taps Post on Cue's card. Staff groups only, from Kiko, never emailed; annBridgePost_ in Code.gs.
 * A repeat of the same request_id (relnotes:<day>) returns the first post. Cue only, not open to ChatGPT. */
ZB_ACTIONS_.ann_post = {
  kind: 'queue', needsProject: false,
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ }, title: { type: 'string', required: true, nonBlank: true, max: 150 },
    message: { type: 'string', required: true, nonBlank: true, max: 5000 }, groups: { type: 'array', maxItems: 3 }, track: { type: 'boolean' } },
  run: (r) => annBridgePost_(r.args)
};

/* GPT-TIMES-2026-11-04 (Kiko 4 Nov 2026 02:34Z "You decide"): ChatGPT reads and sets times on the project's Timeline tab, each in
 * its own table under Kiko's 3 Nov rule (B55/B56): Call Time is for Manpower and Talent only; Equipment Rental and Supplies and
 * Materials go in the Delivery Schedule. The saves are the page's own: saveCallTimes (Call Time) and saveTimelineRow (Delivery
 * Schedule). A line names a person (Call Time) or an item (Delivery Schedule): one row with that name is updated (date, time,
 * comment only), no row adds one, two or more refuse that line. Safe to repeat: the same values write again, and an added row is
 * found by its name the next time. */
const ZB_TT_TABLES_ = { 'Call Time': { title: 'Call Time', key: 'name' }, 'Delivery Schedule': { title: 'Delivery Schedule', key: 'item' } };
function zbTtTable_(sh, title) {
  const t = timelineTables_(sh.getDataRange().getDisplayValues()).find(x => norm_(x.title) === norm_(title));
  if (!t) return null;
  t.keys = t.columns.map(norm_);
  t.rows = t.rows.filter(x => !x._group);
  return t;
}
function zbTtRow_(t, x) {
  const k = ZB_TT_TABLES_[t.title] ? ZB_TT_TABLES_[t.title].key : t.keys[0];
  const o = { row: x._r, name: x[k] || x[t.keys[0]] || '', date: x.date || '', time: x.time || '' };
  if ('comment' in x) o.comment = x.comment || '';
  return o;
}
function zbTtRead_(pid) {
  const sh = tlSheet_(pid), out = { project_id: pid };
  Object.keys(ZB_TT_TABLES_).forEach(name => {
    const t = zbTtTable_(sh, name);
    out[name === 'Call Time' ? 'call_time' : 'delivery_schedule'] = t ? t.rows.map(x => zbTtRow_(t, x)) : [];
  });
  out.note = 'Call Time is for Manpower and Talent only. Equipment Rental and Supplies and Materials go in the Delivery Schedule.';
  return out;
}
// GPT-TIMES-READBACK (Codex review of #486): a typed value and the sheet's display of it can differ in format ("10am" shows as
// "10:00 AM"), so both sides are compared as a key: times as minutes after midnight, anything else as lowercase letters and digits.
function zbTtKey_(field, v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (field === 'TIME') {
    const m = s.replace(/\s+/g, '').replace(/\./g, '').match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?(am|pm|a|p)?$/);
    if (m) { let h = +m[1] % 24; const ap = m[3] ? m[3][0] : ''; if (ap === 'p' && h < 12) h += 12; if (ap === 'a' && h === 12) h = 0; return 't' + (h * 60 + (+m[2] || 0)); }
  }
  return s.replace(/[^\p{L}\p{N}]+/gu, '');
}
/** True when the sheet now shows the requested value: the same key, or (for a format the key cannot read) a filled cell that
 *  changed. A cell that still shows its old value when that is not what was asked was not saved (for example a formula cell
 *  tlWrite_ keeps). */
function zbTtSaved_(field, want, was, now) {
  const k = field.toLowerCase(), n = String((now && now[k]) || '').trim();
  if (!n) return false;
  if (zbTtKey_(field, n) === zbTtKey_(field, want)) return true;
  return !was || String(was[k] || '').trim() !== n;
}
function zbTtSave_(pid, lines) {
  projectDoneLock_(pid);
  const out = [];
  // GPT-TIMES-PREFLIGHT (Codex review of #486): a refusal must mean nothing was saved, so a missing Delivery Schedule is found
  // before any line is written.
  if (lines.some(l => l.table === 'Delivery Schedule') && !zbTtTable_(tlSheet_(pid), 'Delivery Schedule'))
    throw new Error('The project has no Delivery Schedule on its Timeline tab. Nothing was saved.');
  lines.forEach(l => {
    const name = String(l.name).replace(/\s+/g, ' ').trim(), tb = ZB_TT_TABLES_[l.table];
    const vals = {}; ['date', 'time'].forEach(k => { if (l[k] != null && String(l[k]).trim()) vals[k.toUpperCase()] = String(l[k]).trim(); });
    if (l.comment != null && String(l.comment).trim()) {
      if (l.table !== 'Delivery Schedule') { out.push({ table: l.table, name, result: 'skipped', why: 'Call Time has no COMMENT column' }); return; }
      vals.COMMENT = String(l.comment).trim();
    }
    if (!Object.keys(vals).length) { out.push({ table: l.table, name, result: 'skipped', why: 'no date, time or comment to save' }); return; }
    const sh = tlSheet_(pid), t = zbTtTable_(sh, tb.title);
    const hits = t ? t.rows.filter(x => norm_(x[tb.key] || x[t.keys[0]]) === norm_(name)) : [];
    if (hits.length > 1) { out.push({ table: l.table, name, result: 'skipped', why: hits.length + ' rows have this name; change it in Canvas' }); return; }
    const was = hits.length ? zbTtRow_(t, hits[0]) : null;
    if (l.table === 'Call Time') {
      saveCallTimes(pid, [hits.length ? { _r: hits[0]._r, before: { name: hits[0][tb.key] }, values: vals } : { name, values: vals }]);
    } else {
      if (!t) throw new Error('The project has no Delivery Schedule on its Timeline tab. Nothing was saved.');
      const v = Object.assign({}, vals); if (!hits.length) v.ITEM = name;
      saveTimelineRow(pid, hits.length ? { title: t.title, _r: hits[0]._r, before: { item: hits[0][tb.key] }, values: v } : { title: t.title, values: v });
    }
    const t2 = zbTtTable_(tlSheet_(pid), tb.title), h2 = t2 ? t2.rows.filter(x => norm_(x[tb.key] || x[t2.keys[0]]) === norm_(name)) : [];
    const now = h2.length === 1 ? zbTtRow_(t2, h2[0]) : null;
    // The read back compares each field with what was asked (zbTtSaved_) and returns what the sheet now shows, for ChatGPT to show Kiko.
    const readback = !!now && Object.keys(vals).every(k => zbTtSaved_(k, vals[k], was, now));
    out.push({ table: l.table, name, result: was ? 'updated' : 'added', was, now, readback });
  });
  const done = out.filter(x => x.result === 'updated' || x.result === 'added').map(x => x.name);
  if (done.length) try { logEvent('Timeline times saved', 'Projects', pid + ': ' + done.join(', ') + ' (from ChatGPT)'); } catch (e) { /* logging never blocks */ }
  return { project_id: pid, saved: out };
}
ZB_ACTIONS_.timeline_times = {
  kind: 'read', needsProject: true, schema: {},
  run: (r) => zbTtRead_(r.project_id)
};
ZB_ACTIONS_.timeline_time_save = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { lines: { type: 'array', required: true, minItems: 1, maxItems: 40, items: {
    table: { type: 'string', required: true, oneOf: ['Call Time', 'Delivery Schedule'] }, name: { type: 'string', required: true, nonBlank: true, max: 200 },
    date: { type: 'string', max: 40 }, time: { type: 'string', max: 20 }, comment: { type: 'string', max: 500 } } } },
  run: (r) => { try { return zbTtSave_(r.project_id, r.args.lines); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => {
    if (res && res.refused) return { ok: false, rejected: true, error: res.refused };
    const off = ((res && res.saved) || []).filter(x => (x.result === 'updated' || x.result === 'added') && !x.readback).map(x => x.name);
    return off.length ? { ok: false, error: 'read back differs for: ' + off.join(', ') }
      : { ok: true, evidence: { saved: ((res && res.saved) || []).map(x => x.table + ' / ' + x.name + ': ' + x.result) } };
  }
};
ZB_GPT_ACTIONS_.push('timeline_times', 'timeline_time_save');

function zbProjectTimelineRows_(pid, id) {
  const table = zbTtTable_(tlSheet_(pid, true), 'Project timeline');
  if (!table) throw new Error('Project Timeline table was not found.');
  const rows = table.rows.filter(row => !id || row['task id'] === id);
  if (id && rows.length > 1) throw Error('Ambiguous timeline ID.');
  return {columns: table.columns, rows: rows.map(row => row['task id'] ? Object.assign({}, row, {
    revision: zbHash_(JSON.stringify([pid, table.columns, table.keys.map(k => row[k])]))
  }) : row)};
}
ZB_ACTIONS_.project_timeline_rows = {
  kind: 'read', needsProject: true, schema: {row_id: {type:'string', nonBlank:true, max:100}},
  run: r => zbProjectTimelineRows_(r.project_id, (r.args || {}).row_id)
};
ZB_ACTIONS_.project_timeline_task_save = {
  kind: 'write', needsProject: true, retrySafe: false,
  schema: {
    name: { type: 'string', required: true, nonBlank: true, max: 200 },
    previous_task: { type: 'string', nonBlank: true, max: 200 },
    row_id: {type:'string', nonBlank:true, max:100}, expected_revision: {type:'string', nonBlank:true, max:64}
  },
  run: r => {
    const pid = r.project_id, name = r.args.name.trim(); let previous = (r.args.previous_task || '').trim();
    if (/^[=+@-]/.test(name)) throw new Error('Use a plain text task name.');
    projectDoneLock_(pid);
    const savedRow = locked_(() => {
      tlPid_ = pid;
      const sh = tlSheet_(pid, true), table = tlFind_(sh, 'Project timeline');
      const match = s => table.rows.filter(row => norm_(row.task) === norm_(s));
      const id = r.args.row_id;
      if (!!id !== !!r.args.expected_revision) throw Error('Supply row ID and revision together.');
      const original = id ? zbProjectTimelineRows_(pid, id).rows : previous ? match(previous) : [];
      if (id && (original.length !== 1 || original[0].revision !== r.args.expected_revision ||
          (previous && previous !== original[0].task))) throw Error('Timeline row changed.');
      if (id) previous = original[0].task;
      if (previous && original.length !== 1) throw new Error('Expected exactly one matching original task.');
      if (match(name).some(row => !original.length || row._r !== original[0]._r)) throw new Error('Task name already exists.');
      const row = previous ? original[0]._r : tlNewRow_(sh, table, '');
      const skipped = tlWrite_(sh, table, row, {task: name}, true);
      if (skipped.length) throw new Error('Task cell is protected by a formula.');
      SpreadsheetApp.flush();
      return row;
    });
    tsTouch_(pid, TS_TITLE_);
    const food = fcFollow_(pid, fcTlChanges_([{before: {task: previous}, values: {task: name}}]));
    const found = zbProjectTimelineRows_(pid).rows.filter(item => item.task === name);
    return fcOrphansOut_({verified: found.length === 1 && found[0]._r === savedRow, row: savedRow, task: name, row_id: found[0] && found[0]['task id'], revision: found[0] && found[0].revision}, food);
  },
  check: (r, result) => ({ ok: result.verified === true, evidence: result })
};
ZB_GPT_ACTIONS_.push('timeline_row_delete','project_task_get','project_task_save');
ZB_GPT_ACTIONS_.push('project_timeline_rows', 'project_timeline_task_save');

function zbTimelineTables_(pid, title) {
  const range = tlSheet_(pid, true).getDataRange();
  const tables = timelineTables_(range.getDisplayValues(), range.getFormulas());
  if (!title) return {tables: tables.map(t => ({title: t.title, columns: t.columns}))};
  const matches = tables.filter(t => t.title === title);
  if (matches.length !== 1) throw new Error('Select one existing Timeline table by its exact title.');
  return matches[0];
}
ZB_ACTIONS_.timeline_tables = {
  kind: 'read', needsProject: true, schema: {table: {type: 'string', nonBlank: true, max: 80}},
  run: r => {
    const t = zbTimelineTables_(r.project_id, r.args.table);
    return r.args.table ? {title: t.title, columns: t.columns, rows: t.rows} : t;
  }
};
function zbTimelineValueMatches_(column, shown, wanted) {
  if (tlSameShown_(shown, wanted)) return true;
  if (/date/.test(column)) {
    const iso = /^(\d{4})-(\d\d)-(\d\d)$/.exec(wanted);
    const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(shown);
    if (iso && us) return +iso[1] === +us[3] && +iso[2] === +us[1] && +iso[3] === +us[2];
  }
  return /^(time|start|end|start time|end time)$/.test(column) &&
    /^t\d+$/.test(zbTtKey_('TIME', shown)) && zbTtKey_('TIME', shown) === zbTtKey_('TIME', wanted);
}
ZB_ACTIONS_.timeline_row_save = {
  kind: 'write', needsProject: true, retrySafe: false,
  schema: {table: {type: 'string', required: true, max: 80}, key_column: {type: 'string', required: true, max: 100},
    values: {type: 'object', required: true, minKeys: 1}, before: {type: 'object', minKeys: 1},
    row: {type: 'number', min: 1}},
  run: r => {
    const a = r.args, pid = r.project_id, key = norm_(a.key_column);
    projectDoneLock_(pid);
    const saved = locked_(() => {
      const t = zbTimelineTables_(pid, a.table), sh = tlSheet_(pid, true);
      const headers = t.columns.map(norm_);
      if (new Set(headers).size !== headers.length || !headers.includes(key)) throw new Error('Ambiguous or missing identity column.');
      const values = Object.create(null);
      for (const [label, value] of Object.entries(a.values)) {
        const k = norm_(label);
        if (!headers.includes(k) || Object.hasOwn(values,k) || ['task id','__proto__','constructor','prototype'].includes(k)) throw new Error('Invalid editable column: ' + label);
        if (typeof value !== 'string' || value.length > 2000 || /^\s*[=+@]/.test(value)) throw new Error('Use plain text cell values.');
        values[k] = value;
      }
      if (!values[key] || !values[key].trim()) throw new Error('Include a nonblank identity value.');
      const rows = t.rows.filter(x => !x._group);
      let previous;
      if (a.row !== undefined || a.before !== undefined) {
        previous = rows.find(x => x._r === a.row);
        if (!previous || !a.before || !headers.every(k => Object.hasOwn(a.before,k) && previous[k] === a.before[k])) throw new Error('Row changed. Read the table again.');
        if ((previous._f || []).some(k => Object.hasOwn(values,k))) throw new Error('The edit includes a formula column.');
      }
      if (rows.some(x => (!previous || x._r !== previous._r) && norm_(x[key]) === norm_(values[key]))) throw new Error('Identity already exists.');
      // CAN-TIM-002 and CAN-FOOD-001: linked Food Count activities use the task name.
      if (t.title === TS_TITLE_ && (!previous || Object.hasOwn(values,'task'))) {
        if (!String(values.task || '').trim()) throw new Error('A task name is required.');
        if (rows.some(x => x._r !== (previous && previous._r) && norm_(x.task) === norm_(values.task))) throw new Error('Task name already exists.');
      }
      tlPid_ = pid;
      const native = tlFind_(sh,t.title);
      tlDates_(native,previous ? previous._r : 0,values);
      if (t.title === CT_TITLE_ && !previous) {
        if (key !== 'name') throw new Error('Use NAME to identify a Call Time row.');
        const cells = native.keys.map(k => values[k] || '');
        const row = tlPut_(sh,native,[cells],'append');
        auditNote_('Added',{sheet:sh.getParent().getName(),tab:sh.getName() + ' › ' + t.title,row:row},
          'Call Time rows',pid,'(rows)',String(native.rows.length),String(native.rows.length + 1));
        SpreadsheetApp.flush();
        return {row:row,before:{},values:values};
      }
      const row = previous ? previous._r : tlNewRow_(sh,native,'');
      const skipped = tlWrite_(sh,native,row,values,true);
      SpreadsheetApp.flush();
      if (skipped.length) throw new Error('Formula cells skipped. Read the row before retrying.');
      return {row: row, before: previous || {}, values: values};
    });
    tsTouch_(pid,a.table);
    const food = a.table === TS_TITLE_ ? fcFollow_(pid,fcTlChanges_([saved])) : null;
    const matches = zbTimelineTables_(pid,a.table).rows.filter(x => !x._group && norm_(x[key]) === norm_(saved.values[key]));
    const verified = matches.length === 1 && matches[0]._r === saved.row && Object.keys(saved.values).every(k => zbTimelineValueMatches_(k,matches[0][k],saved.values[k]));
    return fcOrphansOut_({table:a.table,row:saved.row,verified:verified},food);
  },
  check: (r,result) => ({ok: result.verified === true, evidence: result})
};
ZB_GPT_ACTIONS_.push('timeline_tables','timeline_row_save');

/* GPT-CATALOG-READS-2026-11-13 (Kiko 12 Nov 23:30Z "Please add supplier details in mcp", 23:30Z "Read only"; 13 Nov 00:51Z card:
 * "Selling prices only"). ChatGPT reads, never writes, three things:
 * - supplier_lookup: Cue's existing supplier search (AiVendor.gs; no bank details, TINs or phones), now open to ChatGPT too.
 * - price_list: the Product and Pricing Document's items, packages, package breakdowns and measurements, at selling prices.
 *   The Materials tab (costs, labor, overhead, margin) and the All-In table (it adds up supplier costs) are never read.
 * - inventory: the 2026 Inventory sheet's items with area, quantity, status, remarks and specs (no photos). */
const ZB_CAT_MAX_ = 300;
const ZB_CAT_COST_RE_ = /\b(cost|costs|costing|margin|markup|supplier)\b/i;
function zbCatHit_(find, parts) {
  const want = String(find || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!want.length) return true;
  const hay = parts.map(x => String(x == null ? '' : x).toLowerCase()).join(' ');
  return want.every(w => hay.indexOf(w) >= 0);
}
function zbCatCap_(list) { return { rows: list.slice(0, ZB_CAT_MAX_), more: Math.max(0, list.length - ZB_CAT_MAX_) }; }
function zbPriceList_(a) {
  const find = String(a.find || '').trim(), pkg = String(a.package_id || '').trim().toUpperCase();
  const ss = book_(PL.sheetId), it = plItems_(ss);
  const keep = (id, parts) => (!pkg || String(id || '').toUpperCase() === pkg) && zbCatHit_(find, parts);
  const items = it.rows.map(r => ({ category: r.cat, item_id: r.itemId, item: r.item, package_id: r.pkgId, variant: r.variant,
    description: r.desc, price: r.price, note: ZB_CAT_COST_RE_.test(r.note) ? '' : r.note }))
    .filter(r => keep(r.package_id, [r.category, r.item_id, r.item, r.package_id, r.variant, r.description]));
  const packages = plPackages_(ss).rows.map(r => ({ type: r.type, package_id: r.pkgId, name: r.name, description: r.desc, amount: r.amount,
    note: ZB_CAT_COST_RE_.test(r.note) ? '' : r.note }))
    .filter(r => keep(r.package_id, [r.type, r.package_id, r.name, r.description]));
  // GPT-CATALOG-READS-FIX-2026-11-13 (Codex review, PR #635): the Price List page shows one breakdown per title, the primary (B:D)
  // copy first (PriceList.html blockFor), and finds a package's own breakdown by its name (pkgForBlock); the read does the same.
  const lc = x => String(x || '').trim().toLowerCase();
  const all = plBreakdown_(ss, it).filter(b => b.kind !== 'allin');
  const pkgNames = pkg ? plPackages_(ss).rows.filter(r => String(r.pkgId || '').toUpperCase() === pkg).map(r => lc(r.name)) : [];
  const breakdowns = all.filter(b => b.primary || !all.some(o => o !== b && o.primary && lc(o.title) === lc(b.title)))
    .map(b => ({ title: b.title, subtitle: b.sub,
    kind: b.kind === 'addons' ? 'add-ons' : 'package', total: b.totalText || '', note: ZB_CAT_COST_RE_.test(b.note) ? '' : b.note,
    components: b.comps.map(c => ({ name: c.name, included: c.incl, price: c.priceText, items: c.items || [] })) }))
    .filter(b => (!pkg || pkgNames.indexOf(lc(b.title)) >= 0 || b.components.some(c => c.items.some(x => String(x).toUpperCase() === pkg)))
      && zbCatHit_(find, [b.title, b.subtitle].concat(b.components.map(c => c.name + ' ' + c.items.join(' ')))));
  const measurements = plSpecs_(ss).blocks.map(b => {
    const head = b.rows[0] || [], ok = head.map(h => !ZB_CAT_COST_RE_.test(h));
    return { title: b.title, item_ids: b.links, unit: b.unit, columns: head.filter((h, i) => ok[i]),
      rows: b.rows.slice(1).map(row => row.filter((x, i) => ok[i])) };
  }).filter(b => (!pkg || b.item_ids.some(x => items.some(i => i.item_id.toUpperCase() === x) || x === pkg))
    && zbCatHit_(find, [b.title, b.item_ids.join(' ')].concat(b.rows.map(r => r.join(' ')))));
  const I = zbCatCap_(items), P = zbCatCap_(packages);
  return { find: find, package_id: pkg, prices: 'selling prices (PHP); costs and margins are not shared',
    items: I.rows, more_items: I.more, packages: P.rows, more_packages: P.more, breakdowns: breakdowns.slice(0, 60),
    measurements: measurements.slice(0, 60) };
}
function zbInventory_(a) {
  const find = String(a.find || '').trim(), area = String(a.area || '').trim().toLowerCase(), status = String(a.status || '').trim().toLowerCase();
  const ss = book_(INV.sheetId), T = invItems_(ss), S = invSpecs_(ss), specs = {};
  S.rows.forEach(s => { const m = specs[s.pid] || (specs[s.pid] = {}); if (s.value || !(s.name in m)) m[s.name] = s.value; });
  const rows = T.rows.map(r => ({ area_id: r.areaId, area: r.area, product_id: r.pid, item: r.item, quantity: r.qty,
    status: r.status || 'OK', remarks: r.remarks, specs: specs[r.pid] || {} }))
    .filter(r => (!area || r.area.toLowerCase().indexOf(area) >= 0 || r.area_id.toLowerCase() === area)
      && (!status || r.status.toLowerCase() === status)
      && zbCatHit_(find, [r.area_id, r.area, r.product_id, r.item, r.remarks]));
  const C = zbCatCap_(rows);
  return { find: find, area: area, status: status, statuses: ['OK'].concat(INV.statuses), items: C.rows, more_items: C.more };
}
ZB_ACTIONS_.price_list = {
  kind: 'read', needsProject: false,
  schema: { find: { type: 'string', max: 120 }, package_id: { type: 'string', max: 40 } },
  run: (r) => zbPriceList_(r.args || {})
};
ZB_ACTIONS_.inventory = {
  kind: 'read', needsProject: false,
  schema: { find: { type: 'string', max: 120 }, area: { type: 'string', max: 80 }, status: { type: 'string', max: 40 } },
  run: (r) => zbInventory_(r.args || {})
};
ZB_GPT_ACTIONS_.push('supplier_lookup', 'price_list', 'inventory');
// N8N-EMAIL-LOOKUPS-2026-11-18 (Kiko 18 Nov 2026 06:33Z, Email Intake step 05 "what do you use to search the database"): the
// three read-only checks that find a sender by email address (a supplier's contact emails, a client's contacts, a Client
// Desk contact) open to the n8n door. Reads only; no write is added. Ships with the Email Intake install bundle.
ZB_GPT_ACTIONS_.push('supplier_check', 'client_check', 'contact_new_check');

/* GPT-PROJECT-STATUS-2026-11-13 (Kiko 13 Nov 2026 02:29:59Z: "please update canvas connector to include updating of project
 * status"). ChatGPT sets a project's PROJECT STATUS through the same save as the Projects page and Finance Desk
 * (setProjectStatus), so its checks all apply: a "from" that no longer matches refuses the save, Completed runs the completion
 * check, checklist gaps come back as a warning, and the timeline follows the stage. Only the statuses the Projects page offers
 * (Canvas.html PROJECT_STATUSES) are accepted. ZB_FORBIDDEN_.set_project_status stays for Cue's signed calls: this action is
 * open to the ChatGPT door only. */
const ZB_PSTAT_LIST_ = ['For Admin Completion', 'For CE Creation', 'For Pitch Presentation', 'For Client Awarding', 'For Production Start',
  'For Event Execution', 'For Service Invoicing', 'For Payment Advice', 'For Project Review', 'Completed', 'On Hold', 'Cancelled', 'Not Awarded'];
function zbPstatNow_(pid) { // what Admin Directory shows now ('' when it can't be read)
  for (const tab of ['Directory', ADMIN_PROJECTS_TAB]) {
    try { const S = sheet_(SRC.ADMIN, tab), c = S.col('project status'), row = projectRow_(S, pid); return String(S.v[row - 1][c] == null ? '' : S.v[row - 1][c]).trim(); }
    catch (e) { /* try the next tab */ }
  }
  return '';
}
function zbPstatSet_(r) {
  if (!/^gpt:/.test(String(r.task_id || ''))) throw new Error('project_status_set is only open to the ChatGPT door. Nothing was saved.');
  const a = r.args || {}, want = ZB_PSTAT_LIST_.find(x => norm_(x) === norm_(a.to));
  if (!want) throw new Error('"' + a.to + '" is not a project status. Use one of: ' + ZB_PSTAT_LIST_.join(', ') + '. Nothing was saved.');
  // A repeat of a save that already landed (the status is already the new one) is answered without writing again.
  if (norm_(zbPstatNow_(r.project_id)) === norm_(want)) return { project_id: r.project_id, was: a.from == null ? '' : String(a.from), status: want,
    admin_status: '', warning: '', moved_from: '', already: true };
  let out;
  try { out = setProjectStatus(r.project_id, a.from == null ? '' : String(a.from), want, 'Projects'); }
  catch (e) { // Canvas's own refusals come before any write; say so, unless the sheet shows the new status after all.
    const m = zbErr_(e);
    if (/Nothing was saved\./.test(m)) throw new Error(m.replace(/\s*Press Refresh and try again\.?\s*$/, '').replace(/Nothing was saved\.\s*/, '').trim() + ' Read the project again for its current status. Nothing was saved.');
    if (norm_(zbPstatNow_(r.project_id)) === norm_(want)) throw e;
    throw new Error(m.replace(/\.?\s*$/, '.') + ' Nothing was saved.');
  }
  try { logEvent('Project status set', 'Projects', out.projectId + ': ' + (a.from || 'no status') + ' → ' + want + ' (from ChatGPT)'); } catch (e) { /* logging never blocks */ }
  return { project_id: out.projectId, was: a.from == null ? '' : String(a.from), status: out.status, admin_status: out.adminStatus || '',
    warning: out.warning || '', moved_from: out.oldId || '' };
}
ZB_ACTIONS_.project_status_set = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { from: { type: 'string', required: true, max: 60 }, to: { type: 'string', required: true, nonBlank: true, max: 60 } },
  run: (r) => { try { return zbPstatSet_(r); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : res && res.status ? { ok: true, evidence: { status: res.status, was: res.was, warning: res.warning } }
    : { ok: false, error: 'the status save gave no answer' }
};
ZB_GPT_ACTIONS_.push('project_status_set');
const ZB_GPT_ONLY_ = ['project_status_set'];   // GPT-PROJECT-STATUS-FIX-2026-11-13: never reachable through a signed Cue call

/* AGENT-DRAFTS-2026-11-13 (Kiko 13 Nov 2026, spec agent-drafts/spec.md, D1-D14, "Build it" 08:45:56Z; AgentDrafts.gs). Agents
 * draft crew and supplier emails and requirement lists; Kiko approves each one in Cue; Canvas sends once. draft_add, draft_status
 * and rfp_log are open to the ChatGPT door. agent_drafts and agent_draft_decide are Cue's (signed bridge only): the door can
 * never decide a draft, so an agent can never send. */
const ZB_AGD_LINE_ = { item: { type: 'string', required: true, nonBlank: true, max: 200 }, description: { type: 'string', max: 2000 },
  unit_cost: { type: 'number', min: 0 }, discounted: { type: 'number', min: 0 }, qty: { type: 'number', required: true, positive: true },
  occurrence: { type: 'number', positive: true }, price: { type: 'number', min: 0 }, section: { type: 'string', max: 100 } };
// BI-AGENT-2026-12-08 (BillingInvoice.gs): the values an agent or Kiko may set on a billing invoice draft. Canvas works out the rest.
const ZB_BIL_INVOICE_ = { type: 'object', fields: { date: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ }, contact: { type: 'string', max: 300 },
  description: { type: 'string', max: 2000 }, po: { type: 'string', max: 80 }, amount: { type: 'number', positive: true },
  asf_pct: { type: 'number', min: 0 }, term: { type: 'string', max: 100 }, event: { type: 'string', max: 200 },
  event_date: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ } } };
ZB_ACTIONS_.draft_add = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { agent: { type: 'string', required: true, nonBlank: true, max: 40 }, door: { type: 'string', oneOf: ['ChatGPT', 'Zapier'] },
    type: { type: 'string', required: true, oneOf: ['fsa_send', 'ar_send', 'payment_sent', 'invoice_request', 'signature_chaser', 'ar_chaser',
      'invoice_chaser', 'accreditation_chaser', 'rfp', 'requirements', 'client_question',   // CLIENT-QUESTION-2026-11-18 (AgentDrafts.gs)
      'evidence_file',   // EI07-CUE-EVIDENCE-2026-11-18: Finance asks Cue to file and link emailed evidence (AgentDrafts.gs)
      'billing_invoice', 'billing_invoice_change', 'billing_invoice_reissue', 'billing_invoice_sent'] },   // BI-AGENT-2026-12-08
    invoice: ZB_BIL_INVOICE_,   // BI-AGENT-2026-12-08: a billing invoice draft's values
    project_id: { type: 'string', re: ZB_PID_RE_ }, item: { type: 'string', max: 300 }, supplier: { type: 'string', max: 150 },
    thread_id: { type: 'string', re: /^[0-9a-f]{6,32}$/i },   // CLIENT-QUESTION-2026-11-18: the client's Gmail thread in Kiko's mailbox, when known
    subject: { type: 'string', max: 250 }, body: { type: 'string', max: 6000 },
    lines: { type: 'array', minItems: 1, maxItems: 100, items: ZB_AGD_LINE_ }, replaces: { type: 'string', re: /^DRF-\d{4,6}$/ },
    reply_by: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ } },   // RFQ-REPLY-BY-2026-12-01: an RFP's reply-by date (AgentDrafts.gs)
  run: (r) => { try { return agdAdd_(r); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : res && res.draft_id ? { ok: true, evidence: { draft_id: res.draft_id, status: res.status } } : { ok: false, error: 'the draft save gave no answer' }
};
ZB_ACTIONS_.draft_status = {
  kind: 'read', needsProject: false,
  schema: { draft_id: { type: 'string', re: /^DRF-\d{4,6}$/ }, agent: { type: 'string', max: 40 },
    since: { type: 'string', max: 20 } },   // AGENT-REPLIES-2026-11-14: Kiko's messages after this message_id (DRF-0123)
  run: (r) => agdStatus_(r.args)
};
ZB_ACTIONS_.rfp_log = {
  kind: 'read', needsProject: false,
  schema: { project_id: { type: 'string', required: true, re: ZB_PID_RE_ }, scope_id: { type: 'string', max: 40 } },
  run: (r) => agdRfpLog_(r.args)
};
ZB_GPT_ACTIONS_.push('draft_add', 'draft_status', 'rfp_log');
/* REQ-APPROVAL-12A-2026-11-18 (Kiko 18 Nov 2026 14:44Z, cards 15:00:48Z and 15:01:15Z; ReqApproval.gs): read only. A project's
 * newest 12A card: each requirement's stored approved copy next to what Canvas holds, with the verdict (match, differs,
 * not_saved, not_verified, held). The AS saved gate (n8n step 15) reads it as the approved side. */
ZB_ACTIONS_.approval_check = {
  kind: 'read', needsProject: false,
  schema: { project_id: { type: 'string', required: true, re: ZB_PID_RE_ }, draft_id: { type: 'string', re: /^DRF-\d{4,6}$/ } },
  run: (r) => raCheck_(r.args)
};
ZB_GPT_ACTIONS_.push('approval_check');
/* AGENT-SEND-2026-11-13 (Kiko 10:31:02Z "they are pre-approved"; card 10:31:43Z "FSA, AR and chasers"; AgentDrafts.gs agdSend_):
 * an agent triggers one template email with no Cue draft. No subject or body: the words are Canvas's own template. */
ZB_ACTIONS_.agent_send = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { agent: { type: 'string', required: true, nonBlank: true, max: 40 }, door: { type: 'string', oneOf: ['ChatGPT', 'Zapier'] },
    type: { type: 'string', required: true, oneOf: ['fsa_send', 'ar_send', 'signature_chaser', 'ar_chaser', 'invoice_chaser', 'accreditation_chaser'] },
    project_id: { type: 'string', re: ZB_PID_RE_ }, item: { type: 'string', required: true, nonBlank: true, max: 300 } },
  run: (r) => { try { return agdSend_(r); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : res && res.draft_id ? { ok: true, evidence: { draft_id: res.draft_id, status: res.status } } : { ok: false, error: 'the send gave no answer' }
};
ZB_GPT_ACTIONS_.push('agent_send');

/* EI07-REQUEST-EVIDENCE-2026-11-18 (PROPOSED, not deployed; Kiko 18 Nov 09:24:48Z, 09:41:25Z, 09:42:38Z): the Finance agent files
 * emailed evidence into the project's Admin drive folder and links it on the payment request's transfer line with Kiko's fields
 * (RequestEvidence.gs). request_evidence is its read-back. Never records a payment; filled cells are never changed. */
const ZB_RQE_TEXT_ = { type: 'string', max: 200 };
ZB_ACTIONS_.attach_request_evidence = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, payment_request: { type: 'string', required: true, re: /^AP-[A-Za-z0-9-]{3,40}$/ },
    role: { type: 'string', required: true, oneOf: ['proof', 'receipt'] },
    name: { type: 'string', required: true, nonBlank: true, max: 150 },
    mime: { type: 'string', required: true, oneOf: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'] },
    data: { type: 'string', required: true, nonBlank: true, max: 14000000, re: /^[A-Za-z0-9+/=]+$/ },
    // DB-0019 C2/C6/C7: the MD5 the sender computed. Bytes that arrive with another MD5 are refused. A Canvas without this
    // field rejects it as an unexpected argument, so a caller that always sends it never meets the old same-size reuse.
    expect_md5: { type: 'string', re: /^[0-9a-f]{32}$/ },
    // DB-0020: the transfer line as the caller read it; linked only if it is unchanged under the lock (RequestEvidence.gs).
    expect_line: { type: 'object', fields: { row: { type: 'number', required: true, positive: true }, account_name: ZB_RQE_TEXT_, confirmation_number: ZB_RQE_TEXT_,
      payment_date: ZB_RQE_TEXT_, paid_amount: ZB_RQE_TEXT_, invoice_number: ZB_RQE_TEXT_, invoice_amount: ZB_RQE_TEXT_ } },
    fields: { type: 'object', required: true, fields: { payee: ZB_RQE_TEXT_, bank: ZB_RQE_TEXT_, confirmation_number: ZB_RQE_TEXT_,
      invoice_number: ZB_RQE_TEXT_, legal_name: ZB_RQE_TEXT_, amount: ZB_RQE_TEXT_ } } },
  run: (r) => { try { return requestEvidenceAttach_(r.project_id, r.args); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => res && res.url ? { ok: true, evidence: { url: res.url, linked: !!res.linked, line_changed: !!res.line_changed, existed: !!res.existed, md5: res.md5, missing: res.missing, conflicts: res.conflicts } }
    : { ok: false, rejected: true, error: String((res && (res.refused || res.error)) || 'refused') }
};
ZB_ACTIONS_.request_evidence = {
  kind: 'read', needsProject: true,
  schema: { payment_request: { type: 'string', required: true, re: /^AP-[A-Za-z0-9-]{3,40}$/ } },
  run: (r) => requestEvidenceRead_(r.project_id, r.args.payment_request)
};
// Kiko 14:10:24Z: he reviews afterwards and asks to unlink a wrong one; unlink takes off only what the agent added.
ZB_ACTIONS_.unlink_request_evidence = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, payment_request: { type: 'string', required: true, re: /^AP-[A-Za-z0-9-]{3,40}$/ },
    url: { type: 'string', required: true, nonBlank: true, max: 500, re: /^https:\/\/(drive|docs)\.google\.com\// } },
  run: (r) => { try { return requestEvidenceUnlink_(r.project_id, r.args); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => res && res.unlinked ? { ok: true, evidence: { cleared: res.cleared, kept: res.kept } }
    : { ok: false, rejected: true, error: String((res && (res.refused || res.why || res.error)) || 'refused') }
};
ZB_GPT_ACTIONS_.push('attach_request_evidence', 'request_evidence', 'unlink_request_evidence');
ZB_GPT_ONLY_.push('timeline_row_delete','project_task_get','project_task_save');
ZB_GPT_ONLY_.push('agent_send');   // never through a signed Cue call: Cue has its own senders
// AGENT-UPDATE-2026-11-13 (Kiko 13 Nov 2026 11:06:33Z "can Cue also support general updates not just drafts", 11:10:27Z the handover
// fields): an agent's handover update for its Cue thread. Nothing is sent or changed; Kiko marks it read in Cue.
const ZB_DRIVE_ID_RE_ = /^[\w-]{10,100}$/;   // AGENT-ROW-PICTURES-2026-11-18: a Drive file ID, as Cue's cueAgdFile_ checks it
const ZB_EMAIL_SCAN_ROW_ = {
  number: { type: 'number', required: true, min: 1 },
  msg_id: { type: 'string', required: true, nonBlank: true, max: 100 },
  from: { type: 'string', max: 200 }, subject: { type: 'string', max: 300 },
  received_at: { type: 'string', max: 40 }, source_body: { type: 'string', max: 2000 }
};
const ZB_EMAIL_SCAN_HANDOVER_ = {
  dispatch: { type: 'string', required: true, oneOf: ["Dispatched", "Dispatch failed", "Not dispatched", "Unverified"] }, wake: { type: 'string', required: true, oneOf: ["Not attempted", "Requested", "Wake-up failed", "Unverified"] }, receipt: { type: 'string', required: true, oneOf: ["Received", "Awaiting receipt", "Unverified", "Not applicable"] }
};
/* CARD-FIELDS-2026-11-25 (Kiko 25 Nov 2026, n8n2 chat: "A A" to "Which piece should this chat build first? A. Canvas accepts the three
 * new card fields. Makes the Phase 1 cards usable."). Cue 1.28.110 draws an image review card, a question card and Multimedia's findings
 * on the Project Intake Request card from an update's image_review, question and project_inquiry.multimedia. The shapes are the ones
 * those cards read (contract written by the session that built them: cue-phase1-cards-1125/canvas-field-contract.md). Texts only where
 * the contract allowed text or number, and options as {value, label} only, so every item can be checked. */
const ZB_CARD_KEY_RE_ = /^[A-Za-z0-9:_.-]{4,150}$/, ZB_CARD_REV_RE_ = /^\S{1,40}$/;
const ZB_CARD_FINDING_ = { measurement: { type: 'string', max: 200 }, value: { type: 'string', max: 100 }, unit: { type: 'string', max: 40 },
        source: { type: 'string', max: 300 }, gap: { type: 'string', max: 300 } };
const ZB_CARD_IMAGE_REVIEW_ = { type: 'object', fields: {
  request_key: { type: 'string', required: true, re: ZB_CARD_KEY_RE_ }, revision: { type: 'string', required: true, re: ZB_CARD_REV_RE_ },
  round: { type: 'number', required: true, min: 1 }, image_version: { type: 'number', min: 1 }, answered_on_round: { type: 'number', min: 1 },
  status: { type: 'string', oneOf: ['waiting', 'approved', 'stopped'] }, loop: { type: 'string', oneOf: ['pre_registration', 'requirement'] },
  mm_case: { type: 'string', max: 40 }, title: { type: 'string', max: 100 }, made_with: { type: 'string', max: 100 },
  files_note: { type: 'string', max: 300 }, gaps_note: { type: 'string', max: 300 },
  source: { type: 'object', fields: { subject: { type: 'string', max: 200 }, sender: { type: 'string', max: 300 }, received: { type: 'string', max: 100 },
    message_id: { type: 'string', re: /^[0-9a-f]{8,24}$/ } } },
  project: { type: 'object', fields: { id: { type: 'string', max: 60 }, name: { type: 'string', max: 200 } } },
  requirement: { type: 'object', fields: { id: { type: 'string', max: 60 }, name: { type: 'string', max: 200 } } },
  images: { type: 'array', maxItems: 10, items: { name: { type: 'string', required: true, nonBlank: true, max: 200 }, mime_type: { type: 'string', max: 100 },
    file_id: { type: 'string', re: ZB_DRIVE_ID_RE_ } } },
  made_from: { type: 'object', fields: { name: { type: 'string', required: true, nonBlank: true, max: 200 }, file_id: { type: 'string', re: ZB_DRIVE_ID_RE_ } } },
  finding_heads: { type: 'array', maxItems: 3 }, findings: { type: 'array', maxItems: 40, items: ZB_CARD_FINDING_ },
  earlier_rounds: { type: 'array', maxItems: 20, items: { n: { type: 'number', required: true, min: 1 }, at: { type: 'string', max: 40 },
    answer: { type: 'string', oneOf: ['approved', 'sent_back'] }, comment: { type: 'string', max: 2000 } } },
  changed: { type: 'array', maxItems: 10, items: { name: { type: 'string', required: true, nonBlank: true, max: 200 }, before: { type: 'string', max: 100 },
    now: { type: 'string', max: 100 } } } } };
const ZB_CARD_QUESTION_ = { type: 'object', fields: {
  request_key: { type: 'string', required: true, re: ZB_CARD_KEY_RE_ }, revision: { type: 'string', required: true, re: ZB_CARD_REV_RE_ },
  question: { type: 'string', required: true, nonBlank: true, max: 600 }, kind: { type: 'string', max: 40 },
  waits_label: { type: 'string', max: 40 }, waits: { type: 'string', max: 300 }, project: { type: 'string', max: 300 },
  source: { type: 'string', max: 600 }, note: { type: 'string', max: 300 },
  options: { type: 'array', maxItems: 8, items: { value: { type: 'string', required: true, nonBlank: true, max: 100 }, label: { type: 'string', max: 300 } } },
  client_message: { type: 'object', fields: { to: { type: 'string', max: 300 }, body: { type: 'string', required: true, nonBlank: true, max: 4000 } } } } };
ZB_ACTIONS_.agent_update = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { agent: { type: 'string', required: true, nonBlank: true, max: 40 }, door: { type: 'string', oneOf: ['ChatGPT', 'Zapier'] },
    project_id: { type: 'string', re: ZB_PID_RE_ }, handover_ref: { type: 'string', required: true, nonBlank: true, max: 100 },
    summary: { type: 'string', required: true, nonBlank: true, max: 4000 }, gaps: { type: 'string', max: 4000 },
    next_owner: { type: 'string', max: 100 }, next_action: { type: 'string', max: 1000 }, ack_link: { type: 'string', max: 500 },
    update_key: { type: 'string', required: true, re: /^[A-Za-z0-9:_.\-]{4,100}$/ }, status: { type: 'string', oneOf: ['Delivered', 'Blocked', 'Waiting for approval'] },   // AGENT-APPROVAL-WAITING-2026-11-17
    report_type: { type: 'string', oneOf: ['run_report'] },   // RUN-REPORT-DELIVERED-2026-12-12 (ADR-0285): a whole-run report, never a hand-off
    run: { type: 'object', fields: {
      run_id: { type: 'string', required: true, nonBlank: true, max: 100 },
      read_at: { type: 'string', required: true, nonBlank: true, max: 40 },
      mailbox: { type: 'string', required: true, nonBlank: true, max: 200 },
      total_read: { type: 'number', required: true, min: 0 }, status: { type: 'string', required: true, oneOf: ["Completed", "Completed with errors", "Failed"] }
    } },
    skipped: { type: 'array', maxItems: 200, items: { ...ZB_EMAIL_SCAN_ROW_, noise_kind: { type: 'string', max: 40 } } },
    routed: { type: 'array', maxItems: 200, items: { ...ZB_EMAIL_SCAN_ROW_, ...ZB_EMAIL_SCAN_HANDOVER_,
      routed_to: { type: 'string', required: true, nonBlank: true, max: 60 },
      why: { type: 'string', max: 300 }, project_id: { type: 'string', max: 40 },
      correction: { type: 'object', fields: {
        handoff_key: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{1,150}$/ },
        revision: { type: 'number', required: true, min: 1 },
        eligible_roles: { type: 'array', required: true, minItems: 1, maxItems: 6 } } },
      outcomes: { type: 'array', minItems: 2, maxItems: 6, items: { ...ZB_EMAIL_SCAN_HANDOVER_,
        routed_to: { type: 'string', required: true, nonBlank: true, max: 60 } } } } },
    not_routed: { type: 'array', maxItems: 200, items: { ...ZB_EMAIL_SCAN_ROW_, ...ZB_EMAIL_SCAN_HANDOVER_,
      why: { type: 'string', max: 300 }, decision_needed: { type: 'boolean' },
      eligible_roles: { type: 'array', maxItems: 6 },
      suggestions: { type: 'array', maxItems: 5, items: { agent: { type: 'string', required: true, oneOf: ['AS','ECII','FINANCE','ADMIN','ECI','MULTIMEDIA'] }, rule: { type: 'string', max: 200 }, lesson_id: { type: 'string', re: /^LSN-\d{4,6}$/ }, learned_at: { type: 'string', max: 40 } } } } },   // EMAIL-ROUTE-HELD-2026-11-25: Email Intake's suggestions from Kiko's lessons (R-ER4)
    route_decision: { type: 'object', fields: {
      message_id: { type: 'string', required: true, max: 77, re: /^[A-Za-z0-9_.-]{1,77}$/ },sender:{type:'string',max:300},subject:{type:'string',max:300},received_at:{type:'string',max:100},
      number: { type: 'number', required: true, min: 1 },
      status: { type: 'string', required: true, oneOf: ['needs_verification'] },
      suggestions: { type: 'array', maxItems: 5, items: { agent: { type: 'string', required: true, oneOf: ['AS','ECII','FINANCE','ADMIN','ECI','MULTIMEDIA'] }, rule: { type: 'string', max: 200 }, lesson_id: { type: 'string', re: /^LSN-\d{4,6}$/ }, learned_at: { type: 'string', max: 40 } } } } },
    project_inquiry: { type: 'object', fields: {
      stage: { type: 'string', required: true, oneOf: ['review', 'register'] },
      handoff_key: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{1,150}$/ },
      revision: { type: 'number', required: true, min: 1 },
      card_version: { type: 'string', required: true, re: /^[a-f0-9]{8}$/ },
      source_subject: { type: 'string', max: 200 }, received: { type: 'string', max: 100 },
      source_channel: { type: 'string', oneOf: ['Email', 'Bid Opportunities', 'Messenger'] },
      source_message_id: { type: 'string', max: 100, re: /^[A-Za-z0-9:_.-]{1,100}$/ },
      source_body: { type: 'string', max: 2000 },
      contact: { type: 'object', fields: { name: { type: 'string', max: 200 },
        email: { type: 'string', max: 200 }, phone: { type: 'string', max: 60 } } },
      source_files: { type: 'array', maxItems: 10, items: { name: { type: 'string', required: true, nonBlank: true, max: 200 },
        mime_type: { type: 'string', max: 100 }, file_id: { type: 'string', re: ZB_DRIVE_ID_RE_ } } },
      event_date_iso: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ },
      client: { type: 'string', max: 200 }, event: { type: 'string', max: 200 },
      date: { type: 'string', max: 50 }, venue: { type: 'string', max: 200 },
      can_register: { type: 'boolean', required: true },
      registration_context_verified: { type: 'boolean' },
      categories: { type: 'array', maxItems: 3 },
      matches: { type: 'array', maxItems: 4, items: {
        project_id: { type: 'string', required: true, re: ZB_PID_RE_ },
        name: { type: 'string', max: 200 }, reason: { type: 'string', max: 300 }
      } },
      // CARD-FIELDS-2026-11-25: Multimedia's findings, shown on the Project Intake Request card
      multimedia: { type: 'object', fields: { mm_case: { type: 'string', max: 40 }, checked: { type: 'string', max: 200 },
        approved_at: { type: 'string', max: 40 }, round: { type: 'number', min: 1 }, image_version: { type: 'number', min: 1 },
        review_card_id: { type: 'string', re: /^DRF-\d{4,6}$/ }, gaps_note: { type: 'string', max: 300 },
        findings: { type: 'array', maxItems: 40, items: ZB_CARD_FINDING_ } } }
    } },
    image_review: ZB_CARD_IMAGE_REVIEW_, question: ZB_CARD_QUESTION_,   // CARD-FIELDS-2026-11-25
    // AGENT-UPDATE-ROWS-2026-11-16 (Kiko 16 Nov 2026: Cue mockup v2 approved 12:23:52Z, "yes" to this field 12:33:39Z): one row per
    // requirement for Cue's requirements panel. Optional; only the approved fields (Status, Handed to and Kind were removed 12:19:11Z).
    rows: { type: 'array', maxItems: 100, items: { req_id: { type: 'string', max: 60 }, name: { type: 'string', required: true, nonBlank: true, max: 200 },
      sourcing: { type: 'string', oneOf: ['In House', 'Outsourced'] }, spec_by: { type: 'string', oneOf: ['AS', 'MM'] }, dimensions: { type: 'string', max: 200 },
      needs_kiko: { type: 'boolean' }, open_items: { type: 'array', maxItems: 20 },
      // AGENT-UPDATE-CARD-FIELDS-2026-11-18 (Kiko 18 Nov 2026 14:53:25Z, Dot audit finding 6): the fields Cue's card already shows
      // (AGENT-CARD1-LAYOUT-2026-11-18) were refused here as unexpected. qty and occurrence (days) are whole numbers of 1 or more.
      description: { type: 'string', max: 2000 }, qty: { type: 'number', min: 1 }, occurrence: { type: 'number', min: 1 },
      // AGENT-ROW-PICTURES-2026-11-18 (Kiko 18 Nov 2026 03:03:36Z "The cue card 1 that showed the images is approved", mockup
      // https://claude.ai/artifact/XCUNnJjumLDtuApXXmhK68 card 1): MM's pictures for the row, each a private Drive file with its brief page.
      images: { type: 'array', maxItems: 20, items: { file_id: { type: 'string', required: true, re: ZB_DRIVE_ID_RE_ }, name: { type: 'string', max: 200 },
        page: { type: 'number', min: 1 } } } } },
    brief: { type: 'object', fields: { file_id: { type: 'string', required: true, re: ZB_DRIVE_ID_RE_ }, name: { type: 'string', max: 200 },
      pages: { type: 'number', min: 1 } } },   // AGENT-ROW-PICTURES-2026-11-18: the client brief the pages refer to
    event: { type: 'string', max: 200 }, client: { type: 'string', max: 200 } },   // AGENT-UPDATE-CARD-FIELDS-2026-11-18: Event and Client on top of Cue's card
  run: (r) => { try { return agdUpdate_(r); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : res && res.update_id ? { ok: true, evidence: { update_id: res.update_id, handover: res.handover } } : { ok: false, error: 'the update save gave no answer' }
};
ZB_GPT_ACTIONS_.push('agent_update');
ZB_GPT_ONLY_.push('agent_update');   // agents only: Cue never posts updates to itself
ZB_ACTIONS_.agent_drafts = {
  kind: 'read', needsProject: false, schema: { days: { type: 'number', min: 0 } },
  run: (r) => agdForCue_(r.args)
};
// Signed Cue bridge only. The draft store owns version comparison and idempotent replay.
ZB_ACTIONS_.save_intake_revision = {
  kind: 'queue', needsProject: false,
  schema: {
    card_id: { type: 'string', required: true, re: /^DRF-\d{4,6}$/ },
    source_message_id: { type: 'string', required: true, nonBlank: true, max: 100 },
    handoff_key: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{1,150}$/ },
    revision: { type: 'number', required: true, min: 1 },
    expected_card_version: { type: 'string', required: true, re: /^[a-f0-9]{8}$/ },
    values: { type: 'object', required: true, fields: {
      company: { type: 'string', required: true, nonBlank: true, max: 200 },
      contact_name: { type: 'string', max: 200 },
      event_name: { type: 'string', required: true, nonBlank: true, max: 200 },
      event_date_iso: { type: 'string', max: 10 },
      venue: { type: 'string', max: 200 },
      categories: { type: 'array', required: true, minItems: 1, maxItems: 3 },
      design: { type: 'object', fields: {
        theme: { type: 'string', max: 300 },
        theme_owner: { type: 'string', oneOf: ['BSE to propose', 'Client to provide'] },
        deliverables: { type: 'array', maxItems: 8 }
      } }
    } }
  },
  run: (r) => agdSaveIntakeVersion_(r.args)
};
// INTAKE-REOPEN-2026-12-03 (AgentDrafts.gs): Cue's reopened Project Intake card reads and edits the Canvas project it led to.
// Signed Cue bridge only (not in ZB_GPT_ACTIONS_): an agent can never edit a project through it.
ZB_ACTIONS_.intake_project_read = {
  kind: 'read', needsProject: false,
  schema: { card_id: { type: 'string', required: true, re: /^DRF-\d{4,6}$/ } },
  run: (r) => agdIntakeProjectRead_(r.args)
};
const ZB_REOPEN_CH_ = { type: 'object', fields: { from: { type: 'string', max: 200 }, to: { type: 'string', max: 200 } } };   // empty clears venue, date or type
ZB_ACTIONS_.intake_project_save = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { card_id: { type: 'string', required: true, re: /^DRF-\d{4,6}$/ }, event_date_text: { type: 'string', max: 50 },
    changes: { type: 'object', required: true, minKeys: 1, fields: { name: ZB_REOPEN_CH_, client: ZB_REOPEN_CH_,
      event_date: ZB_REOPEN_CH_, venue: ZB_REOPEN_CH_, event_type: ZB_REOPEN_CH_ } } },
  run: (r) => { try { return agdIntakeProjectSave_(Object.assign({ project_id: r.project_id }, r.args)); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => zbRefusedOr_(res, () => {
    const now = res && res.now;
    if (!res || !res.saved || !now || !now.ok) return { ok: false, error: 'the project could not be read back after saving' };
    const off = Object.keys(r.args.changes).filter(k => (res.skipped || []).indexOf(AGD_REOPEN_FIELDS_[k]) < 0 &&
      String(now[k] == null ? '' : now[k]).trim() !== String(r.args.changes[k].to || '').trim());
    return off.length ? { ok: false, error: 'read back differs: ' + off.join(', ') } : { ok: true, evidence: { project_id: res.project_id, moved_from: res.moved_from } };
  })
};
// EMAIL-MULTI-AGENT-2026-12-02 (R-ER9, R-ER10): the agents that get a copy of a routed email besides to_role, who replies to the sender.
const ZB_EML_COPIES_ = { type: 'array', minItems: 1, maxItems: 5 };   // each item is checked against the six agents by emlCopies_ (EmailLessons.gs)
ZB_ACTIONS_.agent_draft_decide = {
  kind: 'queue', needsProject: false,
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ }, draft_id: { type: 'string', required: true, re: /^DRF-\d{4,6}$/ },
    decision: { type: 'string', required: true, oneOf: ['send', 'save', 'send_back', 'reject', 'read', 'reply'] },   // AGENT-UPDATE-2026-11-13: read = Mark read on an agent update; reply = Kiko's reply to it (note)
    route_correction: { type: 'object', fields: {
      number: { type: 'number', required: true, min: 1 },
      msg_id: { type: 'string', required: true, nonBlank: true, max: 100 },
      handoff_key: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{1,150}$/ },
      revision: { type: 'number', required: true, min: 1 },
      to_role: { type: 'string', required: true, oneOf: ['AS','ECII','FINANCE','ADMIN','ECI','MULTIMEDIA'] },   // EMAIL-MULTI-AGENT-2026-12-02: ECII may be ticked on a correction (Kiko "A", 2 Dec 05:32Z)
      copy_roles: ZB_EML_COPIES_,
      note: { type: 'string', max: 450 } } },
    // EMAIL-ROUTE-HELD-2026-11-25 (Kiko "Approve, ECII in"): route a held email; ECII is one of the six (R-ER1). EmailLessons.gs.
    email_route: { type: 'object', fields: {
      number: { type: 'number', required: true, min: 1 },
      msg_id: { type: 'string', required: true, nonBlank: true, max: 100 },
      to_role: { type: 'string', required: true, oneOf: ['AS','ECII','FINANCE','ADMIN','ECI','MULTIMEDIA'] },
      copy_roles: ZB_EML_COPIES_,
      note: { type: 'string', max: 450 } } },
    subject: { type: 'string', max: 250 }, body: { type: 'string', max: 6000 }, note: { type: 'string', max: 6000 },   // AGENT-CARD-EDIT-2026-11-18: 6,000 for a decision with approved values
    lines: { type: 'array', minItems: 1, maxItems: 100, items: ZB_AGD_LINE_ },   // a requirements list as Kiko edited it on the card
    invoice: ZB_BIL_INVOICE_ },   // BI-AGENT-2026-12-08: Kiko's edits on a billing invoice card, applied when he approves
  run: (r) => agdDecide_(r.args)
};
// EMAIL-ROUTE-HELD-2026-11-25 (EmailLessons.gs, rules R-ER3 to R-ER8): Email Intake lessons. email_lessons is read by Cue and by
// Email Intake; email_lesson_rule is Email Intake's reading of Kiko's reason; email_lesson_remove is Kiko's, from Cue only.
ZB_ACTIONS_.email_lessons = {
  kind: 'read', needsProject: false, schema: { include_removed: { type: 'boolean' } },
  run: (r) => ({ lessons: emlList_(r.args.include_removed === true) })
};
ZB_ACTIONS_.email_lesson_rule = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { lesson_id: { type: 'string', required: true, re: EML_ID_RE_ }, rule: { type: 'string', required: true, nonBlank: true, max: 200 } },
  run: (r) => emlRule_(r.args.lesson_id, r.args.rule),
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused } : { ok: true, evidence: { lesson: res && res.lesson } }
};
ZB_ACTIONS_.email_lesson_remove = {
  kind: 'queue', needsProject: false,
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ }, lesson_id: { type: 'string', required: true, re: EML_ID_RE_ } },
  run: (r) => emlRemove_(r.args.lesson_id)
};
ZB_GPT_ACTIONS_.push('email_lessons', 'email_lesson_rule');
// GPT-ROUTE-PICKUP-2026-12-03 (Kiko 3 Dec 2026 03:23Z "B: GPT collects on each run"; approved 03:24:36Z; R-ER21, R-ER22):
// GPT Email Intake confirms a route Kiko saved and reports each ticked agent's handoff. AgentDrafts.gs agdGptRoute*_.
const ZB_EML_ROUTE_CHECK_ = (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused } : { ok: true, evidence: res };
ZB_ACTIONS_.email_route_receipt = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { reply_id: { type: 'string', required: true, re: /^DRF-\d{4,6}$/ }, received_at: { type: 'string', max: 40 } },
  run: (r) => agdGptRouteReceipt_(r.args), check: ZB_EML_ROUTE_CHECK_
};
ZB_ACTIONS_.email_route_outcome = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { reply_id: { type: 'string', required: true, re: /^DRF-\d{4,6}$/ },
    receiver: { type: 'string', required: true, oneOf: ['AS','ECII','FINANCE','ADMIN','ECI','MULTIMEDIA'] },
    handoff_key: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{1,150}$/ },
    dispatch: { type: 'string', required: true, oneOf: ['Dispatched', 'Dispatch failed', 'Not dispatched', 'Unverified'] },
    wake: { type: 'string', required: true, oneOf: ['Not attempted', 'Requested', 'Wake-up failed', 'Unverified'] } },
  run: (r) => agdGptRouteOutcome_(r.args), check: ZB_EML_ROUTE_CHECK_
};
ZB_GPT_ACTIONS_.push('email_route_receipt', 'email_route_outcome');
/* GPT-MAIL-2026-12-02 (GptMail.gs; Kiko 2 Dec 2026 "Approved", rules GM1 to GM5): the Canvas GPT reads info@'s Gmail. All four
 * are reads, but only the ChatGPT key opens them (GM1): the door refuses the read-only and board keys, the service desk
 * refuses them, and ZB_GPT_ONLY_ keeps them off Cue's signed bridge. */
const GML_FULL_KEY_ONLY_ = ['search_emails', 'get_email', 'list_attachments', 'get_attachment'];
ZB_ACTIONS_.search_emails = {
  kind: 'read', needsProject: false,
  schema: { query: { type: 'string', max: 200 }, sender: { type: 'string', max: 120, re: /^[^"\\\s]+$/ },
    after: { type: 'string', re: GML_DATE_RE_ }, until: { type: 'string', re: GML_DATE_RE_ }, max: { type: 'number', min: 1 } },
  run: (r) => gmlSearch_(r.args)
};
ZB_ACTIONS_.get_email = {
  kind: 'read', needsProject: false,
  schema: { thread_id: { type: 'string', re: GML_ID_RE_ }, message_id: { type: 'string', re: GML_ID_RE_ } },
  run: (r) => gmlGet_(r.args)
};
ZB_ACTIONS_.list_attachments = {
  kind: 'read', needsProject: false,
  schema: { message_id: { type: 'string', required: true, re: GML_ID_RE_ } },
  run: (r) => gmlList_(r.args)
};
ZB_ACTIONS_.get_attachment = {
  kind: 'read', needsProject: false,
  schema: { message_id: { type: 'string', required: true, re: GML_ID_RE_ }, index: { type: 'number', min: 0 }, file_name: { type: 'string', max: 200 } },
  run: (r) => gmlAttachment_(r.args)
};
ZB_GPT_ACTIONS_.push('search_emails', 'get_email', 'list_attachments', 'get_attachment');
ZB_GPT_ONLY_.push('search_emails', 'get_email', 'list_attachments', 'get_attachment');   // never through a signed Cue call
// AGENT-REPLIES-2026-11-14 (AgentDrafts.gs agdMessage_): Kiko's line in an agent's Cue thread, saved once for that agent. Cue only.
ZB_ACTIONS_.agent_message = {
  kind: 'queue', needsProject: false,
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ }, agent: { type: 'string', required: true, nonBlank: true, max: 40 },
    text: { type: 'string', required: true, nonBlank: true, max: 4000 }, about: { type: 'string', re: /^DRF-\d{4,6}$/ } },
  run: (r) => agdMessage_(r.args)
};

/* GPT-FREELANCERS-2026-11-16 (Kiko 16 Nov 2026 04:31:18Z "please include freelancers in connector"; answers in thread "Scope
 * freelancer access in Canvas connector": 04:39:04Z Q5 "A", 04:59:08Z "Q1 read and wreite / Q2 b with socials / Q3 yes",
 * 05:05:33Z "6 a", 05:16:04Z Q7 "a"; card "Approve, build and ship" 05:19:28Z; card connector-freelancers; spec project files
 * connector-freelancers/discovery.md). The Rocketeer Database (Support Desk > Freelancers, tab QRY) through the connector:
 *   - freelancer_lookup (read, both keys): contact details and socials (Q2 b), skills, Messenger linked yes/no, the bank name and
 *     the account's last 4 digits only (Q5 A), and each event's role, rate, status and FSA/AR (Q3).
 *   - freelancer_payee_match (read, both keys): the account on a proof of transfer against the freelancer's own; Canvas compares
 *     the full numbers and answers match yes/no, so the full number on file never leaves Canvas (Q5 A).
 *   - freelancer_add, freelancer_edit (writes, ChatGPT key only; the read-only key is refused by the door, Q7 a): Support Desk's own
 *     save (saveRecord), so Canvas checks email and mobile, logs the change and never writes formula columns. Only ZB_FL_EDIT_
 *     fields; never Raketeer #, bank, government ID, birthday, age, address, emergency contact, gender or Messenger columns
 *     (Kiko's 2 Nov lock list, ask-cue-changes Q5). An add whose email or mobile is already on a record is refused and names that
 *     record (Q6 a). An edit whose was-value differs from the sheet is refused (ADR-0170). No deletes.
 * All four are ChatGPT door only (ZB_GPT_ONLY_): Cue's signed bridge does not get them. Records carry the bank in its own "payout"
 * object, so zbGptMask_ keeps the mobile (Q2 b) and still masks any long digit run under a bank field. */
const ZB_FL_FIELDS_ = { raketeer_no: 'Raketeer #', full_name: 'Full Name', first_name: 'First Name:', middle_initial: 'Middle Initial',
  last_name: 'Last Name', email: 'Email Address', mobile: 'Mobile Number:', facebook: 'Facebook link', instagram: 'Instagram',
  preferred_channel: 'Preferred channel', skills: 'Offered Skill/s at Blank Space' };
const ZB_FL_EDIT_ = ['first_name', 'middle_initial', 'last_name', 'full_name', 'email', 'mobile', 'facebook', 'instagram', 'preferred_channel', 'skills'];
const ZB_FL_MAX_ = 20, ZB_FL_HISTORY_MAX_ = 5;
const zbFlH_ = h => String(h == null ? '' : h).toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim();
const zbFlDigits_ = v => String(v == null ? '' : v).replace(/\D/g, '');
const zbFlPhone_ = v => { const d = zbFlDigits_(v); return d.length >= 10 ? d.slice(-10) : ''; };
/** The QRY tab as { headers, col(h), rows: [{ row, values }] }, through Support Desk's own read. */
function zbFlTable_() {
  const d = getEntityData('freelancers'), H = d.headers.map(zbFlH_);
  const col = h => { const i = d.headers.indexOf(h); return i >= 0 ? i : H.indexOf(zbFlH_(h)); };
  return { headers: d.headers, col, rows: d.rows, keyHeader: d.keyHeader, nameHeader: d.nameHeader };
}
const zbFlVal_ = (T, r, h) => { const i = T.col(h); return i >= 0 ? String(r.values[i] == null ? '' : r.values[i]).trim() : ''; };
/** One record as the connector shows it: approved fields only (never ID, birthday, address, emergency or gender columns). */
function zbFlOut_(T, r) {
  const o = {}; Object.keys(ZB_FL_FIELDS_).forEach(k => { o[k] = zbFlVal_(T, r, ZB_FL_FIELDS_[k]); });
  o.messenger_linked = zbFlVal_(T, r, 'Messenger ID') ? 'yes' : 'no';
  const acct = zbFlDigits_(zbFlVal_(T, r, 'Account Number')), bank = zbFlVal_(T, r, 'Preferred Bank');
  o.payout = { bank_name: bank.replace(/\d{5,}/g, ''), account_last4: acct.length >= 4 ? '•••• ' + acct.slice(-4) : '' };
  return o;
}
function zbFlHits_(T, a) {
  const id = String(a.raketeer_no || '').trim().toUpperCase(), want = String(a.find || '').toLowerCase().split(/\s+/).filter(Boolean);
  const ph = zbFlPhone_(a.find);
  return T.rows.filter(r => {
    if (id) return zbFlVal_(T, r, 'Raketeer #').toUpperCase() === id;
    if (!want.length) return false;
    if (ph && zbFlPhone_(zbFlVal_(T, r, 'Mobile Number:')) === ph) return true;
    const hay = ['Raketeer #', 'Full Name', 'First Name:', 'Last Name', 'Email Address', 'Offered Skill/s at Blank Space']
      .map(h => zbFlVal_(T, r, h).toLowerCase()).join(' ');
    return want.every(w => hay.indexOf(w) >= 0);
  });
}
/** Event history (Support Desk's Event and Event Role History): date, event, project, role, status, rate, FSA and AR. */
function zbFlHistory_(T, r) {
  const full = zbFlVal_(T, r, 'Full Name'), first = zbFlVal_(T, r, 'First Name:'), last = zbFlVal_(T, r, 'Last Name');
  const h = getFreelancerHistory([full, first + ' ' + last, first.split(/\s+/)[0] + ' ' + last, last + ' ' + first]);
  const doc = x => x ? { made: 'yes', file: String(x.name || '') } : { made: 'no', file: '' };
  return (h.rows || []).map(x => ({ date: x.date, event: x.event, project_id: x.projectId, role: x.role, status: x.status, rate: x.rate,
    fsa: doc(x.fsa), ar: doc(x.ar) }));
}
ZB_ACTIONS_.freelancer_lookup = {
  kind: 'read', needsProject: false,
  schema: { find: { type: 'string', max: 120 }, raketeer_no: { type: 'string', max: 40 }, history: { type: 'boolean' } },
  run: (r) => {
    const a = r.args || {};
    if (!String(a.find || '').trim() && !String(a.raketeer_no || '').trim()) return { refused: 'Send find (a name, skill, email or mobile) or raketeer_no.' };
    const T = zbFlTable_(), hits = zbFlHits_(T, a), rows = hits.slice(0, ZB_FL_MAX_);
    const withHistory = a.history !== false && rows.length <= ZB_FL_HISTORY_MAX_;
    return { find: String(a.find || ''), raketeer_no: String(a.raketeer_no || ''), count: hits.length, more: hits.length > rows.length,
      history_note: withHistory ? '' : 'Event history is shown when ' + ZB_FL_HISTORY_MAX_ + ' or fewer freelancers match. Narrow the search or send raketeer_no.',
      freelancers: rows.map(x => Object.assign(zbFlOut_(T, x), withHistory ? { events: zbFlHistory_(T, x) } : {})) };
  }
};
ZB_ACTIONS_.freelancer_payee_match = {
  kind: 'read', needsProject: false,
  schema: { raketeer_no: { type: 'string', required: true, nonBlank: true, max: 40 }, account_no: { type: 'string', required: true, nonBlank: true, max: 60 },
    bank: { type: 'string', max: 100 }, account_name: { type: 'string', max: 150 } },
  run: (r) => {
    const a = r.args, T = zbFlTable_(), row = zbFlHits_(T, { raketeer_no: a.raketeer_no })[0];
    if (!row) return { refused: 'No freelancer with Raketeer # ' + String(a.raketeer_no).slice(0, 40) + '.' };
    const have = zbFlDigits_(zbFlVal_(T, row, 'Account Number')), sent = zbFlDigits_(a.account_no);
    const words = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const bankHave = words(zbFlVal_(T, row, 'Preferred Bank').replace(/\d{5,}/g, '')), nameHave = words(zbFlVal_(T, row, 'Account Name:'));
    const out = { raketeer_no: zbFlVal_(T, row, 'Raketeer #'), full_name: zbFlVal_(T, row, 'Full Name'),
      payout: { bank_name: zbFlVal_(T, row, 'Preferred Bank').replace(/\d{5,}/g, ''), account_last4: have.length >= 4 ? '•••• ' + have.slice(-4) : '' },
      account_on_file: have ? 'yes' : 'no', account_match: have && sent ? (have === sent ? 'yes' : 'no') : 'unknown' };
    if (a.bank != null && String(a.bank).trim()) out.bank_match = bankHave ? (bankHave.indexOf(words(a.bank)) >= 0 || words(a.bank).indexOf(bankHave) >= 0 ? 'yes' : 'no') : 'unknown';
    if (a.account_name != null && String(a.account_name).trim()) out.account_name_match = nameHave ? (nameHave === words(a.account_name) ? 'yes' : 'no') : 'unknown';
    out.match = out.account_match === 'yes' && out.bank_match !== 'no' && out.account_name_match !== 'no' ? 'yes' : 'no';
    return out;
  }
};
const zbFlRecord_ = (o) => { const rec = {}; Object.keys(o).forEach(k => { if (ZB_FL_EDIT_.indexOf(k) >= 0 && o[k] != null) rec[ZB_FL_FIELDS_[k]] = String(o[k]).trim(); }); return rec; };
/** Q6 a: an add whose email or mobile is already on a record names that record instead. */
function zbFlDuplicate_(T, email, mobile) {
  const e = String(email || '').trim().toLowerCase(), p = zbFlPhone_(mobile);
  return T.rows.filter(r => (e && zbFlVal_(T, r, 'Email Address').toLowerCase() === e) || (p && zbFlPhone_(zbFlVal_(T, r, 'Mobile Number:')) === p))[0] || null;
}
const ZB_FL_STR_ = (max) => ({ type: 'string', max });
ZB_ACTIONS_.freelancer_add = {
  kind: 'write', needsProject: false,
  schema: { first_name: { type: 'string', required: true, nonBlank: true, max: 80 }, last_name: { type: 'string', required: true, nonBlank: true, max: 80 },
    middle_initial: ZB_FL_STR_(10), email: ZB_FL_STR_(200), mobile: ZB_FL_STR_(40), facebook: ZB_FL_STR_(300), instagram: ZB_FL_STR_(300),
    preferred_channel: ZB_FL_STR_(40), skills: ZB_FL_STR_(500) },
  run: (r) => {
    const a = r.args, T = zbFlTable_(), dup = zbFlDuplicate_(T, a.email, a.mobile);
    if (dup) return { refused: zbFlVal_(T, dup, 'Full Name') + ' (' + zbFlVal_(T, dup, 'Raketeer #') + ') already has this ' +
      (a.email && zbFlVal_(T, dup, 'Email Address').toLowerCase() === String(a.email).trim().toLowerCase() ? 'email' : 'mobile') +
      '. Edit that record instead. Nothing was saved.', raketeer_no: zbFlVal_(T, dup, 'Raketeer #') };
    const rec = zbFlRecord_(a);
    rec['Full Name'] = [a.first_name, a.middle_initial, a.last_name].map(x => String(x || '').trim()).filter(Boolean).join(' ');
    let out; try { out = saveRecord('freelancers', null, rec, ''); } catch (e) { return { refused: zbErr_(e).replace(/\s*Nothing was saved\.?\s*$/, '') + ' Nothing was saved.' }; }
    const T2 = zbFlTable_(), row = T2.rows.filter(x => x.row === out.row)[0];
    return { saved: true, added: true, freelancer: row ? zbFlOut_(T2, row) : { raketeer_no: out.key || '' } };
  },
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : res && res.saved && res.freelancer && String(res.freelancer.last_name || '').toLowerCase() === String(r.args.last_name).trim().toLowerCase()
      ? { ok: true, evidence: { raketeer_no: res.freelancer.raketeer_no } } : { ok: false, error: 'the new freelancer did not read back' }
};
const zbFlFromTo_ = (max) => ({ type: 'object', fields: { from: { type: 'string', max }, to: { type: 'string', required: true, max } } });
/* AGENT-FL-BANK-2026-12-15 (MCP-13, R-AGT-7; Kiko 15 Dec 2026 08:37Z "incluide bank details but add bank details", 08:39Z; Round 1
 * spec approved 12:05Z). freelancer_edit can fill a freelancer's address, and bank, account name and account number, only where
 * none is on file: the address when its cell is blank, the three bank fields when all three are blank. A change to an address or
 * bank details already on file is refused (changing bank details waits for Kiko's Cue tap, Round 3). These values are never sent
 * back: the answer says "blank" or "on file", and the payout shows the bank name and last 4 digits only, as freelancer_lookup does. */
const ZB_FL_PRIV_ = { address: 'Address', bank: 'Preferred Bank', account_name: 'Account Name:', account_number: 'Account Number' };
const ZB_FL_BANK_ = ['bank', 'account_name', 'account_number'];
// inLock: the caller holds the script lock (locked_), so the save goes through saveRecord_, which takes no second lock.
function zbFlEdit_(a, inLock) {
    const T = zbFlTable_(), row = zbFlHits_(T, { raketeer_no: a.raketeer_no })[0];
    if (!row) return { refused: 'No freelancer with Raketeer # ' + String(a.raketeer_no).slice(0, 40) + '. Nothing was saved.' };
    // ADR-0170: a was-value that differs from the sheet is refused, unless the sheet already holds the new value (a repeat).
    const same = (k, x, y) => k === 'mobile' ? zbFlDigits_(x) === zbFlDigits_(y) : String(x == null ? '' : x).trim().toLowerCase() === String(y == null ? '' : y).trim().toLowerCase();
    const set = {}, stale = [], was = {}, priv = {}, onFile = [];
    const bankOnFile = row && ZB_FL_BANK_.some(k => zbFlVal_(T, row, ZB_FL_PRIV_[k]));
    Object.keys(a.changes).forEach(k => {
      if (zbOwn_(ZB_FL_PRIV_, k)) {   // AGENT-FL-BANK-2026-12-15: fill only where none is on file; never echo the value
        const c = a.changes[k], now = zbFlVal_(T, row, ZB_FL_PRIV_[k]), to = String(c.to).trim();
        was[k] = now ? 'on file' : 'blank';
        if (k === 'account_number' ? zbFlDigits_(now) === zbFlDigits_(to) && !!zbFlDigits_(to) : now.toLowerCase() === to.toLowerCase()) return;
        if (ZB_FL_BANK_.indexOf(k) >= 0 ? bankOnFile : !!now) { onFile.push(k); return; }
        if (to) priv[k] = to;
        return;
      }
      const c = a.changes[k], now = zbFlVal_(T, row, ZB_FL_FIELDS_[k]); was[k] = now;
      if (same(k, now, c.to)) return;
      if (c.from != null && !same(k, now, c.from)) { stale.push(k + ' reads "' + now + '", not "' + c.from + '"'); return; }
      set[k] = c.to;
    });
    if (onFile.length) return { refused: (onFile.some(k => ZB_FL_BANK_.indexOf(k) >= 0) ? 'Bank details are already on file for ' + zbFlVal_(T, row, 'Raketeer #') +
      '. Agents can only add bank details where none are on file; changing them needs Kiko\'s Cue tap.' : 'An address is already on file for ' + zbFlVal_(T, row, 'Raketeer #') +
      '. Agents can only add an address where none is on file.') + ' Nothing was saved.' };
    // FL-BANK-ALL3-2026-12-15 (R-AGT-9, ADR-0290; Kiko 15 Dec 2026 17:06:32Z card A): bank, account name and account number come
    // together or not at all. A call with only some of them is refused, naming the missing parts, and nothing is saved.
    const bankSent = ZB_FL_BANK_.filter(k => zbOwn_(a.changes, k) && String(a.changes[k].to == null ? '' : a.changes[k].to).trim());
    if (ZB_FL_BANK_.some(k => zbOwn_(a.changes, k)) && bankSent.length < ZB_FL_BANK_.length) {
      const label = { bank: 'bank', account_name: 'account name', account_number: 'account number' };
      return { refused: 'Bank details need all three parts together: bank, account name and account number. Missing: ' +
        ZB_FL_BANK_.filter(k => bankSent.indexOf(k) < 0).map(k => label[k]).join(', ') + '. Nothing was saved.' };
    }
    if (stale.length) return { refused: 'Changed since you read it: ' + stale.join('; ') + '. Read it again. Nothing was saved.' };
    if (!Object.keys(set).length && !Object.keys(priv).length) return { saved: true, unchanged: true, raketeer_no: zbFlVal_(T, row, 'Raketeer #'), was, now: zbFlOut_(T, row) };
    const rec = zbFlRecord_(set); Object.keys(priv).forEach(k => { rec[ZB_FL_PRIV_[k]] = priv[k]; });
    // Codex review, PR #901: saveRecord_ needs the Freelancers required columns (Full Name) on every save; the row's own value goes
    // with it when the call does not change it (formula columns are never written).
    (getConfig_('freelancers').requiredHeaders || []).forEach(h => { if (!zbOwn_(rec, h)) rec[h] = zbFlVal_(T, row, h); });
    try { if (inLock) { assertAdmin_(); saveRecord_('freelancers', row.row, rec, zbFlVal_(T, row, T.nameHeader), null); } else saveRecord('freelancers', row.row, rec, zbFlVal_(T, row, T.nameHeader)); } catch (e) { return { refused: zbErr_(e).replace(/\s*Nothing was saved\.?\s*$/, '') + ' Nothing was saved.' }; }
    const T2 = zbFlTable_(), row2 = zbFlHits_(T2, { raketeer_no: a.raketeer_no })[0];
    const out = { saved: true, raketeer_no: zbFlVal_(T, row, 'Raketeer #'), was, now: row2 ? zbFlOut_(T2, row2) : {} };
    if (Object.keys(priv).length) {   // read back the private fields here, so they never travel in the answer
      out.filled = Object.keys(priv);
      out.filled_readback_off = out.filled.filter(k => { const v = row2 ? zbFlVal_(T2, row2, ZB_FL_PRIV_[k]) : '';
        return k === 'account_number' ? zbFlDigits_(v) !== zbFlDigits_(priv[k]) : v.toLowerCase() !== priv[k].toLowerCase(); });
    }
    return out;
}
ZB_ACTIONS_.freelancer_edit = {
  kind: 'write', needsProject: false,
  schema: { raketeer_no: { type: 'string', required: true, nonBlank: true, max: 40 },
    changes: { type: 'object', required: true, minKeys: 1, fields: { first_name: zbFlFromTo_(80), middle_initial: zbFlFromTo_(10), last_name: zbFlFromTo_(80),
      full_name: zbFlFromTo_(200), email: zbFlFromTo_(200), mobile: zbFlFromTo_(40), facebook: zbFlFromTo_(300), instagram: zbFlFromTo_(300),
      preferred_channel: zbFlFromTo_(40), skills: zbFlFromTo_(500),
      address: zbFlFromTo_(300), bank: zbFlFromTo_(100), account_name: zbFlFromTo_(150), account_number: zbFlFromTo_(60) } } },   // AGENT-FL-BANK-2026-12-15
  run: (r) => {
    // AGENT-FL-BANK-2026-12-15: a call that fills a private field reads, checks and saves under one script lock, so two calls
    // at once can't both find the bank fields blank and both write (Codex review, PR #901).
    if (Object.keys(r.args.changes).some(k => zbOwn_(ZB_FL_PRIV_, k))) return locked_(() => zbFlEdit_(r.args, true));
    return zbFlEdit_(r.args, false);
  },
  check: (r, res) => {
    if (res && res.refused) return { ok: false, rejected: true, error: res.refused };
    const n = (res && res.now) || {}, off = Object.keys(r.args.changes).filter(k => !zbOwn_(ZB_FL_PRIV_, k)).filter(k =>
      (k === 'mobile' ? zbFlDigits_(n[k]) !== zbFlDigits_(r.args.changes[k].to) : String(n[k] || '').trim().toLowerCase() !== String(r.args.changes[k].to).trim().toLowerCase()));
    const privOff = (res && res.filled_readback_off) || [];   // AGENT-FL-BANK-2026-12-15
    if (privOff.length) return { ok: false, error: 'read back differs for: ' + privOff.join(', ') };
    return off.length ? { ok: false, error: 'read back differs: ' + off.map(k => k + ' reads ' + n[k]).join('; ') } : { ok: true, evidence: { raketeer_no: res.raketeer_no, filled: (res && res.filled) || [] } };
  }
};
ZB_GPT_ACTIONS_.push('freelancer_lookup', 'freelancer_payee_match', 'freelancer_add', 'freelancer_edit');
ZB_GPT_ONLY_.push('freelancer_lookup', 'freelancer_payee_match', 'freelancer_add', 'freelancer_edit');   // never through a signed Cue call
ZB_GPT_ONLY_.push('client_add');   // GPT-CLIENT-ADD-2026-11-17: never through a signed Cue call

/* GPT-PAY-FOLLOWUPS-2026-11-16 (Kiko 16 Nov 2026 04:33:52Z "let the connector include S4 S6 checks if fullly paid? S7 checks if
 * fully paid?"; 05:05:33Z "4 yes"; card "Approve, build and ship" 05:19:28Z; card connector-freelancers). Read only, both keys:
 * for each paid request of a project, whether it is fully paid (spnFullyPaid_, the V542 rule: every request of the quote paid in
 * full, and the Final requested for installments) and whether S4, S6 and S7 are sent, due, waiting for full payment or not
 * needed. It sends nothing and makes no AR: the sends stay with V542's automatic notice and Notify supplier (ADR-0186). */
function zbMtSent_(ref) {   // Template Sends lines for one request: { '<template key>': 'yyyy-MM-dd HH:mm' } of the latest Sent line
  const out = {};
  try {
    const sh = logSheet_().getParent().getSheetByName(MT_TAB_); if (!sh || sh.getLastRow() < 2) return out;
    sh.getRange(2, 1, sh.getLastRow() - 1, MT_HEAD_.length).getDisplayValues().forEach(r => {
      if (String(r[7]).trim().toUpperCase() === ref && /^sent$/i.test(String(r[5]).trim()) && String(r[0]) > String(out[r[1]] || '')) out[r[1]] = String(r[0]);
    });
  } catch (e) { /* no log: nothing shown as sent */ }
  return out;
}
function zbPayFollowups_(pid, only) {
  const reqs = arRequests_(pid).filter(q => !only || q.id === only);
  if (only && !reqs.length) return { refused: only + ' has no Paid transfer on this project yet.' };
  const s4log = spnStatus_(pid), ars = arStatus_(pid);
  let qrows = {}, qens = {}; try { qrows = qvatRows_(); qens = qvatEntries_(); } catch (e) { /* VAT from the notices only */ }
  const vatOf = (q) => {
    try { if (q.entry && qrows[q.entry] && qens[q.entry]) { const s = qvatState_(q.entry, false, qens, qrows); if (s.vat) return s.vat; } } catch (e) { }
    const n = spnLog_(pid).filter(x => x.id === q.id && /^(yes|no)$/i.test(x.vat))[0];
    return n ? (/^yes$/i.test(n.vat) ? 'Yes' : 'No') : '';
  };
  return { project_id: pid, requests: reqs.map(q => {
    const fp = spnFullyPaid_(pid, { id: q.id, q }), sent = zbMtSent_(q.id), s4 = s4log[q.id];
    const s4sent = s4 ? String(s4.sent || '') : spnNotified_(q.id) ? 'yes (date not logged)' : '';
    const vat = vatOf(q), biz = arRegBiz_(q), follow = vat === 'Yes' || (vat === 'No' && biz) ? 'S6' : vat === 'No' ? 'S7' : '';
    const ar = ars.filter(a => arIds_(a.reqs).indexOf(q.id) >= 0)[0];
    const status = (key, wanted, extra) => {
      if (sent[key]) return { status: 'sent', sent_at: sent[key] };
      if (!wanted) return { status: 'not needed' };
      if (!fp.full) return { status: 'waits for full payment' };
      return extra || { status: s4sent ? 'not sent' : 'due with the S4 notice' };
    };
    return { request_id: q.id, supplier: q.legal || q.supplier || q.payee, entry_id: q.entry, stage: q.stage, structure: q.structure,
      paid: fp.full ? 'fully paid' : 'partly paid', paid_on_quote: fp.total, vat: vat || 'unknown',
      s4: s4sent ? { status: 'sent', sent_at: s4sent } : { status: 'due' },
      s6: follow ? status('S6 Supplier invoice request', follow === 'S6') : { status: 'unknown: VAT not set on the quote' },
      s7: follow ? status('S7 Supplier acknowledgement receipt', follow === 'S7', ar && ar.signedAt ? { status: 'not needed: AR signed ' + String(ar.signedAt).slice(0, 10) } : null)
        : { status: 'unknown: VAT not set on the quote' } };
  }) };
}
ZB_ACTIONS_.payment_followups = {
  kind: 'read', needsProject: true, schema: { request_id: { type: 'string', re: /^AP-[A-Za-z0-9-]{3,40}$/ } },
  run: (r) => zbPayFollowups_(r.project_id, String((r.args || {}).request_id || '').trim().toUpperCase())
};
ZB_GPT_ACTIONS_.push('payment_followups');
ZB_GPT_ONLY_.push('payment_followups');

/* FINANCE-CHECK-READS-2026-11-18 (Kiko 18 Nov 2026 07:28:37Z "please work on the pending items", after the Finance Check card's three
 * lists were found not yet in the connector; card fin-check-reads). Two reads for the n8n Finance agent and the connector. Both are
 * read only, both keys, and add no rule: they list what Canvas's own checks already find.
 * - finance_invoice_gaps: every request with money transferred whose expected receipt is the supplier's invoice and that has no
 *   invoice on Transfers (Finance > Tax check, financeTaxCheck: VAT supplier or a fee on the quote = invoice). `missing` lists them
 *   with the newest invoice request email, if any. `unknown` lists paid requests whose supplier has no TIN Status, so Canvas can't
 *   tell whether an invoice is due; they are never counted as fine. Liquidated or not is shown, not filtered.
 * - finance_unsigned_docs: every current FSA (FSA Agreements) and AR (AR Receipts) not signed, across projects. Replaced ones are
 *   left out; an AR held until paid is listed with that status. No emails, Raketeer numbers or signatures leave Canvas.
 * project_id narrows either one to a project. */
function zbFinInvoiceGaps_(pid) {
  const want = String(pid || '').trim(), qs = financeData().requests.filter(q => q.pid && Number(q.transferred) > 0 && (!want || norm_(q.pid) === norm_(want)));
  const Q = {}; qs.forEach(q => { Q[String(q.id).trim().toUpperCase()] = q; });
  const T = qs.length ? financeTaxCheck(qs.map(q => q.id)) : {}, missing = [], unknown = [];
  Object.keys(T).forEach(id => { const t = T[id], q = Q[id]; if (!t || !q) return;
    const line = { request_id: q.id, project_id: q.pid, project: q.project || '', supplier: t.supplier || q.supplier || q.payee || '',
      transferred: Number(q.transferred) || 0, liquidation: q.liq || '' };
    if (t.expect === 'Invoice' && !(t.invoices || []).length) missing.push(Object.assign(line, { why: t.expectWhy || '',
      invoice_requested: t.irqs && t.irqs[0] ? String(t.irqs[0].sent) : '' }));
    else if (!t.expect) unknown.push(Object.assign(line, { why: t.expectWhy || '' }));
  });
  const by = (a, b) => String(a.project).localeCompare(String(b.project)) || String(a.supplier).localeCompare(String(b.supplier)) || String(a.request_id).localeCompare(String(b.request_id));
  return { project_id: want, checked: qs.length, missing: missing.sort(by), unknown: unknown.sort(by) };
}
function zbFinUnsignedDocs_(pid) {
  const want = String(pid || '').trim(), mine = x => !want || norm_(x) === norm_(want), out = [];
  const open = (st, at) => !adSigned_(st) && !String(at || '').trim() && !/replaced/i.test(String(st || ''));
  fsaRows_(fsaTab_(false)).forEach(o => { const x = o.r; if (!mine(x[FSA_C_['Project ID']]) || !open(x[FSA_C_['Status']], x[FSA_C_['Signed at']])) return;
    out.push({ kind: 'FSA', id: x[FSA_C_['FSA ID']], project_id: x[FSA_C_['Project ID']], project: x[FSA_C_['Project']], name: x[FSA_C_['Name']],
      role: x[FSA_C_['Role']], status: x[FSA_C_['Status']], generated: x[FSA_C_['Generated']], emailed: '', request_ids: '', type: 'crew' }); });
  arRows_(arTab_(false)).forEach(o => { const x = o.r; if (!mine(x[AR_C_['Project ID']]) || !open(x[AR_C_['Status']], x[AR_C_['Signed at']])) return;
    out.push({ kind: 'AR', id: x[AR_C_['AR ID']], project_id: x[AR_C_['Project ID']], project: x[AR_C_['Project']], name: x[AR_C_['Name']],
      role: x[AR_C_['Role or Scope']], status: x[AR_C_['Status']], generated: x[AR_C_['Generated']],
      emailed: String(x[AR_C_['Emailed']] || '').split(/\n/).map(s => s.split(' · ')[0].trim()).filter(Boolean).pop() || '', request_ids: x[AR_C_['Request ID']],
      type: /^supplier$/i.test(String(x[AR_C_['Kind']] || '').trim()) ? 'supplier' : 'crew' }); });   // CONNECTOR-REPORTS-2026-11-18: AR Kind Resource = crew
  out.sort((a, b) => String(a.project).localeCompare(String(b.project)) || a.kind.localeCompare(b.kind) || String(a.name).localeCompare(String(b.name)));
  const ars = out.filter(d => d.kind === 'AR');
  return { project_id: want, fsa: out.filter(d => d.kind === 'FSA').length, ar: ars.length, ar_crew: ars.filter(d => d.type === 'crew').length,
    ar_supplier: ars.filter(d => d.type === 'supplier').length, docs: out };
}
ZB_ACTIONS_.finance_invoice_gaps = {
  kind: 'read', needsProject: false, schema: { project_id: { type: 'string', re: ZB_PID_RE_ } },
  run: (r) => zbFinInvoiceGaps_((r.args || {}).project_id || r.project_id)
};
ZB_ACTIONS_.finance_unsigned_docs = {
  kind: 'read', needsProject: false, schema: { project_id: { type: 'string', re: ZB_PID_RE_ } },
  run: (r) => zbFinUnsignedDocs_((r.args || {}).project_id || r.project_id)
};
ZB_GPT_ACTIONS_.push('finance_invoice_gaps', 'finance_unsigned_docs');

/* GPT-EVENT-ROLES-2026-11-16 (Kiko 16 Nov 2026 08:37:36Z "where can agents see the common event roles and how much the rates are
 * for those"; card "Approve, build and ship" 08:39:19Z; card connector-event-roles; scope project files
 * connector-event-roles/discovery.md; ADR-0188). Read only, both keys, ChatGPT door only: the role list of Admin > Event Roles
 * (roleList, the Rocketeer Database Roles tab) with group, responsibilities, day rate and project rate. Updated By and Updated At
 * are left out. A rate that is not set stays blank. Editing stays in Admin > Event Roles (Business Leads and Managers). */
function zbEventRoles_(a) {
  const find = String(a.find || '').trim(), group = String(a.group || '').trim().toLowerCase();
  const L = roleList(), rate = v => v === '' || v == null ? '' : v;
  const roles = (L.roles || []).map(r => ({ role: r.role, group: r.group || '', responsibilities: String(r.responsibilities || ''),
    day_rate: rate(r.rate), project_rate: rate(r.projectRate) }))
    .filter(r => (!group || r.group.toLowerCase() === group) && zbCatHit_(find, [r.role, r.group, r.responsibilities]));
  return { find: find, group: String(a.group || '').trim(), groups: L.groups || [], rates: 'PHP; day_rate per event day, project_rate for the whole project; blank = not set',
    count: roles.length, roles: roles };
}
ZB_ACTIONS_.event_roles = {
  kind: 'read', needsProject: false,
  schema: { find: { type: 'string', max: 120 }, group: { type: 'string', max: 40 } },
  run: (r) => zbEventRoles_(r.args || {})
};
ZB_GPT_ACTIONS_.push('event_roles');
ZB_GPT_ONLY_.push('event_roles');

/* GPT-SUPPLIER-EDIT-2026-11-17 (Kiko 17 Nov 2026 19:59Z "they need write also", 20:01Z "also provide read access on RFP log";
 * decision card "Approve as written" 20:02:53Z; scope: project files connector-supplier-edit/scope.md; card
 * connector-supplier-contact-edit).
 * - supplier_contacts: a supplier's contacts (Supplier Database > Supplier Contacts, the Support Desk read getSupplierContacts
 *   through supplierProfile), the phone masked to its last 4 digits.
 * - supplier_contact_edit: Support Desk's own contact save (saveSupplierContact: Contact Person required, a changed email checked,
 *   the row must still be that person, audit log). Each change is {from, to}; a from that no longer matches is refused and nothing is
 *   saved. phone.from is the masked value as read. A repeat after a save (every field already holds its to) saves nothing again.
 * - save_ce_requirements lines take an optional from per line, as scope_edit does: a line whose cell no longer holds from refuses
 *   the whole save. A field that already holds its new value is not checked, so a retry after a save passes.
 * - rfp_log without project_id: every RFP sent since `since` (default 30 days back), newest first, at most 100; supplier filters. */
const ZB_SC_MAP_ = { contact_person: 'Contact Person', phone: 'Contact Number', email: 'Email Address', position: 'Position' };
const zbDigits_ = v => String(v == null ? '' : v).replace(/\D/g, '');
const zbMaskPhone_ = v => { const d = zbDigits_(v); return d ? '••••' + d.slice(-4) : ''; };
function zbSupContactsOf_(name) {
  const p = supplierProfile(String(name || '').trim());
  if (!p.found) return { p, list: [] };
  if (p.contactError) throw new Error(p.contactError);
  const f = (p.contacts && p.contacts.fields) || [];
  const list = ((p.contacts && p.contacts.rows) || []).map(x => { const o = { row: x.row };
    Object.keys(ZB_SC_MAP_).forEach(k => { const i = f.indexOf(ZB_SC_MAP_[k]); o[k] = i < 0 ? '' : String(x.values[i] == null ? '' : x.values[i]).trim(); });
    return o; });
  return { p, list, fields: f };
}
const zbScView_ = o => ({ row: o.row, contact_person: o.contact_person, position: o.position, email: o.email, phone: zbMaskPhone_(o.phone) });
ZB_ACTIONS_.supplier_contacts = {
  kind: 'read', needsProject: false,
  schema: { supplier: { type: 'string', required: true, nonBlank: true, max: 150 } },
  run: (r) => { const x = zbSupContactsOf_(r.args.supplier);
    if (!x.p.found) return { found: false, supplier: String(r.args.supplier).trim(), contacts: [] };
    return { found: true, supplier: x.p.name, contacts: x.list.map(zbScView_) }; }
};
// Does what Canvas holds match what the caller read? Phone matches its masked form or its digits; email ignores case.
function zbScSame_(k, held, sent) {
  const a = String(held == null ? '' : held).trim(), b = String(sent == null ? '' : sent).trim();
  if (k === 'phone') return a === b || zbMaskPhone_(a) === b || zbDigits_(a) === zbDigits_(b);
  if (k === 'email') return a.toLowerCase() === b.toLowerCase();
  return a.replace(/\s+/g, ' ') === b.replace(/\s+/g, ' ');
}
ZB_ACTIONS_.supplier_contact_edit = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, supplier: { type: 'string', required: true, nonBlank: true, max: 150 },
    row: { type: 'number', required: true, min: 2 }, contact: { type: 'string', required: true, nonBlank: true, max: 120 },
    changes: { type: 'object', required: true, minKeys: 1, fields: { contact_person: zbFromTo_('string'), phone: zbFromTo_('string'),
      email: zbFromTo_('string'), position: zbFromTo_('string') } } },
  run: (r) => { const a = r.args; try {
    const x = zbSupContactsOf_(a.supplier);
    if (!x.p.found) return { refused: a.supplier + ' is not in the Supplier Database. Nothing was saved.' };
    const want = String(a.contact).trim(), c = x.list.find(o => o.row === a.row && o.contact_person === want) || (x.list.filter(o => o.contact_person === want).length === 1 ? x.list.find(o => o.contact_person === want) : null);
    if (!c) return { refused: 'That contact is no longer on this supplier, or someone changed it. Read supplier_contacts again. Nothing was saved.' };
    const keys = Object.keys(a.changes), done = keys.every(k => zbScSame_(k, c[k], a.changes[k].to));
    if (done) return { saved: true, repeat: true, supplier: x.p.name, row: c.row, was: zbScView_(c), now: zbScView_(c) };
    const stale = keys.filter(k => a.changes[k].from != null && !zbScSame_(k, c[k], a.changes[k].from) && !zbScSame_(k, c[k], a.changes[k].to));
    if (stale.length) return { refused: stale.map(k => k + ' is now ' + (k === 'phone' ? zbMaskPhone_(c[k]) : c[k] || 'blank')).join('; ') + ' in Canvas, not what you read. Read supplier_contacts again. Nothing was saved.' };
    const next = Object.assign({}, c); keys.forEach(k => { next[k] = String(a.changes[k].to).trim(); });
    const values = x.fields.map(h => { const k = Object.keys(ZB_SC_MAP_).find(q => ZB_SC_MAP_[q] === h); return k ? next[k] : ''; });
    saveSupplierContact(c.row, x.p.id, x.p.name, values, c.contact_person);
    const back = zbSupContactsOf_(x.p.name).list.find(o => o.row === c.row) || {};
    const off = keys.filter(k => !zbScSame_(k, back[k], a.changes[k].to));
    return { saved: true, supplier: x.p.name, row: c.row, was: zbScView_(c), now: zbScView_(back), off };
  } catch (e) { const m = zbErr_(e); return { refused: /Nothing was saved\.?\s*$/.test(m) ? m : m + ' Nothing was saved.' }; } },
  check: (r, res) => zbRefusedOr_(res, () => { if (res.repeat) return { ok: true, evidence: { row: res.row } };
    const off = res.off || [];
    return off.length ? { ok: false, error: 'read back differs: ' + off.join(', ') } : { ok: true, evidence: { row: res.row } }; })
};
ZB_GPT_ACTIONS_.push('supplier_contacts', 'supplier_contact_edit');
ZB_GPT_ONLY_.push('supplier_contacts', 'supplier_contact_edit');   // never through a signed Cue call

/* N8N-SUPPLIER-CONTACT-ADD-2026-11-18 (Kiko decision card 18 Nov 2026 08:06:54Z, "A: Supplier DB contacts", to "Where should
 * Admin save a new contact for a supplier we already have?"). Admin adds a contact to a supplier already in the Supplier
 * Database, in Supplier Database > Supplier Contacts, through Support Desk's own save (saveSupplierContact with no row: Contact
 * Person required, email checked, audit log, a placeholder row filled first). Admin calls it only after Kiko approves Admin's
 * card. Same contact twice is not added twice, matched as supplier_add matches: by email, or by name when there is no email; a
 * repeat saves nothing and answers repeat. Read back after the save. */
ZB_ACTIONS_.supplier_contact_add = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, supplier: { type: 'string', required: true, nonBlank: true, max: 150 },
    contact_person: { type: 'string', required: true, nonBlank: true, max: 120 }, email: { type: 'string', max: 200 },
    phone: { type: 'string', max: 60 }, position: { type: 'string', max: 120 } },
  run: (r) => { const a = r.args; try {
    const x = zbSupContactsOf_(a.supplier);
    if (!x.p.found) return { refused: a.supplier + ' is not in the Supplier Database. Nothing was saved.' };
    const want = { contact_person: String(a.contact_person).trim(), email: String(a.email || '').trim(), phone: String(a.phone || '').trim(), position: String(a.position || '').trim() };
    const same = want.email ? x.list.find(o => zbScSame_('email', o.email, want.email))
      : x.list.find(o => zbScSame_('contact_person', o.contact_person.toLowerCase(), want.contact_person.toLowerCase()));
    if (same) return { saved: true, repeat: true, supplier: x.p.name, row: same.row, now: zbScView_(same) };
    const values = x.fields.map(h => { const k = Object.keys(ZB_SC_MAP_).find(q => ZB_SC_MAP_[q] === h); return k ? want[k] : ''; });
    if (!values.length) return { refused: 'Supplier Contacts has no columns to save into. Nothing was saved.' };
    const out = saveSupplierContact(0, x.p.id, x.p.name, values);
    const back = zbSupContactsOf_(x.p.name).list.find(o => o.row === (out && out.row)) || {};
    const off = Object.keys(want).filter(k => x.fields.indexOf(ZB_SC_MAP_[k]) >= 0 && !zbScSame_(k, back[k], want[k]));
    return { saved: true, supplier: x.p.name, row: out && out.row, now: zbScView_(back), off };
  } catch (e) { const m = zbErr_(e); return { refused: /Nothing was saved\.?\s*$/.test(m) ? m : m + ' Nothing was saved.' }; } },
  check: (r, res) => zbRefusedOr_(res, () => { if (res.repeat) return { ok: true, evidence: { row: res.row } };
    const off = res.off || [];
    return off.length ? { ok: false, error: 'read back differs: ' + off.join(', ') } : { ok: true, evidence: { row: res.row } }; })
};
ZB_GPT_ACTIONS_.push('supplier_contact_add');
ZB_GPT_ONLY_.push('supplier_contact_add');   // never through a signed Cue call

/* CONNECTOR-BANK-COLLECTIONS-2026-11-25 (Kiko 25 Nov 2026 09:44:22Z: "need to add in the connector a way to write bank details,
 * write collections as well"; answers "B A A A A" 09:52:10Z; "Yes, build and ship" 09:55:11Z; project files
 * connector-bank-collections/discovery.md; card connector-bank-collections; ADR-0259; rules R-CBC1 to R-CBC9).
 * - request_bank_set (R-CBC1 to R-CBC4): a one-time account for one unpaid payment request, written on the request's own Bank,
 *   Account Name and Account Number cells (the second "Bank" cell is cleared, so the card and Finance read the new account first).
 *   The supplier's authorization file is required and goes to the project's Admin folder › Payment Authorizations; its link,
 *   "ChatGPT, <date>" and a blank confirmation go in ALT ACCOUNT PROOF / SAVED / CONFIRMED (added at the end of the tab on first
 *   use). A request with any paid transfer is refused. When the request already shows an account, from_last4 must match it.
 *   The supplier's own account in the Supplier Database is never touched. Kiko marks the phone check on the card (payAltConfirm).
 * - payee_bank_fill (R-CBC5): fills a freelancer's or supplier's own bank, account name and account number only when all three
 *   are blank; any value on file refuses it, so every change of an existing account stays in Canvas.
 * - collection_add (R-CBC6, R-CBC7): one PA row through Finance Desk's own appendPaRow (same duplicate check). The proof file is
 *   optional and goes to the project's Admin folder › Collection Proofs, linked in a PROOF column added after the PA tab's last
 *   column. Add only: no edits or deletes.
 * All three: ChatGPT door only (R-CBC8: never Cue's signed bridge, never the read-only key), each through ChatGPT's Approve tap,
 * read back after saving, logged in Activity. Answers never carry a full account number: last 4 digits only (R-CBC9). */
const ZB_BC_FILES_ = { type: 'array', maxItems: 1, items: { name: { type: 'string', required: true, nonBlank: true, max: 150 },
  mime: { type: 'string', required: true, oneOf: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'] },
  data: { type: 'string', required: true, nonBlank: true, max: 14000000, re: /^[A-Za-z0-9+/=]+$/ } } };
const ZB_BC_ALT_ = { proof: 'ALT ACCOUNT PROOF', saved: 'ALT ACCOUNT SAVED', confirmed: 'ALT ACCOUNT CONFIRMED' };
const zbBcLast4_ = v => { const d = zbDigits_(v); return d.length >= 4 ? d.slice(-4) : ''; };
const zbBcView_ = (bank, name, no) => ({ bank: String(bank || '').replace(/\d{5,}/g, '').trim(), account_name: String(name || '').trim(),
  account_last4: zbBcLast4_(no) ? '•••• ' + zbBcLast4_(no) : '' });
const zbBcDay_ = d => Utilities.formatDate(d || new Date(), Session.getScriptTimeZone(), 'd MMM yyyy');
const zbBcIso_ = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? (+m[2]) + '/' + (+m[3]) + '/' + m[1] : ''; };
/** The project's Admin folder › sub (crFolder_'s way: the Directory's admin folder, else the project folders are made). */
function zbBcFolder_(pid, sub) {
  let admin = null;
  try { const D = sheet_(SRC.ADMIN, 'Directory'); if (D.head.indexOf(norm_('admin folder')) >= 0) admin = pfFolder_(D.v[pfRow_(D, pid)][D.col('admin folder')]); } catch (e) { /* made below */ }
  if (!admin) admin = pfEnsure_(pid).admin;
  return childFolder_(admin, sub);
}
function zbBcSaveFile_(pid, sub, f, label) {
  const bytes = Utilities.base64Decode(String(f.data || ''));
  if (!bytes.length) throw new Error('The file is empty. Nothing was saved.');
  if (bytes.length > ZB_GPT_MAX_FILE_) throw new Error('The file is over 10 MB. Save it to Drive and send its link instead. Nothing was saved.');
  const name = pid + ' · ' + label + ' · ' + String(f.name || 'file').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 120);
  const file = zbBcFolder_(pid, sub).createFile(Utilities.newBlob(bytes, f.mime, name));
  try { file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { /* the domain may not allow it */ }
  return { url: file.getUrl(), name: file.getName() };
}
/** Adds a header after the last column of a sheet_ read when it is missing; answers its 0-based index. */
function zbBcEnsureCol_(S, header) {
  const i = S.head.indexOf(norm_(header)); if (i >= 0) return i;
  const sh = S.sh, c = Math.max(sh.getLastColumn(), S.head.length) + 1;
  if (c > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), c - sh.getMaxColumns());
  sh.getRange(S.hr + 1, c).setValue(header); S.head[c - 1] = norm_(header);
  return c - 1;
}
/** The request's rows on Payment Request and the account its card shows now (finBank_, as the card and Finance read it). */
function zbBcRequest_(pid, rid) {
  const PR = sheet0_(SRC.SCOPES, 'Payment Request'), cP = PR.head.indexOf('project id'), cR = PR.head.indexOf('request id');
  if (cP < 0 || cR < 0) throw new Error('The Payment Request tab has no Project ID or Request ID column. Nothing was saved.');
  const proj = getProjects().find(p => norm_(p.id) === norm_(pid)) || {};
  const cE = PR.head.indexOf('event name');
  const rows = [];
  for (let r = PR.hr + 1; r < PR.v.length; r++) {
    const v = PR.v[r];
    if (String(v[cR]).trim() !== rid) continue;
    if (norm_(v[cP]) === norm_(pid) || (cE >= 0 && proj.name && String(v[cE]).trim() === proj.name)) rows.push(r + 1);
  }
  const q = {}; if (rows.length) { const v = PR.v[rows[0] - 1], at = h => { const i = PR.head.indexOf(h); return i < 0 ? '' : v[i]; };
    q[rid] = { supplier: at("supplier's name"), payee: at('payee') }; finBank_({ head: PR.head, rows: rows.map(n => PR.v[n - 1]) }, q); }
  const banks = (q[rid] && q[rid].banks) || [], own = banks.filter(b => b.used)[0] || null, shown = own || banks[0] || null;
  return { PR, rows, proj, shown, own, supplier: q[rid] ? String(q[rid].supplier || q[rid].payee || '').trim() : '' };
}
ZB_ACTIONS_.request_bank_set = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { payment_request_id: { type: 'string', required: true, re: /^AP-[A-Za-z0-9•-]{3,40}$/ },
    bank: { type: 'string', required: true, nonBlank: true, max: 100 }, account_name: { type: 'string', required: true, nonBlank: true, max: 150 },
    account_number: { type: 'string', required: true, nonBlank: true, max: 60 }, from_last4: { type: 'string', re: /^\d{4}$/ },
    files: Object.assign({}, ZB_BC_FILES_, { required: true, minItems: 1 }) },
  run: (r, proj) => { try { return zbBcRequestBank_(r, proj); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => zbRefusedOr_(res, () => res && res.saved && res.now && res.now.account_last4 === '•••• ' + zbBcLast4_(r.args.account_number)
    ? { ok: true, evidence: { payment_request_id: res.payment_request_id, rows: res.rows, proof: res.proof } } : { ok: false, error: 'the account did not read back' })
};
/** opt (AGENT-RESTRICTIONS-2026-12-16, R-AGT-19): dry = run every check and save nothing; proofUrl = the authorization file is
 *  already in Drive (Kiko's Approve on a request bank card); by = who saved it, for ALT ACCOUNT SAVED. */
function zbBcRequestBank_(r, proj, opt) {
  opt = opt || {};
  const a = r.args, pid = proj.id, rid = String(a.payment_request_id).trim(), no = zbDigits_(a.account_number);
  const fail = m => ({ refused: m + ' Nothing was saved.' });
  if (no.length < 6) return fail('Send the full account number (6 digits or more).');
  return locked_(() => {
    const PB = paidByRequest_();
    if (paidOf_(PB, rid).rows.length) return fail(rid + ' already has a paid transfer, so its account can\'t change.');
    let X = zbBcRequest_(pid, rid);
    if (!X.rows.length) return fail(rid + ' is not a payment request of ' + pid + '.');
    const PR = X.PR, sh = PR.sh, bankCols = PR.head.map((h, j) => h === 'bank' ? j : -1).filter(j => j >= 0);
    const cName = PR.head.indexOf('account name'), cNo = PR.head.indexOf('account number');
    if (!bankCols.length || cName < 0 || cNo < 0) return fail('The Payment Request tab has no Bank, Account Name or Account Number column.');
    if (bankCols.concat([cName, cNo]).some(c => PR.owned.has(c))) return fail('Bank details on the Payment Request tab are filled by a formula there.');
    // A repeat (the request already holds this account and its authorization) saves nothing again.
    const proofAt = PR.head.indexOf(norm_(ZB_BC_ALT_.proof));
    if (X.own && zbDigits_(X.own.no) === no && proofAt >= 0 && String(PR.v[X.rows[0] - 1][proofAt] || '').trim())
      return { saved: true, repeat: true, payment_request_id: rid, rows: X.rows.length, now: zbBcView_(X.own.bank, X.own.name, X.own.no), proof: String(PR.v[X.rows[0] - 1][proofAt]).trim() };
    const was = X.shown ? zbBcView_(X.shown.bank, X.shown.name, X.shown.no) : null;
    if (X.shown && zbBcLast4_(X.shown.no)) {   // R-GPT-LOCK1: the was-value must be what the caller read
      if (!a.from_last4) return fail(rid + ' shows an account ending ' + zbBcLast4_(X.shown.no) + '. Send from_last4 to replace it.');
      if (a.from_last4 !== zbBcLast4_(X.shown.no)) return fail(rid + ' shows an account ending ' + zbBcLast4_(X.shown.no) + ', not ' + a.from_last4 + '. Read it again.');
    }
    const fx = {}; X.rows.forEach(n => { fx[n] = sh.getRange(n, 1, 1, Math.max(PR.head.length, 1)).getFormulas()[0]; });
    if (X.rows.some(n => bankCols.concat([cName, cNo]).some(c => fx[n][c]))) return fail(rid + '\'s bank cells hold a formula.');
    if (opt.dry) return { ok: true, payment_request_id: rid, was, from_last4: X.shown ? zbBcLast4_(X.shown.no) : '', supplier: X.supplier };
    const up = opt.proofUrl ? { url: opt.proofUrl } : zbBcSaveFile_(pid, 'Payment Authorizations', a.files[0], rid + ' authorization');
    const cProof = zbBcEnsureCol_(PR, ZB_BC_ALT_.proof), cSaved = zbBcEnsureCol_(PR, ZB_BC_ALT_.saved), cConf = zbBcEnsureCol_(PR, ZB_BC_ALT_.confirmed);
    const cRid = PR.head.indexOf('request id'), saved = (opt.by || 'ChatGPT') + ', ' + zbBcDay_();
    X.rows.forEach(n => auditEdit_(sh, n));
    const put = (n, c, v) => sh.getRange(n, c + 1).setValue(v);
    X.rows.forEach(n => {
      bankCols.forEach((c, i) => put(n, c, i === 0 ? safe_(a.bank) : ''));
      put(n, cName, safe_(a.account_name)); put(n, cNo, "'" + no);
      put(n, cProof, up.url); put(n, cSaved, saved); put(n, cConf, '');
    });
    SpreadsheetApp.flush();
    // The Request ID is a formula over the row in places; a write that renumbers it is put back (editPaymentRequest's check).
    if (X.rows.some(n => String(sh.getRange(n, cRid + 1).getDisplayValue()).trim() !== rid)) {
      X.rows.forEach(n => { const old = PR.v[n - 1]; bankCols.concat([cName, cNo]).forEach(c => put(n, c, fx[n][c] || old[c])); });
      SpreadsheetApp.flush();
      return fail('That change would give ' + rid + ' a new Request ID in the sheet, so it was put back.');
    }
    X = zbBcRequest_(pid, rid);
    const now = X.own ? zbBcView_(X.own.bank, X.own.name, X.own.no) : null;
    try { logScope_('Alternate account saved', pid, '', rid + ': ' + [now && now.bank, now && now.account_last4].filter(Boolean).join(' ') + ' from ' + (opt.by || 'ChatGPT') + '; authorization ' + up.url); } catch (e) { /* logging never blocks */ }
    return { saved: true, payment_request_id: rid, rows: X.rows.length, was, now, proof: up.url, supplier: X.supplier,
      note: 'This request only. The supplier\'s own account is unchanged. Confirm the account by phone with ' + (X.supplier || 'the supplier') + ' before paying; Kiko marks it confirmed on the payment card.' };
  });
}

// payee_bank_fill (R-CBC5): fill only when bank, account name and account number are all blank.
const ZB_BC_PAYEE_ = { freelancers: { bank: 'Preferred Bank', name: 'Account Name:', no: 'Account Number' },
  suppliers: { bank: 'Bank', name: 'Account Name', no: 'AccountNumber' } };
ZB_ACTIONS_.payee_bank_fill = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { raketeer_no: { type: 'string', max: 40 }, supplier_id: { type: 'string', max: 40 },
    bank: { type: 'string', required: true, nonBlank: true, max: 100 }, account_name: { type: 'string', required: true, nonBlank: true, max: 150 },
    account_number: { type: 'string', required: true, nonBlank: true, max: 60 } },
  run: (r) => { try { return zbBcPayeeFill_(r.args); } catch (e) { const m = zbErr_(e); return { refused: /Nothing was saved\.?\s*$/.test(m) ? m : m + ' Nothing was saved.' }; } },
  check: (r, res) => zbRefusedOr_(res, () => res && res.saved && res.now && res.now.account_last4 === '•••• ' + zbBcLast4_(r.args.account_number)
    ? { ok: true, evidence: { payee: res.payee, id: res.id } } : { ok: false, error: 'the account did not read back' })
};
function zbBcPayeeFill_(a) {
  const fl = String(a.raketeer_no || '').trim(), sp = String(a.supplier_id || '').trim(), no = zbDigits_(a.account_number);
  if (!!fl === !!sp) return { refused: 'Send raketeer_no or supplier_id, not both. Nothing was saved.' };
  if (no.length < 6) return { refused: 'Send the full account number (6 digits or more). Nothing was saved.' };
  const entity = fl ? 'freelancers' : 'suppliers', H = ZB_BC_PAYEE_[entity];
  const read = () => {
    const d = getEntityData(entity), at = h => d.headers.indexOf(h), key = fl ? 'Raketeer #' : d.keyHeader, want = (fl || sp).toUpperCase();
    const row = d.rows.filter(x => String(x.values[at(key)] == null ? '' : x.values[at(key)]).trim().toUpperCase() === want)[0];
    const val = h => row && at(h) >= 0 ? String(row.values[at(h)] == null ? '' : row.values[at(h)]).trim() : '';
    return { d, row, val };
  };
  const T = read();
  if (!T.row) return { refused: (fl ? 'No freelancer with Raketeer # ' + fl : 'No supplier with Supplier ID # ' + sp) + '. Nothing was saved.' };
  if ([H.bank, H.name, H.no].some(h => T.d.headers.indexOf(h) < 0)) return { refused: 'The ' + entity + ' sheet has no bank columns. Nothing was saved.' };
  const name = T.val(T.d.nameHeader), id = fl || sp;
  const have = { bank: T.val(H.bank), name: T.val(H.name), no: T.val(H.no) };
  if (zbDigits_(have.no) === no && have.bank && have.name) return { saved: true, repeat: true, payee: name, id, now: zbBcView_(have.bank, have.name, have.no) };
  if (have.bank || have.name || have.no) return { refused: name + ' already has bank details on file (' + [zbBcView_(have.bank).bank, zbBcLast4_(have.no) ? 'ending ' + zbBcLast4_(have.no) : ''].filter(Boolean).join(', ') +
    '). The connector only fills blank ones; change an account in Canvas. Nothing was saved.' };
  const rec = {}; rec[H.bank] = String(a.bank).trim(); rec[H.name] = String(a.account_name).trim(); rec[H.no] = "'" + no;
  getConfig_(entity).requiredHeaders.forEach(h => { if (!(h in rec)) rec[h] = T.val(h); });   // saveRecord_ checks them; they keep their value
  saveRecord(entity, T.row.row, rec, name);
  const B = read(), now = zbBcView_(B.val(H.bank), B.val(H.name), B.val(H.no));
  try { logEvent('Bank details filled', 'ChatGPT', name + ' (' + id + '): ' + now.bank + ' ' + now.account_last4); } catch (e) { /* logging never blocks */ }
  return { saved: true, payee: name, id, now };
}

// collection_add (R-CBC6, R-CBC7): one PA row, Finance Desk's own save.
const ZB_BC_DAY_ = { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ };
ZB_ACTIONS_.collection_add = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { net: { type: 'number', required: true, positive: true }, wht: { type: 'number', min: 0 },
    invoice_ref: { type: 'string', max: 120 }, clearing_ref: { type: 'string', max: 120 }, clearing_date: ZB_BC_DAY_, received_date: ZB_BC_DAY_,
    status: { type: 'string', oneOf: ['Paid', 'For Clearing', 'Pending'] }, company: { type: 'string', max: 160 },
    currency: { type: 'string', oneOf: ['PHP'] }, files: ZB_BC_FILES_ },
  run: (r, proj) => { try { return zbBcCollection_(r, proj); } catch (e) {
    const m = zbErr_(e); if (/^PA row \d+ already has this payment/.test(m)) return { refused: m + '. Nothing was saved.' }; return zbGptRefusal_(e); } },
  check: (r, res) => zbRefusedOr_(res, () => res && res.saved && res.row ? { ok: true, evidence: { pa_row: res.row, url: res.url } } : { ok: false, error: 'the PA row did not read back' })
};
function zbBcCollection_(r, proj) {
  const a = r.args, pid = proj.id, p = getProjects().find(x => norm_(x.id) === norm_(pid)) || {};
  const net = Math.round(a.net * 100) / 100, wht = Math.round((a.wht || 0) * 100) / 100;
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const row = [pid, safe_(p.name || proj.name || ''), safe_(a.invoice_ref || 'NO BI'), safe_(a.clearing_ref || ''), zbBcIso_(a.clearing_date),
    (net + wht).toFixed(2), wht ? wht.toFixed(2) : '', net.toFixed(2), a.currency || 'PHP', '', '', safe_(a.company || p.account || ''),
    a.status || 'Paid', zbBcIso_(a.received_date || today)];
  const f = (a.files || [])[0];
  return locked_(() => {
    const out = appendPaRow(row);   // throws "PA row N already has this payment ..." on a repeat
    let proof = '';
    if (f) {
      const up = zbBcSaveFile_(pid, 'Collection Proofs', f, 'collection ' + (a.clearing_ref || a.invoice_ref || net.toFixed(2)));
      const S = sheet0_(TRACKER_ID, 'PA'), c = zbBcEnsureCol_(S, 'PROOF');
      S.sh.getRange(out.row, c + 1).setValue(up.url); proof = up.url;
    }
    SpreadsheetApp.flush();
    const back = book_(TRACKER_ID).getSheetByName('PA').getRange(out.row, 1, 1, 14).getDisplayValues()[0];
    const ok = String(back[0]).trim() === pid && Math.abs(num_(back[7]) - net) < 0.005;
    try { logEvent('Collection added', 'ChatGPT', pid + ': net ' + net.toFixed(2) + ', PA row ' + out.row + (proof ? ', proof ' + proof : '')); } catch (e) { /* logging never blocks */ }
    return ok ? { saved: true, row: out.row, url: out.url, proof, project_id: pid, gross: (net + wht).toFixed(2), wht: wht.toFixed(2), net: net.toFixed(2), status: row[12] }
      : { saved: false, row: out.row, error: 'PA row ' + out.row + ' reads back differently' };
  });
}
ZB_GPT_ACTIONS_.push('request_bank_set', 'payee_bank_fill', 'collection_add');
ZB_GPT_ONLY_.push('request_bank_set', 'payee_bank_fill', 'collection_add');   // R-CBC8: never through a signed Cue call

/* CR-N8N-2026-12-08 (Kiko 8 Dec 2026 06:17:44Z "Enable n8n to invoke the existing CR generation function, validate collection
 * eligibility and update the PA tab with the generated document"; answers 06:22:34Z "n8n and ChatGPT / if i requested / as long
 * as CE is confirmed / still create"; 06:23:01Z card: CE confirmed = the project has an Active CE). Rules R-CRN-1 to R-CRN-4.
 * collection_receipt_make makes the collection receipt for one PA row with Finance's own maker (crMake_, Code.gs), so the Doc,
 * the PDF, the Admin › Collection Receipts filing and the PA columns CR NUMBER / CR PDF / CR DOC / CR MADE are the same as the
 * Make collection receipt button. The fields are filled the way that button fills them (Playbook.html crDefaults).
 * - R-CRN-1: open to the ChatGPT door (ChatGPT and n8n), never to Cue's signed calls.
 * - R-CRN-2: the only eligibility rule is an Active CE on the project; without one nothing is made.
 * - R-CRN-3: anything else missing (PA not Paid, no matching BI, blank receipt fields) does not stop it; it comes back in `gaps`.
 * - R-CRN-4: a PA row that already has a receipt is refused; making it again stays Kiko's, in Finance.
 * The maker's own checks still apply (receipt number, gross payment, registered name, the row unchanged, a number used by
 * another invoice). Called only when Kiko asks (guide); nothing here runs on a schedule. */
const ZB_CRN_MON_ = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const zbCrnLong_ = iso => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? ZB_CRN_MON_[+m[2] - 1] + ' ' + (+m[3]) + ', ' + m[1] : ''; };
const zbCrnPad_ = s => /^\d{1,3}$/.test(String(s || '')) ? ('000' + s).slice(-4) : String(s || '');
const zbCrnFirst_ = v => String(v || '').split(/\r?\n/).map(x => x.trim()).find(Boolean) || '';
const zbCrnR2_ = n => Math.round((Number(n) || 0) * 100) / 100;

/** Everything the receipt needs for one PA row, filled as Finance's form fills it. */
function zbCrnPrep_(r, pid) {
  const sh = book_(TRACKER_ID).getSheetByName('PA');
  if (!sh) throw new Error('The PA tab was not found in the 2026 Project Tracker. Nothing was saved.');
  if (!(r > 1) || r > sh.getLastRow()) throw new Error('PA row ' + r + ' does not exist. Nothing was saved.');
  const w = sh.getLastColumn(), head = sh.getRange(1, 1, 1, w).getDisplayValues()[0].map(h => String(h).trim().toLowerCase());
  const row = sh.getRange(r, 1, 1, w).getDisplayValues()[0], pa = h => { const i = head.indexOf(h); return i < 0 ? '' : zbPayTxt_(row[i]); };
  const rowPid = String(row[0]).trim();
  if (norm_(rowPid) !== norm_(pid)) throw new Error('PA row ' + r + ' is for ' + (rowPid || 'no project') + ', not ' + pid + '. Nothing was saved.');
  if (pa('cr number')) throw new Error('PA row ' + r + ' already has collection receipt ' + pa('cr number') + ' (' + pa('cr pdf') + '). Making it again is done in Finance. Nothing was saved.');
  const ref = pa('invoice reference'), gross = zbPayNum_(pa('gross amount')), net = zbPayNum_(pa('net amount paid')), wht = zbPayNum_(pa('wht')) || 0;
  const paid = gross != null && net != null ? Math.min(gross, net) : (net != null ? net : (gross || 0));
  // The BI the payment is on: Finance's own match (Playbook.html derive; zbPayBills_ here).
  const B = table_(TRACKER_ID, 'BI'), g = (x, n) => { const i = col_(B, n); return i < 0 ? '' : zbPayTxt_(x[i]); };
  const bis = (B.missing ? [] : B.rows).filter(x => g(x, 'bi number'));
  const noBi = /^(no\s*(bi|invoice)|soa\b.*)$/i.test(ref), c = noBi ? [] : bis.filter(x => zbPayRef_(g(x, 'bi number')) === zbPayRef_(ref));
  let bi = c.filter(x => g(x, 'project id') === rowPid)[0] || (c.length === 1 ? c[0] : null);
  if (!bi && !noBi) { const same = bis.filter(x => g(x, 'project id') === rowPid); if (same.length === 1) bi = same[0]; }
  const p = (getProjects() || []).find(x => norm_(x.id) === norm_(rowPid)) || {};
  // No invoice: the account's latest invoice gives the registered name, address and TIN (as Finance does).
  const src = bi || bis.filter(x => p.account && g(x, 'account') === p.account && (g(x, 'company name') || g(x, 'billed legal name')))
    .sort((m, n) => String(zbPayDay_(g(n, 'date submitted'))).localeCompare(String(zbPayDay_(g(m, 'date submitted')))))[0] || null;
  const billed = src && g(src, 'billed legal name');
  let no = bi ? zbCrnPad_(g(bi, 'bi number')) : '';
  if (!no && /^\d+$/.test(ref)) no = zbCrnPad_(ref);
  const f = { no, date: zbPayDay_(pa('clearing date') || pa('received date')), ref: pa('clearing reference'),
    client: src ? zbCrnFirst_(g(src, 'billed contact') || g(src, 'client')) : zbCrnFirst_(p.contact),
    legal: src ? (billed || g(src, 'company name')) : (pa('company') || p.account || ''),
    addr: src ? (billed ? g(src, 'billed address') : g(src, 'address')) : '', tin: src ? (billed ? g(src, 'billed tin') : g(src, 'tin')) : '',
    event: (bi && g(bi, 'project name')) || p.name || pa('project name'), eventDate: zbCrnLong_(zbPayDay_((bi && g(bi, 'event date')) || p.date)),
    po: bi ? g(bi, 'po no') : '', gross: zbCrnR2_(paid + wht), wht: zbCrnR2_(wht), inv: bi ? g(bi, 'bi number') : (noBi ? '' : ref) };
  const NAMES = { no: 'Receipt number', date: 'Payment date', ref: 'Reference', client: 'Client', legal: 'Registered name', addr: 'Business address',
    tin: 'TIN', event: 'Event', eventDate: 'Event date', po: 'Purchase order', inv: 'Invoice reference' };
  const gaps = [];
  if (!/^paid/i.test(pa('status'))) gaps.push('PA status is ' + (pa('status') || 'blank') + ', not Paid');
  if (!bi) gaps.push(noBi ? 'the payment is marked NO BI' : 'no BI row matches invoice reference ' + (ref || '(blank)'));
  const blank = Object.keys(NAMES).filter(k => !String(f[k] == null ? '' : f[k]).trim()).map(k => NAMES[k]);
  if (blank.length) gaps.push('blank on the receipt: ' + blank.join(', '));
  return { f, gaps, snap: { pid: rowPid, net: pa('net amount paid'), clr: pa('clearing reference') } };
}

ZB_ACTIONS_.collection_receipt_make = {
  kind: 'write', needsProject: true, retrySafe: true,   // a repeat finds the receipt on the row and is refused (R-CRN-4)
  schema: { pa_row: { type: 'number', required: true, positive: true } },
  run: (r, proj) => { try { return zbCrnMake_(r, proj); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => zbRefusedOr_(res, () => res && res.saved && res.receipt_no ? { ok: true, evidence: { pa_row: res.pa_row, receipt_no: res.receipt_no, pdf: res.pdf } }
    : { ok: false, error: 'the receipt did not read back on the PA row' })
};
function zbCrnMake_(r, proj) {
  const pid = proj.id, row = Math.floor(Number(r.args.pa_row));
  const ce = getCheckCe(pid);   // R-CRN-2
  if (!ce || !ce.ceNo) throw new Error(pid + ' has no Active CE, so no collection receipt was made. Nothing was saved.');
  const P = zbCrnPrep_(row, pid), via = /^gpt:/.test(String(r.task_id || '')) ? 'ChatGPT door' : 'bridge';
  let out;
  try { out = crMake_(row, P.snap, P.f, { via }); }
  catch (e) { throw new Error(zbErr_(e).replace(/\.?\s*(Nothing was (made|saved)\.?)?\s*$/, '') + '. Nothing was saved.'); }
  const sh = book_(TRACKER_ID).getSheetByName('PA'), cn = crCol_(sh, CR_.cols[0], false);
  const back = cn < 0 ? '' : String(sh.getRange(row, cn + 1).getDisplayValue()).trim();
  return { saved: crKey_(back) === crKey_(out.no), pa_row: row, project_id: pid, active_ce: ce.ceNo, receipt_no: out.no, pdf: out.pdf, doc: out.doc,
    made: out.made, folder: out.folderUrl, gross: P.f.gross.toFixed(2), wht: P.f.wht.toFixed(2), net: zbCrnR2_(P.f.gross - P.f.wht).toFixed(2), gaps: P.gaps };
}
ZB_GPT_ACTIONS_.push('collection_receipt_make');
ZB_GPT_ONLY_.push('collection_receipt_make');   // R-CRN-1: never through a signed Cue call

(function () {   // save_ce_requirements: optional from per line
  const a = ZB_ACTIONS_.save_ce_requirements, item = a.schema.lines.items, set = item.set.fields, from = {};
  Object.keys(set).forEach(k => { from[k] = set[k].type === 'number' ? { type: 'number', clearable: true } : { type: 'string', max: set[k].max }; });
  item.from = { type: 'object', minKeys: 1, fields: from };
  const run0 = a.run, check0 = a.check;
  a.run = (r, proj, prior) => {
    const lines = (r.args.lines || []).filter(l => l.from);
    if (lines.length && !(prior && prior.lines && prior.lines.ok)) {
      const stale = zbCeStale_(r.project_id, lines);
      if (stale.length) return { refused: stale.join('; ') + '. Read ce_lines again. Nothing was saved.' };
    }
    return run0(r, proj, prior); };
  a.check = (r, res, prior) => res && res.refused ? { ok: false, rejected: true, error: res.refused } : check0(r, res, prior);
})();
/** Lines whose cells no longer hold what the caller read (from). A field that already holds its new value (set) is a retry, not stale. */
function zbCeStale_(pid, lines) {
  const R = table_(SRC.SCOPES, 'Requirements'), mine = by_(R, 'project id', pid), ic = col_(R, 'requirement id'), out = [];
  const txt = v => String(v == null ? '' : v).replace(/\r/g, '').trim();
  const same = (x, y) => { x = txt(x); y = txt(y); if (x === y) return true; const nx = Number(x.replace(/[,₱\s]/g, '')), ny = Number(y.replace(/[,₱\s]/g, ''));
    return x !== '' && y !== '' && isFinite(nx) && isFinite(ny) && Math.abs(nx - ny) < 0.005; };
  lines.forEach(l => {
    const row = R.rows.find(x => mine(x) && txt(x[ic]) === l.reqId);
    if (!row) { out.push(l.reqId + ' is not a CE line of this project'); return; }
    Object.keys(l.from).forEach(k => { const c = col_(R, k); if (c < 0) return;
      if (l.set && Object.prototype.hasOwnProperty.call(l.set, k) && same(row[c], l.set[k])) return;
      const cut = { description: 600, category: 200, 'ce section': 50 }[k];   // ce_lines gives these cut to this length
      if (!(cut ? txt(row[c]).slice(0, cut) === txt(l.from[k]).slice(0, cut) : same(row[c], l.from[k]))) out.push(l.reqId + ' ' + k + ' is now ' + (txt(row[c]) || 'blank')); });
  });
  return out;
}

(function () {   // rfp_log: project_id optional, supplier and since filters
  const a = ZB_ACTIONS_.rfp_log;
  a.schema = { project_id: { type: 'string', re: ZB_PID_RE_ }, scope_id: { type: 'string', max: 40 },
    supplier: { type: 'string', max: 150 }, since: ZB_CRM_DAY_, thread_ids: { type: 'array', minItems: 1, maxItems: 50 } };   // RFQ-LINK-2026-11-18
  a.run = (r) => r.args.project_id && !r.args.supplier && !r.args.since && !r.args.thread_ids ? agdRfpLog_(r.args) : agdRfpFind_(r.args);
})();

/* CONNECTOR-REPORTS-2026-11-18 (Kiko 18 Nov 2026 12:39:46Z, seven connector and reporting items; scope and design approved on the
 * decision card "Yes, items 1 to 7" 12:47:09Z; crew report details: Kiko 12:46:34Z, decision card "Seven, with email" 12:49:32Z;
 * scope: project files connector-reporting-asks/scope.md; card connector-reporting-reads). Five reads, all read only, both keys:
 * - finance_daily_totals: per project and calendar date (Manila), the amount requested (requests filed that day) and the amount
 *   transferred (Paid Transfers rows dated that day; a return row is negative, so returns are netted out).
 * - paid_request_details: per paid request of a project, the payee, supplier and Business Legal Name, and each Paid transfer with
 *   bank, account name, account number masked to its last 4, confirmation number, date, amount and proof link, plus the receipt:
 *   invoice number, invoice amount, invoice link and receipt / liquidation link.
 * - requirement_financials: per requirement, the Expenses Summary numbers (Canvas.html expReqSummary): Contract Value (CE value),
 *   Planned (awarded quotes), Requested, Paid, Unpaid and Not yet requested, with the project total.
 * - crew_registration_gaps: crew on a project's Resources who are not Registered: not in the Rocketeer Database, or listed with a
 *   blank among the seven details (the six of the Registered check plus email). Names only, never a value.
 * finance_unsigned_docs gains each document's type (crew or supplier), and supplier_lookup gains date_added and date_accredited
 * (blank = unknown), which saveRecord_ now stamps (SUP-DATES-2026-11-18 in Code.gs). */
const zbR2_ = v => Math.round((Number(v) || 0) * 100) / 100;
const zbMaskAcct_ = v => { const d = zbDigits_(v); return d ? '••••' + d.slice(-4) : ''; };
function zbFinDaily_(pid) {
  const want = String(pid || '').trim(), P = {};
  const proj = q => P[q.pid] || (P[q.pid] = { project_id: q.pid, project: q.project || q.pid, requested: 0, transferred: 0, days: {} });
  const day = (o, d) => o.days[d] || (o.days[d] = { date: d, requested: 0, requests: 0, transferred: 0, transfers: 0 });
  financeData().requests.filter(q => q.pid && (!want || norm_(q.pid) === norm_(want))).forEach(q => {
    const o = proj(q), d = adYmd_(q.at) || 'no date', x = day(o, d);
    x.requested += Number(q.amount) || 0; x.requests++; o.requested += Number(q.amount) || 0;
    (q.transfers || []).filter(t => t.paid && Number(t.amount)).forEach(t => {
      const y = day(o, adYmd_(t.date) || 'no date'); y.transferred += Number(t.amount); y.transfers++; o.transferred += Number(t.amount); });
  });
  const projects = Object.keys(P).map(k => { const o = P[k];
    return { project_id: o.project_id, project: o.project, requested: zbR2_(o.requested), transferred: zbR2_(o.transferred),
      days: Object.keys(o.days).sort().map(d => { const x = o.days[d]; return { date: d, requested: zbR2_(x.requested), requests: x.requests,
        transferred: zbR2_(x.transferred), transfers: x.transfers }; }) }; })
    .sort((a, b) => String(a.project).localeCompare(String(b.project)));
  return { project_id: want, dates: 'yyyy-MM-dd, Manila; requested = requests filed that day; transferred = Paid transfers that day, returns netted',
    projects: projects };
}
function zbPaidDetails_(pid, only) {
  const pr = table_(SRC.SCOPES, 'Payment Request'), xf = table_(SRC.SCOPES, 'Transfers');
  const at = (t, r, n) => { const i = col_(t, n); return i < 0 ? '' : arCell_(r[i]); };
  const R = {}, order = [];
  pr.rows.forEach(r => { if (norm_(at(pr, r, 'project id')) !== norm_(pid)) return;
    const id = at(pr, r, 'request id').toUpperCase(); if (!id || R[id] || (only && id !== only)) return;
    R[id] = { request_id: id, payee: at(pr, r, 'payee'), supplier: at(pr, r, "supplier's name"), legal_name: at(pr, r, 'business legal name'), transfers: [] };
    order.push(id); });
  const rows = [];
  xf.rows.forEach((r, i) => { const id = at(xf, r, 'request id').toUpperCase(); if (R[id] && norm_(at(xf, r, 'status')) === 'paid') rows.push({ id, r, row: xf.rowNums[i] }); });
  const nums = rows.map(x => x.row), L = h => col_(xf, h) < 0 ? {} : finLinks_('Transfers', h, nums, xf);
  const proof = L('proof of transfer'), inv = L('invoice'), rec = L('receipt / liquidation');
  const link = (M, x, h) => { const l = (M[x.row] || []).find(y => y && y.url); if (l) return l.url; const t = at(xf, x.r, h); return /^https?:\/\//i.test(t) ? t : ''; };
  rows.forEach(x => { const t = h => at(xf, x.r, h);
    R[x.id].transfers.push({ date: adYmd_(t('payment date')) || t('payment date'), amount: zbR2_(sNum_(t('paid amount'))), bank: t('bank'),
      account_name: t('account name'), account_number: zbMaskAcct_(t('account number')), confirmation: t('confirmation number'),
      proof: link(proof, x, 'proof of transfer') || (norm_(t('proof of transfer')) === 'cash' ? 'Cash' : ''),
      receipt: { invoice_number: t('invoice number'), invoice_amount: t('invoice amount') === '' ? '' : zbR2_(sNum_(t('invoice amount'))),
        invoice: link(inv, x, 'invoice'), receipt: link(rec, x, 'receipt / liquidation') } }); });
  const requests = order.map(id => R[id]).filter(q => q.transfers.length);
  if (only && !requests.length) return { refused: only + ' has no Paid transfer on this project yet.' };
  return { project_id: pid, account_numbers: 'last 4 digits only', requests: requests };
}
/* Same maths as Canvas.html expReqSummary / compute / scopeFacts (EXP-SUMMARY-REQ-2026-11-07, PAYABLES-OWED-2026-11-07): Planned
 * = the scope's awarded quotes (an In House card's Inrush entry counts as awarded; an In House Manpower card with no award counts
 * every quote with an amount); Requested = its payment request lines; Unpaid = each line's amount less its share of the paid
 * transfers; Paid = Requested - Unpaid; Not yet requested = Planned - Requested, never below 0. Requests with no scope are their
 * own row. Change one, change both. */
function zbReqFin_(pid) {
  ZB_KEEP_CE_ = true; let p; try { p = getProject(pid, ['scopes']); } finally { ZB_KEEP_CE_ = false; }
  const low = s => String(s == null ? '' : s).trim().toLowerCase(), num = v => num_(v);
  const yes = s => ['true', 'yes', 'y', '1', '✓', 'paid', 'done', 'complete', 'completed'].indexOf(low(s)) >= 0;
  const inHouse = s => low(s.execution).replace(/[\s-]+/g, '') === 'inhouse', hasAmt = e => String(e.amount == null ? '' : e.amount).trim() !== '';
  const reqAmt = {}, paidAmt = {}, PB = p.paidByRequest || {};
  (p.payments || []).forEach(r => { const id = r['request id'] || '(no id)'; reqAmt[id] = (reqAmt[id] || 0) + num(r.amount); });
  const txIds = {}; (p.transfers || []).forEach(x => { if (x['request id']) txIds[x['request id']] = 1; });
  Object.keys(txIds).forEach(id => { paidAmt[id] = id in PB ? num(PB[id]) : (p.transfers || []).filter(x => x['request id'] === id && low(x.status) === 'paid').reduce((a, x) => a + num(x['paid amount']), 0); });
  const rowLeft = r => { const id = r['request id'], amt = num(r.amount), req = reqAmt[id || '(no id)'] || 0, pd = id ? paidAmt[id] || 0 : 0;
    return Math.max(0, pd > 0 && req > 0 ? amt - amt * Math.min(1, pd / req) : amt); };
  const fig = (planned, reqs) => { const requested = reqs.reduce((a, r) => a + num(r.amount), 0), unpaid = reqs.reduce((a, r) => a + rowLeft(r), 0);
    return { n: reqs.length, planned: planned, requested: requested, paid: requested - unpaid, unpaid: unpaid, left: Math.max(0, planned - requested) }; };
  const add = (a, b) => ({ n: a.n + b.n, planned: a.planned + b.planned, requested: a.requested + b.requested, paid: a.paid + b.paid, unpaid: a.unpaid + b.unpaid, left: a.left + b.left });
  const zero = { n: 0, planned: 0, requested: 0, paid: 0, unpaid: 0, left: 0 }, bySlot = {};
  (p.entries || []).forEach(e => { (bySlot[e['scope id']] = bySlot[e['scope id']] || []).push(e); });
  const scopes = (p.scopes || []).filter(s => s['scope id']).map(s => { const ents = bySlot[s['scope id']] || [];
    const mix = inHouse(s) && /manpower/i.test(String(s['expense type'] || '')) && !ents.some(e => yes(e.awarded)) && ents.some(hasAmt);
    const won = mix ? ents.filter(hasAmt) : ents.filter(e => yes(e.awarded) || (inHouse(s) && low(String(e.supplier || '').replace(/\s+/g, ' ')) === 'inrush'));
    return { s: s, v: fig(won.reduce((a, e) => a + num(e.amount), 0), (p.payments || []).filter(r => r['scope id'] === s['scope id'])) }; });
  const ids = (p.requirements || []).map(r => r['requirement id']).filter(Boolean);
  const out = (p.requirements || []).filter(r => r['requirement id']).map(r => { const items = scopes.filter(x => x.s['requirement id'] === r['requirement id']);
    const ce = String(r['unit price'] == null ? '' : r['unit price']).trim() === '' ? null : num(r['unit price']);
    return { requirement_id: r['requirement id'], requirement: r.category || r['requirement id'], ce: ce, scopes: items.length, v: items.reduce((a, x) => add(a, x.v), zero) }; });
  const loose = scopes.filter(x => ids.indexOf(x.s['requirement id']) < 0);
  if (loose.length) out.push({ requirement_id: '', requirement: 'No requirement', ce: null, scopes: loose.length, v: loose.reduce((a, x) => add(a, x.v), zero) });
  const noScope = (p.payments || []).filter(r => !r['scope id']);
  if (noScope.length) { const v = fig(0, noScope); v.left = 0; out.push({ requirement_id: '', requirement: 'No scope card', ce: null, scopes: 0, v: v }); }
  const view = o => ({ requirement_id: o.requirement_id, requirement: o.requirement, scopes: o.scopes, request_lines: o.v.n,
    contract_value: o.ce == null ? '' : zbR2_(o.ce), planned: zbR2_(o.v.planned), requested: zbR2_(o.v.requested), not_yet_requested: zbR2_(o.v.left),
    paid: zbR2_(o.v.paid), unpaid: zbR2_(o.v.unpaid) });
  const tot = out.reduce((a, o) => add(a, o.v), zero), ceTot = out.reduce((a, o) => a + (o.ce || 0), 0);
  return { project_id: pid, money: 'PHP; contract_value = the CE value (blank = no CE value); spent = paid', requirements: out.map(view),
    total: view({ requirement_id: '', requirement: 'Total', scopes: scopes.length, ce: ceTot, v: tot }) };
}
/* Crew registration gaps: the Registered check of AutoDocs.gs (adReg_, AD_REG_: Raketeer #, mobile, address, bank, account name,
 * account number) plus email (Kiko's decision card 12:49:32Z), per person on the Resources of active projects (or one project).
 * The crew-email "Registered" line itself is unchanged. A name the Rocketeer Database can't tell apart is listed as two matches. */
const zbCrewReg_ = () => AD_REG_.slice(0, 2).concat([['email', 'email']], AD_REG_.slice(2));   // a function: AutoDocs.gs may load after this file
function zbCrewGaps_(pid) {
  const want = String(pid || '').trim(), P = {}, q = fsaQry_(), seen = {}, out = [], REG = zbCrewReg_();
  getProjectsAll_().forEach(p => { P[norm_(p.id)] = p; });
  const T = table_(SRC.TRI, 'Resource'), iP = col_(T, 'project id'), iR = col_(T, 'resource'), iRole = col_(T, 'role');
  if (iP < 0 || iR < 0) return { project_id: want, checked: 0, people: [] };
  let checked = 0;
  T.rows.forEach(r => { const p = P[norm_(r[iP])];
    if (!p || (want ? norm_(p.id) !== norm_(want) : !ciActive_(p)) || (iRole >= 0 && FSA_SKIP_ROLE_.test(String(r[iRole] || '').trim()))) return;
    splitResources_(r[iR]).forEach(name => { name = String(name || '').trim().replace(/\s+/g, ' ');
      const k = norm_(p.id) + '|' + normName_(name); if (!name || seen[k]) return; seen[k] = 1; checked++;
      const m = fsaPerson_(name, q), row = { project_id: p.id, project: p.name || p.id, name: name };
      if (m.many) out.push(Object.assign(row, { registered: false, status: 'Two matches', missing: [], note: 'More than one person in the Rocketeer Database fits this name. Check by hand.' }));
      else if (!m.p) out.push(Object.assign(row, { registered: false, status: 'Not registered', missing: [] }));
      else { const miss = REG.filter(f => adRegBlank_(m.p[f[0]])).map(f => f[1]);
        if (miss.length) out.push(Object.assign(row, { registered: false, status: 'Incomplete details', missing: miss })); } }); });
  out.sort((a, b) => String(a.project).localeCompare(String(b.project)) || String(a.name).localeCompare(String(b.name)));
  return { project_id: want, details_checked: REG.map(f => f[1]), checked: checked, not_registered: out.filter(x => x.status === 'Not registered').length,
    incomplete: out.filter(x => x.status === 'Incomplete details').length, people: out };
}
ZB_ACTIONS_.finance_daily_totals = { kind: 'read', needsProject: false, schema: { project_id: { type: 'string', re: ZB_PID_RE_ } },
  run: (r) => zbFinDaily_((r.args || {}).project_id || r.project_id) };
ZB_ACTIONS_.paid_request_details = { kind: 'read', needsProject: true, schema: { request_id: { type: 'string', re: /^AP-[A-Za-z0-9-]{3,40}$/ } },
  run: (r) => zbPaidDetails_(r.project_id, String((r.args || {}).request_id || '').trim().toUpperCase()) };
ZB_ACTIONS_.requirement_financials = { kind: 'read', needsProject: true, schema: {}, run: (r) => zbReqFin_(r.project_id) };
ZB_ACTIONS_.crew_registration_gaps = { kind: 'read', needsProject: false, schema: { project_id: { type: 'string', re: ZB_PID_RE_ } },
  run: (r) => zbCrewGaps_((r.args || {}).project_id || r.project_id) };
ZB_GPT_ACTIONS_.push('finance_daily_totals', 'paid_request_details', 'requirement_financials', 'crew_registration_gaps');

/* BIR-DOOR-2026-12-08 (Kiko 8 Dec 2026 06:17:53Z "Expose addBirDoc, updateBirRead and birDocs through MCP"; answers 06:23:30Z
 * "1. A 2. AA"; thread "Expose BIR documents through MCP"; rules R-BIR-D1 to R-BIR-D3, ADR-0281).
 * Finance > Taxes (BIR Documents) on the ChatGPT door, through the same functions the Taxes page calls, so every save keeps the
 * page's own checks, lock, audit row and Drive filing (rows: Canvas Workspace Activity > Taxes; files: Business Docs > BIR
 * Payments > "BSE <form> <year>").
 *   bir_docs  (read)  birDocs(year): the year's returns and 2307 / 2306 rows. Open to the ChatGPT key and the read-only key (1A).
 *   bir_add   (write) addBirDoc: a new 2307 / 2306 row, with its file when one is sent (2A). Full key only.
 *   bir_read  (write) updateBirRead(row_key): Canvas reads one row's files again and saves what they say. Full key only.
 * R-BIR-D1: Taxes stays Business Lead only in Canvas; BIR_DOOR_ opens it for these three door calls only.
 * R-BIR-D2: ChatGPT door only, never a signed Cue call (ZB_GPT_ONLY_).
 * R-BIR-D3: bir_docs opens to the ChatGPT key and the read-only key; bir_add and bir_read need the full ChatGPT key. */
function zbBirRun_(fn) { BIR_DOOR_ = true; try { return fn(); } finally { BIR_DOOR_ = false; } }
// The answer for ChatGPT: no signed-in email, and the reader's raw JSON kept (it holds the amounts it read).
function zbBirView_(d) { const o = Object.assign({}, d); delete o.me; delete o.mark; delete o.pid; return o; }
const ZB_BIR_KEY_RE_ = /^((1702Q|1702|2551Q)\|\d{4}( Q[1-4])?|x-[a-z0-9]{4,20}|d-[\w-]{20,80})$/;
ZB_ACTIONS_.bir_docs = {
  kind: 'read', needsProject: false,
  schema: { year: { type: 'number', min: 2026, max: 2100 } },
  run: (r) => { try { return zbBirRun_(() => zbBirView_(birDocs(r.args.year))); } catch (e) { return { refused: zbErr_(e) }; } }
};
ZB_ACTIONS_.bir_add = {
  kind: 'write', needsProject: false, retrySafe: false,   // a retry after an unknown result could add the row twice: manual review
  schema: { form: { type: 'string', required: true, oneOf: ['2307', '2306'] }, period: { type: 'string', required: true, re: /^\d{4} Q[1-4]$/ },
    client: { type: 'string', required: true, nonBlank: true, max: 160 }, amount: { type: 'number', required: true, min: 0 },
    notes: { type: 'string', max: 1000 }, files: Object.assign({}, ZB_BC_FILES_, { maxItems: 3 }) },
  run: (r) => { try { return zbBirAdd_(r.args); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => zbRefusedOr_(res, () => res && res.saved && res.key ? { ok: true, evidence: { key: res.key, files: (res.row && res.row.files || []).map(f => f.url) } }
    : { ok: false, error: 'the new row did not read back' })
};
function zbBirAdd_(a) {
  return zbBirRun_(() => {
    const before = birSaved_();
    const file = (a.files || []).map(f => ({ name: f.name, mime: f.mime, base64: f.data }));
    const d = addBirDoc({ form: a.form, period: a.period, client: a.client, amount: a.amount, notes: a.notes || '', file: file.length ? file : undefined });
    const after = birSaved_(), key = Object.keys(after).filter(k => !before[k] && /^x-/.test(k))[0] || '';
    const row = key ? (d.certs || []).filter(c => c.key === key)[0] || null : null;
    try { logEvent('BIR certificate added', 'ChatGPT', a.form + ' ' + a.period + ' ' + a.client + ': ' + key); } catch (e) { /* logging never blocks */ }
    return key && row ? { saved: true, key, row, year: d.year } : { saved: false, error: 'The new row did not read back.' };
  });
}
ZB_ACTIONS_.bir_read = {
  kind: 'write', needsProject: false, retrySafe: true,   // reading again only saves what the files say; a repeat is harmless
  schema: { row_key: { type: 'string', required: true, re: ZB_BIR_KEY_RE_ } },   // not "key": that word is the door key
  run: (r) => { try { return zbBirReadRow_(String(r.args.row_key)); } catch (e) { const m = zbErr_(e); return { refused: /Nothing was (saved|changed)\.?\s*$/.test(m) ? m : m + ' Nothing was saved.' }; } },
  check: (r, res) => zbRefusedOr_(res, () => res && res.saved && res.row ? { ok: true, evidence: { key: res.key } } : { ok: false, error: 'the row did not read back' })
};
function zbBirReadRow_(key) {
  return zbBirRun_(() => {
    const d = updateBirRead(key);
    const row = (d.returns || []).concat(d.certs || []).filter(x => x.key === key)[0] || null;
    const out = { saved: !!row, key, row, year: d.year };
    // A scanned PDF Drive could not read: the Taxes page reads it page by page; ChatGPT can't, so it says so.
    if ((d.scan || []).length) out.note = (d.scan || []).length + ' scanned file(s) need the Taxes page to read them page by page. Open Finance > Taxes once to finish.';
    return out;
  });
}
ZB_GPT_ACTIONS_.push('bir_docs', 'bir_add', 'bir_read');
ZB_GPT_ONLY_.push('bir_docs', 'bir_add', 'bir_read');   // R-BIR-D2

/* GPT-CREW-ACCESS-2026-12-08 (Kiko 8 Dec 2026 06:27Z "Identify and expose the Canvas functions responsible for granting and
 * revoking project access. so agent can provide"; decision card 06:29:38Z "A. Crew site access only"). Card agent-crew-access.
 * Agents check, give and remove a freelancer's Canvas Client (crew site) sign-in through Support Desk's own functions
 * (freelancerAccessState, giveFreelancerAccess, removeFreelancerAccess). Giving sends the usual invite email and text, exactly as
 * the Support Desk button does. Staff roles, Guest accounts and client site access stay manual (Kiko's card, options B and C
 * not chosen). ChatGPT key only, never a signed Cue call. A repeat (access already given, or already off) changes nothing and
 * sends nothing again, so a retry never emails the crew twice. */
const zbCrewAccessView_ = (o, name, id) => ({ email: o.email, name: name || '', raketeer_no: id || '', given: !!o.given, off: !!o.off,
  invited: o.invited || '', first_visit: o.firstVisit || '' });
function zbCrewAccessWho_(email) {
  const e = flAccessEmail_(email), fr = profileFreelancer_(e);
  return { e, fr, name: fr ? properName_(fr.name) : '', id: fr ? fr.id : '' };
}
ZB_ACTIONS_.crew_access = {
  kind: 'read', needsProject: false,
  schema: { email: { type: 'string', required: true, nonBlank: true, max: 200 } },
  run: (r) => { const w = zbCrewAccessWho_(r.args.email);
    return Object.assign(zbCrewAccessView_(freelancerAccessState(w.e), w.name, w.id), { on_freelancers: !!w.fr }); }
};
ZB_ACTIONS_.crew_access_give = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, email: { type: 'string', required: true, nonBlank: true, max: 200 } },
  run: (r) => { try {
    const w = zbCrewAccessWho_(r.args.email);
    if (!w.fr) return { refused: w.e + ' is not on any Freelancers row. Add it as their Email Address first (freelancer_edit). Nothing was sent.' };
    const before = freelancerAccessState(w.e);
    if (before.given) return { saved: true, repeat: true, sent: false, access: zbCrewAccessView_(before, w.name, w.id) };
    const after = giveFreelancerAccess(w.e);
    return { saved: true, sent: true, access: zbCrewAccessView_(after, w.name, w.id) };
  } catch (e) { const m = zbErr_(e); return { refused: /Nothing was (saved|sent)\.?\s*$/.test(m) ? m : m + ' Nothing was saved.' }; } },
  check: (r, res) => zbRefusedOr_(res, () => res.access && res.access.given ? { ok: true, evidence: { email: res.access.email } }
    : { ok: false, error: 'read back: access is not on' })
};
ZB_ACTIONS_.crew_access_remove = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { request_id: ZB_CRM_RID_, email: { type: 'string', required: true, nonBlank: true, max: 200 } },
  run: (r) => { try {
    const w = zbCrewAccessWho_(r.args.email), before = freelancerAccessState(w.e);
    if (!before.given) return { saved: true, repeat: true, access: zbCrewAccessView_(before, w.name, w.id) };
    const after = removeFreelancerAccess(w.e);
    return { saved: true, access: zbCrewAccessView_(after, w.name, w.id) };
  } catch (e) { const m = zbErr_(e); return { refused: /Nothing was saved\.?\s*$/.test(m) ? m : m + ' Nothing was saved.' }; } },
  check: (r, res) => zbRefusedOr_(res, () => res.access && !res.access.given ? { ok: true, evidence: { email: res.access.email } }
    : { ok: false, error: 'read back: access is still on' })
};
ZB_GPT_ACTIONS_.push('crew_access', 'crew_access_give', 'crew_access_remove');
ZB_GPT_ONLY_.push('crew_access', 'crew_access_give', 'crew_access_remove');   // never through a signed Cue call

/* ES-DOOR-SAVES-2026-12-12 (Kiko 12 Dec 2026 4:34 AM Manila, "Lets update mcp", then 4:38 AM "A. Edit mcp"; Decisions Log
 * BSE-M-1515 (4): the Event Specialist may update from an email "event manpower, event manpower rate, ... checklist").
 * Two door saves for the n8n Event Specialist and ChatGPT, through the page's own saves, each line read back by its full key.
 * Dot's review (DB-0018, MSG-0005) shaped the guards:
 *  - manpower_save: one Manpower card's people link (pick), per-event rates on Resources and each person's role, through
 *    updateManpowerEntry. Only rows of that card (Area = the card's Scope ID): the card's own Complete, Paid and payment-request
 *    locks then cover every row it changes. A people link may only add names: the native save deletes the Resources rows of
 *    anyone taken off the list, and deleting stays with Kiko (BSE-M-1516). Rates and roles are checked against `from` before
 *    the save (the native save lets the last one win); a value already at `to` is skipped. Not retry safe: an attempt with no
 *    answer is read back by a person or a fresh call, never rerun. Event Roles rates stay read only (ADR-0188). No contact
 *    details, so no crew invite.
 *  - checklist_save: Status, Next action, Follow-up date, Due date, Owner and Evidence link, through saveCheckItem. Requirement,
 *    Applicability, Criticality, Source and Exception are not in the schema. Every item is checked first (a stale `from`
 *    refuses the call with nothing saved; a field already at `to` is skipped). Each item is its own native save: if one fails
 *    after others landed, the answer is Partial and lists exactly what saved and what did not. Like the page, there is no
 *    Completed-project lock. The readiness cache (that gate and auto) is cleared.
 * Deliverables are scope cards (scope_add / scope_edit) and CE costs are ce_update_costs: both already on the door. */
const zbMpCell_ = v => String(v == null ? '' : v).trim();
function zbMpRead_(pid, scopeId) {
  const Sc = sheet0_(SRC.SCOPES, 'Scope Categories'), row = scopeRow_(Sc, pid, scopeId), mcI = Sc.head.indexOf(norm_(SL_MP_));
  const pick = mcI >= 0 ? zbMpCell_(Sc.v[row - 1][mcI]).replace(/\s+/g, ' ') : '';
  const R = sheet0_(SRC.TRI, 'Resource'), pc = R.col('project id'), ix = n => R.head.indexOf(n), cn = ix('resource'), ca = ix('area'),
    cr = ix('role'), ad = ix(PDL_COL_), people = [];
  for (let r = R.hr + 1; r < R.v.length; r++) {
    const x = R.v[r];
    if (norm_(x[pc]) !== norm_(pid) || ca < 0 || norm_(x[ca]) !== norm_(scopeId)) continue;
    const p = { resource: cn >= 0 ? zbMpCell_(x[cn]) : '', role: cr >= 0 ? zbMpCell_(x[cr]) : '', aday: pdlDay_(ad >= 0 ? x[ad] : ''), rates: {} };
    R.head.forEach((h, i) => { if ((/^day \d+$/.test(h) || h === PROD_DAY_) && zbMpCell_(x[i]) !== '') p.rates[h] = zbMpCell_(x[i]); });
    people.push(p);
  }
  return { scope_id: scopeId, pick, people };
}
// This card's rows for one person (and day, and role when given), matched the way updateManpowerEntry finds them.
const zbMpHits_ = (people, k) => people.filter(p => norm_(p.resource) === norm_(k.resource)
  && (k.role == null || norm_(p.role) === norm_(k.role)) && p.aday === pdlDay_(k.aday));
const zbMpRate_ = (v) => zbMpCell_(v) === '' ? null : num_(v);
const zbMpSameRate_ = (a, b) => { const x = zbMpRate_(a), y = zbMpRate_(b); return x === null || y === null ? x === y : Math.abs(x - y) < 0.005; };
// A name with no row yet is on the card only when its people link (as it is, or as this call sets it) lists it.
const zbMpOnCard_ = (was, a, name) => (prodCrewNames_(a.pick ? a.pick.to : was.pick) || []).some(n => norm_(n) === norm_(name));
function zbMpSave_(pid, a) {
  const sid = a.scope_id, keyOf = (k, role) => ({ resource: k.resource, area: sid, role, aday: k.aday });
  const was = zbMpRead_(pid, sid), stale = [], ch = {};
  if (a.pick) {
    const to = zbMpCell_(a.pick.to), from = zbMpCell_(a.pick.from), oldN = prodCrewNames_(was.pick) || [], newN = prodCrewNames_(to);
    if (norm_(was.pick) !== norm_(to)) {
      if (norm_(was.pick) !== norm_(from)) stale.push('the people link now shows "' + (was.pick || 'nothing') + '"');
      if (!newN) throw new Error('Only a people link ("People: a; b") can be set here. Nothing was saved.');
      const gone = oldN.filter(n => !newN.some(m => norm_(m) === norm_(n)));
      if (gone.length || (was.pick && !oldN.length)) throw new Error('Taking ' + (gone.join(', ') || 'people') + ' off the card deletes their Resources rows, and deleting stays with Kiko. Nothing was saved.');
      ch.pick = { from: was.pick, to };
    }
  }
  (a.rates || []).forEach(x => {
    const col = norm_(x.col), h = zbMpHits_(was.people, { resource: x.resource, role: x.role, aday: x.aday }), to = zbMpCell_(x.to), from = zbMpCell_(x.from);
    if (h.length === 1 && zbMpSameRate_(h[0].rates[col], to)) return;   // already there
    if (h.length > 1) throw new Error(x.resource + ' is on this card more than once for that day; give role. Nothing was saved.');
    if (!h.length && !zbMpOnCard_(was, a, x.resource)) throw new Error(x.resource + ' is not on card ' + sid + '. Nothing was saved.');
    const cur = h.length ? h[0].rates[col] : '';
    if (!zbMpSameRate_(cur, from)) stale.push(x.resource + "'s " + x.col + ' rate now shows "' + (cur || 'nothing') + '"');
    (ch.rates = ch.rates || []).push({ key: keyOf(x, x.role), col: x.col, from: cur || '', to });
  });
  (a.roles || []).forEach(x => {
    const h = zbMpHits_(was.people, { resource: x.resource, aday: x.aday }), to = zbMpCell_(x.to), from = zbMpCell_(x.from);
    if (h.length === 1 && norm_(h[0].role) === norm_(to)) return;
    if (h.length > 1) throw new Error(x.resource + ' is on this card more than once for that day. Nothing was saved.');
    if (!h.length && !zbMpOnCard_(was, a, x.resource)) throw new Error(x.resource + ' is not on card ' + sid + '. Nothing was saved.');
    const cur = h.length ? h[0].role : '';
    if (norm_(cur) !== norm_(from)) stale.push(x.resource + "'s role now shows \"" + (cur || 'nothing') + '"');
    (ch.roles = ch.roles || []).push({ key: { resource: x.resource, area: sid, aday: x.aday }, from: cur, to });
  });
  if (stale.length) throw new Error('Changed since you read it: ' + stale.join('; ') + '. Read again. Nothing was saved.');
  if (!a.pick && !a.rates && !a.roles) throw new Error('Nothing to change: give pick, rates or roles. Nothing was saved.');
  if (Object.keys(ch).length) updateManpowerEntry(pid, sid, Object.assign({ agentStrict: true }, ch));   // the same checks again, under the save's lock (Dot, MSG-0007)
  const now = zbMpRead_(pid, sid), off = [];
  if (a.pick && norm_(now.pick) !== norm_(zbMpCell_(a.pick.to))) off.push('people link');
  (a.rates || []).forEach(x => { const h = zbMpHits_(now.people, { resource: x.resource, role: x.role, aday: x.aday });
    if (h.length !== 1 || !zbMpSameRate_(h[0].rates[norm_(x.col)], x.to)) off.push('rate for ' + x.resource); });
  (a.roles || []).forEach(x => { const h = zbMpHits_(now.people, { resource: x.resource, aday: x.aday });
    if (h.length !== 1 || norm_(h[0].role) !== norm_(zbMpCell_(x.to))) off.push('role for ' + x.resource); });
  if (Object.keys(ch).length) try { logEvent('Manpower saved', 'Projects', pid + ' ' + sid + ' (from the door)'); } catch (e) { /* logging never blocks */ }
  return { project_id: pid, scope_id: sid, result: Object.keys(ch).length ? 'updated' : 'already', was, now, readback: !off.length, differs: off };
}
const ZB_MP_KEY_ = { resource: { type: 'string', required: true, nonBlank: true, max: 120 }, aday: { type: 'string', max: 40 } };
ZB_ACTIONS_.manpower_save = {
  // Not retry safe (Dot, MSG-0005): the native save lets the last rate or role win, so an unanswered attempt is read back, never rerun.
  kind: 'write', needsProject: true,
  schema: {
    scope_id: { type: 'string', required: true, nonBlank: true, max: 40 },
    pick: { type: 'object', fields: { from: { type: 'string', max: 500 }, to: { type: 'string', required: true, nonBlank: true, max: 500 } } },
    rates: { type: 'array', minItems: 1, maxItems: 40, items: Object.assign({ role: { type: 'string', max: 100 },
      col: { type: 'string', required: true, re: /^(?:Day \d{1,2}|Production Day)$/i }, from: { type: 'string', max: 20 },
      to: { type: 'string', required: true, max: 20, re: /^$|^[0-9][0-9,]*(?:\.\d{1,2})?$/ } }, ZB_MP_KEY_) },
    roles: { type: 'array', minItems: 1, maxItems: 40, items: Object.assign({ from: { type: 'string', max: 100 },
      to: { type: 'string', required: true, nonBlank: true, max: 100 } }, ZB_MP_KEY_) }
  },
  run: (r) => { try { return zbMpSave_(r.project_id, r.args); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => {
    if (res && res.refused) return { ok: false, rejected: true, error: res.refused };
    return res && res.readback ? { ok: true, evidence: { scope_id: res.scope_id, result: res.result, people: (res.now.people || []).length } }
      : { ok: false, error: 'read back differs: ' + ((res && res.differs) || []).join(', ') };
  }
};
ZB_GPT_ACTIONS_.push('manpower_save');

const ZB_CK_FIELDS_ = ['status', 'next', 'fu', 'due', 'owner', 'ev'], ZB_CK_DATES_ = ['fu', 'due'];
function zbCkItems_(pid, gate) { return ckItems_(pid, gate, ckRead_(ckSheet_(CK_TAB_, CK_HEAD_))); }
// Same value: dates compare as dates (Sheets may show 1/5/2026 for 01/05/2026), the rest as text.
function zbCkSame_(k, a, b) {
  if (ZB_CK_DATES_.indexOf(k) >= 0 && a && b) { const d = s => { const m = String(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return m ? +m[3] * 1e4 + +m[1] * 100 + +m[2] : s; }; return d(a) === d(b); }
  return norm_(a || '') === norm_(b || '');
}
function zbCkSave_(pid, gate, items) {
  const cur = {}; zbCkItems_(pid, gate).forEach(it => { cur[it.id] = it; });
  // Every item is checked first, so a stale `from` refuses the call before anything is written.
  const plan = items.map(it => {
    const c = cur[it.check_id];
    if (!c) throw new Error('Checklist item ' + it.check_id + ' is not on the ' + gate + ' checklist. Nothing was saved.');
    const ch = {};
    ZB_CK_FIELDS_.forEach(k => { if (!it[k]) return;
      const to = it[k].to == null ? '' : String(it[k].to), from = it[k].from == null ? '' : String(it[k].from);
      if (zbCkSame_(k, c[k], to)) return;   // already there: a retry changes nothing
      if (!zbCkSame_(k, c[k], from)) throw new Error(it.check_id + ' ' + CK_LABEL_[k] + ' now shows "' + (c[k] || 'nothing') + '", not "' + (from || 'nothing') + '". Nothing was saved.');
      ch[k] = { from: c[k] || '', to };
    });
    return { id: it.check_id, ch, asked: it };
  });
  const saved = [], failed = [];
  plan.forEach(p => {
    let now = cur[p.id];
    if (Object.keys(p.ch).length) {
      try { const st = saveCheckItem(pid, gate, p.id, p.ch); now = ((st && st.items) || []).find(x => x.id === p.id) || {}; }
      catch (e) {   // Dot, MSG-0007: the row may have been written before the error (e.g. the read after it failed). Read it fresh.
        let fresh = null; try { fresh = zbCkItems_(pid, gate).find(x => x.id === p.id); } catch (e2) { /* unknown below */ }
        const ks = Object.keys(p.ch), atTo = fresh && ks.every(k => zbCkSame_(k, fresh[k], p.ch[k].to)), atFrom = fresh && ks.every(k => zbCkSame_(k, fresh[k], p.ch[k].from));
        if (atTo) now = fresh;   // saved; only what followed the write failed
        else { failed.push({ check_id: p.id, error: zbErr_(e), state: atFrom ? 'not saved' : 'unknown' }); return; }
      }
    }
    const off = ZB_CK_FIELDS_.filter(k => p.asked[k] && !zbCkSame_(k, now[k], p.asked[k].to));
    saved.push({ check_id: p.id, result: Object.keys(p.ch).length ? 'updated' : 'already', now: ZB_CK_FIELDS_.reduce((o, k) => (o[k] = now[k] || '', o), {}), readback: !off.length, differs: off });
  });
  try { const c = CacheService.getScriptCache(); [gate, 'auto'].forEach(g => c.remove(zbRdKey_(pid, g))); } catch (e) { /* get_readiness rebuilds it */ }
  if (!saved.length && !failed.some(f => f.state === 'unknown')) throw new Error('No checklist item was saved: ' + failed.map(f => f.check_id + ' (' + f.error.replace(/\s*Nothing was saved\.?\s*$/, '') + ')').join('; ') + '. Nothing was saved.');
  if (saved.some(s => s.result === 'updated')) try { logEvent('Checklist saved', 'Projects', pid + ' ' + gate + ': ' + saved.map(s => s.check_id).join(', ') + ' (from the door)'); } catch (e) { /* logging never blocks */ }
  return { project_id: pid, gate, saved, failed };
}
const ZB_CK_DATE_RE_ = /^$|^\d{1,2}\/\d{1,2}\/\d{4}$/;
const ZB_CK_CH_ = (max, re) => ({ type: 'object', fields: { from: { type: 'string', max }, to: Object.assign({ type: 'string', required: true, max }, re ? { re } : {}) } });
ZB_ACTIONS_.checklist_save = {
  // Safe to repeat: a field already at `to` is skipped. A Partial answer (some items saved) is left for review, never rerun.
  kind: 'write', needsProject: true, retrySafe: true,
  schema: {
    gate: { type: 'string', required: true, oneOf: ['pre', 'close'] },
    items: { type: 'array', required: true, minItems: 1, maxItems: 20, items: {
      check_id: { type: 'string', required: true, re: /^[A-Za-z0-9._-]{1,20}$/ },
      status: ZB_CK_CH_(40), next: ZB_CK_CH_(500), fu: ZB_CK_CH_(10, ZB_CK_DATE_RE_), due: ZB_CK_CH_(10, ZB_CK_DATE_RE_),
      owner: ZB_CK_CH_(100), ev: ZB_CK_CH_(500, /^$|^https:\/\//i) } }
  },
  run: (r) => { try { return zbCkSave_(r.project_id, r.args.gate, r.args.items); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => {
    if (res && res.refused) return { ok: false, rejected: true, error: res.refused };
    const off = ((res && res.saved) || []).filter(x => !x.readback).map(x => x.check_id), failed = (res && res.failed) || [];
    const evidence = { saved: res.saved.map(x => x.check_id + ': ' + x.result), failed: failed.map(x => x.check_id + ': ' + x.error) };
    const unk = failed.filter(x => x.state === 'unknown').map(x => x.check_id);
    if (unk.length) return { ok: false, error: 'could not tell whether ' + unk.join(', ') + ' saved; read the checklist before anything else', evidence };   // Uncertain
    if (failed.length) return { ok: false, partial: true, error: 'saved ' + res.saved.map(x => x.check_id).join(', ') + '; not saved ' + failed.map(x => x.check_id).join(', '), evidence };
    return off.length ? { ok: false, error: 'read back differs for: ' + off.join(', '), evidence } : { ok: true, evidence };
  }
};
ZB_GPT_ACTIONS_.push('checklist_save');

/* ====================================================================================================================
 * AGENT-TOOLS-R1-2026-12-15 (Kiko 15 Dec 2026 08:33Z list MCP-01..16, answers 08:37Z and 08:39Z; Round 1 spec
 * connector-agent-tools/round1-spec.md approved on the decision card 12:05:25Z; rules R-AGT-1..8, ADR-0287).
 * Role keys (R-AGT-1) and the Round 1 tools: ce_sub_items (MCP-02), ce_sub_item_edit (MCP-03, R-AGT-2), ce_active_set (MCP-06,
 * R-AGT-3), gate_pass_make (MCP-08, R-AGT-4), checklist_review (MCP-09, R-AGT-5), supplier_accreditation_set (MCP-12, R-AGT-6).
 * freelancer_edit's bank and address fields (MCP-13, R-AGT-7) are above, with freelancer_edit. Every tool runs the same Canvas
 * function as the screen it copies. The ChatGPT door only: none of them is reachable through a signed Cue call.
 * ==================================================================================================================== */

/* R-AGT-1: one door key per role, kept in Script Properties like GPT_DOOR_KEY. A role key opens every read and only its role's
 * saves. Kiko's ChatGPT key (GPT_DOOR_KEY) keeps every tool; the read-only key keeps reads only. A save in no role's list stays
 * with Kiko's key. */
const ZB_GPT_ROLE_PROPS_ = { accounts: 'GPT_DOOR_ROLE_ACCOUNTS', events: 'GPT_DOOR_ROLE_EVENTS', admin: 'GPT_DOOR_ROLE_ADMIN', finance: 'GPT_DOOR_ROLE_FINANCE' };
// AGENT-RESTRICTIONS-2026-12-16 (Kiko's restrictions table 16 Dec 2026 04:40Z; card "Approve all 6 fixes" 04:47:55Z; R-AGT-17..22,
// ADR-0295): Events lost scope_edit (existing scopes change in Canvas only); Accounts lost crm_log, crm_followup, crm_lead and
// client_add (CRM is out for agents); Finance's request_bank_set became request_bank_change_request (a Cue card); every role key
// got draft_add (emails are drafts for Kiko). Kiko's own ChatGPT key keeps every tool.
const ZB_GPT_ROLE_SAVES_ = {
  accounts: ['ce_update_costs', 'add_requirement_lines', 'save_ce_requirements', 'ce_save_version', 'intake_add_project', 'intake_add_lines',
    'intake_save_costs', 'intake_remove', 'ce_sub_item_edit', 'ce_active_set', 'draft_add'],
  events: ['gate_pass_save', 'gate_pass_make', 'scope_add', 'entry_add', 'entry_edit', 'timeline_time_save', 'timeline_row_delete',
    'timeline_row_save', 'project_task_save', 'project_timeline_task_save', 'checklist_save', 'checklist_review', 'draft_add'],
  admin: ['supplier_add', 'supplier_merge', 'supplier_merge_undo', 'supplier_findings_add', 'supplier_contact_edit', 'supplier_contact_add',
    'freelancer_add', 'freelancer_edit', 'supplier_accreditation_set', 'draft_add'],
  finance: ['expense_add', 'expense_edit', 'attach_request_evidence', 'unlink_request_evidence', 'collection_add', 'collection_receipt_make',
    'bir_add', 'request_bank_change_request', 'payee_bank_fill', 'draft_add']
};
// R-AGT-18: an Events role key's entry_edit only swaps the quotation file (supplier_quotation); the old file stays in Drive.
const ZB_GPT_ROLE_ONLY_ARGS_ = { events: { entry_edit: { changes: ['supplier_quotation'] } } };
function zbGptRoleArgsBad_(role, action, args) {
  const rule = (ZB_GPT_ROLE_ONLY_ARGS_[role] || {})[action]; if (!rule) return '';
  const bad = Object.keys(rule).map(k => {
    const v = (args || {})[k], keys = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : null;
    return !keys || !keys.length || keys.some(x => rule[k].indexOf(x) < 0) ? k : '';
  }).filter(Boolean)[0];
  return bad ? "This key's role (" + zbGptRoleName_(role) + ') can only change ' + rule[bad].join(', ') + ' with ' + action + '. Nothing was saved.' : '';
}
const ZB_GPT_ROLE_NAMES_ = { accounts: 'Accounts', events: 'Events', admin: 'Admin', finance: 'Finance' };
function zbGptRoleName_(k) { return ZB_GPT_ROLE_NAMES_[k] || String(k || ''); }
// Only an error that says "Nothing was saved." is a refusal; any other error is thrown on, so the ledger marks the call Uncertain
// (Codex review, PR #901). Reads after a write go through zbR1After_, so a failed read-back can never pass as "Nothing was saved".
const zbR1Refuse_ = e => zbGptRefusal_(e);
const zbR1After_ = (fn, dflt) => { try { return fn(); } catch (e) { return dflt; } };
const zbR1Check_ = (r, res, ev) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
  : res && res.off && res.off.length ? { ok: false, error: 'read back differs for: ' + res.off.join(', ') } : { ok: true, evidence: ev(res || {}) };

/* ---- MCP-02 / MCP-03: CE sub-items (CE Desk's draft, ces/<key>; loaded as ce_save_version loads it) ---- */
function zbCeLoad_(pid, only) {
  const p = gceProject_(pid); if (!p) throw new Error('Project ' + pid + ' is not in the Admin Directory. Nothing was saved.');
  const form = gceForm_(), rows = gceReqs_(pid), drafts = gceDrafts_();
  let keys = Object.keys(drafts).filter(k => k === pid || (drafts[k] && drafts[k].projectId === pid));
  if (only) { if (keys.indexOf(only) < 0) throw new Error('This project has no CE "' + only + '". Its CEs: ' + (keys.join(', ') || 'none yet') + '. Nothing was saved.'); keys = [only]; }
  if (!keys.length) keys = [pid];
  return keys.map(key => { const saved = drafts[key];
    const d = saved ? gceWithLive_(saved, pid, rows, drafts, key).d : gceBaseDraft_(key, p, form, rows);
    d.key = key; gceTakeSubs_(d, pid); return { key, d, saved: !!saved }; });
}
function zbCeSubState_(pid, sid) {
  if (!sid) return 'No scope card yet';
  try { if (scopePaid_(pid, sid)) return 'Paid'; return String(scopeStatusOf_(pid, sid) || '').trim() || 'Pending'; } catch (e) { return 'unknown'; }
}
const zbCeSubView_ = (pid, key, l, s, state) => ({ ce_key: key, req_id: l.reqId || '', line: String(l.item || ''), key: s.id, scope_id: s.scopeId || '',
  category: String(s.item || ''), description: String(s.desc || ''), cost: gceNil_(s.cost) || s.cost === '' ? null : Number(s.cost),
  quantity: gceSubN_(s.qty), occurrence: gceSubN_(s.occ), total: gceSubAmt_(s), itemized: gceSubItz_(l), status: state ? zbCeSubState_(pid, s.scopeId) : undefined });
ZB_ACTIONS_.ce_sub_items = {
  kind: 'read', needsProject: true,
  schema: { req_id: { type: 'string', max: 60 }, ce_key: { type: 'string', re: /^[A-Za-z0-9_-]{1,60}$/ } },
  run: (r) => { const a = r.args || {}; let ces; try { ces = zbCeLoad_(r.project_id, a.ce_key); } catch (e) { return { refused: zbErr_(e).replace(/\s*Nothing was saved\.?\s*$/, '') } }
    const out = [];
    ces.forEach(c => c.d.lines.forEach(l => { if (a.req_id && l.reqId !== a.req_id) return;
      gceSubsOf_(l).forEach(s => out.push(zbCeSubView_(r.project_id, c.key, l, s, true))); }));
    return { project_id: r.project_id, count: out.length, sub_items: out,
      note: 'Edit one with ce_sub_item_edit (by scope_id). Deleting a sub-item stays in CE Desk.' }; }
};
const ZB_CE_SUB_F_ = { category: 'item', description: 'desc', cost: 'cost', quantity: 'qty', occurrence: 'occ' };
// Codex review, PR #901: ce_sub_items gives an unset cost as null, and the guide says to send from as read, so from takes null too.
const zbNumFT_ = (to) => ({ type: 'object', fields: { from: { type: 'number', clearable: true, nullable: true }, to: to } });
function zbCeSubSame_(k, held, v) {
  if (k === 'category' || k === 'description') return String(held == null ? '' : held).trim().replace(/\s+/g, ' ') === String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
  const a = k === 'cost' ? (gceNil_(held) || held === '' ? null : Number(held)) : gceSubN_(held), b = v === '' || v == null ? null : Number(v);
  return a === null || b === null ? a === b : Math.abs(a - b) < .005;
}
function zbCeSubEdit_(pid, a) {
  const sid = String(a.scope_id).trim();
  return locked_(() => {
    projectDoneLock_(pid);
    const hits = []; zbCeLoad_(pid, a.ce_key).forEach(c => c.d.lines.forEach(l => gceSubsOf_(l).forEach(s => { if (String(s.scopeId || '').trim() === sid) hits.push({ c, l, s }); })));
    if (!hits.length) throw new Error(sid + ' is not a sub-item on this project\'s CE. Read ce_sub_items again. Nothing was saved.');
    if (hits.length > 1) throw new Error(sid + ' is on ' + hits.length + ' CEs (' + hits.map(h => h.c.key).join(', ') + '). Say which with ce_key. Nothing was saved.');
    const { c, l, s } = hits[0], keys = Object.keys(a.changes);
    const was = zbCeSubView_(pid, c.key, l, s, false), fieldOf = k => ZB_CE_SUB_F_[k];
    if (keys.every(k => zbCeSubSame_(k, s[fieldOf(k)], a.changes[k].to))) return { unchanged: true, ce_key: c.key, scope_id: sid, was, now: was, item_cost: gceSubItz_(l) ? gceSubSum_(l) : null };
    const state = zbCeSubState_(pid, sid);
    if (state === 'unknown') throw new Error('Canvas couldn\'t read ' + sid + '\'s scope card to see if it is locked. Try again. Nothing was saved.');   // Codex review, PR #901
    if (state === 'Paid') throw new Error(sid + ' is paid, so its sub-item is locked. Nothing was saved.');
    if (/complete/i.test(state)) throw new Error(sid + ' is Complete, so its sub-item is locked. Nothing was saved.');
    if (zbOwn_(a.changes, 'cost') && !zbCeSubSame_('cost', s.cost, a.changes.cost.to) && !permEarly_({ pid, sid, status: state }))
      throw new Error(sid + ' is ' + state + ', so its cost can\'t change. Nothing was saved.');
    const stale = keys.filter(k => zbOwn_(a.changes[k], 'from') && !zbCeSubSame_(k, s[fieldOf(k)], a.changes[k].from) && !zbCeSubSame_(k, s[fieldOf(k)], a.changes[k].to));
    if (stale.length) throw new Error('Changed since you read it: ' + stale.map(k => k + ' is now ' + JSON.stringify(was[k])).join('; ') + '. Read ce_sub_items again. Nothing was saved.');
    keys.forEach(k => { const v = a.changes[k].to; s[fieldOf(k)] = k === 'category' || k === 'description' ? String(v).trim() : Number(v); });
    gceSubFix_(l);   // the line's Item cost is the sum of its sub-items, as in CE Desk
    dbSet('ces/' + c.key, JSON.stringify(Object.assign(c.d, { updatedAt: new Date().toISOString(), savedBy: 'ChatGPT' })));
    const back = zbR1After_(() => zbCeLoad_(pid, c.key)[0], null), bl = back && back.d.lines.find(x => x.id === l.id), bs = bl && gceSubsOf_(bl).find(x => x.id === s.id);
    const off = !bs ? ['the sub-item'] : keys.filter(k => !zbCeSubSame_(k, bs[fieldOf(k)], a.changes[k].to));
    try { logEvent('CE sub-item edited', 'CE Desk', pid + ' ' + sid + ': ' + keys.join(', ') + ' (from the door)'); } catch (e) { /* logging never blocks */ }
    return { saved: true, ce_key: c.key, scope_id: sid, was, now: bs ? zbCeSubView_(pid, c.key, bl, bs, false) : null, item_cost: bl && gceSubItz_(bl) ? gceSubSum_(bl) : null,
      off, note: 'Saved in CE Desk. The scope card and the CE PDF change with the next ce_save_version, on Kiko\'s go.' };
  });
}
ZB_ACTIONS_.ce_sub_item_edit = {
  // Safe to repeat: a field already at `to` is skipped, and a call where every field is there saves nothing.
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { scope_id: { type: 'string', required: true, nonBlank: true, max: 40 }, ce_key: { type: 'string', re: /^[A-Za-z0-9_-]{1,60}$/ },
    changes: { type: 'object', required: true, minKeys: 1, fields: {
      category: { type: 'object', fields: { from: { type: 'string', max: 200 }, to: { type: 'string', required: true, nonBlank: true, max: 200 } } },
      description: { type: 'object', fields: { from: { type: 'string', max: 2000 }, to: { type: 'string', required: true, max: 2000 } } },
      cost: zbNumFT_({ type: 'number', required: true, min: 0 }), quantity: zbNumFT_({ type: 'number', required: true, positive: true }),
      occurrence: zbNumFT_({ type: 'number', required: true, positive: true }) } } },
  run: (r) => { try { return zbCeSubEdit_(r.project_id, r.args); } catch (e) { return zbR1Refuse_(e); } },
  check: (r, res) => zbR1Check_(r, res, x => ({ scope_id: x.scope_id, ce_key: x.ce_key, item_cost: x.item_cost, unchanged: !!x.unchanged }))
};

/* ---- MCP-06: the Active CE (CE Desk's setActiveCe: owner check, lock, central CE tab, tracker row) ---- */
/* REQ-ACTIVE-CE-2026-11-07 / REQ-ACTIVE-CE-RESTORE-2026-11-10, as CE Desk's activeGone (CEDesk.html) runs after Make active
 * (Codex review, PR #901): requirements on the old Active version that are not on the new one (nor on another CE of the project)
 * leave BSE Requirements, and lines on the new one that the old one lacked come back from Requirements Removed. The lines come from
 * CE Desk's saved versions (cever/<key>/V<n>, else the draft when it is that version); when either is missing nothing is removed
 * and the answer says so. Returns { note, problem } in CE Desk's words. */
function zbCeActiveReqs_(pid, fromV, toV, fromNo, toNo) {
  const drafts = gceDrafts_(), keys = Object.keys(drafts).filter(k => drafts[k] && (drafts[k].projectId || k) === pid);
  if (!keys.length) keys.push(pid);
  const snap = (key, v) => { let d = null; try { d = dbGet('cever/' + key + '/V' + v); } catch (e) { d = null; }
    const x = drafts[key]; if (!d && x && (x.version || 1) === v) d = x; return d && Array.isArray(d.lines) ? d : null; };
  // Codex review, PR #901: the CE being switched decides the draft. CE Desk runs this on the CE on screen; here a draft whose saved
  // versions name other CE numbers is never used, and when two drafts still fit, nothing is changed and the answer says so.
  // A typed CE No is saved as its base (CE Desk adds -V<n>), so the bases are compared; the version is the snapshot's own.
  const base = x => String(x || '').replace(/-V\d+\s*$/i, '').trim(), fits = (d, no) => !d.ceNo || base(d.ceNo) === base(no);
  const both = keys.filter(k => snap(k, fromV) && snap(k, toV));
  let hits = both.filter(k => fits(snap(k, fromV), fromNo) && fits(snap(k, toV), toNo));
  if (hits.length > 1) { const named = hits.filter(k => snap(k, toV).ceNo); if (named.length === 1) hits = named; }
  if (hits.length > 1) return { problem: 'Requirements not checked: V' + fromV + ' and V' + toV + ' are saved on more than one CE of ' + pid + ' (' + hits.join(', ') + '); open the CE in CE Desk and press Make active there.' };
  const key = hits[0];
  if (!key) return { problem: 'Requirements not checked: the saved lines of V' + (keys.some(k => snap(k, fromV)) ? toV : fromV) + ' were not found in CE Desk.' };
  const a = snap(key, fromV).lines, b = snap(key, toV).lines, now = {}, was = {}, other = {};
  b.forEach(l => { if (l.reqId) now[l.reqId] = 1; }); a.forEach(l => { if (l.reqId) was[l.reqId] = 1; });
  keys.forEach(k => { if (k !== key) ((drafts[k] && drafts[k].lines) || []).forEach(l => { if (l.reqId) other[l.reqId] = 1; }); });
  const gone = Object.keys(was).filter(id => !now[id] && !other[id]), back = Object.keys(now).filter(id => !was[id]);
  if (!gone.length && !back.length) return {};
  const Q = { ver: toV }; if (gone.length) Q.gone = gone; if (back.length) Q.back = back;
  let R; try { R = updateCeSaveSteps(pid, Q) || {}; } catch (e) { return { problem: 'Lines not on V' + toV + ' were not taken out of BSE Requirements (' + zbErr_(e) + ').' }; }
  const out = [], bad = [], bk = R.back, bo = bk && bk.err == null ? (bk.ok || {}) : null;
  if (back.length && !bo) bad.push('Requirements on V' + toV + ' were not brought back from Requirements Removed (' + ((bk && bk.err) || 'no answer from BSE') + ')');
  if (bo && (bo.restored || []).length) out.push(bo.restored.length + ' requirement(s) brought back to BSE Requirements from Requirements Removed (' + bo.restored.map(x => x.category || x.reqId).join(', ') + ')');
  if (gone.length) { const g = R.gone;
    if (!g || g.err != null) bad.push('Lines not on V' + toV + ' were not taken out of BSE Requirements (' + ((g && g.err) || 'no answer from BSE') + ')');
    else { const o = g.ok || {}, ar = o.archived || [], rm = o.removed || [], cx = o.cancelled || [];
      if (ar.length) out.push(ar.length + ' requirement(s) removed from BSE Requirements (' + ar.map(x => x.category || x.reqId).join(', ') + '; copied to the Requirements Removed tab)');
      if (rm.length) out.push(rm.length + ' scope card(s) removed (' + rm.map(x => x.scopeId).join(', ') + ')');
      (o.kept || []).forEach(k => out.push(k.scopeId + ' ' + k.category + ' kept and flagged on the board (' + k.why + ')'));
      if (cx.length) out.push(cx.length + ' requirement(s) kept in BSE Requirements with status Cancelled (' + cx.join(', ') + ')'); } }
  return { note: out.length ? out.join('. ') + '.' : '', problem: bad.length ? bad.join('. ') + '.' : '' };
}
ZB_ACTIONS_.ce_active_set = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { from: { type: 'string', max: 120 }, to: { type: 'string', required: true, nonBlank: true, max: 120 } },
  run: (r) => { try {
    const pid = r.project_id, to = String(r.args.to).trim(), rows = ceVersions(pid).rows || [];
    const cur = rows.filter(x => x.active)[0] || null, hit = rows.filter(x => x.ceNo === to)[0];
    const view = x => x ? { ce_no: x.ceNo, version: x.v, grand_total: x.total } : null;
    if (!hit) return { refused: to + ' is not a filed CE of ' + pid + '. Filed: ' + (rows.map(x => x.ceNo).join(', ') || 'none') + '. Nothing was saved.' };
    // Review, PR #901: a retry after a save whose requirement check failed or timed out lands here. With from (the CE that was
    // Active before) the check runs again; without it the answer says the requirements were not rechecked.
    if (cur && cur.ceNo === to) { const out = { unchanged: true, was: view(cur), now: view(cur), off: [] };
      const fromNo = r.args.from != null ? String(r.args.from).trim() : '', prev = fromNo && fromNo !== to ? rows.filter(x => x.ceNo === fromNo)[0] : null;
      if (prev && prev.v === cur.v) return out; // same version number: nothing to square (as on the first call and in CE Desk)
      if (!prev) { out.requirements = 'Not rechecked: send from (the CE that was Active before) to check BSE Requirements again.'; return out; }
      const rq = zbR1After_(() => zbCeActiveReqs_(pid, prev.v, cur.v, prev.ceNo, cur.ceNo), { problem: 'Requirements not checked: Canvas could not read them.' });
      if (rq.note) out.requirements = rq.note;
      if (rq.problem) { out.requirements_problem = rq.problem; out.off.push('BSE Requirements'); }
      return out; }
    if (r.args.from != null && String(r.args.from).trim() !== (cur ? cur.ceNo : '')) return { refused: 'The Active CE is now ' + (cur ? cur.ceNo : 'none') + ', not ' + String(r.args.from).trim() + '. Read ce_versions again. Nothing was saved.' };
    setActiveCe(pid, to);
    const now = zbR1After_(() => (ceVersions(pid).rows || []).filter(x => x.active)[0] || null, null);
    // CE Desk's Make active then squares BSE Requirements with the new Active version (activeGone); so does this.
    const rq = cur && cur.v !== hit.v ? zbR1After_(() => zbCeActiveReqs_(pid, cur.v, hit.v, cur.ceNo, hit.ceNo), { problem: 'Requirements not checked: Canvas could not read them.' }) : {};
    const out = { saved: true, was: view(cur), now: view(now), off: now && now.ceNo === to ? [] : ['Active CE'] };
    if (rq.note) out.requirements = rq.note;
    if (rq.problem) { out.requirements_problem = rq.problem; out.off.push('BSE Requirements'); }
    return out;
  } catch (e) { return zbR1Refuse_(e); } },
  check: (r, res) => zbR1Check_(r, res, x => ({ active: x.now ? x.now.ce_no : '', was: x.was ? x.was.ce_no : '' }))
};

/* ---- MCP-08: Generate the Gate Pass PDF (gatePassMake, the Generate button) with the rows Canvas holds now ----
 * Codex review, PR #901: the page's Generate also sends the gate pass days, the Ingress / Event Day / Egress day text and the
 * Delivery Schedule, worked out from the Project Timeline. zbGpPlan_ works them out the same way (Canvas.html gpDaysCalc and
 * gpDeliveries), so the PDF has the same days and deliveries. Crew comes from Resources (gatePassMake's own list, by name, role and
 * scope), without the page's per-day ticks; the answer says so. */
const zbGpSp_ = x => String(x == null ? '' : x).replace(/\s+/g, ' ').trim();
const zbGpIso_ = v => { const t = zbGpSp_(v), m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? m[3] + '-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2) : /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : ''; };
const zbGpAdd_ = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const zbGpLong_ = iso => Utilities.formatDate(new Date(iso + 'T00:00:00Z'), 'UTC', 'EEE, MMM d, yyyy');
const ZB_GP_EQ_TYPES_ = ['supplies and materials', 'equipment rental', 'fabrication and styling', 'special effects']; // Canvas.html GP_EQ_TYPES
const ZB_GP_DEL_COLS_ = ['item', 'date', 'time', 'from', 'vehicle type', 'plate number', 'driver'];
// Canvas.html gpMoney: the Gate Pass never prints rates, fees or amounts (Codex review, PR #901).
const zbGpMoney_ = x => String(x == null ? '' : x).replace(/(?:₱|\bPHP\b|\bPhp\b|\bphp\b)\s*-?\d[\d,]*(?:\.\d+)?/g, ' ').replace(/\s+/g, ' ').replace(/\s+([;,])/g, '$1').replace(/([;,])(?:\s*[;,])+/g, '$1').replace(/^[\s;,\-]+|[\s;,\-]+$/g, '');
function zbGpPlan_(tables) {
  const low = x => zbGpSp_(x).toLowerCase(), tl = ((tables || []).find(t => t.title === 'Project timeline') || { rows: [] }).rows.filter(r => !r._group && zbGpSp_(r.task));
  const row = n => tl.find(r => low(r.task) === n) || null;
  const span = r => { const a = zbGpIso_(r && r['start date']), b = zbGpIso_(r && r['end date']); return a ? [a, b && b >= a ? b : a] : null; };
  const ing = span(row('ingress')), evd = span(row('event day')), egr = span(row('egress')), days = [], when = {};
  if (ing) { const last = [ing, evd, egr].filter(Boolean).map(x => x[1]).sort().pop();
    for (let d = ing[0], n = 1; d <= last && n <= 40; d = zbGpAdd_(d, 1), n++) days.push({ n, iso: d, label: zbGpLong_(d) }); }
  const dayOf = iso => days.find(x => x.iso === iso);
  const tag = x => { if (!x) return ''; const a = dayOf(x[0]), b = dayOf(x[1]);
    if (!a) return zbGpLong_(x[0]) + (x[1] !== x[0] ? ' – ' + zbGpLong_(x[1]) : '');
    return x[1] !== x[0] && b ? 'Day ' + a.n + ' · ' + a.label.replace(/, \d{4}$/, '') + ' – Day ' + b.n + ' · ' + b.label : 'Day ' + a.n + ' · ' + a.label; };
  when.ingress = tag(ing); when.event = tag(evd); when.egress = tag(egr);
  const t = (tables || []).find(x => /^delivery schedule/i.test(String(x.title || '')) && !/actual/i.test(String(x.title || '')));
  let deliveries = { cols: [], rows: [] };
  if (t) { const keys = (t.columns || []).map(low), cols = ZB_GP_DEL_COLS_.filter(k => keys.indexOf(k) >= 0);
    deliveries = { cols: cols.map(k => t.columns[keys.indexOf(k)]), rows: (t.rows || []).filter(r => !r._group && cols.some(k => zbGpSp_(r[k]))).map(r => cols.map(k => zbGpMoney_(zbGpSp_(r[k])))) }; }
  return { days, when, deliveries };
}
function zbGpMake_(pid) {
  const D = gatePassData(pid);
  // Codex review, PR #901: a Timeline that can't be read is not an empty one. Making the PDF anyway would replace the project's
  // Gate Pass link with one missing the saved days and Delivery Schedule, so nothing is made and the read error is given.
  let P0 = {}, w; try { P0 = getProject0_(pid, ['workbook', 'scopes']) || {}; w = P0.workbookTimeline || {}; } catch (e) { w = { error: zbErr_(e) }; }
  if (w.error) return { refused: 'Canvas could not read the project Timeline (' + String(w.error).replace(/\.?\s*$/, '') + '), so the Gate Pass days and Delivery Schedule are not known. Nothing was saved.' };
  // Codex review, PR #901: the page fills Our equipment for an In-House scope with no saved row from its prep list (gpOursHtml,
  // gpFill). That list is worked out in the browser, so a scope with no saved row is named and nothing is made.
  const have = {}; (D.ours || []).forEach(x => { have[zbGpSp_(x.sid).toLowerCase()] = 1; });
  const elig = (P0.scopes || []).filter(s => /^in[\s-]?house$/i.test(zbGpSp_(s.execution)) && ZB_GP_EQ_TYPES_.indexOf(zbGpSp_(s['expense type']).toLowerCase()) >= 0
    && zbGpSp_(s['scope id'])).map(s => zbGpSp_(s['scope id']).toLowerCase());
  const unfilled = (P0.scopes || []).filter(s => elig.indexOf(zbGpSp_(s['scope id']).toLowerCase()) >= 0 && !have[zbGpSp_(s['scope id']).toLowerCase()]).map(s => zbGpSp_(s['scope id']));
  if (unfilled.length) return { refused: 'Our equipment for ' + unfilled.join(', ') + ' is not saved on the Gate Pass yet. Open Generate gate pass in Canvas once, so it fills it from the prep list, then run this again. Nothing was saved.' };
  const plan = zbGpPlan_(w.tables || []);
  const o = { suppliers: D.rows.map(x => ({ supplier: x.supplier, scope: null, names: x.names, equipment: x.equipment, days: x.days })),
    // Codex review, PR #901: like the page (gpEqScopes), only current eligible scopes print; older rows stay saved.
    ours: (D.ours || []).filter(x => elig.indexOf(zbGpSp_(x.sid).toLowerCase()) >= 0), sponsors: D.sponsors, vehicles: D.vehicles, stamp: D.stamp,   // client: null prints the saved client items
    days: plan.days, when: plan.when, deliveries: plan.deliveries };
  // Review, PR #901: gatePassMake throws these before it writes anything; they are refusals, not Uncertain saves.
  let res; try { res = gatePassMake(pid, o); } catch (e) { const m = zbErr_(e);
    if (/^(Choose a project first\.|Project .* is not in the Admin Directory\.|Someone changed the supplier list for this gate pass after the window opened\.)/.test(m))
      return { refused: m.replace(/\s*Nothing was made\.?/, '').replace(/\.?\s*$/, '.') + ' Nothing was saved.' };
    throw e; }
  const g = (res && res.gatePass) || {};
  return { saved: true, project_id: pid, pdf: { name: g.name || '', url: g.url || '', folder_url: g.folderUrl || '' },
    counts: { suppliers: g.suppliers || 0, crew: g.crew || 0, client_items: g.client || 0, sponsors: g.sponsors || 0, vehicles: g.vehicles || 0 },
    gate_pass_days: plan.days.length, deliveries: plan.deliveries.rows.length,
    warning: res && res.warning || '', note: 'Crew is listed from Resources without per-day ticks; for those, Generate it in Canvas. Emailing the Gate Pass stays in Canvas.',
    off: /^https:\/\//.test(g.url || '') ? [] : ['the PDF link'] };
}
ZB_ACTIONS_.gate_pass_make = {
  // Not retried by itself: each run makes a new PDF.
  kind: 'write', needsProject: true, retrySafe: false, schema: {},
  run: (r) => { try { return zbGpMake_(r.project_id); } catch (e) { return zbGptRefusal_(e); } },
  check: (r, res) => zbR1Check_(r, res, x => ({ pdf_url: x.pdf ? x.pdf.url : '', name: x.pdf ? x.pdf.name : '' }))
};

/* ---- MCP-09: Review Pre-Event Readiness items (reviewCheckItems, the page's Review step) ---- */
ZB_ACTIONS_.checklist_review = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { gate: { type: 'string', required: true, oneOf: ['pre', 'close'] },
    items: { type: 'array', required: true, minItems: 1, maxItems: 50, items: { check_id: { type: 'string', required: true, re: /^[A-Za-z0-9._-]{1,20}$/ },
      review_fp: { type: 'string', max: 40 } } } },   // AGENT-CK-REVIEW-2026-12-15: get_readiness's review_fp (none for a hand Ready item)
  run: (r) => { try {
    const pid = r.project_id, gate = r.args.gate, ids = r.args.items.map(x => x.check_id);
    if (gate !== 'pre') return { refused: 'Only Pre-Event Readiness items are checked by Canvas. Nothing was saved.' };
    if (!ids.some(id => zbOwn_(CKC_, id))) return { refused: 'Nothing is waiting for review: ' + ids.join(', ') + ' is not a Canvas-checked item. Nothing was saved.' };
    // AGENT-CK-REVIEW-2026-12-15 (Codex review, PR #901): the fingerprint of what the agent read goes with each id, as the Review
    // button sends it ('' when none), so Canvas skips a met item whose evidence changed since then, or that was sent without its
    // fingerprint, instead of marking unseen evidence reviewed. A hand Ready item has no fingerprint and is reviewed as on the page.
    const res = reviewCheckItems(pid, gate, r.args.items.map(x => ({ id: x.check_id, fp: String(x.review_fp == null ? '' : x.review_fp).trim() })));
    [gate, 'auto'].forEach(g => { try { CacheService.getScriptCache().remove(zbRdKey_(pid, g)); } catch (e) { /* the cache ages out */ } });
    const cur = {}; zbR1After_(() => zbCkItems_(pid, gate), []).forEach(it => { cur[it.id] = it; });
    const reviewed = (res && res.reviewed) || [], skipped = (res && res.reviewSkipped) || [];
    if (!reviewed.length) return { refused: 'No item was reviewed: ' + (skipped.join('; ') || 'none of them is waiting for review') + '. Nothing was saved.' };
    return { saved: true, gate, reviewed: reviewed.map(id => ({ check_id: id, status: (cur[id] || {}).status || '', reviewed_by: (cur[id] || {}).vby || '', reviewed_on: (cur[id] || {}).vdate || '' })),
      skipped, off: reviewed.filter(id => !String((cur[id] || {}).vby || '').trim()) };
  } catch (e) { return zbR1Refuse_(e); } },
  check: (r, res) => zbR1Check_(r, res, x => ({ reviewed: (x.reviewed || []).map(y => y.check_id), skipped: x.skipped || [] }))
};

/* ---- MCP-12: Accreditation Status (Support Desk's pick: Auto links the cell to the computed column) ---- */
const ZB_ACC_PICKS_ = ['Auto', 'Accredited', 'Unaccredited'];
function zbAccCell_(row) {   // what the Accreditation Status cell holds: 'Auto' when it follows the computed column
  const cfg = getConfig_('suppliers'), sh = getSheet_(cfg), lay = getLayout_(sh, cfg), c = lay.headers.indexOf(cfg.accreditation.header);
  if (c < 0) throw new Error('No Accreditation Status column in the Supplier Database. Nothing was saved.');
  const cell = sh.getRange(row, c + 1);
  return accIsAuto_(cell.getFormulaR1C1(), accAutoCol_(cfg)) ? 'Auto' : String(cell.getDisplayValue()).trim();
}
ZB_ACTIONS_.supplier_accreditation_set = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { supplier: { type: 'string', required: true, nonBlank: true, max: 150 }, from: { type: 'string', max: 40 },
    to: { type: 'string', required: true, oneOf: ZB_ACC_PICKS_ } },
  run: (r) => { try {
    const a = r.args, d = getEntityData('suppliers'), iK = d.headers.indexOf(d.keyHeader), iN = d.headers.indexOf(d.nameHeader), want = String(a.supplier).trim();
    const k = s => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toLowerCase();
    let hits = d.rows.filter(x => iK >= 0 && k(x.values[iK]) === k(want));
    if (!hits.length) hits = d.rows.filter(x => iN >= 0 && k(x.values[iN]) === k(want));
    if (!hits.length) return { refused: want + ' is not in the Supplier Database (by Supplier ID # or name). Nothing was saved.' };
    if (hits.length > 1) return { refused: hits.length + ' suppliers are named ' + want + '. Send the Supplier ID #. Nothing was saved.' };
    const row = hits[0], id = iK >= 0 ? row.values[iK] : '', name = iN >= 0 ? row.values[iN] : '', was = zbAccCell_(row.row);
    const view = (pick, shows) => ({ supplier_id: id, supplier: name, accreditation: pick, shows: shows });
    if (was === a.to) return { unchanged: true, was: view(was, row.accCalc || was), now: view(was, row.accCalc || was) };
    if (a.from != null && String(a.from).trim() !== was) return { refused: 'Accreditation Status is now ' + (was || 'blank') + ', not ' + String(a.from).trim() + '. Read it again. Nothing was saved.' };
    // Support Desk's save checks the required columns (Supplier, Main Service), so they go in as the row holds them (Codex review, PR #901).
    const rec = { 'Accreditation Status': a.to === 'Auto' ? ACC_AUTO_ : a.to };
    (getConfig_('suppliers').requiredHeaders || []).forEach(h => { const i = d.headers.indexOf(h); if (i >= 0 && !zbOwn_(rec, h)) rec[h] = row.values[i]; });
    saveRecord('suppliers', row.row, rec, name);
    const now = zbR1After_(() => zbAccCell_(row.row), '(could not read it back)');
    return { saved: true, was: view(was, row.accCalc || was), now: view(now, now === 'Auto' ? row.accCalc : now), off: now === a.to ? [] : ['Accreditation Status'] };
  } catch (e) { return zbR1Refuse_(e); } },
  check: (r, res) => zbR1Check_(r, res, x => ({ supplier_id: x.now ? x.now.supplier_id : '', accreditation: x.now ? x.now.accreditation : '' }))
};

ZB_GPT_ACTIONS_.push('ce_sub_items', 'ce_sub_item_edit', 'ce_active_set', 'gate_pass_make', 'checklist_review', 'supplier_accreditation_set');
ZB_GPT_ONLY_.push('ce_sub_items', 'ce_sub_item_edit', 'ce_active_set', 'gate_pass_make', 'checklist_review', 'supplier_accreditation_set');   // never through a signed Cue call

/* ====================================================================================================================
 * AGENT-TOOLS-R2-2026-12-15 (Kiko 15 Dec 2026 08:33Z list MCP-01..16, answers 08:37Z; Round 2 spec
 * connector-agent-tools/round2-spec.md approved on the decision card 17:25:15Z; rules R-AGT-10..12, ADR-0291).
 * sync_review + sync_review_approve (MCP-01, R-AGT-10), ce_columns_save (MCP-05), ce_requirement_images (MCP-07),
 * collection_edit (MCP-14, R-AGT-11) and supplier_award_request (MCP-11, R-AGT-12: a Cue card; AgentDrafts.gs awards on Approve).
 * Each uses the Canvas save its screen uses. The ChatGPT door only: none is reachable through a signed Cue call.
 * node tools/test/agent-tools-r2.test.js
 * ==================================================================================================================== */

/* ---- MCP-01: the 2026 Project Tracker's "Project Sync Review" tab. The tracker's own sync job applies a row once APPROVE is
 * ticked; Canvas never applies it. An agent ticks APPROVE on one row, on Kiko's go (R-AGT-10), and never edits the project. ---- */
const ZB_SR_TAB_ = 'Project Sync Review';
const zbSrKey_ = h => String(h == null ? '' : h).trim().toUpperCase();
function zbSrRead_() {
  const sh = book_(TRACKER_ID).getSheetByName(ZB_SR_TAB_);
  if (!sh) throw new Error('The ' + ZB_SR_TAB_ + ' tab was not found in the 2026 Project Tracker. Nothing was saved.');
  const last = sh.getLastRow(), lastC = sh.getLastColumn();
  const all = last >= 1 && lastC >= 1 ? sh.getRange(1, 1, last, lastC).getDisplayValues() : [[]];
  const head = (all[0] || []).map(zbSrKey_), col = h => head.indexOf(h);
  ['RUN ID', 'PROJECT ID', 'APPROVE'].forEach(h => { if (col(h) < 0) throw new Error('The ' + ZB_SR_TAB_ + ' tab has no ' + h + ' column. Nothing was saved.'); });
  const ap = col('APPROVE'), rows = [];
  for (let i = 1; i < all.length; i++) { const v = all[i]; if (!v.some(c => String(c).trim() !== '')) continue;
    rows.push({ row: i + 1, v, approved: /^(true|yes|1|✓)$/i.test(String(v[ap]).trim()),
      fp: zbHash_(v.filter((c, j) => j !== ap).map(c => String(c).trim()).join('␟')).slice(0, 12) }); }
  return { sh, head, col, ap, rows };
}
const zbSrView_ = (T, x) => { const o = { row: x.row, fp: x.fp, approved: x.approved }; T.head.forEach((h, j) => { if (h && j !== T.ap) o[h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')] = String(x.v[j]).trim(); }); return o; };
const zbSrMatch_ = (T, x, a) => { const g = h => T.col(h) < 0 ? '' : String(x.v[T.col(h)]).trim();
  return g('RUN ID') === String(a.run_id).trim() && norm_(g('PROJECT ID')) === norm_(a.project_id) && (a.category == null || norm_(g('CATEGORY')) === norm_(a.category)) && (a.row == null || x.row === a.row); };
ZB_ACTIONS_.sync_review = {
  kind: 'read', needsProject: false,
  schema: { project_id: { type: 'string', max: 40 }, include_approved: { type: 'boolean' } },
  run: (r) => { const a = r.args || {}; let T; try { T = zbSrRead_(); } catch (e) { return { refused: zbErr_(e).replace(/\s*Nothing was saved\.?\s*$/, '') }; }
    const list = T.rows.filter(x => (a.include_approved || !x.approved) && (!a.project_id || norm_(x.v[T.col('PROJECT ID')]) === norm_(a.project_id))).slice(0, 200).map(x => zbSrView_(T, x));
    return { count: list.length, rows: list, note: 'Approve one with sync_review_approve (run_id, project_id, and row + fp from here), on Kiko\'s go. The tracker\'s own sync applies approved rows; Canvas never edits the project for it.' }; }
};
ZB_ACTIONS_.sync_review_approve = {
  // Safe to repeat: a row already approved answers unchanged.
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { run_id: { type: 'string', required: true, nonBlank: true, max: 80 }, project_id: { type: 'string', required: true, nonBlank: true, max: 40 },
    category: { type: 'string', max: 120 }, row: { type: 'number', positive: true }, fp: { type: 'string', re: /^[0-9a-f]{12}$/ } },
  run: (r) => { try { const a = r.args; return locked_(() => {
    const T = zbSrRead_(), hits = T.rows.filter(x => zbSrMatch_(T, x, a));
    if (!hits.length) return { refused: 'No ' + ZB_SR_TAB_ + ' row has run ' + a.run_id + ' for ' + a.project_id + (a.row != null ? ' on row ' + a.row : '') + ' now. It may have been applied and cleared. Read sync_review again. Nothing was saved.' };
    if (hits.length > 1) return { refused: hits.length + ' rows match (rows ' + hits.map(x => x.row).join(', ') + '). Send row (and category) from sync_review. Nothing was saved.' };
    const x = hits[0];
    if (x.approved) return { unchanged: true, row: x.row, approve: true, now: zbSrView_(T, x) };
    if (a.fp && a.fp !== x.fp) return { refused: 'Row ' + x.row + ' changed since you read it. Read sync_review again and show Kiko. Nothing was saved.' };
    const cell = T.sh.getRange(x.row, T.ap + 1);
    if (cell.getFormula && String(cell.getFormula() || '').charAt(0) === '=') return { refused: 'APPROVE on row ' + x.row + ' is a formula, so Canvas can\'t tick it. Nothing was saved.' };
    auditEdit_(T.sh, x.row, { headRow: 1 });
    cell.setValue(true); SpreadsheetApp.flush();
    const now = zbR1After_(() => String(T.sh.getRange(x.row, T.ap + 1).getDisplayValues()[0][0]).trim(), '');
    try { logEvent('Sync review approved', 'ChatGPT', a.project_id + ' run ' + a.run_id + ', row ' + x.row + ' (from the door)'); } catch (e) { /* logging never blocks */ }
    return { saved: true, row: x.row, approve: /^(true|yes|1|✓)$/i.test(now), now: zbSrView_(T, x), off: /^(true|yes|1|✓)$/i.test(now) ? [] : ['APPROVE'],
      note: 'APPROVE is ticked. The tracker\'s sync applies the row on its next run.' };
  }); } catch (e) { return zbR1Refuse_(e); } },
  check: (r, res) => zbR1Check_(r, res, x => ({ row: x.row, approve: !!x.approve, unchanged: !!x.unchanged }))
};

/* ---- MCP-05: CE Desk's extra columns (CE-EXTRA-COLUMN): Discount Rate and Add-on, kept on the CE draft as extra {disc, addon,
 * addonName} and per line l.disc (the discounted cost) and l.addon. Turning Discount Rate on does what CE Desk's Add column does:
 * a line with a list cost and no discount keeps its cost as the discount and takes the list cost back as Item cost. Turning a
 * column off keeps the line values, as CE Desk does. The ASF rate is not here (MCP-04 dropped). ---- */
const zbXNum_ = v => v === '' || v == null || gceNil_(v) ? null : Number(v);
const zbXSame_ = (a, b) => { const x = zbXNum_(a), y = zbXNum_(b); return x === null || y === null ? x === y : Math.abs(x - y) < .005; };
const zbXView_ = (key, d) => { const x = d.extra || {}; return { ce_key: key, discount_column: !!x.disc, addon_column: !!x.addon, addon_name: gceAddonLabel_(x),
  lines: d.lines.filter(l => l.reqId).map(l => ({ req_id: l.reqId, item: String(l.item || ''), item_cost: zbXNum_(l.unitCost), discount_rate: zbXNum_(l.disc), addon: zbXNum_(l.addon),
    base_price: x.addon ? gceBasePrice_(l, x) : undefined })) }; };
function zbCeColumns_(pid, a) {
  return locked_(() => {
    projectDoneLock_(pid);
    const ces = zbCeLoad_(pid, a.ce_key), lines = a.lines || [];
    if (ces.length > 1) throw new Error('This project has ' + ces.length + ' CEs (' + ces.map(c => c.key).join(', ') + '). Say which with ce_key. Nothing was saved.');
    const c = ces[0], d = c.d, was = zbXView_(c.key, d), col = a.columns || {};
    const x = Object.assign({ disc: false, addon: false, addonName: '' }, d.extra || {});
    // stale "from" values: refused before anything changes
    const stale = [];
    if (col.addon_name && zbOwn_(col.addon_name, 'from') && String(col.addon_name.from).trim() !== String(x.addonName || '').trim() && String(col.addon_name.to).trim() !== String(x.addonName || '').trim()) stale.push('addon_name is now ' + JSON.stringify(String(x.addonName || '')));
    const hits = lines.map(L => { const m = d.lines.filter(l => l.reqId === L.req_id);
      if (!m.length) throw new Error(L.req_id + ' is not a line on CE ' + c.key + '. Read ce_lines again. Nothing was saved.');
      if (m.length > 1) throw new Error(L.req_id + ' is on ' + m.length + ' lines of CE ' + c.key + '. Change it in CE Desk. Nothing was saved.');
      return { L, l: m[0] }; });
    // Codex review, PR 911: with the Discount Rate column off the draft holds no discount, but ce_lines shows the Requirements
    // row's discounted cost; a "from" equal to that is the value the agent read, not a stale one.
    const reqs = gceReqs_(pid), rq = {}; reqs.forEach(r => { if (r.reqId) rq[r.reqId] = r; });
    hits.forEach(({ L, l }) => [['discount_rate', 'disc'], ['addon', 'addon']].forEach(([k, f]) => {
      const readOk = k === 'discount_rate' && zbXNum_(l.disc) === null && rq[L.req_id] && L[k] && zbXSame_(rq[L.req_id].disc, L[k].from);
      if (L[k] && zbOwn_(L[k], 'from') && !readOk && !zbXSame_(l[f], L[k].from) && !zbXSame_(l[f], L[k].to)) stale.push(L.req_id + ' ' + k + ' is now ' + JSON.stringify(zbXNum_(l[f]))); }));
    if (stale.length) throw new Error('Changed since you read it: ' + stale.join('; ') + '. Read it again. Nothing was saved.');
    const on = { disc: col.discount && zbOwn_(col.discount, 'to') ? !!col.discount.to : !!x.disc, addon: col.addon && zbOwn_(col.addon, 'to') ? !!col.addon.to : !!x.addon };
    hits.forEach(({ L, l }) => { if (L.discount_rate && !on.disc) throw new Error('The Discount Rate column is off on CE ' + c.key + '. Turn it on (columns.discount) in the same call. Nothing was saved.');
      if (L.addon && !on.addon) throw new Error('The ' + gceAddonLabel_(x) + ' column is off on CE ' + c.key + '. Turn it on (columns.addon) in the same call. Nothing was saved.'); });
    // Codex review, PR 911: every CE read takes a line's discount back from its Requirements row (gceWithLive_), so a
    // discount set only on the draft would be lost. The Requirements row takes it first, the way ce_save_version writes it
    // ('discounted cost'). A new discount drops a fixed price, as CE Desk's discount box does (CEDesk.html bindEditor). Lines
    // that read skips (free, sub-items, unchecked, a fixed price kept) keep it on the draft alone.
    const dChg = ({ L, l }) => L.discount_rate && !zbXSame_(l.disc, L.discount_rate.to);
    const reqSet = hits.filter(h => h.L.discount_rate && h.l.section !== 'unc' && !h.l.free && !gceSubsOf_(h.l).length && (typeof h.l.fixed !== 'number' || dChg(h)))
      .map(({ L }) => ({ reqId: L.req_id, set: { 'discounted cost': L.discount_rate.to == null ? '' : Number(L.discount_rate.to) } }));
    if (reqSet.length) { const none = reqSet.filter(o => !rq[o.reqId]).map(o => o.reqId);
      if (none.length) throw new Error('Requirements has no row for ' + none.join(', ') + ', so its discount can\'t be kept. Nothing was saved.');
      const rr = updateCeRequirementLines(pid, reqSet) || {};
      if ((rr.skipped || []).length) throw new Error('Requirements did not take the discount: ' + rr.skipped.join('; ') + '. The CE draft was not changed; read ce_lines again.'); }
    const before = JSON.stringify({ extra: d.extra || null, lines: d.lines.map(l => [l.unitCost, l.disc, l.addon]) });
    if (on.disc && !x.disc) d.lines.forEach(l => { if (l.listCost != null && (l.disc == null || l.disc === '') && typeof l.fixed !== 'number') { l.disc = l.unitCost; l.unitCost = l.listCost; } });
    x.disc = on.disc; x.addon = on.addon;
    if (col.addon_name) x.addonName = String(col.addon_name.to).replace(/\s+/g, ' ').trim();
    hits.forEach(h => { const { L, l } = h; if (dChg(h)) { l.fixed = null; l.missing = false; }
      if (L.discount_rate) l.disc = L.discount_rate.to == null ? '' : Number(L.discount_rate.to); if (L.addon) l.addon = L.addon.to == null ? '' : Number(L.addon.to); });
    d.extra = x.disc || x.addon ? x : null;
    if (JSON.stringify({ extra: d.extra || null, lines: d.lines.map(l => [l.unitCost, l.disc, l.addon]) }) === before) return Object.assign({ unchanged: true, was, now: was }, { ce_key: c.key });
    dbSet('ces/' + c.key, JSON.stringify(Object.assign(d, { updatedAt: new Date().toISOString(), savedBy: 'ChatGPT' })));
    const back = zbR1After_(() => zbCeLoad_(pid, c.key)[0], null), now = back ? zbXView_(c.key, back.d) : null, off = [];
    if (!now) off.push('the CE');
    else { if (now.discount_column !== on.disc) off.push('discount_column'); if (now.addon_column !== on.addon) off.push('addon_column');
      if (col.addon_name && now.addon_name !== gceAddonLabel_(x)) off.push('addon_name');
      hits.forEach(({ L }) => { const bl = now.lines.find(y => y.req_id === L.req_id);
        if (L.discount_rate && (!bl || !zbXSame_(bl.discount_rate, L.discount_rate.to))) off.push(L.req_id + ' discount_rate');
        if (L.addon && (!bl || !zbXSame_(bl.addon, L.addon.to))) off.push(L.req_id + ' addon'); }); }
    try { logEvent('CE columns saved', 'CE Desk', pid + ' ' + c.key + ' (from the door)'); } catch (e) { /* logging never blocks */ }
    return { saved: true, ce_key: c.key, was, now, off, note: 'Saved in CE Desk. The CE PDF changes with the next ce_save_version, on Kiko\'s go.' };
  });
}
const zbXLineNum_ = () => zbNumFT_({ type: 'number', required: true, min: 0, nullable: true });
ZB_ACTIONS_.ce_columns_save = {
  // Safe to repeat: values already there save nothing.
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { ce_key: { type: 'string', re: /^[A-Za-z0-9_-]{1,60}$/ },
    columns: { type: 'object', minKeys: 1, fields: { discount: { type: 'object', fields: { from: { type: 'boolean' }, to: { type: 'boolean', required: true } } },
      addon: { type: 'object', fields: { from: { type: 'boolean' }, to: { type: 'boolean', required: true } } },
      addon_name: { type: 'object', fields: { from: { type: 'string', max: 60 }, to: { type: 'string', required: true, max: 60 } } } } },
    lines: { type: 'array', minItems: 1, maxItems: 200, items: { req_id: { type: 'string', required: true, nonBlank: true, max: 60 },
      discount_rate: zbXLineNum_(), addon: zbXLineNum_() } } },
  run: (r) => { const a = r.args || {};
    if (!a.columns && !a.lines) return { refused: 'Say what to change: columns, lines or both. Nothing was saved.' };
    if ((a.lines || []).some(L => !L.discount_rate && !L.addon)) return { refused: 'Each line needs discount_rate or addon. Nothing was saved.' };
    try { return zbCeColumns_(r.project_id, a); } catch (e) { return zbR1Refuse_(e); } },
  check: (r, res) => zbR1Check_(r, res, x => ({ ce_key: x.ce_key, unchanged: !!x.unchanged }))
};

/* ---- MCP-07: a CE line's pictures. CE Desk's own saves: uploadCeImage (the project's CE Images folder) and
 * setCeRequirementImages (the Requirements row's image cell); the draft's line keeps the same list (l.imgs). Up to 10 per line. ---- */
const ZB_CEIMG_MAX_ = 10;
const ZB_CEIMG_FILES_ = { type: 'array', required: true, minItems: 1, maxItems: ZB_CEIMG_MAX_, items: { name: { type: 'string', required: true, nonBlank: true, max: 150 },
  mime: { type: 'string', required: true, oneOf: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
  data: { type: 'string', required: true, nonBlank: true, max: 14000000, re: /^[A-Za-z0-9+/=]+$/ } } };
ZB_ACTIONS_.ce_requirement_images = {
  // Not retried on its own: an add twice would add the pictures twice. The ledger's command_id keeps one call to one save.
  kind: 'write', needsProject: true,
  schema: { req_id: { type: 'string', required: true, nonBlank: true, max: 60 }, ce_key: { type: 'string', re: /^[A-Za-z0-9_-]{1,60}$/ },
    mode: { type: 'string', required: true, oneOf: ['add', 'replace'] }, files: ZB_CEIMG_FILES_ },
  run: (r) => { try { const pid = r.project_id, a = r.args; return locked_(() => {
    projectDoneLock_(pid);
    const req = String(a.req_id).trim(), hits = [];
    zbCeLoad_(pid, a.ce_key).forEach(c => c.d.lines.forEach(l => { if (l.reqId === req) hits.push({ c, l }); }));
    if (!hits.length) return { refused: req + ' is not a line on this project\'s CE. Read ce_lines again. Nothing was saved.' };
    if (hits.length > 1) return { refused: req + ' is on ' + hits.length + ' CE lines (' + hits.map(h => h.c.key).join(', ') + '). Say which with ce_key. Nothing was saved.' };
    const { c, l } = hits[0], rm = {}; gceReqs_(pid).forEach(x => { if (x.reqId) rm[x.reqId] = x.imgs || []; });
    if (!zbOwn_(rm, req)) return { refused: 'Requirements has no row for ' + req + ', so its pictures can\'t be saved. Nothing was saved.' };
    const was = gceLineImgs_(l, rm).slice(), keep = a.mode === 'replace' ? [] : was;
    if (keep.length + a.files.length > ZB_CEIMG_MAX_) return { refused: 'A line takes up to ' + ZB_CEIMG_MAX_ + ' pictures; ' + req + ' has ' + was.length + '. Nothing was saved.' };
    const ids = a.files.map((f, i) => uploadCeImage({ pid, reqId: req, base64: f.data, mime: f.mime, n: i + 1 }));
    const list = keep.concat(ids);
    setCeRequirementImages([{ reqId: req, ids: list }]);
    l.imgs = list.slice();
    dbSet('ces/' + c.key, JSON.stringify(Object.assign(c.d, { updatedAt: new Date().toISOString(), savedBy: 'ChatGPT' })));
    const back = zbR1After_(() => (gceReqs_(pid).filter(x => x.reqId === req)[0] || {}).imgs || null, null);
    try { logEvent('CE pictures saved', 'CE Desk', pid + ' ' + req + ': ' + a.mode + ' ' + ids.length + ' (from the door)'); } catch (e) { /* logging never blocks */ }
    return { saved: true, ce_key: c.key, req_id: req, mode: a.mode, was, now: back || list, added: ids,
      off: back && back.join(' ') === list.join(' ') ? [] : ['the line\'s pictures'],
      note: 'Saved as in CE Desk. The CE PDF shows them after the next ce_save_version, on Kiko\'s go.' };
  }); } catch (e) {
    const m = zbErr_(e); if (/^(Images must be|An image was empty|An image is over)/.test(m)) return { refused: m + ' Nothing was saved.' };
    return zbR1Refuse_(e); } },
  check: (r, res) => zbR1Check_(r, res, x => ({ req_id: x.req_id, pictures: (x.now || []).length }))
};

/* ---- MCP-14: fix one PA row (Finance Desk's collection records). Checked like Finance Desk's delete (deletePaRow): the row's
 * project, net amount and clearing reference must still be the ones the agent read (R-AGT-11). Cells are written the way
 * appendPaRow writes them. No deletes; a collection receipt already made from the row is not changed. ---- */
const ZB_PA_F_ = { invoice_ref: 2, clearing_ref: 3, clearing_date: 4, gross: 5, wht: 6, net: 7, status: 12, received_date: 13 };
const zbPaNum_ = x => Number(String(x || '').replace(/[^0-9.-]/g, '')) || 0;
const ZB_PA_DAY_ = { type: 'string', re: /^(\d{4}-\d{2}-\d{2})?$/ };
function zbPaCell_(k, v) {
  if (v === '' || v == null) return '';
  if (k === 'gross' || k === 'wht' || k === 'net') return Math.round(Number(v) * 100) / 100;
  if (k === 'clearing_date' || k === 'received_date') { const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/); return new Date(+m[1], +m[2] - 1, +m[3]); }
  const s = safe_(String(v).trim()); return /^0\d+$/.test(s) || /^\d{12,}$/.test(s) ? "'" + s : s;
}
function zbPaSame_(k, held, v) {
  if (k === 'gross' || k === 'wht' || k === 'net') return String(held).trim() === '' ? v === '' || v == null : v !== '' && v != null && Math.abs(zbPaNum_(held) - Number(v)) < .005;
  if (k === 'clearing_date' || k === 'received_date') return (zbGpIso_(held) || String(held).trim()) === String(v == null ? '' : v);
  return String(held).trim() === String(v == null ? '' : v).trim();
}
ZB_ACTIONS_.collection_edit = {
  // Safe to repeat: fields already at their new value are skipped, and a row already holding every change passes the from check.
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { row: { type: 'number', required: true, positive: true },
    from: { type: 'object', required: true, fields: { project_id: { type: 'string', required: true, nonBlank: true, max: 40 }, net: { type: 'number', required: true },
      clearing_ref: { type: 'string', max: 120 } } },   // must be sent, but may be blank (collection_add leaves it optional): checked in run
    changes: { type: 'object', required: true, minKeys: 1, fields: { invoice_ref: { type: 'string', max: 120 }, clearing_ref: { type: 'string', max: 120 },
      clearing_date: ZB_PA_DAY_, received_date: ZB_PA_DAY_, gross: { type: 'number', min: 0, clearable: true }, wht: { type: 'number', min: 0, clearable: true },
      net: { type: 'number', positive: true }, status: { type: 'string', oneOf: ['Paid', 'For Clearing', 'Pending'] } } } },
  run: (r) => { try { const a = r.args, rn = a.row, ch = a.changes, keys = Object.keys(ch);
    if (!zbOwn_(a.from, 'clearing_ref')) return { refused: 'from.clearing_ref is missing: send the clearing reference as read ("" when blank). Nothing was saved.' };
    // Codex review, PR 911: a date like 2026-02-31 passes the format but is not a real day; refused before anything is written.
    const badDay = ['clearing_date', 'received_date'].filter(k => { const m = String(ch[k] || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!m) return false;
      const t = new Date(+m[1], +m[2] - 1, +m[3]); return t.getFullYear() !== +m[1] || t.getMonth() !== +m[2] - 1 || t.getDate() !== +m[3]; });
    if (badDay.length) return { refused: badDay.map(k => k + ' ' + ch[k] + ' is not a real date').join('; ') + '. Nothing was saved.' };
    return withLock_(() => {
    if (!(rn > 1) || Math.floor(rn) !== rn) return { refused: 'row must be a PA data row number (2 or more). Nothing was saved.' };
    const sh = book_(TRACKER_ID).getSheetByName('PA');
    if (!sh) throw new Error('the PA tab was not found in 2026 Project Tracker. Nothing was saved.');
    const last = sh.getLastRow();
    if (rn > last) return { refused: 'PA row ' + rn + ' no longer exists. Read the collections again. Nothing was saved.' };
    const v = sh.getRange(rn, 1, 1, 14).getDisplayValues()[0], f = a.from;
    const view = w => ({ row: rn, project_id: String(w[0]).trim(), invoice_ref: String(w[2]).trim(), clearing_ref: String(w[3]).trim(), clearing_date: zbGpIso_(w[4]) || String(w[4]).trim(),
      gross: String(w[5]).trim(), wht: String(w[6]).trim(), net: String(w[7]).trim(), status: String(w[12]).trim(), received_date: zbGpIso_(w[13]) || String(w[13]).trim() });
    const was = view(v), pidOk = norm_(v[0]) === norm_(f.project_id);
    // Codex review, PR 911: the row is the one read when net and clearing reference both still match the read, or when every
    // change already sits on it (this same call, retried). A row that matches only half of each is another payment.
    const exact = Math.abs(zbPaNum_(v[7]) - f.net) < .005 && String(v[3]).trim() === String(f.clearing_ref).trim();
    const retry = keys.every(k => zbPaSame_(k, v[ZB_PA_F_[k]], ch[k]));
    if (!pidOk || !(exact || retry)) return { refused: 'PA row ' + rn + ' changed since you read it: it now has project ' + was.project_id + ', net ' + was.net + ', clearing reference ' + (was.clearing_ref || 'blank') + '. Nothing was saved.' };
    const todo = keys.filter(k => !zbPaSame_(k, v[ZB_PA_F_[k]], ch[k]));
    if (!todo.length) return { unchanged: true, was, now: was, off: [] };
    if (todo.indexOf('net') >= 0 || todo.indexOf('clearing_ref') >= 0) {
      const net = zbOwn_(ch, 'net') ? ch.net : zbPaNum_(v[7]), clr = String(zbOwn_(ch, 'clearing_ref') ? ch.clearing_ref : v[3]).trim();
      const all = last > 1 ? sh.getRange(2, 1, last - 1, 14).getDisplayValues() : [];
      const dup = all.findIndex((w, i) => i + 2 !== rn && norm_(w[0]) === norm_(v[0]) && Math.abs(zbPaNum_(w[7]) - net) < .005 && String(w[3]).trim() === clr);
      if (dup > -1) return { refused: 'PA row ' + (dup + 2) + ' already has this payment (same project, amount and clearing reference). Nothing was saved.' };
    }
    auditEdit_(sh, rn, { headRow: 1 });
    todo.forEach(k => sh.getRange(rn, ZB_PA_F_[k] + 1).setValue(zbPaCell_(k, ch[k])));
    SpreadsheetApp.flush();
    const b = zbR1After_(() => sh.getRange(rn, 1, 1, 14).getDisplayValues()[0], null);
    const off = !b ? ['the PA row'] : todo.filter(k => !zbPaSame_(k, b[ZB_PA_F_[k]], ch[k]));
    let receipt = '';
    try { const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0].map(h => String(h).trim().toLowerCase()), cc = head.indexOf('cr number');
      if (cc >= 0) receipt = String(sh.getRange(rn, cc + 1).getDisplayValues()[0][0] || '').trim(); } catch (e) { receipt = ''; }
    try { logEvent('Collection edited', 'ChatGPT', String(v[0]).trim() + ': PA row ' + rn + ', ' + todo.join(', ') + ' (from the door)'); } catch (e) { /* logging never blocks */ }
    return { saved: true, was, now: b ? view(b) : null, changed: todo, off,
      note: receipt ? 'Collection receipt ' + receipt + ' was made from this row before the fix and was not changed. Tell Kiko; a new receipt is made only on his go.' : '' };
  }); } catch (e) { return zbR1Refuse_(e); } },
  check: (r, res) => zbR1Check_(r, res, x => ({ pa_row: x.now ? x.now.row : r.args.row, unchanged: !!x.unchanged }))
};

/* ---- MCP-11: a supplier award goes to Kiko as a Cue card (R-AGT-12). The card is an Agent Drafts row of type supplier_award;
 * Kiko's Approve in Cue runs Canvas's awardEntry (the Award button) with its checks; Reject changes nothing (AgentDrafts.gs). ---- */
ZB_ACTIONS_.supplier_award_request = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { agent: { type: 'string', required: true, nonBlank: true, max: 40 }, scope_id: { type: 'string', required: true, re: ZB_SID_RE_ },
    entry_id: { type: 'string', required: true, re: ZB_EID_RE_ } },
  run: (r) => { try { return awdAdd_(r.project_id, r.args); } catch (e) { return zbR1Refuse_(e); } },
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : res && res.draft_id ? { ok: true, evidence: { draft_id: res.draft_id, status: res.status } } : { ok: false, error: 'the award card gave no answer' }
};

ZB_GPT_ACTIONS_.push('sync_review', 'sync_review_approve', 'ce_columns_save', 'ce_requirement_images', 'collection_edit', 'supplier_award_request');
ZB_GPT_ONLY_.push('sync_review', 'sync_review_approve', 'ce_columns_save', 'ce_requirement_images', 'collection_edit', 'supplier_award_request');   // never through a signed Cue call
ZB_GPT_ROLE_SAVES_.accounts.push('sync_review_approve', 'ce_columns_save', 'ce_requirement_images');
ZB_GPT_ROLE_SAVES_.finance.push('collection_edit');
ZB_GPT_ROLE_SAVES_.events.push('supplier_award_request');

/* ---- AGENT-TOOLS-R3-2026-12-15 (MCP-15, MCP-16; rules R-AGT-13..16, ADR-0292; Round 3 spec approved 15 Dec 2026 18:09:20Z). Both
 * make a Cue card (AgentDrafts.gs pfx and bkc); Canvas saves only on Kiko's Approve. ---- */
const zbR3Card_ = what => (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
  : res && res.draft_id ? { ok: true, evidence: { draft_id: res.draft_id, status: res.status } } : { ok: false, error: 'the ' + what + ' card gave no answer' };
const zbR3Fix_ = () => ({ type: 'object', fields: { from: { type: 'string', max: 500 }, to: { type: 'string', required: true, max: 500 } } });
ZB_ACTIONS_.paid_expense_fix_request = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { agent: { type: 'string', required: true, nonBlank: true, max: 40 },
    request_id: { type: 'string', required: true, re: /^AP-[A-Za-z0-9-]{3,40}$/ }, scope_id: { type: 'string', required: true, re: /^SCP\d{2}-\d{3,}-\d{2,}$/ },
    reason: { type: 'string', required: true, nonBlank: true, max: 300 },
    changes: { type: 'object', required: true, minKeys: 1, fields: { payee: zbR3Fix_(), cost_item: zbR3Fix_(), payment_stage: zbR3Fix_(),
      payment_date_required: zbR3Fix_(), cost_type: zbR3Fix_() } } },
  run: (r) => { try { return pfxAdd_(r.project_id, r.args); } catch (e) { return zbR1Refuse_(e); } },
  check: zbR3Card_('paid request fix')
};
ZB_ACTIONS_.bank_change_request = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { agent: { type: 'string', required: true, nonBlank: true, max: 40 }, raketeer_no: { type: 'string', max: 40 }, supplier_id: { type: 'string', max: 40 },
    old_last4: { type: 'string', re: /^\d{4}$/ },
    bank: { type: 'string', required: true, nonBlank: true, max: 100 }, account_name: { type: 'string', required: true, nonBlank: true, max: 150 },
    account_number: { type: 'string', required: true, nonBlank: true, max: 60 }, reason: { type: 'string', required: true, nonBlank: true, max: 300 } },
  run: (r) => { try { return bkcAdd_(r.args); } catch (e) { return zbR1Refuse_(e); } },
  check: zbR3Card_('bank change')
};
ZB_GPT_ACTIONS_.push('paid_expense_fix_request', 'bank_change_request');
ZB_GPT_ONLY_.push('paid_expense_fix_request', 'bank_change_request');   // never through a signed Cue call
ZB_GPT_ROLE_SAVES_.finance.push('paid_expense_fix_request', 'bank_change_request');
ZB_GPT_ROLE_SAVES_.admin.push('bank_change_request');

/* ---- AGENT-RESTRICTIONS-2026-12-16 (R-AGT-19, ADR-0295): an agent's switch of one unpaid payment request to another account is a
 * Cue card. request_bank_change_request runs request_bank_set's checks, files the authorization in the project's Admin folder ›
 * Payment Authorizations now, and adds a bank_change card (target "request"); Canvas writes the account only on Kiko's Approve
 * (bkcReqApprove_, AgentDrafts.gs). request_bank_set stays with Kiko's own ChatGPT key. ---- */
ZB_ACTIONS_.request_bank_change_request = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: Object.assign({ agent: { type: 'string', required: true, nonBlank: true, max: 40 }, reason: { type: 'string', max: 300 } },
    ZB_ACTIONS_.request_bank_set.schema),
  run: (r, proj) => { try { return bkcReqAdd_(r, proj); } catch (e) { return zbR1Refuse_(e); } },
  check: zbR3Card_('request bank change')
};
ZB_GPT_ACTIONS_.push('request_bank_change_request');
ZB_GPT_ONLY_.push('request_bank_change_request');   // never through a signed Cue call

/* HELP-QA-2026-10-27 (Kiko 01:48Z "Can you store How to questions? and What is questions?", 02:00Z "Yes, Canvas tab", 02:34Z
 * "Yes, build it"; spec specs/help-qa-bank.md). The "Help Q&A" tab in the activity book holds How to and What is answers for
 * crew, clients and suppliers. help_qa reads the Live rows (Cue matches a pasted question against them, in code). help_qa_add
 * adds one question nobody has answered yet as a Draft row, for Kiko to answer in the tab. Draft rows are never read out. */
const HQ_TAB_ = 'Help Q&A';
const HQ_HEAD_ = ['ID', 'Audience', 'Type', 'Question', 'Answer', 'Opens (Canvas page)', 'Also asked as', 'Status', 'Updated'];
const HQ_AUD_ = ['Crew', 'Client', 'Supplier', 'All'], HQ_PRE_ = { Crew: 'CRW', Client: 'CLI', Supplier: 'SUP', All: 'ALL' };
const hqNorm_ = s => String(s == null ? '' : s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function hqSheet_() { return logSheet_().getParent().getSheetByName(HQ_TAB_); }
/** Every row of the tab as objects. The header row names the columns, so a column moved by hand still reads right. */
function hqRows_(sh) {
  if (!sh || sh.getLastRow() < 2) return [];
  const v = sh.getRange(1, 1, sh.getLastRow(), Math.max(sh.getLastColumn(), HQ_HEAD_.length)).getDisplayValues(), h = v[0].map(x => String(x).trim());
  const col = k => h.indexOf(k);
  return v.slice(1).map(r => { const o = {}; HQ_HEAD_.forEach(k => { o[k] = col(k) >= 0 ? String(r[col(k)] || '').trim() : ''; }); return o; }).filter(o => o.ID || o.Question);
}
/** help_qa: the Live rows for one audience (and the All rows), or every Live row. Nothing else leaves the tab. */
function zbHelpQa_(aud) {
  return hqRows_(hqSheet_()).filter(o => o.Status === 'Live' && o.Question && o.Answer && (!aud || aud === 'All' || o.Audience === aud || o.Audience === 'All'))
    .map(o => ({ id: o.ID, audience: o.Audience, type: o.Type, question: o.Question, answer: o.Answer, opens: o['Opens (Canvas page)'],
      also: o['Also asked as'].split(';').map(x => x.trim()).filter(Boolean).slice(0, 20) }));
}
/** help_qa_add: one Draft row (no answer) for a question the bank does not answer yet. The same question twice adds nothing. */
function zbHelpQaAdd_(a) {
  const q = String(a.question).replace(/\s+/g, ' ').trim(), aud = a.audience || 'All';
  return locked_(() => {
    const sh = hqSheet_();
    if (!sh) return { ok: false, error: 'The Help Q&A tab is missing in Canvas.' };
    const rows = hqRows_(sh), same = rows.find(o => hqNorm_(o.Question) === hqNorm_(q) || o['Also asked as'].split(';').some(x => hqNorm_(x) === hqNorm_(q)));
    if (same) return { ok: true, existed: true, id: same.ID, status: same.Status };
    const pre = HQ_PRE_[aud] + '-Q-', n = rows.reduce((m, o) => o.ID.indexOf(pre) === 0 ? Math.max(m, parseInt(o.ID.slice(pre.length), 10) || 0) : m, 0);
    const id = pre + ('0' + (n + 1)).slice(-2), safe = v => /^[=+\-@]/.test(v) ? "'" + v : v;   // text is never read as a formula
    sh.appendRow([id, aud, '', safe(q), '', '', '', 'Draft', Utilities.formatDate(new Date(), 'Asia/Manila', 'yyyy-MM-dd')]);
    return { ok: true, existed: false, id, status: 'Draft' };
  });
}
ZB_ACTIONS_.help_qa = {
  kind: 'read', needsProject: false, schema: { audience: { type: 'string', oneOf: HQ_AUD_ } },
  run: (r) => zbHelpQa_(r.args.audience || '')
};
ZB_ACTIONS_.help_qa_add = {
  kind: 'queue', needsProject: false,
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ }, audience: { type: 'string', oneOf: HQ_AUD_ },
    question: { type: 'string', required: true, nonBlank: true, max: 300 } },
  run: (r) => zbHelpQaAdd_(r.args)
};

/* CUE-INVOICE-LINE-2026-10-27 (Kiko 09:20Z "give cue edit rights and look up rights"; specs/transfer-lookup-invoice-edit.md).
 * bi_list (read): the billing invoices and POs of the projects in the BI and PO tabs that best match a name, ID or account.
 * invoice_line (write, a claimed plan's command, so it runs once after Kiko's Approve in Cue): puts one line, such as a Telus REC
 * number, at the start of a BI's DESCRIPTION, under the same lock as Finance Desk's Edit invoice (not Paid, no payment advice).
 * When the project has no BI yet, it goes at the start of the unbilled PO's Full Description, which New invoice copies into the
 * invoice's Description. Either way the line prints under "Purchase Order #" on the With PO layout. Nothing else changes. */
const ZB_INV_MAX_ = { line: 200, desc: 2000, projects: 3 };
function zbInvTab_(name) {
  const sh = book_(TRACKER_ID).getSheetByName(name);
  if (!sh) throw new Error('the ' + name + ' tab was not found in 2026 Project Tracker');
  const v = sh.getLastRow() > 1 ? sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getDisplayValues() : [sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0]];
  const head = v[0].map(h => String(h).trim().toUpperCase());
  return { sh, head, rows: v.slice(1).map((r, i) => ({ r: i + 2, at: h => { const c = head.indexOf(h); return c < 0 ? '' : String(r[c]).trim(); } })) };
}
function zbBiList_(query) {
  const B = zbInvTab_('BI'), O = zbInvTab_('PO'), ids = {};
  B.rows.forEach(x => { const id = x.at('PROJECT ID'); if (id && x.at('BI NUMBER')) ids[id] = true; });
  O.rows.forEach(x => { const id = x.at('PROJECT ID'); if (id && x.at('PO NO')) ids[id] = true; });
  const raw = String(query || '').trim().toLowerCase(), want = aiToks_(raw).filter(t => t && AI_GENERIC_TOKS_.indexOf(t) < 0);
  const projects = getProjectsAll_().filter(p => p.id && ids[p.id]).map(p => {
    const hay = aiToks_([p.id, p.name, p.account].join(' '));
    const score = String(p.id).toLowerCase() === raw ? 100 : want.filter(w => hay.indexOf(w) >= 0 || (w.length >= 4 && hay.some(h => h.indexOf(w) === 0))).length;
    return { p, score };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, ZB_INV_MAX_.projects);
  return { projects: projects.map(({ p, score }) => {
    const billedPo = {};
    const bis = B.rows.filter(x => x.at('PROJECT ID') === p.id && x.at('BI NUMBER')).map(x => {
      const no = x.at('BI NUMBER'); if (x.at('PO NO')) billedPo[x.at('PO NO')] = true;
      return { no, status: x.at('STATUS'), sent: x.at('SENT TO CLIENT'), po_no: x.at('PO NO'), description: x.at('DESCRIPTION'), pdf: x.at('BI PDF LINK'),
        locked: biEditWhy_(x, no) };
    });
    const pos = O.rows.filter(x => x.at('PROJECT ID') === p.id && x.at('PO NO')).map(x => ({ no: x.at('PO NO'), description: x.at('FULL DESCRIPTION'),
      line_item: x.at('LINE ITEM DESCRIPTION'), billed: !!billedPo[x.at('PO NO')] }));
    return { project_id: String(p.id), name: String(p.name || ''), account: String(p.account || ''), score, bis, pos };
  }) };
}
/** The new description: the line first (so the printed form, three description lines at most, never cuts it), then the old text. */
function zbInvJoin_(line, old) {
  const l = String(line || '').replace(/\s+/g, ' ').trim(), o = String(old || '').trim();
  if (o.indexOf(l) >= 0) return o;
  return (o ? l.replace(/[.;,:\s]+$/, '') + '. ' + o : l).slice(0, ZB_INV_MAX_.desc);
}
function zbInvoiceLine_(pid, a) {
  const line = String(a.line || '').replace(/\s+/g, ' ').trim();
  if (!!a.bi_no === !!a.po_no) return { refused: 'Name either the BI number or the PO number. Nothing was saved.' };
  return withLock_(function () {
    if (a.bi_no) {
      const T = zbInvTab_('BI'), want = String(a.bi_no).trim(), x = T.rows.filter(y => y.at('BI NUMBER') === want)[0];
      if (!x) return { refused: 'BI ' + want + ' is not in the BI tab. Nothing was saved.' };
      if (x.at('PROJECT ID') !== pid) return { refused: 'BI ' + want + ' belongs to ' + (x.at('PROJECT ID') || 'no project') + ', not ' + pid + '. Nothing was saved.' };
      const why = biEditWhy_(x, want); if (why) return { refused: why + ' Nothing was saved.' };
      const c = T.head.indexOf('DESCRIPTION'); if (c < 0) return { refused: 'the BI tab has no DESCRIPTION column. Nothing was saved.' };
      if (T.sh.getRange(x.r, c + 1).getFormula()) return { refused: 'DESCRIPTION on BI ' + want + ' is a formula, so it can\'t be changed here. Nothing was saved.' };
      const was = x.at('DESCRIPTION'), to = zbInvJoin_(line, was);
      if (to === was) return { saved: true, already: true, where: 'bi', bi_no: want, row: x.r, was, now: was };
      auditEdit_(T.sh, x.r, { headRow: T.headRow });
      T.sh.getRange(x.r, c + 1).setValue(safe_(to));
      const now = String(T.sh.getRange(x.r, c + 1).getDisplayValue()).trim();
      try { logEvent('Edited billing invoice', 'Cue', 'BI ' + want + ': Description (' + line + ')'); } catch (e) { /* logging never blocks a save */ }
      return { saved: true, where: 'bi', bi_no: want, row: x.r, was, now, pdf: x.at('BI PDF LINK') };
    }
    const T = zbInvTab_('PO'), want = String(a.po_no).trim(), x = T.rows.filter(y => y.at('PROJECT ID') === pid && y.at('PO NO') === want)[0];
    if (!x) return { refused: 'PO ' + want + ' is not listed for ' + pid + ' in the PO tab. Nothing was saved.' };
    const billed = zbInvTab_('BI').rows.filter(y => y.at('PROJECT ID') === pid && y.at('PO NO') === want)[0];
    if (billed) return { refused: 'PO ' + want + ' is already on BI ' + billed.at('BI NUMBER') + '. Put the line on that BI instead. Nothing was saved.' };
    const c = T.head.indexOf('FULL DESCRIPTION'); if (c < 0) return { refused: 'the PO tab has no Full Description column. Nothing was saved.' };
    if (T.sh.getRange(x.r, c + 1).getFormula()) return { refused: 'Full Description on PO ' + want + ' is a formula, so it can\'t be changed here. Nothing was saved.' };
    const was = x.at('FULL DESCRIPTION'), to = zbInvJoin_(line, was);
    if (to === was) return { saved: true, already: true, where: 'po', po_no: want, row: x.r, was, now: was };
    auditEdit_(T.sh, x.r, { headRow: 1 });
    T.sh.getRange(x.r, c + 1).setValue(safe_(to));
    const now = String(T.sh.getRange(x.r, c + 1).getDisplayValue()).trim();
    try { logEvent('Edited PO description', 'Cue', 'PO ' + want + ': ' + line); } catch (e) { /* logging never blocks a save */ }
    return { saved: true, where: 'po', po_no: want, row: x.r, was, now };
  });
}
ZB_ACTIONS_.bi_list = {
  kind: 'read', needsProject: false, schema: { query: { type: 'string', required: true, nonBlank: true, max: 200 } },
  run: (r) => zbBiList_(r.args.query)
};
ZB_ACTIONS_.invoice_line = {
  kind: 'write', needsProject: true, retrySafe: true,
  schema: { line: { type: 'string', required: true, nonBlank: true, max: 200 }, bi_no: { type: 'string', re: /^\d{1,6}$/ },
    po_no: { type: 'string', re: /^[A-Za-z0-9-]{3,40}$/ } },
  run: (r) => zbInvoiceLine_(r.project_id, r.args),
  check: (r, res) => {
    if (res && res.refused) return { ok: false, rejected: true, error: res.refused };
    const l = String(r.args.line || '').replace(/\s+/g, ' ').trim().replace(/[.;,:\s]+$/, '');
    return res && res.saved && String(res.now || '').indexOf(l) >= 0 ? { ok: true } : { ok: false, error: 'read back differs: ' + String((res && res.now) || '').slice(0, 200) };
  }
};

/* CUE-GENERIC-BRIDGE-2026-10-27 (Kiko 27 Oct 10:10Z "Yes, build it"; Cue spec specs/generic-bridge.md). Four general actions, so a
 * new kind of Cue lookup or edit needs a row on the allow-list instead of a Canvas release:
 *   allow_list (read)      what Cue may touch now, and its fingerprint.
 *   read_rows (read)       rows of one allowed tab, allowed columns only, with filters and 500-row pages.
 *   write_rows (write)     updates one row found by its key column, or adds one, in allowed columns only. Never deletes.
 *   run_function (either)  a server-owned wrapper opted in by a protected sheet row; source fixes its kind and arguments.
 *   allow_list_set (write) adds or changes one tab row as a claimed plan's command. It cannot configure function capabilities.
 * The list is the tab "_Cue Allow List" in the Ledger sheet (ZAD_LEDGER_ID). The bridge makes it on first use, with the seed rows
 * below, and protects it so only Kiko (and the sheet's owner and this script) can edit it. If the protection is missing or anyone
 * else can edit it, every action here is Blocked. The never-lists below are code, so no sheet edit can open them. */
const ZB_ALLOW_TAB_ = '_Cue Allow List';
const ZB_ALLOW_HEAD_ = ['Type', 'Book', 'Name', 'Read columns', 'Write columns', 'Key column', 'Mode', 'Arguments', 'Approved', 'On'];
const ZB_ALLOW_SEED_ = [
  ['tab', 'Tracker', 'BI', 'all', 'DESCRIPTION', 'BI NUMBER', 'update', '', 'Kiko 27 Oct 2026 (generic-bridge.md)', 'TRUE'],
  ['tab', 'Tracker', 'PO', 'all', 'Full Description', 'PO No', 'update', '', 'Kiko 27 Oct 2026 (generic-bridge.md)', 'TRUE'],
  ['tab', 'Scopes', 'Transfers', 'all', '', 'Request ID', 'read', '', 'Kiko 27 Oct 2026 (generic-bridge.md)', 'TRUE'],
  ['tab', 'Scopes', 'Payment Request', 'all', '', 'Request ID', 'read', '', 'Kiko 27 Oct 2026 (generic-bridge.md)', 'TRUE']];
/* CUE-STRUCTURE-4.4 / 4.6 (Kiko 28 Oct 2026 07:42Z, Cue structure Phase 4 "yes"; Cue specs/cue-structure-review.md): read-only
 * rows added once to an allow-list that already exists (seed rows above go in only when the tab is first made). Cue reads the P0
 * funnel tabs through read_rows instead of opening the sheet, and Canvas's AI Runs for one AI cost view. Added once
 * (property ZB_ALLOW_SEED_2), so a row Kiko later turns off or deletes stays that way. */
const ZB_ALLOW_SEED_2_ = ['P0', 'P0 Contacts', 'Event History', 'Social Event Sources', 'Invalid & Bounced Contacts']
  .map(t => ['tab', 'Priority', t, 'all', '', '', 'read', '', 'Kiko 28 Oct 2026 (cue-structure-review.md phase 4)', 'TRUE'])
  .concat([['tab', 'Ledger', 'AI Runs', 'all', '', '', 'read', '', 'Kiko 28 Oct 2026 (cue-structure-review.md phase 4)', 'TRUE']]);
// The spreadsheets an allow-list row may name. The main workbook (Users, Settings, roles) is not one of them.
const ZB_GEN_BOOKS_ = () => ({ tracker: TRACKER_ID, admin: SRC.ADMIN, tri: SRC.TRI, scopes: SRC.SCOPES, suppliers: SRC.SUPPLIERS, priority: SRC.PRIORITY,
  ledger: PropertiesService.getScriptProperties().getProperty('ZAD_LEDGER_ID') });   // CUE-STRUCTURE-4.6: the Ledger's AI Runs tab (AiCore.gs aiLog_)
const ZB_GEN_NEVER_TAB_ = /^_|^(users?|settings|roles?|access|accounts?\s*payable\s*bank.*)$/i;
const ZB_GEN_NEVER_COL_ = /bank\s*(account|acct|details|info|no\b|num|#)|account\s*(no|num|#)|acct\.?\s*(no|num|#)|card\s*(no|num)|iban|swift|routing|signature|e-?sign|password|passcode|\bpin\b|secret|token/i;
const ZB_GEN_NEVER_WRITE_ = /status|award|book(ed|ing)|\bpaid\b|payment|approv|role/i;   // Canvas owns status and award; pay and book stay people's
const ZB_GEN_NEVER_FN_ = /^(eval|Function|AsyncFunction|GeneratorFunction|AsyncGeneratorFunction|constructor|__proto__|prototype|Reflect|Proxy)$|status|award|book|pay|delet|remove|trash|clear|role|propert|secret|token|password|allow|mail|send|email|sms|guest|^zb|^cue|^do(Get|Post)$/i;
const ZB_GEN_MAX_ = { rows: 500, page: 100, value: 2000, args: 10 };
const ZB_GEN_TYPES_ = { text: 'string', number: 'number', yesno: 'boolean', list: 'array' };
// CAN-SEC-CUE-001: callable authority lives in reviewed source, never in a Cue plan or sheet row.
// Keep the existing board lookup contract; other functions need an explicitly reviewed wrapper.
const ZB_GEN_CAPABILITIES_ = Object.freeze({
  getProjectBoard: Object.freeze({ kind: 'read', args: Object.freeze([]), run: () => getProjectBoard() })
});
function zbGenCapability_(name, kind, args) {
  if (ZB_GEN_NEVER_FN_.test(name) || !Object.prototype.hasOwnProperty.call(ZB_GEN_CAPABILITIES_, name)) return null;
  const cap = ZB_GEN_CAPABILITIES_[name];
  return cap.kind === kind && JSON.stringify(cap.args) === JSON.stringify(args) ? cap : null;
}

function zbAllowBook_() {
  const id = PropertiesService.getScriptProperties().getProperty('ZAD_LEDGER_ID');
  if (!id) throw new Error('ledger not configured');
  return SpreadsheetApp.openById(id);
}
/** The allow-list tab, made and protected on first use. */
function zbAllowSheet_(ss) {
  return ss.getSheetByName(ZB_ALLOW_TAB_) || locked_(() => {
    let sh = ss.getSheetByName(ZB_ALLOW_TAB_); if (sh) return sh;
    sh = ss.insertSheet(ZB_ALLOW_TAB_);
    sh.getRange(1, 1, 1, ZB_ALLOW_HEAD_.length).setValues([ZB_ALLOW_HEAD_]);
    sh.getRange(2, 1, ZB_ALLOW_SEED_.length, ZB_ALLOW_HEAD_.length).setValues(ZB_ALLOW_SEED_);
    const p = sh.protect().setDescription('Cue allow-list (generic bridge): only Kiko edits it');
    OWNER_EMAILS.forEach(e => p.addEditor(e));
    p.removeEditors(p.getEditors().filter(u => !zbAllowEditorOk_(ss, u.getEmail())));
    if (p.canDomainEdit()) p.setDomainEdit(false);
    try { logEvent('Made the Cue allow-list', 'Cue bridge', ZB_ALLOW_SEED_.length + ' rows, protected'); } catch (e) { /* logging never blocks */ }
    return sh;
  });
}
/** Adds ZB_ALLOW_SEED_2_ rows that are not on the list yet (same Type, Book and Name), once. A failure is logged and tried next time. */
function zbAllowSeed2_(sh) {
  const P = PropertiesService.getScriptProperties(); if (P.getProperty('ZB_ALLOW_SEED_2')) return;
  try {
    locked_(() => {
      if (P.getProperty('ZB_ALLOW_SEED_2')) return;
      const v = sh.getDataRange().getDisplayValues(), have = {}, k = r => [r[0], r[1], r[2]].map(x => String(x).trim().toLowerCase()).join('|');
      v.slice(1).forEach(r => { have[k(r)] = 1; });
      const add = ZB_ALLOW_SEED_2_.filter(r => !have[k(r)]);
      if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, ZB_ALLOW_HEAD_.length).setValues(add);
      P.setProperty('ZB_ALLOW_SEED_2', new Date().toISOString());
      try { logEvent('Added Cue allow-list rows', 'Cue bridge', add.length + ' read-only rows (Cue structure phase 4)'); } catch (e) { /* logging never blocks */ }
    });
  } catch (e) { console.error('Allow-list rows (phase 4): ' + e); }
}
function zbAllowEditorOk_(ss, email) {
  const e = String(email || '').toLowerCase(); if (!e) return false;
  let owner = ''; try { owner = String(ss.getOwner() ? ss.getOwner().getEmail() : '').toLowerCase(); } catch (x) { owner = ''; }
  let me = ''; try { me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase(); } catch (x) { me = ''; }
  return isKiko_(e) || e === owner || e === me;
}
/** '' when the tab is protected so that only Kiko, the owner and this script can edit it; else why not. */
function zbAllowGuard_(ss, sh) {
  const p = (sh.getProtections(SpreadsheetApp.ProtectionType.SHEET) || [])[0];
  if (!p) return 'allow-list not protected';
  if (p.canDomainEdit()) return 'allow-list not protected (everyone in the domain can edit it)';
  const other = p.getEditors().map(u => u.getEmail()).filter(e => !zbAllowEditorOk_(ss, e));
  return other.length ? 'allow-list not protected (' + other.length + ' other editor' + (other.length > 1 ? 's' : '') + ')' : '';
}
const zbGenList_ = s => String(s || '').split(/\s*[,;\n]\s*/).map(x => x.trim()).filter(Boolean);
const zbGenOn_ = v => /^(true|yes|on|1)$/i.test(String(v || '').trim());
/** "project_id:text, qty:number?" -> [{name, type, required}]; null when a part is not understood. */
function zbGenArgs_(s) {
  const out = [];
  for (const part of zbGenList_(s)) {
    const m = part.match(/^([A-Za-z_]\w{0,40})\s*:\s*(text|number|yesno|list)(\?)?$/);
    if (!m) return null;
    out.push({ name: m[1], type: m[2], required: !m[3] });
  }
  return out;
}
/** The allow-list in force: {tabs, functions, hash}. Rows that are off, on a never-list, or not understood are left out. */
function zbAllow_() {
  const ss = zbAllowBook_(), sh = zbAllowSheet_(ss), bad = zbAllowGuard_(ss, sh);
  if (bad) throw new Error(bad);
  zbAllowSeed2_(sh);
  const v = sh.getDataRange().getDisplayValues(), head = (v[0] || []).map(h => String(h).trim().toLowerCase());
  const at = (r, h) => { const c = head.indexOf(h.toLowerCase()); return c < 0 ? '' : String(r[c] == null ? '' : r[c]).trim(); };
  const tabs = [], functions = [];
  v.slice(1).forEach((r, i) => {
    if (!zbGenOn_(at(r, 'On'))) return;
    const type = at(r, 'Type').toLowerCase(), name = at(r, 'Name'), mode = at(r, 'Mode').toLowerCase(), row = i + 2;
    if (type === 'tab') {
      const book = at(r, 'Book').toLowerCase();
      if (!name || !ZB_GEN_BOOKS_()[book] || ZB_GEN_NEVER_TAB_.test(name) || ['read', 'update', 'append'].indexOf(mode) < 0) return;
      tabs.push({ book, tab: name, read: at(r, 'Read columns') || 'all', write: zbGenList_(at(r, 'Write columns')), key: at(r, 'Key column'), mode, row });
    } else if (type === 'function') {
      const args = zbGenArgs_(at(r, 'Arguments'));
      if (!args || !zbGenCapability_(name, mode, args)) return;
      functions.push({ name, kind: mode, args, row });
    }
  });
  return { tabs, functions, hash: zbHash_(JSON.stringify([tabs, functions])) };
}
/** One allowed tab, opened: header (row 1), readable and writable columns, rows with at(header). Throws a plain refusal. */
function zbGenOpen_(al, book, tab) {
  const e = al.tabs.filter(x => x.book === String(book || '').toLowerCase() && x.tab.toLowerCase() === String(tab || '').trim().toLowerCase())[0];
  if (!e) throw new Error(book + ' › ' + tab + ' is not on the allow-list');
  const sh = book_(ZB_GEN_BOOKS_()[e.book]).getSheetByName(e.tab);
  if (!sh) throw new Error('tab ' + e.tab + ' was not found in ' + e.book);
  const w = Math.max(1, sh.getLastColumn()), n = sh.getLastRow();
  const v = n ? sh.getRange(1, 1, n, w).getDisplayValues() : [[]];
  // CUE-STRUCTURE-4.4: the header is row 1, unless row 1 has fewer than 3 filled cells and one of rows 2 to 6 has 3 or more
  // (the P0 funnel tabs keep their header on row 4).
  const filled = r => (r || []).filter(c => String(c).trim() !== '').length;
  let hi = 0; if (filled(v[0]) < 3) { const j = v.slice(0, 6).findIndex(r => filled(r) >= 3); if (j > 0) hi = j; }
  const head = (v[hi] || []).map(h => String(h).trim()), up = head.map(h => h.toUpperCase());
  const ok = h => h && !ZB_GEN_NEVER_COL_.test(h);
  const listed = l => l.map(x => up.indexOf(x.toUpperCase())).filter(c => c >= 0).map(c => head[c]);
  const readable = (/^all$/i.test(e.read) ? head : listed(zbGenList_(e.read))).filter((h, i, a) => ok(h) && a.indexOf(h) === i);
  const key = head[up.indexOf(String(e.key).toUpperCase())] || '';
  const writable = e.mode === 'read' ? [] : listed(e.write).filter(h => ok(h) && !ZB_GEN_NEVER_WRITE_.test(h) && h !== key);
  const rows = v.slice(hi + 1).map((r, i) => ({ r: i + hi + 2, v: r, at: h => { const c = up.indexOf(String(h).toUpperCase()); return c < 0 ? '' : String(r[c] == null ? '' : r[c]).trim(); } }))
    .filter(x => x.v.some(c => String(c).trim() !== ''));
  return { e, sh, head, up, readable, writable, key, rows, headRow: hi + 1 };
}
function zbGenDay_(s) {
  const t = String(s || '').trim(), m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return Date.UTC(+m[3], +m[1] - 1, +m[2]);
  const d = t.match(/^(\d{4})-(\d{2})-(\d{2})/); return d ? Date.UTC(+d[1], +d[2] - 1, +d[3]) : null;
}
function zbReadRows_(a) {
  const al = zbAllow_(), T = zbGenOpen_(al, a.book, a.tab);
  const col = n => { const h = T.readable.filter(x => x.toUpperCase() === String(n).trim().toUpperCase())[0]; if (!h) throw new Error('column ' + n + ' is not readable in ' + T.e.tab); return h; };
  const where = (a.where || []).map(w => Object.assign({}, w, { column: col(w.column) }));
  const low = s => String(s || '').toLowerCase();
  const hit = x => where.every(w => {
    const v = x.at(w.column);
    if (w.equals != null && low(v) !== low(w.equals)) return false;
    if (w.contains != null && low(v).indexOf(low(w.contains)) < 0) return false;
    if (w.from != null || w.to != null) { const d = zbGenDay_(v); if (d == null) return false;
      if (w.from != null && d < zbGenDay_(w.from)) return false; if (w.to != null && d > zbGenDay_(w.to)) return false; }
    return true;
  });
  const all = T.rows.filter(hit), start = a.start || 0, lim = Math.min(a.limit || ZB_GEN_MAX_.page, ZB_GEN_MAX_.rows);
  const page = all.slice(start, start + lim).map(x => { const o = { _row: x.r }; T.readable.forEach(h => { o[h] = x.at(h); }); return o; });
  return { book: T.e.book, tab: T.e.tab, key: T.key, columns: T.readable, writable: T.writable, mode: T.e.mode, total: all.length, rows: page,
    next: start + lim < all.length ? start + lim : null, allow_hash: al.hash };
}
// Rules Canvas's own pages keep on a tab, which a generic write must keep too.
const ZB_GEN_GUARD_ = {
  'tracker|bi': (T, x) => biEditWhy_(x, x.at('BI NUMBER'))   // Finance Desk's Edit invoice lock: not Paid, no payment advice
};
const zbGenSame_ = (a, b) => { const x = String(a == null ? '' : a).trim(), y = String(b == null ? '' : b).trim();
  if (x === y) return true; const n = s => Number(s.replace(/[,₱\s]/g, '')); return x !== '' && y !== '' && isFinite(n(x)) && isFinite(n(y)) && n(x) === n(y); };
function zbWriteRows_(a) {
  const no = m => ({ refused: m + ' Nothing was saved.' });
  let al; try { al = zbAllow_(); } catch (e) { return no(zbErr_(e) + '.'); }
  return withLock_(function () {
    let T; try { T = zbGenOpen_(al, a.book, a.tab); } catch (e) { return no(zbErr_(e) + '.'); }
    if (T.e.mode === 'read') return no(T.e.tab + ' is read only on the allow-list.');
    if (!T.key) return no(T.e.tab + ' has no key column ' + T.e.key + '.');
    const key = String(a.key).trim(), cols = Object.keys(a.set), set = {};
    for (const c of cols) {
      const h = T.writable.filter(x => x.toUpperCase() === c.trim().toUpperCase())[0];
      if (!h) return no(c + ' can\'t be written in ' + T.e.tab + ' (allowed: ' + (T.writable.join(', ') || 'none') + ').');
      const v = a.set[c]; if (typeof v !== 'string' && typeof v !== 'number') return no(c + ' must be text or a number.');
      if (String(v).length > ZB_GEN_MAX_.value) return no(c + ' is too long.');
      set[h] = v;
    }
    const same = T.rows.filter(x => x.at(T.key) === key), gk = T.e.book + '|' + T.e.tab.toLowerCase();
    if (a.add) {
      if (T.e.mode !== 'append') return no(T.e.tab + ' does not take new rows on the allow-list.');
      if (same.length) { const x = same[0];   // a retry of the same add finds its own row
        return Object.keys(set).every(h => zbGenSame_(x.at(h), set[h])) ? { saved: true, already: true, added: true, row: x.r, key, now: zbGenNow_(T, x.r, set) }
          : no(T.key + ' ' + key + ' is already in ' + T.e.tab + '.'); }
      const vals = T.head.map(h => h === T.key ? safe_(key) : zbOwn_(set, h) ? (typeof set[h] === 'number' ? set[h] : safe_(set[h])) : '');
      T.sh.appendRow(vals);
      const r = T.sh.getLastRow();
      try { logEvent('Cue added a row', 'Cue', T.e.tab + ' ' + key + ': ' + Object.keys(set).join(', ')); } catch (e) { /* logging never blocks */ }
      return { saved: true, added: true, book: T.e.book, tab: T.e.tab, key, row: r, was: {}, now: zbGenNow_(T, r, set) };
    }
    if (T.e.mode !== 'update') return no(T.e.tab + ' takes new rows only.');
    if (!same.length) return no(T.key + ' ' + key + ' is not in ' + T.e.tab + '.');
    if (same.length > 1) return no(same.length + ' rows in ' + T.e.tab + ' have ' + T.key + ' ' + key + ', so Cue can\'t tell which one.');
    const x = same[0], why = ZB_GEN_GUARD_[gk] ? ZB_GEN_GUARD_[gk](T, x) : '';
    if (why) return no(why);
    const was = {}; Object.keys(set).forEach(h => { was[h] = x.at(h); });
    for (const h of Object.keys(set)) if (T.sh.getRange(x.r, T.head.indexOf(h) + 1).getFormula()) return no(h + ' on ' + key + ' is a formula, so it can\'t be changed here.');
    if (Object.keys(set).every(h => zbGenSame_(was[h], set[h]))) return { saved: true, already: true, book: T.e.book, tab: T.e.tab, key, row: x.r, was, now: was };
    auditEdit_(T.sh, x.r, { headRow: 1 });
    Object.keys(set).forEach(h => T.sh.getRange(x.r, T.head.indexOf(h) + 1).setValue(typeof set[h] === 'number' ? set[h] : safe_(set[h])));
    try { logEvent('Cue edited a row', 'Cue', T.e.tab + ' ' + key + ': ' + Object.keys(set).join(', ')); } catch (e) { /* logging never blocks */ }
    return { saved: true, book: T.e.book, tab: T.e.tab, key, row: x.r, was, now: zbGenNow_(T, x.r, set) };
  });
}
function zbGenNow_(T, r, set) { const o = {}; Object.keys(set).forEach(h => { o[h] = String(T.sh.getRange(r, T.head.indexOf(h) + 1).getDisplayValue()).trim(); }); return o; }
/** One allowed function: its entry and its arguments, checked with the bridge's own rules. */
function zbRunFn_(al, a) {
  const f = al.functions.filter(x => x.name === a.name)[0];
  if (!f) throw new Error(a.name + ' is not on the allow-list');
  const cap = zbGenCapability_(f.name, f.kind, f.args);
  if (!cap) throw new Error(f.name + ' is not a server-owned callable capability');
  const fn = cap.run;
  const given = a.args || [];
  if (!Array.isArray(given)) throw new Error('args must be an array');
  if (given.length > f.args.length) throw new Error(f.name + ' takes ' + f.args.length + ' argument' + (f.args.length === 1 ? '' : 's'));
  f.args.forEach((x, i) => { const bad = zbCheck_(given[i], { type: ZB_GEN_TYPES_[x.type], required: x.required, max: ZB_GEN_MAX_.value, maxItems: 200 }, x.name);
    if (bad) throw new Error(bad); });
  return { f, fn };
}
/** A refusal (not allowed, bad arguments) comes back as {refused} so a write is Rejected; an error inside the function stays an error. */
function zbRunCall_(a) {
  let x; try { x = zbRunFn_(zbAllow_(), a); } catch (e) { return { refused: zbErr_(e) + '. Nothing was run.' }; }
  const res = x.fn.apply(null, a.args || []);
  return { name: x.f.name, kind: x.f.kind, result: res === undefined ? null : JSON.parse(JSON.stringify(res)) };
}
/** allow_list_set: tab rows only. Function configuration requires an independent protected-sheet edit and a source wrapper. */
function zbAllowSet_(a, task) {
  const no = m => ({ refused: m + ' Nothing was saved.' });
  if (a.type !== 'tab') return no('Function capabilities cannot be configured through Cue.');
  const book = String(a.book || '').toLowerCase(), name = String(a.name).trim(), mode = String(a.mode).toLowerCase();
  if (a.type === 'tab') {
    if (!ZB_GEN_BOOKS_()[book]) return no('Book must be one of ' + Object.keys(ZB_GEN_BOOKS_()).join(', ') + '.');
    if (ZB_GEN_NEVER_TAB_.test(name)) return no(name + ' can never be on the allow-list.');
    if (['read', 'update', 'append'].indexOf(mode) < 0) return no('A tab\'s mode is read, update or append.');
    const bad = zbGenList_(a.write).filter(c => ZB_GEN_NEVER_COL_.test(c) || ZB_GEN_NEVER_WRITE_.test(c));
    if (bad.length) return no(bad.join(', ') + ' can never be written by Cue.');
    if (mode !== 'read' && !String(a.key || '').trim()) return no('A tab Cue writes needs its key column.');
  }
  const ss = zbAllowBook_(), sh = zbAllowSheet_(ss), guard = zbAllowGuard_(ss, sh);
  if (guard) return no(guard + '.');
  return locked_(() => {
    const v = sh.getDataRange().getDisplayValues(), head = v[0].map(h => String(h).trim().toLowerCase()), c = h => head.indexOf(h.toLowerCase());
    const i = v.findIndex((r, j) => j > 0 && String(r[c('Type')]).toLowerCase() === a.type && String(r[c('Name')]).trim().toLowerCase() === name.toLowerCase()
      && (a.type !== 'tab' || String(r[c('Book')]).toLowerCase() === book));
    const row = { Type: a.type, Book: a.type === 'tab' ? book.replace(/^./, x => x.toUpperCase()) : '', Name: name, 'Read columns': a.type === 'tab' ? String(a.read || 'all') : '',
      'Write columns': a.type === 'tab' ? String(a.write || '') : '', 'Key column': a.type === 'tab' ? String(a.key || '') : '', Mode: mode,
      Arguments: a.type === 'function' ? String(a.arguments || '') : '', Approved: 'Kiko on Cue card ' + task + ' ' + Utilities.formatDate(new Date(), 'Asia/Manila', 'yyyy-MM-dd'),
      On: a.on === false ? 'FALSE' : 'TRUE' };
    const vals = ZB_ALLOW_HEAD_.map(h => row[h] == null ? '' : safe_(row[h]));
    const at = i > 0 ? i + 1 : sh.getLastRow() + 1;
    sh.getRange(at, 1, 1, vals.length).setValues([vals]);
    try { logEvent('Cue allow-list row', 'Cue bridge', a.type + ' ' + name + ' ' + mode + (a.on === false ? ' off' : ' on')); } catch (e) { /* logging never blocks */ }
    return { saved: true, row: at, changed: i > 0, entry: row };
  });
}
const ZB_GEN_WHERE_ = { column: { type: 'string', required: true, nonBlank: true, max: 120 }, equals: { type: 'string', max: 500 },
  contains: { type: 'string', max: 500 }, from: { type: 'string', re: /^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})$/ }, to: { type: 'string', re: /^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})$/ } };
const ZB_GEN_BOOK_ARG_ = { type: 'string', required: true, oneOf: ['tracker', 'admin', 'tri', 'scopes', 'suppliers', 'priority', 'ledger'] };
ZB_ACTIONS_.allow_list = {
  kind: 'read', needsProject: false, schema: {},
  run: () => { const al = zbAllow_(); return { tabs: al.tabs, functions: al.functions, hash: al.hash, books: Object.keys(ZB_GEN_BOOKS_()), protected: true }; }
};
ZB_ACTIONS_.read_rows = {
  kind: 'read', needsProject: false,
  schema: { book: ZB_GEN_BOOK_ARG_, tab: { type: 'string', required: true, nonBlank: true, max: 100 },
    where: { type: 'array', maxItems: 6, items: ZB_GEN_WHERE_ }, start: { type: 'number', min: 0 }, limit: { type: 'number', positive: true } },
  run: (r) => zbReadRows_(r.args)
};
ZB_ACTIONS_.write_rows = {
  kind: 'write', needsProject: false, retrySafe: true,   // an update writes the same values again; an add finds its own row
  schema: { book: ZB_GEN_BOOK_ARG_, tab: { type: 'string', required: true, nonBlank: true, max: 100 }, key: { type: 'string', required: true, nonBlank: true, max: 120 },
    set: { type: 'object', required: true, minKeys: 1 }, add: { type: 'boolean' } },
  run: (r) => zbWriteRows_(r.args),
  check: (r, res) => {
    if (res && res.refused) return { ok: false, rejected: true, error: res.refused };
    const set = r.args.set, now = (res && res.now) || {};
    const off = Object.keys(now).filter(h => { const k = Object.keys(set).filter(c => c.trim().toUpperCase() === h.toUpperCase())[0]; return !zbGenSame_(now[h], set[k]); });
    return res && res.saved && Object.keys(now).length === Object.keys(set).length && !off.length ? { ok: true }
      : { ok: false, error: 'read back differs: ' + (off.join(', ') || 'no columns read back') };
  }
};
ZB_ACTIONS_.run_function = {
  kind: 'write', needsProject: false, retrySafe: false,   // a function's effects are its own, so a lost answer goes to manual review
  kindOf: (r) => { try { const f = zbAllow_().functions.filter(x => x.name === String((r.args || {}).name || ''))[0]; return f && f.kind === 'read' ? 'read' : 'write'; } catch (e) { return 'write'; } },
  schema: { name: { type: 'string', required: true, re: /^[A-Za-z_$][\w$]{1,80}$/ }, args: { type: 'array', maxItems: ZB_GEN_MAX_.args } },
  run: (r) => zbRunCall_(r.args),
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused }
    : res && res.result && res.result.ok === false ? { ok: false, rejected: true, error: String(res.result.error || 'refused') } : { ok: true }
};
ZB_ACTIONS_.allow_list_set = {
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { type: { type: 'string', required: true, oneOf: ['tab', 'function'] }, name: { type: 'string', required: true, nonBlank: true, max: 100 },
    book: { type: 'string', oneOf: ['tracker', 'admin', 'tri', 'scopes', 'suppliers', 'priority', 'ledger'] }, read: { type: 'string', max: 1000 },
    write: { type: 'string', max: 1000 }, key: { type: 'string', max: 120 }, mode: { type: 'string', required: true, oneOf: ['read', 'update', 'append', 'write'] },
    arguments: { type: 'string', max: 500 }, on: { type: 'boolean' } },
  run: (r) => zbAllowSet_(r.args, r.task_id),
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused } : res && res.saved ? { ok: true } : { ok: false, error: 'not saved' }
};

/* CUE-CONTACT-FILL-2026-10-27 (Kiko 26 Oct 09:05Z "2,3,4,1"; Cue spec specs/crm-email-scanner.md; work-board O5, Cue). Cue proposes
 * Position / Title, Phone and Company for P0 Contacts rows where they are blank, from signatures in Kiko's own Gmail, and Kiko approves
 * the list once in Cue. Two actions, neither on the GPT door:
 *   contact_gaps (read)   rows with an email and at least one of those cells blank, a page at a time.
 *   contact_fill (write)  under the lock, writes a value only into a cell that is still blank and not a formula; any other column is
 *                         refused. Each filled row is logged in CRM Auto Added (Kind "Email scan"), so Accounts › Auto add's Undo
 *                         (crmUndo) clears it; a repeat of the same request_id changes nothing. */
const ZB_FILL_COLS_ = { title: 'Position / Title', phone: 'Phone', company: 'Company' };
const ZB_FILL_SKIP_ = /bounc|invalid|not found|undeliver|opt.?out|unsub|do not|left|depart/i;
/** PURE (unit-tested). d = display rows below the header, col(name) = index or -1, first = sheet row of d[0]. One page of gaps. */
function zbGapsPick_(d, col, first, start, limit) {
  const iE = col('Email Address'), iN = col('Contact Name'), iS = col('Email / Contact Status'), iR = col('Contact Restriction');
  const at = (r, i) => i < 0 ? '' : String(r[i] == null ? '' : r[i]).trim(), out = [];
  let i = Math.max(0, start - first);
  for (; i < d.length && out.length < limit; i++) {
    const r = d[i], email = crmMail_(at(r, iE));
    if (!email || CRM_NOREPLY_.test(email) || ZB_FILL_SKIP_.test(at(r, iS)) || at(r, iR)) continue;
    const blanks = Object.keys(ZB_FILL_COLS_).filter(k => col(ZB_FILL_COLS_[k]) >= 0 && !at(r, col(ZB_FILL_COLS_[k])));
    if (blanks.length) out.push({ row: first + i, name: at(r, iN), email, company: at(r, col('Company')), blanks });
  }
  return { rows: out, next: i < d.length ? first + i : null };
}
/* CUE-CONTACT-HISTORY-2026-10-28 (Kiko 28 Oct 04:43Z: "observe as well the history of what he have done so far to not overwrite what
 * changes we already did"). A blank cell is left alone when it has history: a CRM Auto Added row for that contact and column (still
 * added or undone), or a Changes line (the Canvas audit log) editing that column of that contact. Both actions report the reason. */
/** PURE (unit-tested). c = {row, email, name, company}; auto = CRM Auto Added rows; chg = zbFillChanges_() lines. { key: why } per held cell. */
function zbFillHist_(c, col, auto, chg) {
  const out = {}, email = norm_(c.email), who = [norm_(c.name), email].filter(Boolean), here = who.concat(norm_(c.company)).filter(Boolean);
  Object.keys(ZB_FILL_COLS_).forEach(k => {
    const j = col(ZB_FILL_COLS_[k]); if (j < 0) return;
    const a = (auto || []).filter(x => norm_(x.Email) === email && norm_(x.Tab) === norm_(CD.contactsTab)
      && String(x.Cells || '').split(',').map(Number).indexOf(j + 1) >= 0).pop();
    if (a) { out[k] = (a.Status === 'Undone' ? 'undone in Auto add' : 'set before by an ' + (a.Kind || 'Canvas') + ' auto add') + ' (' + String(a.When || '').slice(0, 10) + ')'; return; }
    const e = (chg || []).filter(x => norm_(x.Field) === norm_(ZB_FILL_COLS_[k]) && (who.indexOf(norm_(x.Record)) >= 0 || Number(x.Row) === c.row && here.indexOf(norm_(x.Record)) >= 0)).pop();
    if (e) out[k] = 'changed in Canvas by ' + (e.Who || 'someone') + ' (' + e.When + ')';
  });
  return out;
}
/** The Changes tab lines for the contacts tab's three fill columns: { When (yyyy-MM-dd), Who, Action, Row, Record, Field }. */
function zbFillChanges_() {
  const sh = logSheet_().getParent().getSheetByName(CHANGES_TAB_); if (!sh || sh.getLastRow() < 2) return [];
  const want = Object.keys(ZB_FILL_COLS_).map(k => norm_(ZB_FILL_COLS_[k])), tab = norm_(CD.contactsTab);
  return sh.getRange(2, 1, sh.getLastRow() - 1, 12).getValues().filter(r => norm_(r[6]) === tab && want.indexOf(norm_(r[11])) >= 0)
    .map(r => ({ When: r[0] && typeof r[0].getTime === 'function' ? Utilities.formatDate(r[0], CD.tz, 'yyyy-MM-dd') : String(r[0]).slice(0, 10), Who: String(r[1]), Action: String(r[4]),
      Row: Number(r[7]), Record: String(r[8]), Field: String(r[11]) }));
}
/** PURE (unit-tested). One fill checked against the row as it is now: { write: [{ key, j, value }], skipped: [key], error }. */
function zbFillCheck_(r, col, f, isFormula) {
  const at = i => i < 0 ? '' : String(r[i] == null ? '' : r[i]).trim();
  if (!r || norm_(crmMail_(at(col('Email Address')))) !== norm_(f.email)) return { write: [], skipped: [], error: 'row ' + f.row + ' is no longer ' + f.email };
  const write = [], skipped = [];
  Object.keys(ZB_FILL_COLS_).forEach(k => {
    const v = String(f[k] == null ? '' : f[k]).replace(/\s+/g, ' ').trim(); if (!v) return;
    const j = col(ZB_FILL_COLS_[k]);
    if (j < 0 || at(j) || isFormula(j)) { skipped.push(k); return; }
    write.push({ key: k, j, value: v });
  });
  return { write, skipped, error: '' };
}
function zbContactGaps_(a) {
  const T = cdcRead_(book_(CD.sheetId), CD.contactsTab), first = CD.headerRow + 1;
  const res = zbGapsPick_(T.d, T.col, first, a.start_row || first, Math.min(a.limit || 50, 50));
  const auto = crmRows_('auto'), chg = zbFillChanges_(), rows = [], held = [];   // CUE-CONTACT-HISTORY-2026-10-28
  res.rows.forEach(x => {
    const h = zbFillHist_(x, T.col, auto, chg), cells = x.blanks.filter(k => h[k]).map(k => ({ key: k, why: h[k] }));
    if (cells.length) held.push({ row: x.row, name: x.name, email: x.email, cells });
    x.blanks = x.blanks.filter(k => !h[k]); if (x.blanks.length) rows.push(x);
  });
  return { tab: CD.contactsTab, rows, held, next_row: res.next, total_rows: T.d.length };
}
function zbContactFill_(a, task) {
  return withLock_(function () {
    const ss = book_(CD.sheetId), T = cdcRead_(ss, CD.contactsTab), first = CD.headerRow + 1;
    const auto = crmRows_('auto'), chg = zbFillChanges_(), seen = {};
    auto.forEach(x => { if (x.Kind === 'Email scan' && x.Run === a.request_id) seen[norm_(x.Email)] = 1; });
    const filled = [], skipped = [], log = [], now = new Date();
    auditPage_('Client Desk');
    a.fills.forEach(f => {
      if (seen[norm_(f.email)]) { skipped.push({ row: f.row, email: f.email, why: 'already filled by this request' }); return; }
      const r = T.d[f.row - first];
      const h = r ? zbFillHist_({ row: f.row, email: f.email, name: String(r[T.col('Contact Name')] || ''), company: String(r[T.col('Company')] || '') }, T.col, auto, chg) : {};
      const c = zbFillCheck_(r, T.col, Object.assign({}, f, ...Object.keys(h).map(k => ({ [k]: '' }))), j => !!T.sh.getRange(f.row, j + 1).getFormula());
      if (c.error) { skipped.push({ row: f.row, email: f.email, why: c.error }); return; }
      Object.keys(ZB_FILL_COLS_).forEach(k => { if (h[k] && String(f[k] || '').trim()) skipped.push({ row: f.row, email: f.email, why: ZB_FILL_COLS_[k] + ': ' + h[k] }); });
      c.skipped.forEach(k => skipped.push({ row: f.row, email: f.email, why: ZB_FILL_COLS_[k] + ' is no longer blank' }));
      if (!c.write.length) return;
      auditEdit_(T.sh, f.row, { headRow: CD.headerRow, record: String(r[T.col('Company')] || '') });
      c.write.forEach(w => T.sh.getRange(f.row, w.j + 1).setValue(safe_(w.value)));
      const vals = {}; c.write.forEach(w => { vals[w.key] = w.value; });
      filled.push({ row: f.row, email: f.email, set: vals });
      log.push({ ID: crmId_('AA'), When: now, Kind: 'Email scan', Company: String(r[T.col('Company')] || ''), Name: String(r[T.col('Contact Name')] || ''), Email: f.email,
        Phone: vals.phone || '', Source: 'Kiko Gmail signature', Ref: (f.date || '') + ' ' + task, Tab: CD.contactsTab, Row: f.row,
        Cells: c.write.map(w => w.j + 1).join(','), Status: 'Added', 'Undone by': '', Run: a.request_id });
    });
    crmAppend_('auto', log);
    try { if (filled.length) logEvent('Cue filled contact cells', 'Cue', filled.length + ' contacts (' + a.request_id + ')'); } catch (e) { /* logging never blocks */ }
    return { saved: true, filled, skipped };
  });
}
ZB_ACTIONS_.contact_gaps = {
  kind: 'read', needsProject: false,
  schema: { start_row: { type: 'number', min: 0 }, limit: { type: 'number', positive: true } },
  run: (r) => zbContactGaps_(r.args)
};
ZB_ACTIONS_.contact_fill = {
  kind: 'write', needsProject: false, retrySafe: true,   // a repeat of the same request_id finds its own log rows
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ },
    fills: { type: 'array', required: true, minItems: 1, maxItems: 50, items: { row: { type: 'number', required: true, positive: true },
      email: { type: 'string', required: true, nonBlank: true, max: 200 }, title: { type: 'string', max: 120 },
      phone: { type: 'string', max: 40, re: /^\+?[0-9 ()./-]{7,40}$/ }, company: { type: 'string', max: 120 }, date: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ } } } },
  run: (r) => zbContactFill_(r.args, r.task_id),
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused } : res && res.saved ? { ok: true } : { ok: false, error: 'not saved' }
};

ZB_ACTIONS_.sent_log = {
  // SENT-LOG-2026-10-29 (N8 / N9; Kiko 03:43-03:46Z: reports in Cue Admin, "not split", a Log page "filtered by the different
  // Jobs. and Status"): every email and text Canvas sent in the last 1 to 30 days, one row per send, newest first, with the
  // failed count of the last 7 days and the Semaphore text credit, for the Cue Admin Reports page (SentLog.gs). Read only.
  kind: 'read', needsProject: false, schema: { days: { type: 'number', min: 1 }, failed_only: { type: 'boolean' } },
  run: (r) => sentLogRead_(r.args)
};

/* MSG-TEMPLATES-2026-11-03 (spec docs/specs/message-templates-from-doc.md, approved by Kiko 1 Nov 2026, release 1: "Cue gets the
 * templates from Canvas through the signed bridge (new read action message_templates), so both apps always use the same version").
 * Cue builds every email from Kiko's doc through these three; MessageTemplates.gs does the work. A doc that cannot be read comes
 * back Blocked with the reason, and Cue sends nothing (Kiko 1 Nov: "fix why its not sending it"). */
ZB_ACTIONS_.message_templates = {
  // Every template (code, name, receiver, channel, Use line, subject, blocks with {{fill_ins}}), the doc version and link, and
  // each template's last send from Template Sends. No banners (they ride message_render). Read only.
  kind: 'read', needsProject: false, schema: {},
  run: () => mtBridgeList_()
};
ZB_ACTIONS_.message_render = {
  // One template filled from Cue's record values: subject, plain text, HTML, banner (base64 PNG, cid:mtbanner), doc version and
  // the fill-ins no value was given for. mode send drops lines with an empty fill-in; draft keeps them for Kiko to type. Read only.
  kind: 'read', needsProject: false,
  schema: { key: { type: 'string', required: true, nonBlank: true, max: 120 }, data: { type: 'object' }, mode: { type: 'string', oneOf: ['send', 'draft'] } },
  run: (r) => mtBridgeRender_({ key: r.args.key, data: zbMtData_(r.args.data), mode: r.args.mode })
};
ZB_ACTIONS_.message_log = {
  // Cue reports one message it sent (or failed to send) from a template, so Template Sends holds every send (the Templates page's
  // "Last sent"). Appends one row; changes nothing else.
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { key: { type: 'string', required: true, nonBlank: true, max: 120 }, rev: { type: 'string', max: 40 }, to: { type: 'string', required: true, max: 300 },
    channel: { type: 'string', oneOf: ['Email', 'SMS', 'Social'] }, status: { type: 'string', oneOf: ['Sent', 'Failed'] },
    ref: { type: 'string', max: 200 }, error: { type: 'string', max: 500 } },
  run: (r) => mtBridgeLog_(r.args),
  check: (r, res) => res && res.ok ? { ok: true } : { ok: false, error: 'not logged' }
};
ZB_ACTIONS_.message_template_save = {
  // MSG-TEMPLATES-SAVE-2026-11-03: Kiko's Save on Cue Admin › Templates writes the template's subject and words back into the doc
  // (spec item 7; Kiko 3 Nov: "Give info@ Editor on the doc"). Only that template's Subject and message and button paragraphs change.
  // The result says when the template reads back differently from what was saved.
  kind: 'write', needsProject: false, retrySafe: true,
  schema: { key: { type: 'string', required: true, nonBlank: true, max: 120 }, subject: { type: 'string', max: 300 },
    blocks: { type: 'array', required: true, minItems: 1, maxItems: 60, items: { t: { type: 'string', required: true, oneOf: ['p', 'btn'] },
      text: { type: 'string', required: true, nonBlank: true, max: 5000 }, url: { type: 'string', max: 500 } } } },
  run: (r) => mtBridgeSave_(r.args),
  check: (r, res) => res && res.ok ? { ok: true } : { ok: false, error: res && res.readBack || 'not saved' }
};
/** message_render's data: plain values only (text, number, yes/no), each as text of at most 2000 characters. */
function zbMtData_(d) {
  const out = {};
  Object.keys(d || {}).forEach(k => { const v = d[k]; if (/^[a-z0-9_]{1,60}$/i.test(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) out[k] = String(v).slice(0, 2000); });
  return out;
}


/* ---------- CLIENT-DOOR-2026-10-29: Canvas Client's calls without the library ----------
 * Canvas Client (the crew, client and supplier sites) used to load this whole project as the library CanvasMain, which cost every
 * Client call 4-5 s before its own code ran (Save Timings "Client open:" rows, 29 Oct). Now the Client sends its ten calls here as a
 * web request. Kiko's rule for this door (yes asked 29 Oct 13:34Z): it answers only the Client's own Google account
 * (CLIENT_DOOR_USER_) and only these ten functions. While one runs, activeEmail_() is '' as it was for library calls from the
 * anonymous Client, so every existing check behaves the same. */
const CLIENT_DOOR_USER_ = 'info@blankspaceevent.com';
const CLIENT_DOOR_FNS_ = {
  zapBridge: a => zapBridge(a[0], a[1]), smsSendCode: a => smsSendCode(a[0], a[1]), signLinkCheck: a => signLinkCheck(a[0]),
  acctBridge: a => acctBridge(a[0], a[1], a[2]), regPendingNotify: a => regPendingNotify(a[0]), autoDocsAfterRegister: a => autoDocsAfterRegister(a[0]),
  sitePersonalFile: a => sitePersonalFile(a[0], a[1], a[2], a[3], a[4], a[5]), siteScopeFile: a => siteScopeFile(a[0], a[1], a[2], a[3], a[4], a[5], a[6]),
  clientAutoWelcome: a => clientAutoWelcome(a[0], a[1]), bseMailKit: a => bseMailKit(a[0], a[1], a[2]),
  crmSiteInquiry: a => crmSiteInquiry(a[0]) // CRM-SITE-INQUIRY-2026-10-29: the client-site inquiry form (Kiko 29 Oct 14:03Z, mockups approved 14:38Z)
};
var CLIENT_DOOR_ = false; // var, not let: activeEmail_ may run before this line while the files load
function activeEmail_() { return CLIENT_DOOR_ ? '' : String(Session.getActiveUser().getEmail() || ''); }
function doPost(e) {
  let out;
  try {
    if (String(Session.getActiveUser().getEmail() || '').trim().toLowerCase() !== CLIENT_DOOR_USER_) throw new Error('This is only for Canvas Client.');
    let q = null; try { q = JSON.parse(String((e && e.postData && e.postData.contents) || '')); } catch (err) { q = null; }
    const fn = q && typeof q.fn === 'string' && Object.prototype.hasOwnProperty.call(CLIENT_DOOR_FNS_, q.fn) ? CLIENT_DOOR_FNS_[q.fn] : null;
    if (!fn) throw new Error('This is only for Canvas Client.');
    CLIENT_DOOR_ = true;
    const v = fn(Array.isArray(q.args) ? q.args : []);
    out = { door: 1, ok: true, v: v === undefined ? null : v };
  } catch (err) { out = { door: 1, ok: false, error: String((err && err.message) || err) }; }
  finally { CLIENT_DOOR_ = false; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}
/* CUE-CONTACT-NEW-2026-10-29 (Kiko 29 Oct 13:14Z, backlog thread: "1. my email only 2. one time 3 year scan 3. senders and people
 * copied 4. P0 unless there are contacts 5. once for the 3 year rewind. then we run weekly for ongoing emails"; Cue spec
 * specs/gmail-new-contacts.md, card gmail-new-contacts). Cue reads the From and Cc of Kiko's own Gmail and lists the people Canvas does
 * not have on one Approve card. Two actions, neither on the GPT door:
 *   contact_new_check (read)  per person: already in Canvas (the email is in P0 Contacts, PROJ Contacts or the Admin Directory), or
 *                             the company the person would go to. A company already in P0 keeps its P stage ("keep"); a company not
 *                             in P0 is new and starts at P0 ("new"); a personal-mail address with no company in its signature has no
 *                             company ("none"). One email domain is one company. Skipped, never on the card (R1, Kiko 29 Oct
 *                             14:02Z "approve"): a personal address (Gmail, Yahoo, Outlook, Hotmail, iCloud), a known supplier (an
 *                             email or a business domain in the Supplier Database: Main and Supplier Contact) and BSE staff (BSE's
 *                             own domain). They come back as skipped: [{ email, why: 'personal'|'supplier'|'staff' }].
 *   contact_add (write)       under the lock, the same check again on the list Kiko approved, then new P0 rows (Priority P0) and new
 *                             P0 Contacts rows. Each row is logged in CRM Auto Added (Kind "Company" or "Contact", Source "Kiko Gmail
 *                             (From / Cc)", Run = the request id), so Accounts › Auto add's Undo takes it back. Email is the key: a
 *                             repeat adds nobody twice. No P stage of a company already in P0 changes, and nothing goes to HubSpot. */
const ZB_NEW_SRC_ = 'Kiko Gmail (From / Cc)';
const ZB_NEW_GENERIC_ = /^(com|net|org|gov|edu|mil|int|co|ph|biz|info|io|asia|mail|email|www)$/;
/** PURE (unit-tested). A company name from an email domain: "events.northwind.com.ph" -> "Northwind". */
function zbDomName_(d) {
  const parts = String(d || '').toLowerCase().split('.').filter(Boolean);
  while (parts.length > 1 && (ZB_NEW_GENERIC_.test(parts[parts.length - 1]) || parts[parts.length - 1].length <= 2)) parts.pop();
  const w = parts.length ? parts[parts.length - 1] : '';
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : '';
}
// R1 (Kiko 29 Oct 14:02Z "approve"): personal mail, suppliers and BSE staff are skipped.
const ZB_NEW_PERSONAL_ = /^(gmail|yahoo|outlook|hotmail|icloud)\./;
const ZB_NEW_OWN_ = ['blankspaceevent.com'];
/** PURE (node tools/test/contact-new.test.js). people = [{email, company, ...}]; have = crmHave_() of P0 and P0 Contacts; known =
 *  {email: 1} from PROJ Contacts and the Admin Directory; skip = zbNewSkip_(): { emails: {email: why}, doms: {domain: why} }.
 *  Returns { known: [email], skipped: [{ email, why }], groups: [{ company, domain, status: 'keep'|'new'|'none', p, people }] }. */
function zbNewPlan_(people, have, known, skip) {
  const out = { known: [], skipped: [], groups: [] }, by = {}, order = [], seen = {}, sk = skip || { emails: {}, doms: {} };
  const coOf = n => { const k = crmNk_(n); return k.length >= 2 ? have.keys[k] || '' : ''; };
  const pOf = co => ((have.cos || []).filter(c => c.name === co)[0] || {}).p || '';
  (people || []).forEach(x => {
    const e = crmMail_(x.email); if (!e || seen[e]) return; seen[e] = 1;
    if (have.emails[e] || known[e]) { out.known.push(e); return; }
    const d = crmDom_(e), why = ZB_NEW_PERSONAL_.test(d) ? 'personal' : sk.emails[e] || sk.doms[d] || '';
    if (why) { out.skipped.push({ email: e, why }); return; }
    const free = CMC_FREE_.test(d), sig = String(x.company || '').replace(/\s+/g, ' ').trim();
    const co = (!free && have.dom[d]) || coOf(sig) || (!free ? coOf(zbDomName_(d)) : '');
    const key = co ? 'k|' + crmNk_(co) : !free ? 'd|' + d : sig ? 'n|' + crmNk_(sig) : 'x|';
    let g = by[key];
    if (!g) { g = by[key] = { company: co, domain: free ? '' : d, status: co ? 'keep' : (free && !sig ? 'none' : 'new'), p: co ? pOf(co) : (free && !sig ? '' : 'P0'), names: {}, people: [] }; order.push(key); }
    if (!co && sig) g.names[sig] = (g.names[sig] || 0) + 1;
    g.people.push(Object.assign({}, x, { email: e }));
  });
  order.forEach(k => { const g = by[k];
    if (g.status === 'new') g.company = Object.keys(g.names).sort((a, b) => g.names[b] - g.names[a])[0] || zbDomName_(g.domain);
    delete g.names; out.groups.push(g); });
  return out;
}
/** Every email address in PROJ Contacts and the Admin Directory (any column whose header says email). */
function zbNewKnown_() {
  const out = {};
  ['PROJ Contacts', 'Directory'].forEach(tab => {
    const t = table_(SRC.ADMIN, tab); if (t.missing) throw new Error('Admin tab "' + tab + '" is missing');
    const js = t.head.map((h, j) => /e-?mail/.test(h) ? j : -1).filter(j => j >= 0);
    t.rows.forEach(r => js.forEach(j => crmMails_(r[j]).forEach(e => { out[e] = 1; })));
  });
  return out;
}
/** R1: { emails: {email: 'supplier'}, doms: {domain: 'supplier'|'staff'} }. Supplier emails come from every email column of
 *  Supplier Database › Main and Supplier Contact; a supplier's domain counts only when it is not a free-mail domain. BSE's own
 *  domains (blankspaceevent.com and the deploying account's) are staff. */
function zbNewSkip_() {
  const out = { emails: {}, doms: {} }, add = e => { out.emails[e] = 'supplier'; const d = crmDom_(e); if (d && !CMC_FREE_.test(d)) out.doms[d] = 'supplier'; };
  const T = aiSupTable_();
  T.head.forEach((h, j) => { if (/e-?mail/i.test(h)) T.rows.forEach(r => aiSupMail_(r[j]).forEach(add)); });
  const ct = contactsSheet_(), ce = ct.col('Email Address');
  if (ce >= 0 && ct.sheet.getLastRow() > 1) ct.sheet.getRange(2, ce + 1, ct.sheet.getLastRow() - 1, 1).getDisplayValues().forEach(r => aiSupMail_(r[0]).forEach(add));
  ZB_NEW_OWN_.concat([domain_()]).forEach(d => { out.doms[String(d).toLowerCase()] = 'staff'; });
  return out;
}
const zbNewOut_ = p => ({ known: p.known, skipped: p.skipped, groups: p.groups.map(g => ({ company: g.company, domain: g.domain, status: g.status, p: g.p, emails: g.people.map(x => x.email) })) });
function zbContactNewCheck_(a) {
  const B = crmBooks_();
  return zbNewOut_(zbNewPlan_(a.people, crmHave_(B.P, B.K), zbNewKnown_(), zbNewSkip_()));
}
function zbContactAdd_(a, task) {
  const res = withLock_(function () {
    const B = crmBooks_(), plan = zbNewPlan_(a.people, crmHave_(B.P, B.K), zbNewKnown_(), zbNewSkip_());
    const today = crmToday_(), now = new Date(), log = [], cos = plan.groups.filter(g => g.status === 'new');
    const k = []; plan.groups.forEach(g => g.people.forEach(x => k.push(Object.assign({}, x, { co: g.company }))));
    if (!cos.length && !k.length) return { saved: true, companies: [], contacts: [], known: plan.known, skipped: plan.skipped };
    auditPage_('Client Desk');
    const pRows = crmAddRows_(B.P, crmLastIdx_(B.P, ['Company']), {
      Priority: cos.map(() => 'P0'), Company: cos.map(g => g.company), 'Source Match': cos.map(() => 'Cue Gmail scan'), 'Date Added': cos.map(() => today),
      'Prospecting Notes / Source': cos.map(g => 'Added by Cue from ' + ZB_NEW_SRC_ + (g.domain ? ' (' + g.domain + ')' : '') + ' on ' + today), 'Source Tabs': cos.map(() => 'Cue Gmail scan') }, cos.length);
    cos.forEach((g, i) => log.push({ ID: crmId_('AA'), When: now, Kind: 'Company', Company: g.company, Name: '', Email: '', Phone: '', Source: ZB_NEW_SRC_, Ref: g.domain + ' ' + task,
      Tab: CD.companiesTab, Row: pRows[i].row, Cells: pRows[i].cells, Status: 'Added', 'Undone by': '', Run: a.request_id }));
    const kRows = crmAddRows_(B.K, crmLastIdx_(B.K, ['Company', 'Contact Name', 'Email Address']), {
      Company: k.map(x => x.co), 'Contact Name': k.map(x => x.name || ''), 'Email Address': k.map(x => x.email), 'Position / Title': k.map(x => x.title || ''), Phone: k.map(x => x.phone || ''),
      'Source / Evidence': k.map(x => 'Cue Gmail scan: ' + (x.via || 'From') + (x.date ? ' ' + x.date : '')), 'Last Relevant Subject': k.map(x => x.subject || ''),
      'Last Contact Date': k.map(x => x.date && x.date <= today ? x.date : '') }, k.length);
    k.forEach((x, i) => log.push({ ID: crmId_('AA'), When: now, Kind: 'Contact', Company: x.co, Name: x.name || '', Email: x.email, Phone: x.phone || '', Source: ZB_NEW_SRC_,
      Ref: (x.thread ? 'mail:' + x.thread : '') + ' ' + task, Tab: CD.contactsTab, Row: kRows[i].row, Cells: kRows[i].cells, Status: 'Added', 'Undone by': '', Run: a.request_id }));
    crmAppend_('auto', log);
    return { saved: true, companies: cos.map(g => g.company), contacts: k.map(x => ({ email: x.email, company: x.co })), known: plan.known, skipped: plan.skipped };
  });
  try { if (res.contacts.length) logEvent('Cue added contacts from Gmail', 'clientdesk', res.companies.length + ' companies, ' + res.contacts.length + ' contacts (' + a.request_id + ')'); } catch (e) { /* logging never blocks */ }
  return res;
}
const ZB_NEW_PERSON_ = { email: { type: 'string', required: true, nonBlank: true, max: 200 }, name: { type: 'string', max: 120 }, title: { type: 'string', max: 120 },
  phone: { type: 'string', max: 40, re: /^\+?[0-9 ()./-]{7,40}$/ }, company: { type: 'string', max: 120 }, via: { type: 'string', oneOf: ['From', 'Cc'] },
  subject: { type: 'string', max: 200 }, date: { type: 'string', re: /^\d{4}-\d{2}-\d{2}$/ }, thread: { type: 'string', max: 40, re: /^[0-9a-f]{6,40}$/ } };
ZB_ACTIONS_.contact_new_check = {
  kind: 'read', needsProject: false,
  schema: { people: { type: 'array', required: true, minItems: 1, maxItems: 200, items: { email: ZB_NEW_PERSON_.email, company: ZB_NEW_PERSON_.company } } },
  run: (r) => zbContactNewCheck_(r.args)
};
ZB_ACTIONS_.contact_add = {
  kind: 'write', needsProject: false, retrySafe: true,   // email is the key: a repeat finds its own rows and adds nobody twice
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_-]{8,80}$/ }, people: { type: 'array', required: true, minItems: 1, maxItems: 60, items: ZB_NEW_PERSON_ } },
  run: (r) => zbContactAdd_(r.args, r.task_id),
  check: (r, res) => res && res.refused ? { ok: false, rejected: true, error: res.refused } : res && res.saved ? { ok: true } : { ok: false, error: 'not saved' }
};

/* MSGR-CREW-2026-11-02 (Kiko 2 Nov 2026; handoffs/messenger-crew-papers-spec.md): Messenger for crew papers. The work is in
 * MessengerCrew.gs; the actions are registered here so ZB_ACTIONS_ exists first. fl_social_save and msgr_mark are queue
 * actions (keyed by request_id) because Kiko approved them running with no tap (D11, A11). */
ZB_ACTIONS_.fl_social_save = {
  kind: 'queue', needsProject: false,
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{8,120}$/ }, ref: { type: 'string', max: 400 },
    email: { type: 'string', max: 200, re: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }, messenger_id: { type: 'string', max: 40, re: /^\d{1,40}$/ },
    messenger_name: { type: 'string', max: 120 }, gender: { type: 'string', max: 20 }, linked_at: { type: 'string', max: 40 },
    last_message: { type: 'string', max: 40 } },
  run: (r) => zbFlSocialSave_(r.args)
};
ZB_ACTIONS_.msgr_due = { kind: 'read', needsProject: false, schema: {}, run: () => zbMsgrDue_() };
// MSGR-DOC-IMAGE-2026-11-06: a picture of page 1 of one unsigned paper, just before Cue sends it (MessengerCrew.gs).
ZB_ACTIONS_.msgr_doc_image = {
  kind: 'read', needsProject: false,
  schema: { doc: { type: 'string', required: true, oneOf: ['FSA', 'AR'] }, id: { type: 'string', required: true, re: /^[A-Za-z0-9._-]{1,60}$/ } },
  run: (r) => zbMsgrDocImage_(r.args)
};
ZB_ACTIONS_.msgr_mark = {
  kind: 'queue', needsProject: false,
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{8,120}$/ }, doc: { type: 'string', required: true, oneOf: ['FSA', 'AR'] },
    id: { type: 'string', required: true, re: /^[A-Za-z0-9._-]{1,60}$/ }, email: { type: 'string', required: true, max: 200, re: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ },
    psid: { type: 'string', required: true, re: /^\d{1,40}$/ } },
  run: (r) => zbMsgrMark_(r.args)
};
/* PAY-MSGR-2026-11-06 (Kiko 6 Nov 2026: payment notices by Messenger, SMS backup R-PMN-1; PayMessenger.gs): Cue collects the
 * held payment texts and reports each one back; a refused one is texted by Canvas. Queue action with no tap, as msgr_mark. */
ZB_ACTIONS_.msgr_pay_due = { kind: 'read', needsProject: false, schema: {}, run: () => zbMsgrPayDue_() };
ZB_ACTIONS_.msgr_pay_mark = {
  kind: 'queue', needsProject: false,
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{8,120}$/ }, id: { type: 'string', required: true, re: /^PM-[A-Z0-9-]{3,40}$/ },
    ok: { type: 'boolean', required: true }, why: { type: 'string', max: 300 } },
  run: (r) => zbMsgrPayMark_(r.args)
};
/* CREW-MATCH-2026-11-05 (Kiko 5 Nov 2026 11:49Z "Ok deploy" on crew-match-flow.png): Messenger crew matched by name and event,
 * then linked by a 6-digit code, or by staff when Canvas has no mobile and no email (MessengerMatch.gs). Queue actions with no
 * tap, as fl_social_save: Kiko approved the flow running by itself. */
const ZB_PSID_ = { type: 'string', required: true, re: /^\d{1,40}$/ }, ZB_RID_ = { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{8,120}$/ };
ZB_ACTIONS_.crew_match = {
  kind: 'queue', needsProject: false,
  schema: { request_id: ZB_RID_, psid: ZB_PSID_, messenger_name: { type: 'string', max: 120 }, text: { type: 'string', required: true, max: 1000 } },
  run: (r) => zbCrewMatch_(r.args)
};
// CREW-RESTORE-2026-11-06: Cue only. Puts one Messenger guest who never tapped "I'm crew" on the Link list; sends no code (MessengerMatch.gs).
ZB_ACTIONS_.crew_wait = {
  kind: 'queue', needsProject: false,
  schema: { request_id: ZB_RID_, psid: ZB_PSID_, messenger_name: { type: 'string', max: 120 }, text: { type: 'string', required: true, max: 1000 } },
  run: (r) => zbCrewWait_(r.args)
};
ZB_ACTIONS_.crew_code_check = {
  kind: 'queue', needsProject: false,
  schema: { request_id: ZB_RID_, psid: ZB_PSID_, code: { type: 'string', required: true, re: /^\d{6}$/ } },
  run: (r) => zbCrewCodeCheck_(r.args)
};
ZB_ACTIONS_.msgr_told = {
  kind: 'queue', needsProject: false,
  schema: { request_id: ZB_RID_, psid: ZB_PSID_, status: { type: 'string', required: true, oneOf: ['linked', 'not_mine'] } },
  run: (r) => zbMsgrTold_(r.args)
};


/* WEEKLY-REPORTS-2026-11-04 (Kiko 4 Nov 2026 16:22Z: "Reports > Weekly Reports - to see copies of it"; assumption A14, approved
 * 16:28Z: "Cue saves a copy of each Friday email to Canvas through the bridge when it is sent. Earlier emails are not back-filled").
 * After Kiko taps Send on a Friday status email, Cue sends Canvas a copy of exactly what went out. WeeklyReports.gs keeps it in
 * the Activity book's "Weekly Reports" tab; the Projects page shows it under Reports › Weekly Reports. Keyed by the Gmail message
 * id, so a repeat is a no-op. A copy changes no Canvas record and sends nothing. Cue only, not open to ChatGPT. */
ZB_ACTIONS_.status_copy = {
  kind: 'queue', needsProject: false,
  schema: { request_id: { type: 'string', required: true, re: /^[A-Za-z0-9:_.-]{8,120}$/ }, project_id: { type: 'string', required: true, re: /^S-\d{3,12}[A-Z0-9]{2}$/ },   // ZB_PID_RE_
    message_id: { type: 'string', required: true, re: /^[A-Za-z0-9_-]{6,80}$/ }, subject: { type: 'string', required: true, nonBlank: true, max: 300 },
    to: { type: 'string', max: 500 }, sent_at: { type: 'string', max: 40 }, html: { type: 'string', max: 60000 }, text: { type: 'string', max: 20000 } },
  run: (r) => wrSave_(r.args)
};

/* BOARD-KEY-2026-11-17 (Kiko 17 Nov 2026 13:55Z, test only): the KKD dashboard's Project board in one read. Every project in
 * Admin > Directory (no search, no 10-project limit, every status), with its Requirements rows: only the fields the board shows
 * (REQ ID, category, description, qty, occurrence, execution, unit price) and whether the row is marked 'removed from ce'.
 * No unit cost, discount, supplier, client contact or money other than the CE unit price. Read only. */
const ZB_BOARD_LINES_MAX_ = 300;
function zbBoardIntake_() {
  const projects = getProjectsAll_().filter(p => p.id && !/^#/.test(String(p.id).trim()));
  const R = table_(SRC.SCOPES, 'Requirements'), pc = col_(R, 'project id'), c = {};
  ['requirement id', 'category', 'description', 'quantity', 'occurence', 'execution', 'unit price', 'removed from ce'].forEach(k => { c[k] = col_(R, k); });
  if (pc < 0 || c['requirement id'] < 0) throw new Error('The Requirements tab has no Project ID or Requirement ID column.');
  const by = {};
  R.rows.forEach(r => {
    const pid = norm_(r[pc]), id = String(r[c['requirement id']] || '').trim(); if (!pid || !id) return;
    const b = by[pid] = by[pid] || { seen: {}, lines: [] }; if (b.seen[id]) return; b.seen[id] = 1;
    const v = k => c[k] >= 0 ? r[c[k]] : '';
    b.lines.push({ req_id: id, category: String(v('category') || '').trim().slice(0, 200), description: String(v('description') || '').trim().slice(0, 300),
      qty: zbCeNum_(v('quantity')), occurrence: zbCeNum_(v('occurence')), execution: String(v('execution') || '').trim().slice(0, 40),
      unit_price: zbCeNum_(v('unit price')), removed: String(v('removed from ce') || '').trim() !== '' });
  });
  return { fetched_at: new Date().toISOString(), project_count: projects.length, columns_found: Object.keys(c).filter(k => c[k] >= 0),
    projects: projects.map(p => { const b = by[norm_(p.id)] || { lines: [] };
      return { project_id: String(p.id).trim(), name: String(p.name || ''), status: String(p.status || ''), admin_status: String(p.adminStatus || ''),
        lines: b.lines.slice(0, ZB_BOARD_LINES_MAX_), lines_total: b.lines.length, lines_more: b.lines.length > ZB_BOARD_LINES_MAX_ }; }) };
}
ZB_ACTIONS_.board_intake = { kind: 'read', needsProject: false, schema: {}, run: () => zbBoardIntake_() };

/** The open_projects read: the Project board's phase (boardPhase_) decides open; '#' rows and repeats are skipped. */
const ZB_OPEN_PHASES_ = ['Initiation', 'Planning', 'Execution', 'Closure'];
function zbOpenProjects_() {
  const seen = {}, list = [];
  getProjectsAll_().forEach(p => {
    const id = String(p.id || '').trim(); if (!id || /^#/.test(id) || seen[id]) return; seen[id] = 1;
    if (ZB_OPEN_PHASES_.indexOf(boardPhase_(p.status, p.adminStatus).phase) < 0) return;
    list.push({ id, name: String(p.name || '').slice(0, 200), account: String(p.account || '').slice(0, 200), date: aifIso_(p.date) || '',
      status: String(p.status || '').slice(0, 60) });
  });
  list.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.name.localeCompare(b.name));
  return { projects: list, total: list.length };
}

/* CUE-TEAM-BUZZ-2026-12-08 (rule R-LIVE-1 "Team message alerts", approved by Kiko 8 Dec 2026 15:07Z; Kiko 16:02:14Z "A. Add it
 * from Canvas Team Cue"). Kiko's phone buzzes for a new line from someone else in a Team Cue thread Kiko is in. Cue asks here every
 * 2 minutes and sends the buzz itself (Cue CueAlerts.gs), so the alerts key stays in Cue. A line is:
 *   - a notice to Kiko that a person wrote (its By is a person's name, not Canvas, Cue or blank, and not Kiko), shown in that
 *     project's Team Cue thread, or
 *   - an announcement to the Business Lead group posted by someone other than Kiko.
 * Only lines after `since` (ms), the newest ZB_TEAM_MAX_, with the thread's name, the person and a short text. Read only: nothing
 * is marked read and nothing goes in the command ledger. Cue only, not open to ChatGPT. */
const ZB_TEAM_MAX_ = 20;
const ZB_TEAM_AUTO_ = /^(canvas|cue|chatgpt|zapier|n8n|system)?$/i;
function zbTeamLines_(since) {
  since = Number(since) || 0;
  const kiko = String(OWNER_EMAILS[0] || '').toLowerCase(), lines = [];
  let myName = ''; try { myName = String(nameFromEmail_(kiko) || '').trim().toLowerCase(); } catch (e) { /* by email only */ }
  const notMe = by => { const b = String(by || '').trim().toLowerCase(); return !ZB_TEAM_AUTO_.test(b) && b !== kiko && b !== myName && !isKiko_(b); };
  ntfRows_(kiko).forEach(x => {
    if (!(x.when > since) || !notMe(x.by)) return;
    lines.push({ id: x.id, at: new Date(x.when).toISOString(), thread: x.pid ? 'p:' + x.pid : 'notices', place: x.project || x.pid || 'Notifications',
      who: String(x.by).trim().slice(0, 60), text: String(x.title || x.details || '').slice(0, 300) });
  });
  annAll_().forEach(a => {
    if (!(a.posted > since) || a.status === 'Archived' || a.groups.indexOf('Business Lead') < 0 || isKiko_(a.by)) return;
    lines.push({ id: a.id, at: new Date(a.posted).toISOString(), thread: 'ann', place: 'Announcements',
      who: String(a.byName || a.by.split('@')[0]).slice(0, 60), text: String(a.title || a.message || '').slice(0, 300) });
  });
  lines.sort((a, b) => a.at.localeCompare(b.at));
  let url = ''; try { url = zbCanvasUrl_(); } catch (e) { /* the tap opens Cue */ }
  return { lines: lines.slice(-ZB_TEAM_MAX_), total: lines.length, url };
}
ZB_ACTIONS_.team_lines = {
  kind: 'read', needsProject: false,
  schema: { since: { type: 'number', required: true, min: 0 } },
  run: (r) => zbTeamLines_(r.args.since)
};

// QA-017 and TASKQA-01. Timeline identities and TRI identities are independent.
const ZB_TASK_ID_FIELD_ = {type:'string', nonBlank:true, max:100};
const ZB_TASK_SOURCE_ = {type:'string', nonBlank:true, max:500};
ZB_ACTIONS_.timeline_row_delete = {
  kind:'write', needsProject:true, retrySafe:false,
  schema:{row_id:{...ZB_TASK_ID_FIELD_, required:true}, expected_revision:{type:'string', required:true, nonBlank:true, max:64},
    test_marker:{type:'string', nonBlank:true, max:200}},
  run: r => locked_(() => {
    const pid = r.project_id, a = r.args;
    const row = zbProjectTimelineRows_(pid, a.row_id).rows[0];
    if (!row || row.revision !== a.expected_revision) throw Error('Missing or stale timeline row.');
    const qa = /^QA[- :]/i.test(row.task);
    if ((qa || a.test_marker) && (!qa || row.task !== a.test_marker || row['assigned to'])) {
      throw Error('Expected an exact unassigned QA marker.');
    }
    deleteTimelineRowInternal_(pid, TS_TITLE_, row._r, row, a.row_id);
    return {project_id:pid, row_id:a.row_id, verified:!zbProjectTimelineRows_(pid, a.row_id).rows.length};
  }),
  check: (r, result) => ({ok:result.verified, evidence:result})
};

function zbTriLookup_(pid, a) {
  if (!a.project_task_id && !a.email_item_key) throw Error('Supply a TRI ID or email item key.');
  const s = sheet0_(SRC.TRI, 'TRI');
  const source = s.head.indexOf('email item key');
  if (source !== s.head.lastIndexOf('email item key')) throw Error('Duplicate source columns.');
  const matches = [];
  for (let i = s.hr + 1; i < s.v.length; i++) {
    const cells = s.v[i], get = k => cells[s.col(k)] || '';
    const id = get('id'), key = cells[source] || '';
    if (!(a.email_item_key && key === a.email_item_key) && !(a.project_task_id && id === a.project_task_id)) continue;
    if (get('project id') !== pid || !/^task$/i.test(get('type')) || !id ||
        (a.project_task_id && id !== a.project_task_id) || (a.email_item_key && key !== a.email_item_key)) {
      throw Error('Task identity or project mismatch.');
    }
    const task = {project_id:pid, project_task_id:id, email_item_key:key, description:get('description'),
      assigned_to:get('assigned to'), deadline:get('deadline'), status:get('status'),
      revision:zbHash_(JSON.stringify(cells))};
    matches.push({task, row:i+1});
  }
  if (matches.length > 1) throw Error('Ambiguous TRI task.');
  return matches[0] || {task:null};
}
ZB_ACTIONS_.project_task_get = {
  kind:'read', needsProject:true, schema:{project_task_id:ZB_TASK_ID_FIELD_, email_item_key:ZB_TASK_SOURCE_},
  run:r => ({task:zbTriLookup_(r.project_id, r.args).task})
};
function zbTriCommit_(r) {
  const pid = r.project_id, a = r.args;
  projectDoneLock_(pid);
  if (!!a.project_task_id !== !!a.expected_revision) throw Error('Edits require ID and revision.');
  const prior = zbTriLookup_(pid, a);
  if (!a.project_task_id && prior.task) return {task:prior.task, replayed:true};
  if (a.project_task_id && (!prior.task || prior.task.revision !== a.expected_revision)) throw Error('Stale task.');
  const values = {};
  for (const key of ['description','assigned_to','email_item_key']) {
    if (a[key] && (/^\s*[=+@-]/.test(a[key]) || a[key] !== a[key].trim())) throw Error('Use plain text.');
  }
  if (a.description) values.description = a.description;
  if (a.assigned_to) values['assigned to'] = a.assigned_to;
  if (a.deadline) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a.deadline) || new Date(a.deadline).toISOString().slice(0,10) !== a.deadline) throw Error('Invalid deadline.');
    const [year, month, day] = a.deadline.split('-');
    values.deadline = Number(month) + '/' + Number(day) + '/' + year;
  }
  if (!Object.keys(values).length) throw Error('No changes supplied.');
  const item = {values};
  if (prior.task) {
    item._row = prior.row;
    item.before = {id:a.project_task_id, 'email item key':a.email_item_key};
  } else {
    if (!values.description || !values['assigned to']) throw Error('Task description and assignee required.');
    values.type = 'Task';
    const s = sheet0_(SRC.TRI, 'TRI');
    if (!s.head.includes('email item key')) {
      const col = s.sh.getLastColumn()+1;
      if (col > s.sh.getMaxColumns()) s.sh.insertColumnAfter(col-1);
      s.sh.getRange(s.hr+1, col).setValue('Email Item Key');
      SpreadsheetApp.flush();
    }
  }
  saveProjectRowInternal_('tri', pid, item, a.email_item_key);
  SpreadsheetApp.flush();
  const task = zbTriLookup_(pid, a).task;
  if (!task || (a.description && task.description !== a.description) ||
      (a.assigned_to && task.assigned_to !== a.assigned_to) ||
      (a.deadline && zbDate_(task.deadline) !== zbDate_(a.deadline))) throw Error('Task readback failed.');
  return {task, replayed:false};
}
ZB_ACTIONS_.project_task_save = {
  kind:'write', needsProject:true, retrySafe:false,
  schema:{email_item_key:{...ZB_TASK_SOURCE_,required:true},project_task_id:ZB_TASK_ID_FIELD_,
    expected_revision:{type:'string',nonBlank:true,max:64},description:{type:'string',nonBlank:true,max:2000},
    assigned_to:{type:'string',nonBlank:true,max:200},deadline:{type:'string',nonBlank:true,max:10}},
  run:r => locked_(() => zbTriCommit_(r)),
  check:(r,result) => ({ok:!!result.task && result.task.email_item_key === r.args.email_item_key, evidence:result})
};
