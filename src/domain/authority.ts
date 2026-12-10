import { computeCatalogSha256, uxRuleCatalog } from './catalog.js';
import type {
  CommandFact,
  EmpiricalAttestation,
  Finding,
  Hasher,
  Result,
  RuleOutcomeRecord,
  ScopeObservationRecord,
  UxAssessment,
  UxPolicy,
  UxReceipt,
  VerdictTag
} from './model.js';
import { joinVerdictTag, mergeSort } from './model.js';

export interface ReductionInputs {
  readonly candidateHead: string | null;
  readonly policy: UxPolicy;
  readonly policySha256: string;
  readonly pinnedReviewDate: string;
  readonly scope: ScopeObservationRecord;
  readonly ruleOutcomes: readonly RuleOutcomeRecord[];
  readonly findings: readonly Finding[];
  readonly commands: readonly CommandFact[];
}

interface AccState {
  readonly verdict: VerdictTag;
  readonly missing: readonly string[];
  readonly reasons: readonly string[];
}

const combineAcc = (left: AccState, right: AccState): AccState => ({
  verdict: joinVerdictTag(left.verdict, right.verdict),
  missing: [...left.missing, ...right.missing],
  reasons: [...left.reasons, ...right.reasons]
});

const foldAcc = (items: readonly AccState[]): AccState =>
  items.reduce(combineAcc, { verdict: 'Pass', missing: [], reasons: [] });

export const reduceReceipt = (inputs: ReductionInputs, hash: Hasher): UxReceipt => {
  const catalogSha256 = computeCatalogSha256(hash);

  if (inputs.scope.screenCount <= 0 || inputs.scope.files.length === 0) {
    return buildReceipt(
      inputs,
      catalogSha256,
      ['empty-ui-scope'],
      ['empty-ui-scope'],
      'Inconclusive',
      false
    );
  }

  const admittedBlockingCount = uxRuleCatalog.filter(
    (rule) => rule.lifecycle === 'Admitted'
  ).length;

  const catalogAcc: AccState =
    admittedBlockingCount <= 0
      ? {
          verdict: 'Inconclusive',
          missing: ['zero-admitted-blocking-rules'],
          reasons: ['zero-admitted-blocking-rules']
        }
      : { verdict: 'Pass', missing: [], reasons: [] };

  const unobservedAccs: readonly AccState[] = inputs.scope.unobservedCategories.map((cat) => {
    const tag = `unobserved-scope:${cat}`;
    return { verdict: 'Inconclusive', missing: [tag], reasons: [tag] };
  });

  const mutationAcc: AccState = inputs.scope.inputsMutatedDuringVerify
    ? {
        verdict: 'Inconclusive',
        missing: ['input-mutated-during-verify'],
        reasons: ['input-mutated-during-verify']
      }
    : { verdict: 'Pass', missing: [], reasons: [] };

  const unwaivedBlocking = inputs.findings.filter(
    (finding) =>
      finding.lifecycle === 'Admitted' && finding.severity === 'error' && !finding.waived
  );
  const waivedBlocking = inputs.findings.filter(
    (finding) =>
      finding.lifecycle === 'Admitted' && finding.severity === 'error' && finding.waived
  );

  const findingAccs: readonly AccState[] = [
    ...unwaivedBlocking.map(
      (finding): AccState => ({
        verdict: 'Fail',
        missing: [],
        reasons: [`blocking-finding:${finding.ruleId}:${finding.fingerprint.slice(0, 12)}`]
      })
    ),
    ...waivedBlocking.map(
      (finding): AccState => ({
        verdict: 'Pass',
        missing: [],
        reasons: [`waived-finding:${finding.ruleId}:${finding.fingerprint.slice(0, 12)}`]
      })
    )
  ];

  const outcomeAccs: readonly AccState[] = inputs.ruleOutcomes.flatMap((outcome): readonly AccState[] => {
    if (
      outcome.lifecycle === 'Admitted' &&
      (outcome.outcome === 'cantTell' || outcome.outcome === 'untested')
    ) {
      const tag = `${outcome.outcome}:${outcome.ruleId}`;
      return [{ verdict: 'Inconclusive', missing: [tag], reasons: [tag] }];
    }
    return [];
  });

  const commandAccs: readonly AccState[] = inputs.commands.map((cmd): AccState => {
    switch (cmd.status) {
      case 'passed':
        return { verdict: 'Pass', missing: [], reasons: [] };
      case 'failed':
        return {
          verdict: 'Fail',
          missing: [],
          reasons: [`required-command-failed:${cmd.id}:exit-${String(cmd.exitCode)}`]
        };
      case 'not-run': {
        const tag = `required-command-not-run:${cmd.id}`;
        return { verdict: 'Inconclusive', missing: [tag], reasons: [tag] };
      }
      case 'tool-failure':
        return {
          verdict: 'ToolFailure',
          missing: [],
          reasons: [`required-command-tool-failure:${cmd.id}`]
        };
    }
  });

  const total = foldAcc([
    catalogAcc,
    ...unobservedAccs,
    mutationAcc,
    ...findingAccs,
    ...outcomeAccs,
    ...commandAccs
  ]);

  const sortedMissing = mergeSort(total.missing, (a, b) => a.localeCompare(b));
  const sortedReasons = mergeSort(total.reasons, (a, b) => a.localeCompare(b));
  const hasWaivers = waivedBlocking.length > 0;
  const authoritative =
    (total.verdict === 'Pass' || total.verdict === 'Fail') &&
    sortedMissing.length === 0 &&
    !hasWaivers;

  return buildReceipt(
    inputs,
    catalogSha256,
    sortedMissing,
    sortedReasons,
    total.verdict,
    authoritative
  );
};

