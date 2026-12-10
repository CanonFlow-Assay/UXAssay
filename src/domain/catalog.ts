import type { Hasher, RuleDefinition } from './model.js';

export const uxRuleCatalog: readonly RuleDefinition[] = [
  {
    id: 'UXA-FLOW-001',
    axis: 'U4-ADT',
    layer: 'Flows',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Every flow state is reachable from the initial state',
    standard: 'ISO 9241-110 suitability for the task; Statechart reachability',
    predicate:
      'Breadth-first traversal from flow.initial over transition targets and async onFailure edges visits every declared state in flow.states.',
    compliantSpecimen: 'initial=idle -> loading -> ready -> results; loading.onFailure=error_network -> ready',
    violatingSpecimen: 'state orphan_modal declared in flow.states with zero incoming transitions from idle',
    remediation: 'Connect the unreachable state from a valid predecessor transition or remove dead flow states.'
  },
  {
    id: 'UXA-FLOW-002',
    axis: 'U1-SCOPE',
    layer: 'Flows',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Bijective screen-to-flow binding with zero orphan screens',
    standard: 'CanonFlow UX Contract §2.2 (No orphan screens)',
    predicate:
      'Every screen in contract.screens is referenced by at least one flow state screenId, and every non-null state.screenId exists in contract.screens.',
    compliantSpecimen: 'screens=[cockpit, studio]; flow states bind screenId to cockpit and studio',
    violatingSpecimen: 'screen settings_debug declared in contract.screens but referenced by zero flow states',
    remediation: 'Reference every screen from a reachable flow state or delete unreferenced screens.'
  },
  {
    id: 'UXA-FLOW-003',
    axis: 'U5-TOT',
    layer: 'Flows',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'No dead-end non-terminal or error states',
    standard: 'ISO 9241-110 controllability & error tolerance',
    predicate:
      'Every state with kind != terminal has at least one outgoing transition (or onFailure recovery) to a declared state, and every flow declares at least one terminal or goal state.',
    compliantSpecimen: 'error_network transitions on retry -> loading and use_cached -> ready',
    violatingSpecimen: 'error_500 has transitions=[] leaving the user trapped with no recovery action',
    remediation: 'Add an explicit retry, cached fallback, or safe back transition from every non-terminal state.'
  },
  {
    id: 'UXA-FLOW-004',
    axis: 'U7-ASYNC',
    layer: 'Flows',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Asynchronous states declare bounded timeout and failure destination',
    standard: 'ISO 9241-110 error tolerance; CanonFlow UX Contract UX-001',
    predicate:
      'Every state with kind == async defines timeoutMs > 0 (<= 60000) and a non-null onFailure state present in flow.states.',
    compliantSpecimen: 'loading (kind=async, timeoutMs=8000, onFailure=degraded_cached)',
    violatingSpecimen: 'syncing (kind=async, timeoutMs=null, onFailure=null)',
    remediation: 'Specify a finite timeoutMs and an error or cached-degraded target state for every async step.'
  },
  {
    id: 'UXA-FLOW-005',
    axis: 'U5-TOT',
    layer: 'Flows',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Shortest path to first value satisfies KLM tap and screen budgets',
    standard: 'GOV.UK Service Standard; KLM interaction budget UX-011',
    predicate:
      'Minimum user-tap count and distinct screen count from flow.initial to flow.firstValueState do not exceed budgets.tapsToFirstValueMax and budgets.screensToFirstValueMax.',
    compliantSpecimen: 'cold_start -> cockpit_ready in 1 tap across 1 screen (budget <= 3 taps, <= 2 screens)',
    violatingSpecimen: 'splash -> login -> onboarding_1 -> onboarding_2 -> dashboard (5 taps, 5 screens)',
    remediation: 'Defer non-essential setup behind smart defaults or progressive disclosure so first value arrives within budget.'
  },
  {
    id: 'UXA-EDGE-001',
    axis: 'U4-ADT',
    layer: 'Edge',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Mandatory 8-state operational coverage per screen',
    standard: 'CanonFlow UX Contract §3 (8-state matrix UX-005)',
    predicate:
      'Every screen explicitly defines firstRunEmpty, loading, partialStale, userError, systemError, offline, authPermission, and extremeContent with non-empty summary or justified na reason.',
    compliantSpecimen: 'All 8 operational states declared with concrete behavior or explicit na rationale',
    violatingSpecimen: 'Screen specifies ready/loading only and leaves offline or extremeContent blank',
    remediation: 'Declare concrete UI behavior or a written na justification for all 8 operational states.'
  },
  {
    id: 'UXA-EDGE-002',
    axis: 'U2-IMM',
    layer: 'Edge',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Zero user-entered draft loss across error, offline, and auth states',
    standard: 'ISO 9241-110 error tolerance; CanonFlow UX Contract UX-006',
    predicate:
      'Every supported userError, systemError, offline, and authPermission screen state and every transition targeting an error state sets preservesDraft == true.',
    compliantSpecimen: 'userError preservesDraft=true; invalid input highlights field while keeping typed draft',
    violatingSpecimen: 'systemError preservesDraft=false; network timeout clears user form or active session',
    remediation: 'Retain draft input in local state/storage across all validation, network, offline, and re-auth transitions.'
  },
  {
    id: 'UXA-EDGE-003',
    axis: 'U5-TOT',
    layer: 'Edge',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Four-class failure taxonomy with jargon-free recovery copy',
    standard: 'WCAG 2.2 SC 3.3.1 / 3.3.3; Controlled Technical Writing',
    predicate:
      'Supported userError and systemError states assign an explicit errorClass (user-fixable, retryable, degraded, fatal) and avoid raw HTTP/stack tokens (HTTP 500, NullPointerException, StackTrace).',
    compliantSpecimen: 'errorClass=retryable, summary="Saved locally on this device. Retry sync when online."',
    violatingSpecimen: 'errorClass=null, summary="HTTP 500 Internal Server Error: StackTrace at line 42"',
    remediation: 'Classify each failure into the 4-class taxonomy and state data safety plus the user next action.'
  },
  {
    id: 'UXA-EDGE-004',
    axis: 'U7-ASYNC',
    layer: 'Edge',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Interactive task states are resumable across OS process death',
    standard: 'ISO 9241-110 controllability; Mobile 2GB RAM survival UX-002',
    predicate:
      'Every flow contains at least one resumable interactive state (resumable == true) so OS background eviction or tab reload restores task progress.',
    compliantSpecimen: 'cooking_active (resumable=true) backed by rememberSaveable / localStorage snapshot',
    violatingSpecimen: 'All flow states set resumable=false, losing active timer/answers on recreation',
    remediation: 'Mark active task states resumable and persist state via rememberSaveable, SavedStateHandle, or IndexedDB/localStorage.'
  },
  {
    id: 'UXA-TOK-001',
    axis: 'U2-IMM',
    layer: 'Tokens',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Light/Dark semantic token symmetry and WCAG 2.2 AA contrast',
    standard: 'WCAG 2.2 SC 1.4.3 (4.5:1) & SC 1.4.11 (3:1); W3C DTCG 2025.10; DESIGN.md',
    predicate:
      'Light and dark token maps define identical semantic keys, and every declared TokenContrastPair meets >= 4.5:1 (body-text) or >= 3.0:1 (large-text, ui-control, focus-ring) in both light and dark modes.',
    compliantSpecimen: 'text #0F172A on surface #FFFFFF (17.4:1 light) and #F1F5F9 on #1E293B (13.1:1 dark)',
    violatingSpecimen: 'muted #5E6E92 on panel #0F1830 (3.45:1 < 4.5:1 body-text threshold)',
    remediation: 'Keep light/dark semantic token keys symmetric and adjust foreground/background luminance to meet WCAG 2.2 AA.'
  },
  {
    id: 'UXA-TOK-002',
    axis: 'U5-TOT',
    layer: 'Tokens',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Indic and Tamil script typography prevents vertical glyph clipping',
    standard: 'WCAG 2.2 SC 1.4.12 Text Spacing; CanonFlow Tamil UX Baseline',
    predicate:
      'When locales include ta or ta-IN (or typography role scripts include Tamil), body/reading typography roles enforce lineHeightRatio >= budgets.tamilLineHeightMin (>= 1.6).',
    compliantSpecimen: 'role=body-tamil, lineHeightRatio=1.65 (>= 1.60)',
    violatingSpecimen: 'role=body-tamil, lineHeightRatio=1.25 (clips top/bottom Tamil vowel signs)',
    remediation: 'Set line-height >= 1.6 for Tamil and Indic text roles and avoid fixed pixel heights with overflow:hidden.'
  },
  {
    id: 'UXA-TOK-003',
    axis: 'U4-ADT',
    layer: 'Tokens',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Ordered z-index stratification, no stacked modals, and unobscured focus',
    standard: 'WCAG 2.2 SC 2.4.11 Focus Not Obscured (Minimum)',
    predicate:
      'zStrata values increase strictly in declared order, allowStackedModals is false, and every screen enforces focusNotObscured == true.',
    compliantSpecimen: 'zStrata: base(0) < sticky(100) < drawer(400) < modal(800) < toast(1200); allowStackedModals=false',
    violatingSpecimen: 'allowStackedModals=true or screen focusNotObscured=false behind sticky bottom bar',
    remediation: 'Use strictly ordered z-index tokens, ban modal-over-modal, and add scroll-padding/inset clearance for sticky bars.'
  },
  {
    id: 'UXA-TOK-004',
    axis: 'U7-ASYNC',
    layer: 'Tokens',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Reduced-motion accessibility fallback and advisory outdoor sunlight contrast',
    standard: 'WCAG 2.2 SC 2.3.3 / Platform Reduce Motion',
    predicate:
      'tokens.reducedMotionFallback is true; additionally emits advisory Heuristic warnings if body-text APCA Lc < 60 for outdoor readability.',
    compliantSpecimen: 'reducedMotionFallback=true with @media (prefers-reduced-motion: reduce)',
    violatingSpecimen: 'reducedMotionFallback=false with continuous decorative animations',
    remediation: 'Respect prefers-reduced-motion / OS animator scale by collapsing non-essential motion to instant or opacity transitions.'
  },
  {
    id: 'UXA-LOAD-001',
    axis: 'U5-TOT',
    layer: 'Load',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Per-screen primary action, decision, and form-field budgets',
    standard: 'GOV.UK Service Standard (one thing per page); UX-010',
    predicate:
      'For every screen, primaryActions <= budgets.primaryActionsMax, decisions <= budgets.decisionsPerScreenMax, and formFields <= budgets.formFieldsMax, and mobileBottomNavCount <= budgets.mobileBottomNavMax.',
    compliantSpecimen: 'primaryActions=1, decisions=1, formFields=3, mobileBottomNavCount=4',
    violatingSpecimen: 'primaryActions=4, decisions=5, formFields=9 on a single mobile viewport',
    remediation: 'Keep one primary CTA per view state and move secondary filters or advanced settings into progressive disclosure.'
  },
  {
    id: 'UXA-LOAD-002',
    axis: 'U1-SCOPE',
    layer: 'Load',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Explicit Mobile, Tablet, and Web multi-form-factor layout adaptation',
    standard: 'CanonFlow Platform Adaptation Guide (Mobile <600, Tablet >=600/840, Web >=1024)',
    predicate:
      'Each declared formFactor in contract.formFactors has a non-empty layout strategy per screen, with tablet and web using adaptive rail or split-pane layouts distinct from compact mobile single-column bottom nav.',
    compliantSpecimen: 'mobile="single-pane+bottom-nav", tablet="nav-rail+two-pane-split", web="sidebar+split-workspace"',
    violatingSpecimen: 'tablet="" or tablet identical stretched single-column phone bottom bar with no rail/split adaptation',
    remediation: 'Provide compact bottom-nav on mobile, NavigationRail + two-pane split on tablet, and keyboard-first split workspace on web.'
  },
  {
    id: 'UXA-LOAD-003',
    axis: 'U2-IMM',
    layer: 'Load',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'No redundant manual data entry across screens in a flow',
    standard: 'WCAG 2.2 SC 3.3.7 Redundant Entry',
    predicate:
      'No two distinct screens reachable along the same flow declare the same field identifier in manualInputFieldIds without listing it in prefilledFieldIds.',
    compliantSpecimen: 'screen_1 manualInputFieldIds=[phone]; screen_2 prefilledFieldIds=[phone]',
    violatingSpecimen: 'screen_1 and screen_2 both require manual typing of phone in the same flow',
    remediation: 'Carry forward previously entered values in flow state or auto-populate from local profile storage.'
  },
  {
    id: 'UXA-LOAD-004',
    axis: 'U5-TOT',
    layer: 'Load',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Touch target ergonomics and accessible paste-friendly authentication',
    standard: 'WCAG 2.2 SC 2.5.8 Target Size & SC 3.3.8 Accessible Authentication',
    predicate:
      'Every screen satisfies touchTargetPx >= budgets.targetRecommendedPx (and >= 24px WCAG floor) and allowsAuthPaste == true.',
    compliantSpecimen: 'touchTargetPx=48, allowsAuthPaste=true',
    violatingSpecimen: 'touchTargetPx=28 or allowsAuthPaste=false blocking password/OTP paste',
    remediation: 'Enforce >= 48dp/px interactive hit targets (>= 44pt iOS / 44px CanonFlow baseline) and never block paste on inputs.'
  },
  {
    id: 'UXA-A2UI-001',
    axis: 'U8-GOV',
    layer: 'A2UI',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'A2UI v1.0 component catalog enforces accessible labels, target minimums, and script safety',
    standard: 'A2UI v1.0 Catalog Specification; WCAG 2.2 SC 4.1.2 & 2.5.8',
    predicate:
      'a2ui.catalog uses protocolVersion "1.0" and a URN catalogId, forbids allowsRawHtmlOrScript on all components, and requires requiresAccessibleLabel == true and minTargetPx >= budgets.targetMinPx on all interactive components.',
    compliantSpecimen: 'urn:canonflow:a2ui:suvai:1 (v1.0), Button interactive=true requiresAccessibleLabel=true minTargetPx=48',
    violatingSpecimen: 'RawHtmlWidget allowsRawHtmlOrScript=true or IconButton requiresAccessibleLabel=false',
    remediation: 'Constrain the A2UI catalog to declarative native widgets with mandatory accessible labels and safe target sizes.'
  },
  {
    id: 'UXA-A2UI-002',
    axis: 'U4-ADT',
    layer: 'A2UI',
    depth: 'L3',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'A2UI v1.0 streamed surfaces form a valid acyclic DAG within action budgets',
    standard: 'A2UI v1.0 Surface & DataModel Specification',
    predicate:
      'Every A2UI stream matches catalogId and protocolVersion "1.0", contains rootId, resolves all component types and childIds without cycles or orphans, resolves all @path bindings in availableDataPaths, provides accessibleLabel on interactive nodes, and keeps primary actions <= budgets.primaryActionsMax.',
    compliantSpecimen: 'Root Card -> Column -> [OutcomeText, ActionButton] with all @path pointers bound in updateDataModel',
    violatingSpecimen: 'Dangling childId "missing_node", cyclic children, unbound @path "/unknown", or 3 primary buttons',
    remediation: 'Validate A2UI updateComponents adjacency lists and updateDataModel JSON pointers before rendering.'
  },
  {
    id: 'UXA-SRC-001',
    axis: 'U6-EFF',
    layer: 'Source',
    depth: 'L2',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Web HTML/CSS/JS source enforces offline assets, landmarks, focus, media queries, and bundle budget',
    standard: 'WCAG 2.2 AA; CanonFlow Web & HTML5Assay Offline Security Boundary',
    predicate:
      'Observed web HTML/CSS/TS/JS files contain zero external font/CDN URLs (https://fonts.googleapis.com, cdn.jsdelivr.net, unpkg.com), include viewport meta + <main> landmark in entry HTML, :focus-visible + prefers-reduced-motion + forced-colors + responsive tablet/desktop @media breakpoints in CSS, state persistence in TS/JS, and total JS/TS script bytes <= budgets.jsBundleKbMax * 1024.',
    compliantSpecimen: 'Self-hosted fonts/tokens, <main id="main">, :focus-visible, @media (min-width: 600px) & (min-width: 1024px), prefers-reduced-motion, forced-colors, <=200KB JS',
    violatingSpecimen: 'Live Google Fonts link, missing :focus-visible or responsive tablet media query, or 450KB JS bundle',
    remediation: 'Bundle local fonts/tokens, include semantic landmarks, responsive breakpoints, accessibility media queries, and keep scripts within budget.'
  },
  {
    id: 'UXA-SRC-002',
    axis: 'U7-ASYNC',
    layer: 'Source',
    depth: 'L2',
    certainty: 'Deterministic',
    lifecycle: 'Admitted',
    title: 'Compose Kotlin UI shell enforces tablet adaptive layout, rememberSaveable survival, and semantics',
    standard: 'Android Large-Screen Adaptive Guidelines; WCAG 2.2 / TalkBack Semantics',
    predicate:
      'When observed compose-kotlin files are in scope, they include tablet adaptive width handling (screenWidthDp >= 600 / 840 or NavigationRail), state restoration (rememberSaveable), accessibility semantics (semantics / contentDescription), and scalable sp typography.',
    compliantSpecimen: 'NavigationRail + two-pane split at >=600dp/840dp, rememberSaveable active tab/session, Modifier.semantics { contentDescription = ... }',
    violatingSpecimen: 'Phone-only bottom bar at all widths, volatile remember-only navigation state, unlabelled clickable boxes',
    remediation: 'Branch layout on window width for tablet rail/two-pane views, persist UI state with rememberSaveable, and annotate custom controls with semantics.'
  }
];

export const findUxRule = (ruleId: string): RuleDefinition | undefined =>
  uxRuleCatalog.find((rule) => rule.id === ruleId);

export const computeCatalogSha256 = (hash: Hasher): string =>
  hash(
    uxRuleCatalog
      .map(
        (rule) =>
          `${rule.id}|${rule.axis}|${rule.layer}|${rule.depth}|${rule.certainty}|${rule.lifecycle}|${rule.title}`
      )
      .join('\n')
  );
