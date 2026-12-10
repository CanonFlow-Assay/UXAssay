# Security Policy

`UXAssay` treats UX contracts, A2UI v1.0 message streams, HTML, CSS, TypeScript, JavaScript, and Kotlin source files strictly as **inert evidence**:

1. **Zero Network Access:** `UXAssay` makes zero HTTP/DNS requests and rejects Web sources referencing external CDN or font URLs.
2. **Symlink & Root Containment:** Observed scope traversal and staged artifact publication reject symlinks and any resolved path escaping the project root.
3. **No Shell Interpretation:** In `verify` and `assess`, `requiredCommands` are executed strictly as literal `argv` vectors (`shell: false`) with bounded `120s` timeout and `8 MiB` output cap. Policy files remain trusted local execution configuration and must be reviewed before running `verify` or `assess`.
4. **Total-Reducer Tamper Detection:** `ux-assay verify-receipt` re-runs the pure deterministic total reducer over itemized receipt facts and exits `3` (`ToolFailure`) on any header/verdict/authority discrepancy.
