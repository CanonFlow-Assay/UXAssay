# Security policy

## Review local commands

UXAssay reads contracts, source files, and A2UI messages as data.
The static analyzer works offline.
Use `scan` to inspect a project without launching its configured commands.

Review `requiredCommands` in the selected policy before using `verify` or `assess`.
These commands run with the caller's privileges and can access the network and local files.
The runner passes literal argument vectors with `shell: false`.
It requests a 120-second timeout and an 8 MiB output limit from Node.js.
These limits provide no process isolation. Use a trusted search path and trusted local tools.
Commands can change files and create other processes.
Checks at command boundaries cannot detect a change that a command reverses before it returns.

## Handle interaction data

Use discovery only on a local directory that you may inspect.
It ignores hidden directory entries and common build directories. It rejects symbolic links in the selected scope.
Discovery can expose file paths, component identifiers, flow names and events.
The source inventory does not invoke a browser, execute application scripts or follow links.

An interaction receipt contains the supplied model and trace. Keep real user data, credentials and confidential labels out of both.
Use pseudonyms for reviewers. Keep private records in a restricted directory.
The observation producer can misreport measurements or copy the expected digest.
Check the adapter, the tested application and the selected source files before relying on its report.
The trace kind is a producer declaration. A synthetic example cannot establish real device or human behavior.

## Protect reports

Use a trusted project directory without concurrent writers.
Keep the policy and contract inside the project. You can specify external report files.
Use a private directory with no symbolic links on the output path.
Discovery and interaction inputs can use a workspace under a symbolic link.
The verifier resolves the workspace prefix and rejects symbolic links within the selected scope.
The verifier checks report paths before required commands and again before publication.
It rejects overlapping destinations, selected inputs, journey runners, symbolic links and existing files with multiple hard links.
Review custom destinations carefully. Publication can replace other files at those paths.
It stages the requested files before renaming them individually.
The last rename publishes the receipt for verification or the assessment for release review.
A failed publication can leave a partial update.
Always check the exit code.

The verifier limits each selected source and runner to 16 MiB.
Models and traces have a 4 MiB limit. Offline validation reads regular files up to 64 MiB.
The public key limit is 64 KiB. The signature limit is 64 bytes.
The first-value search keeps up to 1,024 alternatives per state and visits up to two million transition entries.
If the search exceeds either limit, verification stops with a tool failure.

## Validate receipts and assessments

Use `verify-receipt` with the matching producer and catalog.
It checks the build digest, policy digest, file manifest, closure digest, command records, findings, waivers, rule outcomes and verdict.
The build digest covers the JavaScript modules in the distributed boundary and domain directories.
It excludes Node itself, browser binaries and external tools.
A contradiction returns `ToolFailure` with exit 3.
The check reads the supplied receipt without rerunning the project or its commands.
Use `verify-assessment` to check the embedded receipt, observations, and release decision together.

Supply `--public-key` and `--signature` together to require a detached Ed25519 signature.
Obtain the trusted public key independently in SPKI PEM format.
The signature file contains the raw signature over the exact artifact bytes, including whitespace.
Compare `publicKeySha256` with the expected digest of the key in binary SPKI format.
Without these options, the verifier reports `signatureVerified: false`.
Keep private keys outside the project. The verifier only needs the public key.

Review the runner and its dependencies before trusting its observations.
The runner file digest covers one file. A command can fabricate a report or copy the expected source digest.
A valid signature identifies the signing key. It cannot establish that a task ran or that people participated.
Assessments include individual study records. Use pseudonyms and restrict access to these files.

Checksums cannot authenticate a producer, a reviewer, or the original inputs.
For independent verification, obtain the reviewed source and policy from a trusted location.
Run the verifier there and compare the resulting evidence.
