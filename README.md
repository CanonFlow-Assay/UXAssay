# UXAssay (`@canonflow/ux-assay`)

`UXAssay` (`ux-assay`) is CanonFlow's offline-first behavioral UX, statechart topology, 8-state operational screen matrix, semantic design-token, multi-form-factor (`mobile`, `tablet`, `web`), and declarative **A2UI v1.0** contract verifier.

It implements the `ASSAY-COMMON-v1` epistemic law:

$$\text{Authority} \;\le\; \text{Evidence} \;\le\; \text{Observed Scope}$$

over the 4-state verdict join-semilattice:

$$\mathtt{ToolFailure\ (3)} \;\succ\; \mathtt{Fail\ (1)} \;\succ\; \mathtt{Inconclusive\ (2)} \;\succ\; \mathtt{Pass\ (0)}$$

> **Scope & Claim Boundary:** `UXAssay` produces bounded static and configured-command verification receipts over observed UX contracts, A2UI v1.0 catalogs/surfaces, Jetpack Compose UI shells, and Web HTML/CSS/JS bundles. A `Pass` never establishes complete WCAG 2.2 AA conformance, ASD-STE100 certification, STQC GIGW 3.0 / BIS IS 17802 certification, TalkBack/VoiceOver reading sense, or real-user comprehension.

---

## Six-Verb CLI (`ux-assay`)

```sh
./ux-assay doctor [target] [--json]
./ux-assay catalog [--json]
./ux-assay explain <RULE-ID>
./ux-assay scan [target] [--json [file]] [--sarif <file>]
./ux-assay verify [target] [--json [file]] [--sarif <file>]
./ux-assay assess [target] [--attestations <file>] [--json [file]]
./ux-assay verify-receipt <receipt.json> [--json]
```

| Exit Code | Verdict | Meaning |
|:---:|---|---|
| `0` | `Pass` | Every admitted rule passed and all required behavioral commands (and empirical attestations in `assess`) are fresh, complete, and green. |
| `1` | `Fail` | At least one unwaived blocking UX finding or required command/empirical threshold failed. **Gate B Preservation Law:** `Fail` is never downgraded to `Inconclusive` when missing evidence also exists (`authoritative: false`). |
| `2` | `Inconclusive` | Zero blocking failures observed, but required commands were `NotRun` (`scan` mode), scope was empty/unobserved, inputs mutated during `verify`, or empirical signoffs are missing or stale (`uiClosureSha256` mismatch). |
| `3` | `ToolFailure` | Malformed policy/contract JSON, symlink escape, artifact write failure, or tampered receipt detected by total-reducer re-validation. |
| `64` | Usage Error | Unknown CLI verb, invalid flag, or unknown rule ID in `explain`. |

---

## Rule Families (21 Rules)

1. **`UXA-FLOW-001..005` (Statechart Topology):** BFS state reachability, bijective screen-to-flow binding (zero orphan screens), deadlock & error-sink freedom, async `timeoutMs` + `onFailure` totality, and KLM shortest-path tap/screen budgets to first value.
2. **`UXA-EDGE-001..004` (8-State Operational Matrix & Resilience):** Mandatory 8-state screen declarations (`firstRunEmpty`, `loading`, `partialStale`, `userError`, `systemError`, `offline`, `authPermission`, `extremeContent`), zero user-draft loss on error/offline/auth transitions, 4-class failure taxonomy (`user-fixable`, `retryable`, `degraded`, `fatal`) without raw HTTP/stack jargon, and process-death resumability.
3. **`UXA-TOK-001..004` (Design Tokens & Perceptual Ergonomics):** Light/Dark semantic token symmetry, WCAG 2.2 AA contrast (`4.5:1` body, `3:1` controls/focus) + advisory APCA sunlight contrast, Tamil/Indic `line-height >= 1.6` tall-glyph clearance, strictly ordered z-index strata with `WCAG 2.4.11 Focus Not Obscured`, and `prefers-reduced-motion` totality.
4. **`UXA-LOAD-001..004` (Cognitive Load & Multi-Form-Factor Adaptation):** Per-screen primary-action/decision/field budgets, distinct Mobile (`<600px/dp` bottom nav) vs. Tablet (`>=600/840px/dp` rail + two-pane split) vs. Web (`>=1024px` split workspace) layout grammar, `WCAG 3.3.7` redundant-entry dataflow guard, and `WCAG 2.5.8` / `3.3.8` (`>=48px/dp` targets + paste-enabled auth).
5. **`UXA-A2UI-001..002` (Declarative A2UI v1.0 Protocol):** Catalog capability admission (URN ID, `v1.0`, accessible labels required on interactive controls, zero raw HTML/script injection) and streamed `createSurface` / `updateComponents` / `updateDataModel` rooted acyclic DAG, `@path` resolution, and primary-CTA budget verification.
6. **`UXA-SRC-001..002` (Web & Jetpack Compose UI Shells):** Web offline asset hygiene (zero external CDN/Google Fonts), landmarks, `:focus-visible`, `prefers-reduced-motion`, `forced-colors`, responsive tablet breakpoints, local state persistence, and `<=200 KiB` script budget; Jetpack Compose `NavigationRail` / tablet width adaptation, `rememberSaveable` survival, TalkBack `semantics`/`contentDescription`, and `.sp` scalable type.

---

## Development & Self-Verification

Pinned runtime: Node.js `20.20.2`, TypeScript `5.7.3` (zero third-party runtime dependencies).

```sh
npm run verify
node /home/arun/.local/state/canonflow/assay-worktrees/TypeScriptAssay/dist/src/cli.js verify . --json artifacts/ts-assay-receipt.json
./ux-assay verify examples/compliant
./ux-assay verify examples/chat-console-offender
```

Licensed under [Apache-2.0](LICENSE).
