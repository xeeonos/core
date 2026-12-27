#!/usr/bin/env bash
# GitHub issues kept by the snapshot workflows (snapshot.yml, security.yml).
# Each issue carries one key in a hidden marker, "<!-- key: <value> -->", so
# the workflows find it again: the same thing never gets two issues.
#
#   tools/issues.sh keys <label> <open|closed>    the keys of those issues
#   tools/issues.sh numbers <label> <open|closed> the numbers of those issues
#   tools/issues.sh find <label> <key>            number of the open issue
#   tools/issues.sh open <label> <key> <title> <body file>
#                                                 opens it unless one is open
#                                                 already (prints the number)
#   tools/issues.sh comment <number> <text>
#   tools/issues.sh close <number> <text>
#
# Uses gh with the workflow's own token (GH_TOKEN): issues it opens are
# assigned, so that they notify someone, to the owner of the repository when
# it is a person, else (an organization, as xeeonos is) to whoever started
# the run (GITHUB_TRIGGERING_ACTOR, unless it is a bot). An organization
# cannot be assigned: GitHub refused the whole issue (HTTP 422).
set -euo pipefail
[[ -n ${ISSUES_TRACE:-} ]] && set -x
repo=${GITHUB_REPOSITORY:?}
owner=${GITHUB_REPOSITORY_OWNER:-${repo%%/*}}

assignee() {  # who gets the issues (empty: nobody)
    if [[ $(gh api "users/$owner" --jq .type 2>/dev/null) == User ]]; then
        echo "$owner"
    elif [[ -n ${GITHUB_TRIGGERING_ACTOR:-} && $GITHUB_TRIGGERING_ACTOR != *"[bot]" ]]; then
        echo "$GITHUB_TRIGGERING_ACTOR"
    fi
}

issues() {  # <label> <state>: "number<TAB>key" lines
    local page=1 out
    while :; do
        out=$(gh api "repos/$repo/issues?labels=$1&state=$2&per_page=100&page=$page" \
            --jq '.[] | select(.pull_request == null) |
                  [.number, ((.body // "") | capture("<!-- key: (?<k>[^ ]+) -->").k // "")] | @tsv')
        [[ -n $out ]] || break
        printf '%s\n' "$out"
        (( $(wc -l <<< "$out") == 100 )) || break
        page=$(( page + 1 ))
    done
}

case ${1:-} in
keys)
    issues "$2" "$3" | cut -f2 | sed '/^$/d'
    ;;
numbers)
    issues "$2" "$3" | cut -f1 | sort -n
    ;;
find)
    issues "$2" open | awk -F'\t' -v k="$3" '$2 == k { print $1; exit }'
    ;;
open)
    label=$2 key=$3 title=$4 body=$5
    number=$("$0" find "$label" "$key")
    if [[ -z $number ]]; then
        { cat "$body"; echo; echo "<!-- key: $key -->"; } > "$body.full"
        who=$(assignee)
        assign=()
        [[ -n $who ]] && assign=(-f "assignees[]=$who")
        # On a refusal, GitHub's reason in the log (gh says only "Validation
        # Failed").
        if ! reply=$(gh api "repos/$repo/issues" -f title="$title" \
            -F body=@"$body.full" -f "labels[]=$label" "${assign[@]}" 2>"$body.err"); then
            echo "cannot open the issue \"$title\": $(cat "$body.err") $reply" >&2
            exit 1
        fi
        number=$(jq -r .number <<< "$reply")
    fi
    echo "$number"
    ;;
comment)
    gh api "repos/$repo/issues/$2/comments" -f body="$3" --silent
    ;;
close)
    gh api "repos/$repo/issues/$2/comments" -f body="$3" --silent
    gh api -X PATCH "repos/$repo/issues/$2" -f state=closed -f state_reason=completed --silent
    ;;
*)
    echo "usage: tools/issues.sh keys|numbers|find|open|comment|close ..." >&2
    exit 2
    ;;
esac
