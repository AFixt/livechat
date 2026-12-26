# ADR-0023: Block a push on unverified secret matches

- **Status:** Accepted
- **Date:** 2026-12-26
- **Deciders:** Karl Groves
- **Amends:** [ADR-0015](0015-secret-scanning-tiers.md), for pre-push only

## Context

[ADR-0015](0015-secret-scanning-tiers.md) keeps trufflehog's verified tier as
the sole blocking gate and rejects blocking on unverified matches, because they
are noisy. That was decided for scans of the full history and of staged files.

AFixt repositories share a pre-push secret scan, installed at
`~/.fleet-security`. It blocks on unverified and unknown matches as well as
verified ones, but it reads only what the push publishes: added lines, changed
binary files, commit messages and tag messages. A secret that reaches the remote
must be rotated, even when no verifier can confirm that it is live.

## Decision

- `.husky/pre-push` runs the fleet scan before anything else, on every push that
  publishes a commit or a tag. Any match blocks the push, verified or not.
- The rest of ADR-0015 stands. `security:secrets` still blocks on verified
  secrets only. `security:secrets:suspected`, the pre-commit suspected tier and
  `secret-scan.yml` still only warn.

## Consequences

- A made-up credential in a new line can block a push. To clear a confirmed
  false positive, put `trufflehog:ignore` in a comment on the same line. The
  marker covers that line only and shows in the diff.
- `.trufflehog-exclude.txt` and `.secrets.baseline` do not apply to the fleet
  scan. A match in an excluded path, such as a test fixture, still blocks.
- On a machine without fleet-security the hook prints a warning and continues.
  `check:all` still runs the verified tier there, except on tag-only pushes.

## Alternatives considered

- **Limit the fleet scan to verified secrets in this repository.** Rejected: the
  hook block is shared across repositories, and a real secret that cannot be
  verified would be pushed.
- **Keep only the verified scan in `check:all`.** Rejected: it runs after the
  other checks, and a tag-only push skips it.

## Links

- ADR-0008 (trufflehog secret scanning), ADR-0015 (two-tier secret scanning)
- [`docs/security/README.md`](../security/README.md)
- PR #251
