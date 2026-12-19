export type Result<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'err'; readonly error: string };

export type Verdict =
  | { readonly kind: 'Pass' }
  | { readonly kind: 'Inconclusive'; readonly reason: string }
  | { readonly kind: 'Fail'; readonly reason: string }
  | { readonly kind: 'ToolFailure'; readonly reason: string };

export type VerdictTag = 'Pass' | 'Inconclusive' | 'Fail' | 'ToolFailure';

export type AtomicOutcomeTag = 'passed' | 'failed' | 'inapplicable' | 'cantTell' | 'untested';

export type UniversalAxis =
  | 'U1-SCOPE'
  | 'U2-IMM'
  | 'U3-NULL'
  | 'U4-ADT'
  | 'U5-TOT'
  | 'U6-EFF'
  | 'U7-ASYNC'
  | 'U8-GOV';

export type UxLayer = 'Flows' | 'Edge' | 'Tokens' | 'Load' | 'A2UI' | 'Source';

export type DepthLevel = 'L1' | 'L2' | 'L3' | 'L4';

export type Certainty = 'Deterministic' | 'Heuristic';

export type RuleLifecycle = 'Admitted' | 'Advisory';

export type FormFactor = 'mobile' | 'tablet' | 'web';

export type ErrorTaxonomyClass = 'user-fixable' | 'retryable' | 'degraded' | 'fatal';

export interface RuleDefinition {
  readonly id: string;
  readonly axis: UniversalAxis;
  readonly layer: UxLayer;
  readonly depth: DepthLevel;
  readonly certainty: Certainty;
  readonly lifecycle: RuleLifecycle;
  readonly title: string;
  readonly standard: string;
  readonly predicate: string;
  readonly compliantSpecimen: string;
  readonly violatingSpecimen: string;
  readonly remediation: string;
}

export interface KeyValueToken {
  readonly origin?: { readonly path: string; readonly offset: number };
  readonly key: string;
  readonly value: string;
}

export interface TokenContrastPair {
  readonly id: string;
  readonly foregroundKey: string;
  readonly backgroundKey: string;
  readonly usage: 'body-text' | 'large-text' | 'ui-control' | 'focus-ring';
}

export interface TypographyRoleSpec {
  readonly role: string;
  readonly fontFamily: string;
  readonly fontSizeRem: number;
  readonly lineHeightRatio: number;
  readonly scripts: readonly string[];
}

export interface ZStratumSpec {
  readonly name: string;
  readonly zIndex: number;
}

export interface TokenSpec {
  readonly light: readonly KeyValueToken[];
  readonly dark: readonly KeyValueToken[];
  readonly pairs: readonly TokenContrastPair[];
  readonly typography: readonly TypographyRoleSpec[];
  readonly zStrata: readonly ZStratumSpec[];
  readonly allowStackedModals: boolean;
  readonly reducedMotionFallback: boolean;
}

export interface UxBudgets {
  readonly primaryActionsMax: number;
  readonly decisionsPerScreenMax: number;
  readonly formFieldsMax: number;
  readonly mobileBottomNavMax: number;
  readonly tapsToFirstValueMax: number;
  readonly screensToFirstValueMax: number;
  readonly targetMinPx: number;
  readonly targetRecommendedPx: number;
  readonly tamilLineHeightMin: number;
  readonly jsBundleKbMax: number;
}

export interface FlowTransition {
  readonly event: string;
  readonly target: string;
  readonly isUserTap: boolean;
  readonly preservesDraft: boolean;
}

export interface FlowState {
  readonly id: string;
  readonly kind: 'sync' | 'async' | 'error' | 'terminal';
  readonly screenId: string | null;
  readonly timeoutMs: number | null;
  readonly onFailure: string | null;
  readonly resumable: boolean;
  readonly transitions: readonly FlowTransition[];
}

export interface UxFlow {
  readonly id: string;
  readonly title: string;
  readonly initial: string;
  readonly firstValueState: string;
  readonly states: readonly FlowState[];
}

export type ScreenStateDeclaration =
  | {
      readonly kind: 'supported';
      readonly summary: string;
      readonly preservesDraft: boolean;
      readonly errorClass: ErrorTaxonomyClass | null;
    }
  | {
      readonly kind: 'na';
      readonly reason: string;
    };

export interface EightStateMatrix {
  readonly firstRunEmpty: ScreenStateDeclaration;
  readonly loading: ScreenStateDeclaration;
  readonly partialStale: ScreenStateDeclaration;
  readonly userError: ScreenStateDeclaration;
  readonly systemError: ScreenStateDeclaration;
  readonly offline: ScreenStateDeclaration;
  readonly authPermission: ScreenStateDeclaration;
  readonly extremeContent: ScreenStateDeclaration;
}

export interface ScreenFormFactorLayouts {
  readonly mobile: string;
  readonly tablet: string;
  readonly web: string;
}

