import { evidenceError } from './evidence.js';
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
  WaiverGrant,
  VerdictTag
} from './model.js';
import { UXASSAY_VERSION, compareText, joinVerdictTag, mergeSort } from './model.js';

export interface ReductionInputs {
  readonly waivers: readonly WaiverGrant[];
  readonly buildSha256: string;
  readonly nodeVersion: string;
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

const foldAcc = (items: readonly AccState[]): AccState => ({
  verdict: items.reduce<VerdictTag>((tag, item) => joinVerdictTag(tag, item.verdict), 'Pass'),
  missing: items.flatMap((item) => item.missing),
  reasons: items.flatMap((item) => item.reasons)
});

export const reduceReceipt = (inputs: ReductionInputs, hash: Hasher): UxReceipt => {
  const catalogSha256 = computeCatalogSha256(hash);

  const emptyScope = inputs.scope.screenCount <= 0 || inputs.scope.files.length === 0;
  const scopeAcc: AccState = emptyScope
    ? { verdict: 'Inconclusive', missing: ['empty-ui-scope'], reasons: ['empty-ui-scope'] }
    : { verdict: 'Pass', missing: [], reasons: [] };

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
        verdict: 'Inconclusive',
        missing: [`waived-finding:${finding.ruleId}:${finding.fingerprint.slice(0, 12)}`],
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
        if (cmd.interactions && cmd.exitCode === 2) {
          const gap = 'inconclusive-interaction-command:' + cmd.id;
          return { verdict: 'Inconclusive', missing: [gap], reasons: [gap] };
        }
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

  // Process completion and measured behavior are independent. An exit of
  // zero cannot satisfy an unobserved case or hide a failed observation.
  const journeyAccs = inputs.commands.flatMap((cmd, index): readonly AccState[] => {
    const report = cmd.journeys;
    const requested = inputs.policy.requiredCommands.at(index)?.journeys;
    if (!report || !requested) return [];
    const observed = new Map(report.cases.map((row) => [row.id, row.status]));
    const missing = [
      ...(report.uiClosureSha256 !== inputs.scope.uiClosureSha256 ? [`stale-journey-ui:${cmd.id}`] : []),
      ...(report.runnerSha256 !== cmd.runnerSha256 ? [`stale-journey-runner:${cmd.id}`] : []),
      ...requested.cases.filter((id) => !observed.has(id)).map((id) => `missing-journey:${cmd.id}:${id}`),
      ...report.cases.filter((c) => c.status === 'skipped').map((c) => `skipped-journey:${cmd.id}:${c.id}`)
    ];
    const failures = report.cases.filter((c) => c.status === 'failed')
      .map((c) => `failed-journey:${cmd.id}:${c.id}`);
    return [{
      verdict: failures.length ? 'Fail' : missing.length ? 'Inconclusive' : 'Pass',
      missing, reasons: [...missing, ...failures]
    }];
  });
  const interactionAccs = inputs.commands.flatMap((cmd): readonly AccState[] => {
    const report = cmd.interactions?.receipt;
    if (!report) return [];
    const prefix = 'interaction:' + cmd.id + ':';
    const missing = [
      ...(report.evidenceKind === 'observation' ? [] : [prefix + 'runtime-observation-required']),
      ...report.missingEvidence.map((item) => prefix + item)
    ];
    const failures = report.findings.map((f) => prefix + f.rule + ':' + f.at);
    return [{ verdict: joinVerdictTag(report.verdict, missing.length ? 'Inconclusive' : 'Pass'),
      missing, reasons: [...missing, ...failures] }];
  });
  const policyGaps = [
    ...(inputs.policy.draft ? ['draft-policy'] : []),
    ...(inputs.policy.requireBehavioralEvidence && !inputs.policy.requiredCommands.some((s) => s.journeys || s.interactions)
      ? ['missing-behavioral-command'] : [])
  ];
  const total = foldAcc([
    { verdict: policyGaps.length ? 'Inconclusive' : 'Pass', missing: policyGaps, reasons: policyGaps },
    scopeAcc,
    catalogAcc,
    ...unobservedAccs,
    mutationAcc,
    ...findingAccs,
    ...outcomeAccs,
    ...commandAccs,
    ...journeyAccs,
    ...interactionAccs
  ]);

  const sortedMissing = mergeSort(total.missing, compareText);
  const sortedReasons = mergeSort(total.reasons, compareText);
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
    version: UXASSAY_VERSION,
    buildSha256: inputs.buildSha256,
    nodeVersion: inputs.nodeVersion,
    catalogSha256
  },
  candidateHead: inputs.candidateHead,
  policySnapshot: {
    waivers: inputs.waivers,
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
  const error = evidenceError(receipt, hash);
  if (error !== null) return { kind: 'err', error: `Receipt evidence validation failed: ${error}` };
  const recomputed = reduceReceipt(
    {
      waivers: receipt.policySnapshot.waivers,
      buildSha256: receipt.producer.buildSha256,
      nodeVersion: receipt.producer.nodeVersion,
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
    JSON.stringify(recomputed.reasons) !== JSON.stringify(receipt.reasons) ||
    JSON.stringify(recomputed.missingEvidence) !== JSON.stringify(receipt.missingEvidence)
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
    ? policy.requiredEmpiricalKinds.map((kind): AccState => {
        const records = attestations.filter((item) => item.kind === kind);
        const current = records.filter((item) => item.uiClosureSha256 === receipt.scope.uiClosureSha256);
        if (current.length === 0) {
          const tag = records.length === 0
            ? `missing-empirical-attestation:${kind}`
            : `stale-empirical-attestation:${kind}:ui-closure-mismatch`;
          return { verdict: 'Inconclusive', missing: [tag], reasons: [tag] };
        }
        // A successful observation cannot erase a failure for this same UI.
        const incomplete = kind === 'seq-study' && current.some(
          (item) => item.seqScore === null || item.taskSuccessRate === null
        );
        const belowFloor = kind === 'seq-study' && current.some(
          (item) => (item.seqScore !== null && item.seqScore < 5.5) ||
            (item.taskSuccessRate !== null && item.taskSuccessRate < 0.9)
        );
        const failed = current.some((item) => !item.passed || item.offlineDataLossCount > 0);
        const minimum = policy.minimumStudyParticipants ?? 0;
        const tooSmall = kind === 'seq-study' && current.some((item) => (item.samples?.length ?? 0) < minimum);
        const missing = [
          ...(incomplete ? [`missing-seq-measurements:${kind}`] : []),
          ...(tooSmall ? [`insufficient-study-participants:minimum-${String(minimum)}`] : [])
        ];
        return {
          verdict: failed || belowFloor ? 'Fail' : missing.length ? 'Inconclusive' : 'Pass',
          missing,
          reasons: [
            ...missing,
            ...(failed ? [`failed-empirical-attestation:${kind}`] : []),
            ...(belowFloor ? [`seq-threshold-below-floor:${kind}`] : [])
          ]
        };
      })
    : [];

  const combined = foldAcc([
    { verdict: receipt.verdict, missing: [], reasons: receipt.reasons },
    ...empAccs
  ]);

  const sortedReasons = mergeSort(combined.reasons, compareText);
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
