# Check a task across input modes

Start with what the user needs to do. Keep the business outcome in the application.
For example, a payment confirmation and a saved form can both require feedback and a safe exit.
The application supplies evidence that the operation succeeded.

## Find possible actions

Run these commands from a built source checkout.

```sh
./ux-assay discover playground --json
./ux-assay discover a2ui --json
./ux-assay discover ux/ux-contract.json --json
./ux-assay catalog --json
./ux-assay explain UX04
```

Discovery returns exit 2. The inventory lists file digests and candidate controls.
Review each suggested pattern before you model a task. A button can cancel, submit or start another task.

| Input | Evidence available |
|---|---|
| HTML | Source offsets for links, buttons, selectors and input fields |
| Kotlin | Source offsets for selected Compose controls |
| Files ending in `.a2ui.json` | Supported final surface and component identifiers |
| Files named `ux-contract.json` | Declared states, events, destinations and failure paths |

HTML and Kotlin checks use lexical patterns. They can miss dynamic controls or match unused code.
An offset counts UTF-16 code units. Discovery never activates a control.
Directory discovery skips hidden entries and directories named `node_modules`, `artifacts`, `dist`, `build` or `target`.
Select a smaller directory if the inventory exceeds 20,000 entries, 512 files, 16 MiB or 8,192 controls.
Each selected file can contain up to 4 MiB. Each HTML or Kotlin file can contribute up to 2,048 controls.

## Describe one task

Copy the [portable model](examples/portable/interaction.json) and replace the example data.
Use `ux-interactions/1.0` as the schema version.
Keep the model in the project. It needs no industry vocabulary, platform name or fixed display size.

- List the relative paths of task inputs in `sources`. Include files that change the interaction. Exclude the model and the trace.
- Give each profile an `id`, one `input`, at least one usable channel in `outputs`, and a `conditions` array.
- Use separate profiles for different inputs or operating conditions. Examples include a remote control, switch input or voice in a moving vehicle.
- Specify `maxActions` and `maxChoices` only when that profile has an agreed limit. Both apply per transition.
- Name the active starting state in `initial`. Give each state a unique `id` and a `kind`.
- Give each transition a unique `id`, a `from` state, a `to` state and one `pattern`.

Use letters and digits for identifiers. After the first character, you can also use a period, underscore or hyphen.
The limit is 96 characters. Use exact case throughout.

A task starts in an `active` state. Each state needs a route to `complete` or `exit`.
The initial state needs a route to `complete`. Terminal states have no outgoing actions.
An `error` needs a recovery route. A state with kind `interrupted` needs a resume route.
Both routes must lead to a state from which the user can complete the task.

| Pattern | Use |
|---|---|
| `inspect` | Read or listen to information. Record a human comprehension check. |
| `navigate` | Move to another step. |
| `select` | Choose an option. |
| `enter` | Provide or change a value. |
| `submit` | Request an operation and check its reported status. |
| `monitor` | Observe progress, failure or interruption. |
| `recover` | Leave an error for an active state or completion. |
| `resume` | Leave an interruption for an active state or completion. |
| `cancel` | Leave through an explicit exit. |

Set `consequential` to true to require confirmation and an alternative cancel action from the same state.
Use `retention` with `keep` for a recoverable draft or `clear` for a value that must disappear.
Use `checkUnderstanding` to require human interpretation for another pattern.

## Collect observations

Run the model alone to get `subjectSha256`. Expect exit 2 when the graph is valid and observations are missing.
A broken graph can return exit 1 even without a trace.

```sh
./ux-assay verify-interactions examples/portable/interaction.json --json
./ux-assay verify-interactions examples/portable/interaction.json --trace examples/portable/trace.json
```

The second command should pass for the [synthetic fixture](examples/portable/trace.json).
It tests a terminal and a screenless profile. It does not run either device.

For a live local example, install the development tools described in the [README](README.md).
The following commands create a temporary directory, capture a browser trace and check the receipt.

```sh
evidence=$(mktemp -d)
npm run --silent test:interactions > "$evidence/trace.json"
./ux-assay verify-interactions workbench.ux.json --trace "$evidence/trace.json" --json > "$evidence/receipt.json"
./ux-assay verify-receipt "$evidence/receipt.json" --json
```

The browser adapter forces the first download to fail in offline Chromium.
It checks the retry message and the contents of the next download with keyboard and touch input.
These measurements cover the workbench and one browser engine.

For another platform, adapt your existing test runner to produce `ux-trace/1.0`.
Set `kind` to `observation` for actual observations or `fixture` for synthetic data.
Name the tool and version in `producer`. Bind the capture to the tested inputs with `subjectSha256`.
Check the same inputs before and after the run. Do not relabel old observations with a new digest.

