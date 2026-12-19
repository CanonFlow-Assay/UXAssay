import { canonicalJson } from './canonical.js';
import { findUxRule, uxRuleCatalog } from './catalog.js';
import type {
  CommandFact, Finding, Hasher, RuleCoverage, RuleOutcomeRecord, ScopeFileDisposition, UxReceipt, WaiverGrant
} from './model.js';
import { closureDigest, normalizePosix, selectSources } from './scope.js';

const sameStrings = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, i) => value === b.at(i));

export const isWaived = (
  pinnedReviewDate: string,
  waivers: readonly WaiverGrant[],
  ruleId: string,
  fingerprint: string
): boolean =>
  waivers.some(
    (grant) =>
      grant.ruleId === ruleId &&
      grant.fingerprint === fingerprint &&
      grant.expires >= pinnedReviewDate
  );

export const findingFingerprint = (
  finding: Pick<Finding, 'ruleId' | 'path' | 'line' | 'observed' | 'message'>,
  hash: Hasher
): string => hash(
  `${finding.ruleId}|${finding.path}|${String(finding.line)}|${finding.observed}|${finding.message}`
);

export const deriveOutcomes = (
  files: readonly ScopeFileDisposition[],
  findings: readonly Finding[],
  coverage: RuleCoverage,
  expectsA2ui = false
): readonly RuleOutcomeRecord[] => {
  const hasWebFiles = files.some(
    (f) =>
      f.kind === 'web-html' ||
      f.kind === 'web-css' ||
      f.kind === 'web-ts' ||
      f.kind === 'web-js'
  );
  const hasComposeFiles = files.some((f) => f.kind === 'compose-kotlin');
  const observations = new Map([
    ['UXA-TOK-001', coverage.contrastPairCount],
    ['UXA-TOK-002', coverage.typographyRoleCount],
    ['UXA-A2UI-001', coverage.catalogComponentCount]
  ]);

  return uxRuleCatalog.map(
    (rule): RuleOutcomeRecord => {
      if (rule.id === 'UXA-SRC-001' && !hasWebFiles) {
        return {
          ruleId: rule.id,
          lifecycle: rule.lifecycle,
          outcome: 'inapplicable',
          detail: 'No web HTML/CSS/TS/JS files in declared policy scope'
        };
      }
      if (rule.id === 'UXA-SRC-002' && !hasComposeFiles) {
        return {
          ruleId: rule.id,
          lifecycle: rule.lifecycle,
          outcome: 'inapplicable',
          detail: 'No Jetpack Compose Kotlin files in declared policy scope'
        };
      }
      const blockingForRule = findings.filter(
        (f) => f.ruleId === rule.id && f.severity === 'error' && !f.waived
      );
      if (blockingForRule.length > 0) {
        return {
          ruleId: rule.id,
          lifecycle: rule.lifecycle,
          outcome: 'failed',
          detail: `${String(blockingForRule.length)} blocking finding(s)`
        };
      }
      if (findings.some((f) => f.ruleId === rule.id && f.severity === 'error' && f.waived)) {
        return {
          ruleId: rule.id, lifecycle: rule.lifecycle,
          outcome: 'cantTell', detail: 'A waiver covers a blocking finding'
        };
      }
      if (rule.id === 'UXA-A2UI-001' && !expectsA2ui && !coverage.catalogComponentCount && !coverage.a2uiStreamCount) {
        return { ruleId: rule.id, lifecycle: rule.lifecycle, outcome: 'inapplicable', detail: 'No A2UI scope or declarations' };
      }
      if (observations.get(rule.id) === 0) {
        return {
          ruleId: rule.id, lifecycle: rule.lifecycle,
          outcome: 'untested', detail: 'No declarations to evaluate'
        };
      }
      if (rule.id === 'UXA-A2UI-002' && coverage.a2uiStreamCount === 0) {
        return {
          ruleId: rule.id, lifecycle: rule.lifecycle,
          outcome: 'inapplicable', detail: 'No A2UI streams observed'
        };
      }
      return {
        ruleId: rule.id,
        lifecycle: rule.lifecycle,
        outcome: 'passed',
        detail: 'All evaluated obligations satisfied'
      };
    }
  );
};

const digest = (value: string): boolean => /^[a-f0-9]{64}$/.test(value);
const count = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

const validResult = (fact: CommandFact): boolean => {
  const { exitCode, outputSha256 } = fact;
  if (outputSha256 !== null && !digest(outputSha256)) return false;
  if (exitCode !== null && !count(exitCode)) return false;
  switch (fact.status) {
    case 'not-run': return exitCode === null && outputSha256 === null;
    case 'tool-failure': return true;
    case 'passed': return exitCode === 0 && outputSha256 !== null;
    case 'failed': return exitCode !== null && exitCode !== 0 && outputSha256 !== null;
  }
};

