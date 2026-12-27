#!/usr/bin/env bash
# The number of the next stable version (docs/updates.md): YY.M or YY.M.P.
#
#   major   YY.0     the first stable of a new year's line (27.0, 28.0;
#                    people read "27", "28": tools/display-name.sh), when
#                    the owner decides; YY is the year of today, and a line
#                    has one major: 27.0 cannot come twice
#   minor   YY.M     new features: the next M of the line (27.1, 27.2),
#                    in any month and also in the next year, until the
#                    next major
#   patch   YY.M.P   security and urgent fixes: the next P of the version
#                    it fixes (27.0.1 for the major 27, 27.1.1, 27.1.2)
#
# The kind is the first argument, or STABLE_KIND, or else the end of the
# branch the stable comes from (STABLE_BRANCH): "Create new stable" names it
# new-stable-<run>-major or new-stable-<run>-minor; any other branch (a fix
# by hand, a security fix: arch-snapshot-stable) is a patch. In a pull
# request the branch is its own (GITHUB_HEAD_REF). With --kind, only the
# kind. The
# versions published so far are the tags v<version>-<c>S<n> on GitHub, made
# when a stable version is published; the newest is the one with the
# highest build code. The stables before this numbering (26.12.8-0S1, which
# counted the month) have no minor: after them only a major (27.0), or a
# patch of their own (26.12.9).
#
# With --testing, the name of the testing builds: the version testing
# prepares, the next minor (27.1 once 27.0 is out; 27.0 before it).
#
# Used by tools/version.sh (testing builds; pull requests to stable:
# <next>-<c>D<n>), by "Create new stable" (release.yml, the title of its
# pull request) and by the workflow that publishes stable (stable.yml).
# XEEONOS_YEAR (YY) overrides the year and XEEONOS_STABLE_TAGS (one tag
# per line) the tags on GitHub, for tests (tools/test-next-stable.sh).
set -euo pipefail
cd "$(dirname "$0")/.."

# The first line of this numbering: the stables before it counted the month.
FIRST=27

kind=${1:-${STABLE_KIND:-}}
if [[ -z $kind || $kind == --kind ]]; then
    case ${STABLE_BRANCH:-${GITHUB_HEAD_REF:-}} in
        *-major) found=major ;;
        *-minor) found=minor ;;
        *) found=patch ;;
    esac
    [[ $kind == --kind ]] && { echo "$found"; exit 0; }
    kind=$found
fi
year=${XEEONOS_YEAR:-$(date -u +%y)}

# Asked to GitHub, not to the local clone: a CI checkout has no tags.
if [[ -n ${XEEONOS_STABLE_TAGS+set} ]]; then
    tags=$XEEONOS_STABLE_TAGS
elif ! tags=$(git ls-remote --tags --refs origin 'v*' | sed 's|.*refs/tags/||'); then
    if [[ $kind == --testing ]]; then
        # A local build without the network: a name only (its code is 0D0).
        echo "$FIRST.0"
        exit 0
    fi
    echo "next-stable.sh: cannot read the tags on GitHub" >&2
    exit 1
fi

# The newest stable: the highest build code (cycle, then count).
newest=$(grep -E '^v[0-9]+\.[0-9]+(\.[0-9]+)?-[0-9]+S[0-9]+$' <<<"$tags" |
    sed -E 's/^v(([0-9]+)\.([0-9]+)(\.([0-9]+))?)-([0-9]+)S([0-9]+)$/\6 \7 \1/' |
    sort -k1,1n -k2,2n | tail -n 1 | cut -d' ' -f3 || true)
if [[ -z $newest ]]; then
    echo "next-stable.sh: no stable version on GitHub (tags v<version>-<c>S<n>)" >&2
    exit 1
fi
IFS=. read -r line minor patch <<<"$newest"
patch=${patch:-0}

case $kind in
    --testing)
        if (( line < FIRST )); then
            echo "$FIRST.0"
        else
            echo "$line.$(( minor + 1 ))"
        fi ;;
    major)
        if (( line < FIRST )); then
            echo "$FIRST.0"
            exit 0
        fi
        if (( 10#$year <= line )); then
            echo "next-stable.sh: $line.0 exists already (newest stable: $newest): a new year's line starts with the first major of $(( line + 1 ))" >&2
            exit 1
        fi
        echo "$(( 10#$year )).0" ;;
    minor)
        if (( line < FIRST )); then
            echo "next-stable.sh: $newest comes before this numbering: the next one is a major ($FIRST.0) or a patch" >&2
            exit 1
        fi
        echo "$line.$(( minor + 1 ))" ;;
    patch)
        echo "$line.$minor.$(( patch + 1 ))" ;;
    *)
        echo "usage: next-stable.sh [major|minor|patch|--testing|--kind]" >&2
        exit 2 ;;
esac
