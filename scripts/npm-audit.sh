#!/usr/bin/env bash
#
# Dependency-vulnerability gate. Wraps `npm audit` so every accepted advisory
# carries its justification here — exactly like scripts/semgrep.sh does for
# static-analysis rules and osv-scanner.toml does for OSV findings.
#
# `npm audit` has no native per-advisory ignore, so we take its JSON, collect
# every high/critical advisory id in the tree, drop only the ids allow-listed
# below, and fail if anything else at/above the threshold remains. A brand-new
# advisory against a pinned dep therefore still turns the gate red — only the
# specific, justified, time-limited exceptions pass.
#
# Production dependencies only (`--omit=dev`), per Karl's fleet ruling of
# 2026-11-17: pre-push dependency-audit gates scan the tree that ships. A
# dev-only advisory with no fixed release (picomatch GHSA-fc5q-39xc-vjpf,
# reached only through lint/build tooling) otherwise blocked every push, develop
# included, with nothing in this repository able to clear it.
#
# When a package here is also ignored in osv-scanner.toml, keep the two entries
# consistent, and catalogue both in security/exceptions.yaml.
set -euo pipefail

# Accepted advisories — comma-separated ids, each with a reason and a review date
# in a comment here. None at present.
export ALLOW=""

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

# npm audit exits non-zero when it finds anything; capture the report regardless.
npm audit --omit=dev --workspaces --include-workspace-root --json >"$tmp" 2>/dev/null || true

node -e '
const fs = require("fs");
const allow = new Set((process.env.ALLOW || "").split(",").map(s => s.trim()).filter(Boolean));
let data;
try { data = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); }
catch (e) { console.error("npm-audit gate: could not parse npm audit JSON:", e.message); process.exit(2); }

const vulns = data.vulnerabilities || {};
const found = new Map(); // id -> a human label
for (const info of Object.values(vulns)) {
  for (const v of info.via || []) {
    if (v && typeof v === "object" && (v.severity === "high" || v.severity === "critical")) {
      const m = (v.url || "").match(/GHSA-[0-9a-z-]+/i);
      const id = m ? m[0] : (v.title || "unknown-advisory");
      found.set(id, `${v.severity}: ${v.name || "?"} — ${id}`);
    }
  }
}

const unaccepted = [...found.keys()].filter(id => !allow.has(id));
if (unaccepted.length) {
  console.error("npm-audit gate: unaccepted high/critical advisories:");
  for (const id of unaccepted) console.error("  " + found.get(id));
  console.error("\nFix them, or (only with a written justification) add the id to the allow-list in scripts/npm-audit.sh and osv-scanner.toml.");
  process.exit(1);
}
const accepted = [...found.keys()].filter(id => allow.has(id));
console.log("npm-audit gate: no high/critical advisories outside the documented allow-list" +
  (accepted.length ? " (accepted: " + accepted.join(", ") + ")" : "") + ".");
' "$tmp"
