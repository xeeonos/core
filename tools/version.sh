#!/usr/bin/env bash
# Print the full XeeonOS version for this build (docs/updates.md).
#
# A version is the number of a stable version (YY.M or YY.M.P,
# tools/next-stable.sh: 27.0, 27.1, 27.1.1), followed by the build code
# (tools/build-code.sh, given by the CI in BUILD_CODE). The branch is the
# channel and the registry tag:
#
#   testing      -> 27.1-2T3               every merge publishes one, named
#                   after the version testing prepares (the next minor)
#   stable       -> 27.1-1S25, 27.1.1-1S26 every merge publishes one: the
#                   workflow stable.yml sets XEEONOS_VERSION
#   pull request -> 27.1.2-1D26            to stable: the number the merge
#                   would get (tools/next-stable.sh, kind STABLE_KIND)
#   anything     -> 27.1-2D4               (other pull requests: as testing)
#
# Without a build code (local builds) the code is 0D0: older than any
# published build.
#
# With --channel, print the channel instead (the registry tag that
# `xctl update` follows): testing or stable, or nothing for
# builds that are not published.
set -euo pipefail
cd "$(dirname "$0")/.."

branch=${GITHUB_HEAD_REF:-${GITHUB_REF_NAME:-$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo dev)}}
release=${XEEONOS_VERSION:-}
code=${BUILD_CODE:-0D0}
if [[ ! $code =~ ^[0-9]+[A-Z][0-9]+$ ]]; then
    echo "BUILD_CODE ($code) is not a build code like 2T15" >&2
    exit 1
fi

if [[ -n $release ]]; then
    if [[ ! $release =~ ^[0-9]{2}\.[0-9]+(\.[0-9]+)?$ ]]; then
        echo "XEEONOS_VERSION ($release) is not YY.M or YY.M.P" >&2
        exit 1
    fi
    stage=release
else
    case $branch in
        testing) stage=testing ;;
        stable) stage=rc ;;
        *) stage=dev ;;
    esac
    [[ ${GITHUB_BASE_REF:-} == stable ]] && stage=rc
fi

if [[ ${1:-} == --channel ]]; then
    case $stage in
        testing) echo "$stage" ;;
        release) echo stable ;;
    esac
    exit 0
fi

case $stage in
    release) echo "$release-$code" ;;
    rc) echo "$(tools/next-stable.sh)-$code" ;;
    *) echo "$(tools/next-stable.sh --testing)-$code" ;;
esac
