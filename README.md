# UXAssay (`@canonflow/ux-assay`)

UXAssay helps CanonFlow teams decide whether people can complete important tasks and recover after an interruption.
It checks the declared journey, records what automated tests actually observed, and identifies missing evidence before release.
For example, a screen can promise to save a draft while the browser loses it on reload.
The receipt separates the declaration from the test result.

Open [the workbench](playground/index.html) to explore two bundled examples.
Its downloads are previews. Use the local verifier to check a project.
The workbench follows CanonFlow design baseline 0.1.0 at `3b1c3d10363a46cbb3c717f3bf798c4f608d1631`.

## Start with an unfamiliar application

Use `ux-assay discover /path/to/app --json` for a local inventory. It needs no project policy and runs no application code.
It returns `Inconclusive` because a control list cannot establish user intent.

Describe one task as states and actions. For each input mode, specify which output channels and operating conditions the user needs.
A screenless task can use voice and audio without a screen layout.
Run `verify-interactions` to compare the same task with observations from each profile.

See [Interaction checks](INTERACTIONS.md) for the 15 rules, nine patterns and evidence format.
The [portable example](examples/portable/interaction.json) uses synthetic records.
The [browser example](workbench.ux.json) measures recovery after a failed download.

## Set up a project

Run `ux-assay init .` in an existing directory. It creates a draft policy and a starter contract.
It copies [six editor schemas](schemas/) into `ux/schemas` and refuses to replace existing files.
The policy and contract use local `$schema` paths. Associate the study array with `attestations.schema.json` in your editor.
The decoders check relationships and limits after parsing. An error can include several field paths.

Review all example values. Set the baseline revision, review date, supported layouts, user goal, screen states and budgets.
Add source globs, token bindings and reviewed runners. Remove `draft` only after this review.
A draft cannot pass. The starter also requires a behavioral command and separate human evidence for release.
Older policies keep their existing behavior. Set `requireBehavioralEvidence` to true to require a journey or interaction report.
The runner must supply observations for that check.

## Use the verifier archive

Use Node.js 20.20.2 or later. Install a reviewed local archive in an empty directory.
Replace the archive path with the path to your download.

```sh
npm install --offline --ignore-scripts --no-audit --no-fund /path/to/canonflow-ux-assay-0.2.0-rc.3.tgz
./node_modules/.bin/ux-assay --version
./node_modules/.bin/ux-assay catalog
./node_modules/.bin/ux-assay scan /path/to/project --json
```

The archive contains the compiled command-line tool, the offline workbench and the negative example.
It has no runtime package dependencies.
Use the source checkout to run the development checks.

## Run a local check