const buildReceipt = (
  inputs: ReductionInputs,
  catalogSha256: string,
  missingEvidence: readonly string[],
  reasons: readonly string[],
  verdict: VerdictTag,
  authoritative: boolean
): UxReceipt => ({
  schemaVersion: 'assay-receipt/1.0',
  producer: {
    name: '@canonflow/ux-assay',
    version: '0.1.0',
    catalogSha256
  },
  candidateHead: inputs.candidateHead,
  policySnapshot: {
    policy: inputs.policy,
    policySha256: inputs.policySha256,
    pinnedReviewDate: inputs.pinnedReviewDate
  },
  scope: inputs.scope,
  ruleOutcomes: inputs.ruleOutcomes,
  findings: inputs.findings,
  commands: inputs.commands,
  missingEvidence,
  verdict,
  authoritative,
  reasons
});

export const validateReceipt = (receipt: UxReceipt, hash: Hasher): Result<UxReceipt> => {
  const recomputed = reduceReceipt(
    {
      candidateHead: receipt.candidateHead,
      policy: receipt.policySnapshot.policy,
      policySha256: receipt.policySnapshot.policySha256,
      pinnedReviewDate: receipt.policySnapshot.pinnedReviewDate,
      scope: receipt.scope,
      ruleOutcomes: receipt.ruleOutcomes,
      findings: receipt.findings,
      commands: receipt.commands
    },
    hash
  );

  if (
    recomputed.verdict !== receipt.verdict ||
    recomputed.authoritative !== receipt.authoritative ||
    recomputed.producer.catalogSha256 !== receipt.producer.catalogSha256 ||
    recomputed.reasons.join('|') !== receipt.reasons.join('|') ||
    recomputed.missingEvidence.join('|') !== receipt.missingEvidence.join('|')
  ) {
    return {
      kind: 'err',
      error: `Total-reducer receipt validation failed: header (${receipt.verdict}, authoritative=${String(receipt.authoritative)}) contradicts recomputed (${recomputed.verdict}, authoritative=${String(recomputed.authoritative)})`
    };
  }
  return { kind: 'ok', value: receipt };
};

export const reduceAssessment = (
  receipt: UxReceipt,
  attestations: readonly EmpiricalAttestation[],
  hash: Hasher
): Result<UxAssessment> => {
  const checked = validateReceipt(receipt, hash);
  if (checked.kind === 'err') {
    return checked;
  }

  const policy = receipt.policySnapshot.policy;
  const empAccs: readonly AccState[] = policy.requireEmpiricalReleaseSignoff
    ? policy.requiredEmpiricalKinds.map((requiredKind): AccState => {
        const matching = attestations.find((item) => item.kind === requiredKind);
        if (matching === undefined) {
          const tag = `missing-empirical-attestation:${requiredKind}`;
          return { verdict: 'Inconclusive', missing: [tag], reasons: [tag] };
        }
        if (matching.uiClosureSha256 !== receipt.scope.uiClosureSha256) {
          const tag = `stale-empirical-attestation:${requiredKind}:ui-closure-mismatch`;
          return { verdict: 'Inconclusive', missing: [tag], reasons: [tag] };
        }
        if (!matching.passed || matching.offlineDataLossCount > 0) {
          return {
            verdict: 'Fail',
            missing: [],
            reasons: [`failed-empirical-attestation:${requiredKind}`]
          };
        }
        if (
          requiredKind === 'seq-study' &&
          ((matching.seqScore !== null && matching.seqScore < 5.5) ||
            (matching.taskSuccessRate !== null && matching.taskSuccessRate < 0.9))
        ) {
          return {
            verdict: 'Fail',
            missing: [],
            reasons: [`seq-threshold-below-floor:${requiredKind}`]
          };
        }
        return { verdict: 'Pass', missing: [], reasons: [] };
      })
    : [];

  const combined = foldAcc([
    { verdict: receipt.verdict, missing: [], reasons: receipt.reasons },
    ...empAccs
  ]);

  const sortedReasons = mergeSort(combined.reasons, (a, b) => a.localeCompare(b));
  const missingEmpirical = combined.missing.length > 0;
  const authoritative =
    receipt.authoritative &&
    !missingEmpirical &&
    combined.verdict !== 'Inconclusive' &&
    combined.verdict !== 'ToolFailure';

  return {
    kind: 'ok',
    value: {
      schemaVersion: 'assay-assessment/1.0',
      receipt,
      empiricalAttestations: attestations,
      verdict: combined.verdict,
      authoritative,
      reasons: sortedReasons,
      claimBoundary:
        'Automated and recorded assessment evidence within the observed UI closure only. Does not constitute full WCAG 2.2 AA, ASD-STE100, or STQC GIGW 3.0 / IS 17802 certification.'
    }
  };
};
