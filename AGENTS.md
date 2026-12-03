# Repository engineering policy

## Development

- Use a separate branch for every change.
- Maintain existing application functionality unless a change is explicitly requested.
- Add or update automated tests where appropriate.
- Keep dependency manifests and lockfiles consistent.
- Never commit credentials or secrets.
- Preserve existing CI and security checks.

## Pull request and automatic merge policies

- Create a pull request for every implementation change.
- Inspect GitHub Checks for the exact current PR head. Require every expected conventional CI check for that head to be `completed` with a `success` conclusion.
- Require the standalone `Garnet record ready` check from the trusted Garnet Runtime Review GitHub App. Verify that the publishing App's slug is `garnet-runtime-review` and its App ID is `1249875`.
- Read the structured JSON fenced in the Garnet check's `output.summary`. Verify that the check run's `head_sha` and the JSON `head_sha` both equal the current PR head.
- Automatically merge only when conventional CI is green, the Garnet check is `completed` with a `success` conclusion, and its JSON reports `status: finalized` and `outcome: unchanged` with a usable base-branch comparison (`scope: pr-base`).
- If the check output lacks sufficient baseline information, follow the check's trusted Details link to the Runtime Review comment on the same PR. Verify the author is `garnet-runtime-review[bot]`, the `garnet:commit` marker and structured summary commit match the current head, and the finalized summary agrees with the check and identifies a usable base-branch baseline.
- Leave the PR open if Garnet reports `outcome: changed`, even when all GitHub check conclusions are successful. Leave it open if the check is missing, recording, stale, malformed, incomplete, or ambiguous, or if the comparison is unavailable or reports a first recording.
- Accept best-effort unchanged comparisons within their documented capture scope. They establish that no new runtime behavior was recorded within that scope. They provide no guarantee of complete runtime coverage or security.
- Use GitHub Checks as the primary decision source. MCP may support deeper investigation, but a missing or ineligible check blocks automatic merging.
- Immediately before merging, recheck the current PR head and every merge condition. Use a head-matching merge operation.
- Never bypass, disable, or modify checks to make a PR eligible for merging.
- When every merge condition is satisfied, merge independently without requesting additional confirmation.
- Otherwise, leave the PR open and explain why.

References: [Garnet Runtime Review contract](https://docs.garnet.ai/consume) and [Garnet check semantics](https://docs.garnet.ai/reference/checks).