const validFinding = (finding: Finding, paths: ReadonlySet<string>, hash: Hasher): boolean => {
  const rule = findUxRule(finding.ruleId);
  if (!rule || rule.layer !== finding.layer || !paths.has(finding.path) ||
      !count(finding.line) || !count(finding.column) || !finding.line || !finding.column ||
      rule.remediation !== finding.remediation || findingFingerprint(finding, hash) !== finding.fingerprint) {
    return false;
  }
  // TOK-004 also emits a non-blocking outdoor legibility observation.
  if (finding.severity === 'warning') {
    return rule.id === 'UXA-TOK-004' && finding.lifecycle === 'Advisory' &&
      finding.certainty === 'Heuristic' && finding.observed.startsWith('APCA Lc=');
  }
  return finding.lifecycle === rule.lifecycle && finding.certainty === rule.certainty;
};

// Check consistency of the recorded facts. No filesystem access or command replay.
export const evidenceError = (r: UxReceipt, hash: Hasher): string | null => {
  const { policy, policySha256 } = r.policySnapshot;
  if (hash(canonicalJson(policy)) !== policySha256) return 'policy digest mismatch';
  if (r.commands.length !== policy.requiredCommands.length ||
      policy.requiredCommands.some((spec, index) => {
        const fact = r.commands.at(index);
        if (!fact || fact.id !== spec.id || !sameStrings(fact.argv, spec.argv) || !validResult(fact)) return true;
        const completed = fact.status === 'passed' || fact.status === 'failed';
        if (spec.interactions && completed) {
          const nested = fact.interactions;
          const path = spec.interactions.model;
          const model = r.scope.files.find((f) => f.kind === 'interaction-json' && f.path === path);
          const prefix = path.slice(0, path.lastIndexOf('/') + 1);
          if (!nested || !model || fact.journeys || hash(nested.modelText) !== model.sha256 ||
              !fact.runnerSha256 || !digest(fact.runnerSha256) ||
              fact.reportSha256 !== hash(canonicalJson(nested)) ||
              nested.receipt.producer.buildSha256 !== r.producer.buildSha256 ||
              nested.receipt.producer.nodeVersion !== r.producer.nodeVersion) return true;
          return nested.receipt.files.some((f) => !r.scope.files.some((input) =>
            input.path === prefix + f.path && input.sha256 === f.sha256 && input.byteLength === f.byteLength));
        }
        if (fact.interactions) return true;
        if (!spec.journeys || !completed) return fact.journeys !== undefined;
        return !fact.journeys || !fact.runnerSha256 || !digest(fact.runnerSha256) ||
          fact.reportSha256 !== hash(canonicalJson(fact.journeys));
      })) return 'required command facts disagree with policy or exit status';

  const { files, contractPath, contractSha256, uiClosureSha256, screenCount } = r.scope;
  const paths = new Set(files.map((file) => file.path));
  const contracts = files.filter((file) => file.kind === 'contract-json');
  const expectedPath = normalizePosix(policy.contractPath).replace(/^(?:\.\/)+/, '');
  if (paths.size !== files.length || !count(screenCount) || contracts.length !== 1 ||
      contractPath !== expectedPath || contracts[0]?.path !== contractPath ||
      contracts[0]?.sha256 !== contractSha256 || closureDigest(files, hash) !== uiClosureSha256 ||
      files.some((f) => !digest(f.sha256) || !count(f.byteLength) ||
        f.path.split('/').some((p) => !p || p === '.' || p === '..'))) {
    return 'invalid contract, file manifest or UI closure digest';
  }
  const expected = selectSources(policy, [...paths]);
  const kinds = new Map(expected.files.map((f) => [f.path, f.kind]));
  if (expected.files.length !== files.length - 1 || kinds.size !== expected.files.length ||
      files.some((f) => f.kind !== 'contract-json' && kinds.get(f.path) !== f.kind) ||
      !sameStrings(expected.unobservedCategories, r.scope.unobservedCategories)) {
    return 'file categories disagree with configured scope';
  }
  const { waivers, pinnedReviewDate } = r.policySnapshot;
  if (r.findings.some((f) => !validFinding(f, paths, hash) ||
      f.waived !== isWaived(pinnedReviewDate, waivers, f.ruleId, f.fingerprint))) {
    return 'inconsistent finding or waiver';
  }
  const { coverage } = r.scope;
  if (!Object.values(coverage).every(count) ||
      coverage.a2uiStreamCount < files.filter((f) => f.kind === 'a2ui-json').length) {
    return 'invalid rule coverage counts';
  }
  const derived = deriveOutcomes(files, r.findings, coverage, policy.a2uiGlobs.length > 0);
  if (derived.length !== r.ruleOutcomes.length || derived.some((expectedRule, i) => {
    const actual = r.ruleOutcomes.at(i);
    if (!actual || actual.ruleId !== expectedRule.ruleId || actual.lifecycle !== expectedRule.lifecycle) return true;
    return actual.outcome !== expectedRule.outcome || actual.detail !== expectedRule.detail;
  })) return 'missing, duplicate or contradictory rule outcome';
  return null;
};
