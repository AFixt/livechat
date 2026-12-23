#!/usr/bin/env bash
#
# List the files jscpd will NOT check because they are over `maxLines` or
# `maxSize`. It drops them in silence, so without this the duplication gate
# looks clean while never reading the largest files (AFPP-261, issue #246).
#
#   "lint:cpd": "bash scripts/cpd-skipped.sh && jscpd . --config .jscpd.json"
#
# A listing pass only: it always exits 0, and the detection run that follows
# decides the gate. Give it the same paths and options as that run; with no
# arguments it uses `. --config .jscpd.json`.
#
# `--debug` lists the skips and does NOT run detection (jscpd 4), so never set
# `"debug": true` in .jscpd.json: the gate would then always pass. jscpd 5
# prints no file list at all, which is reported as a warning, not as "no skips".

set -u

# Control characters from a file name or an error must not reach the terminal.
strip_controls() { LC_ALL=C tr -d '\001-\010\013-\037\177'; }

# Remove jscpd's colour codes.
strip_colour() {
  # shellcheck disable=SC2001 # ${var//} cannot match a variable-length code
  LC_ALL=C sed -e $'s/\x1b\\[[0-9;]*m//g' <<<"$1"
}

unknown() {
  echo "WARNING: could not determine which files jscpd skips: $1." >&2
  echo "         Files may be left unchecked. The duplication check that follows still decides this step." >&2
  exit 0
}

if [ "$#" -eq 0 ]; then
  # Without this file jscpd would list under its own defaults, which may not be
  # what the detection run uses.
  [ -f .jscpd.json ] || unknown "there is no .jscpd.json in $PWD"
  set -- . --config .jscpd.json
fi

if ! listing="$(jscpd "$@" --debug 2>&1)"; then
  listing="$(strip_colour "$listing")"
  # jscpd 4 dumps its options first, so the first line is rarely the reason.
  # Anchored: those options hold ignore patterns such as `yarn-error.log`.
  reason="$(LC_ALL=C grep -m1 -E '^[[:space:]]*[A-Za-z]*([Ee]rror|ERROR)[]:[ ]' <<<"$listing")" ||
    # jscpd 5 names the config it read before saying what is wrong with it.
    reason="$(LC_ALL=C grep -m1 -v '^Using config from ' <<<"$listing")" ||
    reason="$(head -n 1 <<<"$listing")"
  unknown "the listing run failed ($(strip_controls <<<"$reason"))"
fi

listing="$(strip_colour "$listing")"

# The proof that this jscpd listed its files.
LC_ALL=C grep -qE '^Found [0-9]+ files to detect\.$' <<<"$listing" ||
  unknown "'jscpd --debug' printed no file list (jscpd 5 does this)"

# Both rules are anchored to the END of the line, so a name that merely contains
# this wording is not taken for a skip. A name with a line break can still print
# a misleading line. A file under `minLines` is also "not in limits", but is too
# short to hold a clone.
skipped="$(LC_ALL=C awk '
  / skipped! Size more then limit \([^()]*\)$/ { print; next }
  / skipped! Code lines=[0-9]+ not in limits \([0-9]+:[0-9]+\)$/ {
    lines = $0; sub(/.* skipped! Code lines=/, "", lines)
    max = $0; sub(/.*:/, "", max)
    if (lines + 0 > max + 0) print
  }
' <<<"$listing")" || unknown "the listing could not be read"

if [ -z "$skipped" ]; then
  echo "jscpd: no file is skipped for being over the line-count or size limits."
  exit 0
fi

echo "jscpd: $(($(wc -l <<<"$skipped"))) file(s) are NOT checked for duplication (over the line-count or size limits):"
strip_controls <<<"$skipped" | sed -e 's/^/  /'
exit 0
