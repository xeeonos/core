#!/usr/bin/env bash
# Test tools/next-stable.sh: the numbers of the stable versions and the name
# of the testing builds (docs/updates.md), from made-up tags on GitHub.
# Run by the CI job xctl.
set -euo pipefail
cd "$(dirname "$0")/.."
failed=0
tags=$'v26.12.5\nv26.12.7\nv26.12.8-0S1\nv26.12-1T30'
check() { # <what> <expected> <year> <args...>
    local what=$1 want=$2 year=$3 got
    shift 3
    got=$(XEEONOS_STABLE_TAGS=$tags XEEONOS_YEAR=$year tools/next-stable.sh "$@" 2>/dev/null) || got=refused
    if [[ $got == "$want" ]]; then echo "ok   $what: $got"
    else echo "FAIL $what: expected '$want', got '$got'"; failed=1; fi
}
branch() { # <what> <expected> <branch>
    local got
    got=$(XEEONOS_STABLE_TAGS=$tags XEEONOS_YEAR=27 STABLE_BRANCH=$3 tools/next-stable.sh)
    if [[ $got == "$2" ]]; then echo "ok   $1: $got"
    else echo "FAIL $1: expected '$2', got '$got'"; failed=1; fi
}

# Before this numbering (26.12.8): testing prepares 27.0, the next is a
# major (also if made in December) or a patch of 26.12.
check "testing before 27" 27.0 26 --testing
check "major in December" 27.0 26 major
check "major in January" 27.0 27 major
check "no minor of 26.12" refused 27 minor
check "patch of 26.12.8" 26.12.9 27 patch
branch "kind from the branch: major" 27.0 new-stable-5-major
branch "kind from the branch: other" 26.12.9 arch-snapshot-stable

tags+=$'\nv27.0-1S25'
check "testing after 27" 27.1 27 --testing
check "minor after 27" 27.1 27 minor
check "patch of 27" 27.0.1 27 patch
check "no second 27" refused 27 major

tags+=$'\nv27.0.1-1S26\nv27.1-2S9'
check "testing after 27.1" 27.2 27 --testing
check "patch of 27.1" 27.1.1 27 patch
check "minor after 27.1" 27.2 27 minor
branch "kind from the branch: minor" 27.2 new-stable-7-minor

# A new year: the line stays 27 until the major 28.
tags+=$'\nv27.1.1-2S10'
check "minor in 2028" 27.2 28 minor
check "patch in 2028" 27.1.2 28 patch
check "major in 2028" 28.0 28 major
tags+=$'\nv28.0-5S3'
check "testing after 28" 28.1 28 --testing
check "patch of 28" 28.0.1 28 patch
exit $failed