export interface ScreenSpec {
  readonly id: string;
  readonly title: string;
  readonly layouts: ScreenFormFactorLayouts;
  readonly primaryActions: number;
  readonly decisions: number;
  readonly formFields: number;
  readonly manualInputFieldIds: readonly string[];
  readonly prefilledFieldIds: readonly string[];
  readonly touchTargetPx: number;
  readonly focusNotObscured: boolean;
  readonly allowsAuthPaste: boolean;
  readonly states: EightStateMatrix;
}

export interface A2uiCatalogComponentSpec {
  readonly name: string;
  readonly interactive: boolean;
  readonly requiresAccessibleLabel: boolean;
  readonly minTargetPx: number;
  readonly allowsRawHtmlOrScript: boolean;
}

export interface A2uiCatalogSpec {
  readonly catalogId: string;
  readonly protocolVersion: string;
  readonly components: readonly A2uiCatalogComponentSpec[];
}

export interface A2uiComponentNode {
  readonly sourcePointer?: string;
  readonly id: string;
  readonly component: string;
  readonly childIds: readonly string[];
  readonly dataPaths: readonly string[];
  readonly accessibleLabel: string | null;
  readonly labelPath?: string;
  readonly isPrimaryAction: boolean;
}

export interface A2uiStreamSpec {
  readonly sourcePath?: string;
  readonly sourcePointer?: string;
  readonly earlierFrames?: readonly A2uiStreamSpec[];
  readonly awaitingInitialData?: boolean;
  readonly id: string;
  readonly surfaceId: string;
  readonly catalogId: string;
  readonly protocolVersion: string;
  readonly rootId: string;
  readonly components: readonly A2uiComponentNode[];
  readonly availableDataPaths: readonly string[];
}

export interface A2uiSectionSpec {
  readonly catalog: A2uiCatalogSpec;
  readonly streams: readonly A2uiStreamSpec[];
}

export interface WaiverGrant {
  readonly ruleId: string;
  readonly fingerprint: string;
  readonly approver: string;
  readonly reason: string;
  readonly expires: string;
}

export interface UxContract {
  readonly schemaVersion: 'ux-assay-contract/1.0';
  readonly product: string;
  readonly baselineDesignRevision: string;
  readonly pinnedReviewDate: string;
  readonly formFactors: readonly FormFactor[];
  readonly locales: readonly string[];
  readonly mobileBottomNavCount: number;
  readonly budgets: UxBudgets;
  readonly tokens: TokenSpec;
  readonly flows: readonly UxFlow[];
  readonly screens: readonly ScreenSpec[];
  readonly a2ui: A2uiSectionSpec;
  readonly waivers: readonly WaiverGrant[];
}

export type SourceFileKind =
  | 'compose-kotlin'
  | 'web-html'
  | 'web-css'
  | 'web-ts'
  | 'web-js'
  | 'a2ui-json'
  | 'interaction-json'
  | 'support'
  | 'contract-json';

export interface ObservedSourceFile {
  readonly offsets?: ReadonlyMap<string, number>;
  readonly path: string;
  readonly sha256: string;
  readonly kind: SourceFileKind;
  readonly byteLength: number;
  readonly content: string;
}

export interface RequiredCommandSpec {
  readonly id: string;
  readonly argv: readonly string[];
  readonly interactions?: { readonly model: string; readonly runner: string };
  readonly journeys?: {
    readonly runner: string;
    readonly cases: readonly string[];
  };
}

export interface UxPolicy {
  readonly schemaVersion: 'ux-assay-policy/1.0';
  readonly draft?: boolean;
  readonly requireBehavioralEvidence?: boolean;
  readonly policyId: 'cff-ux-strict' | 'cff-ux-balanced';
  readonly contractPath: string;
  readonly composeGlobs: readonly string[];
  readonly webHtmlGlobs: readonly string[];
  readonly webCssGlobs: readonly string[];
  readonly webScriptGlobs: readonly string[];
  readonly supportGlobs?: readonly string[];
  readonly a2uiGlobs: readonly string[];
  readonly requiredCommands: readonly RequiredCommandSpec[];
  readonly requireEmpiricalReleaseSignoff: boolean;
  readonly requiredEmpiricalKinds: readonly EmpiricalKind[];
  readonly minimumStudyParticipants?: number;
}

export interface Finding {
  readonly ruleId: string;
  readonly layer: UxLayer;
  readonly severity: 'error' | 'warning';
  readonly lifecycle: RuleLifecycle;
  readonly certainty: Certainty;
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
  readonly observed: string;
  readonly expected: string;
  readonly remediation: string;
  readonly fingerprint: string;
  readonly waived: boolean;
}

export interface RuleOutcomeRecord {
  readonly ruleId: string;
  readonly lifecycle: RuleLifecycle;
  readonly outcome: AtomicOutcomeTag;
  readonly detail: string;
}

