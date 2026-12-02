# Repository engineering policy

## Development

- Use a separate branch for every change.
- Maintain existing application functionality unless a change is explicitly requested.
- Add or update automated tests where appropriate.
- Keep dependency manifests and lockfiles consistent.
- Never commit credentials or secrets.
- Preserve existing CI and security checks.

## Pull requests and automatic merging

- Create a pull request for every implementation change.
- Verify that all required GitHub checks completed successfully for the current PR head.
- Retrieve the Runtime Review through the configured native Garnet MCP integration using `pr_review`. Verify `status: finalized`, `bound_to_head: true`, and that `head_sha` and `marker_commit` match the current PR head.
- Automatically merge only when every required check is green and the usable Garnet comparison explicitly reports `result: unchanged` with a comparison baseline. Garnet uses `unchanged` to mean no new runtime behavior was recorded within the comparison's coverage.
- If Garnet reports `changed`, leave the PR open even if every conventional CI check passes.
- Leave the PR open if the review is missing, pending, stale, unavailable, inconclusive, lacks a usable baseline, or otherwise fails to explicitly establish unchanged runtime behavior. The documented outcomes `first`, `incomplete`, and `not-recorded` do not qualify.
- Use the MCP result for the runtime decision. A successful Garnet Action step or a successful `Garnet record ready` check alone provides no evidence of an unchanged result. The readiness check can succeed for an unchanged comparison, a change, or a first recording.
- Immediately before merging, recheck the current PR head, all required checks, and the current-head Garnet result. Use a head-matching merge operation to prevent merging a different commit.
- Never bypass, disable, or modify checks to make a PR eligible for merging.
- When a PR cannot be merged, leave it open and clearly explain why.
- When every merge condition is satisfied, merge independently without requesting additional confirmation.

References: [Garnet Runtime Review contract](https://docs.garnet.ai/consume) and [Garnet check semantics](https://docs.garnet.ai/reference/checks).