Use Node.js 20.20.2 and the pinned TypeScript 5.7.3 compiler.
Install the locked development dependencies with `npm ci` if needed.
Review [the command policy](.uxassay.json) before running `verify` or `assess`.
The workbench policy runs [CssAssay](https://github.com/CanonFlow-Assay/CssAssay) and offline Chromium.
Put the reviewed `cssassay` executable on the executable search path before running the commands.
For a sibling release build on Linux, use this command.

```sh
export PATH="$PWD/../CssAssay/target/release:$PATH"
```
If the browser is absent, install the version that matches the locked Playwright package before disconnecting.

```sh
node node_modules/playwright-core/cli.js install --only-shell chromium
```

Build the verifier and the browser runner before checking the project.

```sh
npm run verify
./ux-assay doctor . --json
./ux-assay scan . --json
./ux-assay verify . --json
./ux-assay verify-receipt .ux-assay/receipt.json --json
./ux-assay assess . --json
./ux-assay verify-assessment .ux-assay/assessment.json --json
./ux-assay verify examples/chat-console-offender
```

The workbench scan returns exit 2 because it skips required commands.
Verification runs CssAssay, 23 browser checks and two recovery profiles. Run `npm run test:browser` for the browser suite alone.
Assessment returns exit 2 when automation passes but the required human observations are missing.
The last example intentionally returns exit 1.

## Commands

```sh
./ux-assay init [target] [--json]
./ux-assay discover [target] [--json]
./ux-assay verify-interactions <model.json> [--trace <file>] [--json]
./ux-assay doctor [target] [--json]
./ux-assay catalog [--json]
./ux-assay explain <RULE-ID>
./ux-assay scan [target] [--json [file]] [--sarif <file>]
./ux-assay verify [target] [--json [file]] [--sarif <file>]
./ux-assay assess [target] [--attestations <file>] [--json [file]]
./ux-assay verify-receipt <receipt.json> [--json] [--public-key <key.pem> --signature <file.sig>]
./ux-assay verify-assessment <assessment.json> [--json] [--public-key <key.pem> --signature <file.sig>]
```

Discovery and interaction verification write only to standard output.
The existing project commands keep their contract, policy and empirical release checks.
Use `doctor` to check the policy, contract location, executables and journey runner files.
It does not launch policy commands or confirm that a browser can start.
Use `catalog` or `explain` for rule details.
Use `scan` for static observations and `verify` for configured commands.
Use `assess` for release decisions that require human evidence.
The assessment includes the verification receipt.

## Interpret a result

The source checks are lexical. They ignore many comments and quoted examples but can miss dynamic code.
For media queries the checker assumes 16 pixels per initial font unit.
JSON and SARIF use one-based lines and columns. A missing feature has no token, so its report can point to the containing file or object.
Recheck waivers after source positions change.

| Exit | Verdict | Meaning |
|---|---|---|
| 0 | `Pass` | All applicable checks for this mode have sufficient passing evidence. |
| 1 | `Fail` | A blocking finding, failed command, or failed study remains. |
| 2 | `Inconclusive` | The verifier lacks current evidence or a waiver covers a blocker. |
| 3 | `ToolFailure` | The verifier found malformed input, encountered a tool failure, or could not publish or validate evidence. |
| 64 | Usage error | Check the command, options, and rule identifier. |

The `ASSAY-COMMON-v1` priority is `ToolFailure > Fail > Inconclusive > Pass`.
A known failure remains visible when other evidence is missing.
Check both `verdict` and `authoritative` before accepting a result.
A waived blocker alone gives `Inconclusive`.
The contract's `pinnedReviewDate` controls waiver expiry.

**Evidence validation has a separate exit convention.**
A successful `verify-receipt` means the recorded facts agree with each other.
A consistent receipt for a failing project therefore validates with exit 0.
`verify-assessment` also checks the embedded receipt and recomputes the release decision from the observations.
Both commands report `signatureVerified` in JSON. Provide both key and signature to require authentication.
Read [the trust limits](SECURITY.md) before using a receipt from another producer.

## Configure evidence

Start with [the workbench contract](ux/ux-contract.json) and [the policy](.uxassay.json).
Use distinct command identifiers and project-relative source paths.
Each configured pattern needs a match.
Keep file categories disjoint.
An empty pattern list disables that category.
Use `supportGlobs` for selected inputs such as token files and prompts that have no platform adapter.
The verifier includes these files and selected interaction models in the UI digest.
Patterns accept a leading `./` and simple alternatives such as `src/**/*.{ts,js}`.
Use `cff-ux-strict`. The older name `cff-ux-balanced` remains an alias with identical strict checks.
The doctor command reports the effective policy.

The verifier checks file membership, source bytes, policy bytes, build identity, journey runners and Git revision at each command boundary.
Assessment reads human records before running the commands and checks them for changes at the same boundaries.
If an input changes, the verifier retains the original evidence and skips the remaining commands.
A change makes the original observation incomplete.
Run verification again on the stable inputs.
Use `scan . --json` without a filename for read-only output to standard output.
An explicit `--json file` or `--sarif file` writes only the requested artifacts.
These destinations can be outside the project. Keep reports separate from all inputs.
Relative output arguments resolve from the current working directory.

**Upgrade existing receipts.**
The catalog digest now covers complete rule definitions. The source rules now identify their checks as lexical scans.
The producer includes the Node version and a digest of the compiled JavaScript modules.
Offline validation requires the same build digest.
The policy snapshot includes the waiver records so validation can check expiry and match each finding.
Receipts also include declaration counts in `scope.coverage`.
Keep older receipts with their original verifier.
Run this version against the source to obtain new evidence.

### Use application colors

For a contrast check, refer to the actual source in `tokens.light` and `tokens.dark`.
The [workbench contract](ux/ux-contract.json) uses `css(--cf-text)` for both themes.
Select the stylesheet in `webCssGlobs`. Supply one simple `:root` declaration per mode.
Use an unqualified block for light mode and a dark color scheme media query for dark mode.
The reader accepts opaque hex colors. It cannot compute the full cascade.

Use `compose(NightInk)` for a selected Kotlin declaration such as `val NightInk = Color(0xFFFFFFFF)`.
Use `dtcg(palette.json#roles.text)` to read a token from a file selected by `supportGlobs`.
The reader supports nested groups, inherited color types, aliases and opaque sRGB components in the
[Design Tokens color format](https://www.designtokens.org/tr/2025.10/color/).
A missing, ambiguous or unsupported binding stops verification. A literal hex value remains a declaration.
Check the rendered colors and interactions in the application.

### Require browser journeys

Add `journeys` to a required command. List distinct case identifiers in `cases`.
Set `runner` to the project-relative file that appears in the command arguments.
Use [the browser runner](tests/browser.ts) as a reference.
Write one JSON object to standard output. Send diagnostics to standard error.

| Field | Value |
|---|---|
| `schemaVersion` | `ux-journeys/1.0` |
| `producer` | Tool name and version. |
| `runnerSha256` | Digest of the runner file. |
| `uiClosureSha256` | Digest of the selected source files and contract. |
| `cases` | Array of objects with a unique `id`, a `status`, and a nonempty `detail`. |

Use lowercase hexadecimal digests. Compare the observed input digest with `UXASSAY_UI_SHA256` from the verifier.
Use `passed`, `failed`, or `skipped` for each case.
Failed observations count even if the process exits successfully.
Missing or skipped cases and stale digests prevent a pass. Invalid reports cause `ToolFailure`.

The workbench checks keyboard navigation, focus, preview downloads, storage recovery, forced colors, and startup without JavaScript.
It retries a failed download and checks focus and selections when the system changes theme.
It measures layout at seven widths in both themes and doubles the root font size at 320 pixels.
It checks selected color pairs and visible controls.
These measurements cover one browser engine.

### Empirical release checks

Set `requireEmpiricalReleaseSignoff` to `true` and specify unique entries in `requiredEmpiricalKinds`.
Supported entries are `keyboard-happy-path`, `talkback-happy-path`, `voiceover-happy-path`, and `seq-study`.
Supply a JSON array in `ux/empirical-attestations.json` or use `--attestations`.

Each entry needs `kind`, `uiClosureSha256`, `reviewer`, `recordedAt`, `passed`, and `offlineDataLossCount`.
Use a calendar date in `YYYY-MM-DD` format and a nonnegative integer loss count.
A failed observation or any data loss fails that required check.
Results for a different UI digest cannot satisfy the check.
All records for the required kind and current digest count, regardless of order.

A `seq-study` needs a `seqScore` from 1 to 7 and a `taskSuccessRate` from 0 to 1.
The minimum scores are 5.5 and 0.90 respectively.
A missing measurement leaves the study incomplete.
Set `minimumStudyParticipants` to require individual records for each study.
In `samples`, give each participant a distinct pseudonym in `participant`, an integer `score` from 1 to 7, and a Boolean `completed`.
With samples, you can omit the summaries or round them to two decimal places.
The verifier checks each supplied summary within 0.005 and uses the exact sample results for the decision.
It cannot confirm participant identity or authenticate the reviewer.

### Workbench release procedure

1. Record `scope.uiClosureSha256` from the current receipt. Record the browser, platform, and test conditions in the study notes.
2. Have a reviewer use only the keyboard to select the failing example, reload, inspect the result, and download the preview.
3. Record any loss of selections and any focus or navigation failure in the keyboard review.
4. Ask at least five participants to complete the same task independently. Check whether each person can explain what the download proves.
5. Record completion and ask each participant to rate task ease from 1 for extremely difficult to 7 for extremely easy.
6. Supply the keyboard review and study records to `assess`. Retain the assessment and check it with `verify-assessment`.

The workbench policy requires both `keyboard-happy-path` and `seq-study`.
With five participants, one unsuccessful attempt puts the completion rate below the threshold.
Keep names and contact details out of evidence files.

## Regression coverage

Run `npm test` for the deterministic test suite.
The suite pairs each of the 21 project rules and 15 interaction rules with a passing control and a blocking counterexample.
It checks all 64 triples of verdicts and all 512 directed graphs on three component IDs followed by a repair.
The [negative example](examples/chat-console-offender/ux-contract.json) supplies contract defects.
Temporary fixtures cover the remaining rules and evidence failures.

## Rule families

| Rule identifiers | What the verifier inspects |
|---|---|
| `UXA-FLOW-001..005` | Reachability, valid transition targets, screen references, paths to completion, asynchronous timeouts, and budgets for first value. |
| `UXA-EDGE-001..004` | Eight operational states, explicit draft preservation, recovery messages, error categories, and declared resumability. |
| `UXA-TOK-001..004` | Light and dark token symmetry, contrast pairs, Tamil typography, stacking order, and reduced motion. Outdoor contrast observations are advisory. |
| `UXA-LOAD-001..004` | Action, decision, and field counts, layout declarations, redundant entry, target sizes, and authentication paste support. |
| `UXA-A2UI-001..002` | Catalog constraints, rooted acyclic component graphs, accessible labels, data bindings, and primary actions. |
| `UXA-SRC-001..002` | Source patterns for local assets, landmarks, focus, responsive layouts, persistence, Compose semantics, and scalable type. |

The A2UI adapter accepts one surface per [message file](a2ui/workbench.a2ui.json).
Each version 1.0 message contains one supported operation.
Start with `createSurface`, then target that surface in `updateComponents` and `updateDataModel`.
An update replaces a component by identifier or a data subtree by path.
The verifier checks component structure after each batch, so a later repair cannot hide a broken graph.
Earlier batches can wait for the first data update. The verifier checks them against that update even after component replacement.
An accessible label binding must resolve to nonempty text. This adapter rejects nonroot paths with a trailing slash.
The final snapshot always checks the bindings.
Data updates between batches do not trigger separate rendering tests.
The verifier accepts up to 1,000 earlier snapshots with at most 100,000 combined component and data path entries.
This adapter covers a subset of the protocol.

Source checks cannot establish actual keyboard behavior, screen reader output, or user comprehension.
A passing result does not certify WCAG, ASD-STE100, GIGW, or IS 17802 compliance.

Licensed under [Apache-2.0](LICENSE).