export interface JourneyReport {
  readonly schemaVersion: 'ux-journeys/1.0';
  readonly producer: string;
  readonly uiClosureSha256: string;
  readonly runnerSha256: string;
  readonly cases: readonly {
    readonly id: string;
    readonly status: 'passed' | 'failed' | 'skipped';
    readonly detail: string;
  }[];
}

export interface CommandFact {
  readonly id: string;
  readonly argv: readonly string[];
  readonly status: 'passed' | 'failed' | 'not-run' | 'tool-failure';
  readonly exitCode: number | null;
  readonly outputSha256: string | null;
  readonly interactions?: {
    readonly modelText: string;
    readonly receipt: ReturnType<typeof import('./interactions.js').evaluateInteractions>;
  };
  readonly journeys?: JourneyReport;
  readonly reportSha256?: string;
  readonly runnerSha256?: string;
  readonly error?: string;
}

export type EmpiricalKind =
  | 'keyboard-happy-path'
  | 'talkback-happy-path'
  | 'voiceover-happy-path'
  | 'seq-study';

export interface EmpiricalAttestation {
  readonly samples?: readonly StudySample[];
  readonly kind: EmpiricalKind;
  readonly uiClosureSha256: string;
  readonly reviewer: string;
  readonly recordedAt: string;
  readonly passed: boolean;
  readonly seqScore: number | null;
  readonly taskSuccessRate: number | null;
  readonly offlineDataLossCount: number;
}

export interface StudySample {
  readonly participant: string;
  readonly score: number;
  readonly completed: boolean;
}

export interface ScopeFileDisposition {
  readonly path: string;
  readonly kind: SourceFileKind;
  readonly sha256: string;
  readonly byteLength: number;
}

export const UXASSAY_VERSION = '0.2.0-rc.3';

export interface ProducerIdentity {
  readonly name: '@canonflow/ux-assay';
  readonly version: typeof UXASSAY_VERSION;
  readonly buildSha256: string;
  readonly nodeVersion: string;
  readonly catalogSha256: string;
}

export interface PolicySnapshotRecord {
  readonly waivers: readonly WaiverGrant[];
  readonly policy: UxPolicy;
  readonly policySha256: string;
  readonly pinnedReviewDate: string;
}

export interface RuleCoverage {
  readonly contrastPairCount: number;
  readonly typographyRoleCount: number;
  readonly catalogComponentCount: number;
  readonly a2uiStreamCount: number;
}

export interface ScopeObservationRecord {
  readonly coverage: RuleCoverage;
  readonly contractPath: string;
  readonly contractSha256: string;
  readonly uiClosureSha256: string;
  readonly screenCount: number;
  readonly files: readonly ScopeFileDisposition[];
  readonly unobservedCategories: readonly string[];
  readonly inputsMutatedDuringVerify: boolean;
}

export interface UxReceipt {
  readonly schemaVersion: 'assay-receipt/1.0';
  readonly producer: ProducerIdentity;
  readonly candidateHead: string | null;
  readonly policySnapshot: PolicySnapshotRecord;
  readonly scope: ScopeObservationRecord;
  readonly ruleOutcomes: readonly RuleOutcomeRecord[];
  readonly findings: readonly Finding[];
  readonly commands: readonly CommandFact[];
  readonly missingEvidence: readonly string[];
  readonly verdict: VerdictTag;
  readonly authoritative: boolean;
  readonly reasons: readonly string[];
}

export interface UxAssessment {
  readonly schemaVersion: 'assay-assessment/1.0';
  readonly receipt: UxReceipt;
  readonly empiricalAttestations: readonly EmpiricalAttestation[];
  readonly verdict: VerdictTag;
  readonly authoritative: boolean;
  readonly reasons: readonly string[];
  readonly claimBoundary: string;
}

export type Hasher = (text: string) => string;

export const verdictRank = (tag: VerdictTag): number => {
  switch (tag) {
    case 'Pass':
      return 0;
    case 'Inconclusive':
      return 1;
    case 'Fail':
      return 2;
    case 'ToolFailure':
      return 3;
  }
};

export const joinVerdictTag = (left: VerdictTag, right: VerdictTag): VerdictTag =>
  verdictRank(left) >= verdictRank(right) ? left : right;

export const exitCodeForVerdict = (tag: VerdictTag): number => {
  switch (tag) {
    case 'Pass':
      return 0;
    case 'Fail':
      return 1;
    case 'Inconclusive':
      return 2;
    case 'ToolFailure':
      return 3;
  }
};

// Evidence identities must not depend on the host's collation locale.
export const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

// The runtime's stable sort operates on a private copy. Recursive merging
// consumed one call frame and a new array for every item in a receipt.
export const mergeSort = <T>(
  items: readonly T[],
  compare: (a: T, b: T) => number
): readonly T[] => items.toSorted(compare);
