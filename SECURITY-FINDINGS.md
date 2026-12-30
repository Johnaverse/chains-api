# Security findings to work through: chains-api

From our own scanners (DefectDojo, 2026-12-30), read against commit `62046f8`.
This file is a task list, not documentation: **delete it in the last commit** of this pull request.

| | Finding | Where and why | What to do |
|---|---|---|---|
| **Fix** | No waiting period for new packages (`.github/dependabot.yml`, 2 entries) | A new package version is taken over right away. | Add `cooldown: {default-days: 3}` to both entries. |
| **Optional** | No `HEALTHCHECK` in `Dockerfile` | Low. Kubernetes ignores it and uses its own probes, so this changes nothing in our clusters. | Add one only if the image also runs outside Kubernetes; otherwise leave it. |
| **No change** | Remaining code scanner results | Read one by one: example text in data, a check that skips `ws://` addresses, inline icons, and a pattern whose input is escaped. | — |

## How to work on it

1. Commit the fixes to this branch, `security/findings-2026-12-30`.
2. Check each point yourself first. If one is wrong, say so in the pull request instead of changing code.
3. For "No change" points, do not rewrite working code only to silence the scanner.
4. Take only package versions that are at least 3 days old, and keep the lock file changes small.
5. Do not switch off a check or a scanner rule, and never write a password or token into a file or comment.
6. Run the repository's tests. `argo/pr-check` must pass.
7. Delete this file, list what was fixed, checked and left, and mark the pull request as ready. The owner merges.
