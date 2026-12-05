#!/usr/bin/env bash
# Appends a "Contributors" section to a GitHub Release, crediting the author of
# every pull request merged since the previous release plus anyone named in a
# Co-authored-by trailer. Bots are left out. Running it again replaces the
# section instead of adding a second one.
#
# Usage: release-contributors.sh <tag> [--dry-run]
# Needs: gh (authenticated), git history with tags, GITHUB_REPOSITORY or a
# current directory whose origin is the repository.
set -euo pipefail

tag="${1:?usage: release-contributors.sh <tag> [--dry-run]}"
dry_run="${2:-}"
repo="${GITHUB_REPOSITORY:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}"
marker="### Contributors"

previous="$(git describe --tags --abbrev=0 --match='[0-9]*.[0-9]*.[0-9]*' "${tag}^" 2>/dev/null || true)"
range="${previous:+${previous}..}${tag}"

logins=()
add() {
    local login="$1" known
    [[ -z "$login" || "$login" == *"[bot]" ]] && return 0
    for known in "${logins[@]+"${logins[@]}"}"; do
        [[ "$known" == "$login" ]] && return 0
    done
    logins+=("$login")
}

# Squash merges end their subject with "(#N)"; the release commit itself is skipped.
# A failed lookup stops the script before the release is edited, so a partial list never
# replaces a complete one.
pr_author() {
    local attempt
    for attempt in 1 2 3; do
        if gh api "repos/${repo}/pulls/$1" --jq 'if .user.type == "Bot" then "" else .user.login end' 2>/dev/null; then
            return 0
        fi
        sleep $((attempt * 5))
    done
    echo "Could not read the author of #$1; release notes left as they are." >&2
    return 1
}
while read -r number; do
    author="$(pr_author "$number")" || exit 1
    add "$author"
done < <(git log --format='%s' "$range" | grep -v '^chore(main): release ' | grep -oE '\(#[0-9]+\)$' | tr -d '(#)' | sort -un)

# A co-author's address does not say whether the account is a Bot (Copilot commits with a
# noreply address and no [bot] suffix), so each login is looked up as a PR author's type is.
# A login with no account behind it is not credited; any other failed lookup stops the script.
coauthor_type() {
    local attempt out
    for attempt in 1 2 3; do
        if out="$(gh api "users/$1" --jq .type 2>&1)"; then
            printf '%s\n' "$out"
            return 0
        fi
        if [[ "$out" == *"HTTP 404"* ]]; then
            return 0
        fi
        sleep $((attempt * 5))
    done
    echo "Could not read the account of co-author $1; release notes left as they are." >&2
    return 1
}

# Co-authors with a GitHub noreply address name their login in it, in either form:
# <id>+<login>@users.noreply.github.com or the older <login>@users.noreply.github.com.
while read -r login; do
    [[ -z "$login" ]] && continue
    type="$(coauthor_type "$login")" || exit 1
    [[ -z "$type" || "$type" == "Bot" ]] && continue
    add "$login"
done < <(git log --format='%(trailers:key=Co-authored-by,valueonly)' "$range" \
    | grep -oE '<([0-9]+\+)?[A-Za-z0-9-]+@users\.noreply\.github\.com>' | sed -E 's/^<([0-9]+\+)?//; s/@.*//' | sort -u)

if [[ ${#logins[@]} -eq 0 ]]; then
    echo "No contributors found in ${range}; release notes left as they are."
    exit 0
fi

mentions=""
for i in "${!logins[@]}"; do
    login="@${logins[$i]}"
    if (( i == 0 )); then mentions="$login"
    elif (( i == ${#logins[@]} - 1 )); then mentions="$mentions and $login"
    else mentions="$mentions, $login"
    fi
done
section="${marker}"$'\n\n'"Thank you to everyone who contributed to this release: ${mentions}."

if [[ "$dry_run" == "--dry-run" ]]; then
    printf '%s\n' "$section"
    exit 0
fi

body="$(gh release view "$tag" --repo "$repo" --json body --jq .body)"
body="${body%%"${marker}"*}"
while [[ "$body" == *$'\n' || "$body" == *' ' ]]; do body="${body%?}"; done
notes="$(printf '%s\n\n%s\n' "$body" "$section")"

printf '%s' "$notes" | gh release edit "$tag" --repo "$repo" --notes-file -
echo "Credited ${#logins[@]} contributors on ${tag}."