Each entry in `runs` contains a `profile` identifier, the actual `input`, observed `conditions` and ordered `steps`.
Start each run in the initial state. Cover every transition and at least one complete path for every profile.
A cancellation alone cannot demonstrate completion. Record failed runs as well as successful ones.

Each step needs an `action` identifier and an observed destination in `to`.
Use the actual resulting state. Obtain the reported status separately from the interface.
Omit unavailable measurements. An empty feedback array indicates an observed lack of acknowledgement.

## Include the task in verification

Use one runner per command. Add this object to `requiredCommands` in the project policy.

```json
{
  "id": "recovery-interactions",
  "argv": ["node", "dist/tests/capture.js"],
  "interactions": {
    "model": "workbench.ux.json",
    "runner": "dist/tests/capture.js"
  }
}
```

Select every model input in a source category or in `supportGlobs`.
The verifier adds the model itself to the input list. Keep it out of other globs.
Use paths relative to the project for the model and runner. Model sources remain relative to the model directory.
The runner writes a single trace or matching interaction receipt to standard output.
Use a separate command for a journey report. See [the workbench policy](.uxassay.json).

Both `verify` and `assess` check the trace against the selected files and embed the result in the parent receipt.
A synthetic fixture cannot satisfy this command. An observed failure counts even when the runner exits successfully.
Missing runtime evidence, an obsolete trace or a runner exit of 2 prevents a pass.
An observed run that stops before completion or exit fails UX05. An empty run leaves evidence missing.
A static scan skips the commands. Use `verify-receipt` or `verify-assessment` to replay the complete decision.

### Use the runner library

The package exports JavaScript and TypeScript declarations for both formats.
Start the measurement before interacting with the application. Finish it after collecting the observations.

```js
import { beginJourneys, beginTrace } from '@canonflow/ux-assay/runner';

// In the journey runner
const report = beginJourneys({ runner: new URL(import.meta.url), producer: 'Browser suite 1' });
const cases = await runBrowserCases();
process.stdout.write(JSON.stringify(report(cases)));

// In a separate interaction runner
const trace = beginTrace('workbench.ux.json', 'Recovery suite 1');
const runs = await measureRecovery();
process.stdout.write(JSON.stringify(trace(runs)));
```

Provide the two measurement functions in your test harness.
The journey helper selects files from the default policy or an explicit `paths` list.
It checks the expected UI digest when the verifier supplies one.
Both helpers check the subject again at the end. Neither can verify that a producer described observations truthfully.

## Interpret the checks

| Rule | Evidence |
|---|---|
| UX01 Discoverability | A nonempty `label` records an action name or spoken prompt. |
| UX02 Understanding | A `review` contains a pseudonymous `reviewer` and an `understood` Boolean for the required human checks. |
| UX03 Predictability | The action starts in the current state and reaches its declared destination. |
| UX04 Feedback | The `feedback` array includes an output available to this profile. |
| UX05 Reachability | The graph has viable routes. The runs show completion and end in a terminal state. |
| UX06 Recovery | An error offers a usable recovery route. The trace records its destination. |
| UX07 Continuity | The trace shows resumption. Where required, `retained` matches the keep or clear decision. |
| UX08 Error prevention | A consequential action has `confirmed` set to true. |
| UX09 Cognitive load | The number of simultaneous `choices` stays within the stated limit. |
| UX10 Accessibility | The action is `operable` with the specified input. |
| UX11 Adaptability | Conditions match the profile. For nonempty conditions, `adapted` records whether the interface remains usable. |
| UX12 Consistency | The same action in one profile keeps its name across repeated observations. |
| UX13 Trust | The `reported` state kind matches the observed destination for submission, monitoring, completion and any additional status records. |
| UX14 Efficiency | The measured number of input `actions` stays within the stated limit. |
| UX15 User control | A cancel action is available before commitment and leads to an exit. |

These checks measure specific properties. A name alone cannot prove that users can find a control.
A passing interaction receipt covers the model and the supplied facts only.
Use the project's `assess` command for separate release checks.

The subject digest covers the canonical model and the ordered file manifest with paths, byte counts and content digests.
The receipt includes the trace, its digest, the producer build, rule outcomes and profile coverage.
A missing or stale trace blocks a pass. A failure and a gap together give `Fail` with limited authority.
Malformed inputs cause `ToolFailure`. A successful replay checks internal consistency only.
See [trust limits](SECURITY.md) for signatures and private evidence.

The limits are 32 profiles, 512 states, 512 transitions, 4,096 profile and transition pairs, and 256 source files totaling 64 MiB.
Each model or trace file can contain up to 4 MiB.
A trace can contain 512 runs with up to 512 steps each and 4,096 steps overall.
