# livechat

Accessibility-first, multi-tenant live chat support widget embeddable on
arbitrary client websites via a JS snippet.

This repo started life as a Tenon.io-era spec that was written but never built
(see the original post,
[Build vs. Buy is even harder when you care about accessibility](https://web.archive.org/web/20230606121614/https://blog.tenon.io/build-vs-buy-is-even-harder-when-you-care-about-accessibility/)).
It is now being built as an AFixt product.

## Status

Phase 0 (repo foundations) complete — tooling, CI, ADRs, workspace scaffolds.
Implementation work is sequenced by phase in `.claude/plans/` and tracked in
GitHub issues.

## Start here

- `CLAUDE.md` — orientation for Claude Code and new contributors
- `requirements.md` — product spec (RFC 2119 language)
- `docs/adr/` — architecture decisions
- `usecases/` — every user-facing interaction as `.uc.yaml`, per ADR-0002

## Setup

```sh
nvm use                 # Node 22, per .nvmrc
bash scripts/bootstrap.sh   # install local tool binaries (semgrep, osv-scanner, trufflehog, lychee)
npm ci                  # install workspace dependencies
docker compose up -d    # MySQL + Redis + MailHog + MinIO

cp api/.env.example api/.env   # local config; defaults match the compose ports
npm run migrate -w api  # apply the database schema
npm run seed -w api     # create the dev tenant + login accounts (see below)

npm run dev             # run api, ui, and widget in parallel
```

`api/.env` is loaded automatically in development (dotenv). Its committed
example carries working defaults for the compose stack's host ports — no editing
needed to run locally.

**Dev login accounts** (created by `npm run seed -w api`):

| Role          | Email                | Password          |
| ------------- | -------------------- | ----------------- |
| `super_admin` | `admin@example.com`  | `Admin!Password1` |
| `staff`       | `staff@acme.example` | `Staff!Password1` |

The seed also creates the `acme` dev tenant. Open the console at
<http://localhost:25174> and the widget preview at <http://localhost:25175>.

Then `npm run check:all` should pass on a clean clone — it is the same gate
Husky runs on pre-push.

### `@afixt/*` packages and `NPM_TOKEN`

`npm ci` and `npm install` here need npm access to AFixt's private `@afixt`
packages: the use case validator and spec generator, `@afixt/usecase-runner`, is
a development dependency that is not published publicly. Without that access the
install fails with an `E404`.

While CI's organization-level token cannot read that package (this repo has no
repo-level `NPM_TOKEN`), these checks fail and do not test what they are named
for: `check`, `e2e`, `lhci`, `usecases-specs-in-sync`, `zap-pr`, and Trivy
(built-image vulnerabilities), which scans the `api` image but cannot build the
`ui` and `widget` images.

In CI, npm authenticates via an **organization-level** GitHub Actions secret
named `NPM_TOKEN` — `actions/setup-node` writes a runner-local `.npmrc` from it,
which is why no auth token is committed to this repo's `.npmrc` (local installs
keep using your own credentials).

If installing an `@afixt/*` package returns **404, that is an authentication
problem, not a missing package**. The usual cause is a stale **repo-level**
`NPM_TOKEN` secret shadowing the org-level one — delete the repo-level secret
rather than overriding it per repository.

## Scripts

From the repo root:

| Script              | Purpose                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `npm run dev`       | Run api, ui, widget in parallel                                                          |
| `npm run knip`      | Unused files, exports and dependencies; kept at zero                                     |
| `npm run check`     | lint + typecheck + knip + stylelint + markdownlint + usecases:validate                   |
| `npm run check:all` | `check` + test + build + size + dupes + links + security + license:check (pre-push gate) |
| `npm test`          | Vitest across workspaces                                                                 |
| `npm run test:e2e`  | Generate Playwright specs from `usecases/` and run them                                  |
| `docker compose up` | MySQL + Redis + MailHog + MinIO + api + ui + widget-preview                              |

### API tests listen on 127.0.0.1

`api/tests/support/loopback.ts`, loaded by `setupFiles` in
`api/vitest.config.ts`, makes every supertest request go to a server bound to
`127.0.0.1`. Left alone, supertest binds `::` and dials `127.0.0.1`, and on
macOS another program holding that port can answer instead of the app (#231).
Keep passing supertest the app as usual, and bind any server a test opens itself
to `127.0.0.1`.

### Unused files, exports and dependencies

[Knip](https://knip.dev) is part of `check`, so it runs on pre-push and in CI
through `check:all`. ESLint sees one file at a time, so it cannot tell that an
export is imported by nobody, that a module is orphaned, or that a dependency is
unused across five workspaces. The report is kept at **zero**, so any output is
something the current change introduced.

`knip.jsonc` carries the exceptions, each with its reason written next to it.
Two are worth knowing about because they are invisible to any static tool:

- **`mysql2`** is never imported. Sequelize `require()`s the driver for the
  configured dialect from inside its own connection manager. Drop it and every
  integration test dies at construction with _"Please install mysql2 package
  manually"_ — nothing catches it until the suite runs.
- **The migrations and `db/config.cjs`** are loaded by path from `.sequelizerc`,
  never imported. They read as 20 orphaned files.

When Knip reports something, fix the cause. Only add an exception when the
finding is genuinely a false positive, and write the reason beside it — and
after adding an `entry`, **re-run Knip and work from the new report**: putting
files into the module graph changes what counts as used.

## Contributing

- Node 22 (pinned via `.nvmrc` and `engines`)
- Conventional Commits enforced via Husky `commit-msg`
- Run `scripts/bootstrap.sh` once to install local tool binaries (semgrep,
  osv-scanner, trufflehog, lychee) required by pre-push hooks
- All user-facing changes must include a corresponding `.uc.yaml` update
  (enforced by a CI diff gate)
- Note user-visible changes under `## [Unreleased]` in `CHANGELOG.md`; the
  release flow promotes that section to the new version heading

## License

Proprietary. © AFixt. This is a private product (`"private": true`); it is not
licensed for external use or redistribution.
