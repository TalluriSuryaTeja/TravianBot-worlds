#!/usr/bin/env bash
# Uploads the files collect.mjs listed in <work>/changed.txt to their releases,
# creating a release the first time its tag is used. Needs gh, GH_TOKEN and
# GITHUB_REPOSITORY (both set in Actions).
#
#   scripts/save-releases.sh <work dir>
#
# Each changed.txt line is "<release tag> <path under work>".
#
# A file is never deleted before its replacement is up: each one is uploaded as
# "<name>.new", then the old one is deleted and the new one renamed. A run that
# stops in between leaves "<name>.new", which collect.mjs reads when <name> is gone.
set -euo pipefail

work="${1:?usage: save-releases.sh <work dir>}"
repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY not set}"
list="$work/changed.txt"
[ -s "$list" ] || { echo "nothing to upload"; exit 0; }

declare -A files
while read -r tag rel; do
  [ -n "$tag" ] || continue
  files[$tag]+="$work/$rel"$'\n'
done < "$list"

# "name<TAB>id" for every file of a release.
assets_of() {
  gh api --paginate "repos/$repo/releases/$1/assets?per_page=100" --jq '.[] | "\(.name)\t\(.id)"'
}

for tag in "${!files[@]}"; do
  if ! gh release view "$tag" > /dev/null 2>&1; then
    case "$tag" in
      state) notes="Each world's latest state and the world list. Replaced every run." ;;
      history-*) notes="One file per world: every archived day of ${tag#history-}, oldest first." ;;
      *) notes="" ;;
    esac
    gh release create "$tag" --title "$tag" --notes "$notes" --latest=false
  fi
  rid=$(gh api "repos/$repo/releases/tags/$tag" --jq .id)

  staged=$(mktemp -d)
  while read -r p; do
    [ -n "$p" ] && cp "$p" "$staged/$(basename "$p").new"
  done <<< "${files[$tag]}"
  count=$(find "$staged" -type f | wc -l)
  echo "$tag: $count file(s)"
  # --clobber here only replaces a stale .new left by a run that stopped.
  gh release upload "$tag" "$staged"/*.new --clobber

  before=$(assets_of "$rid")
  for f in "$staged"/*.new; do
    name=$(basename "$f" .new)
    new_id=$(awk -F'\t' -v n="$name.new" '$1 == n { print $2 }' <<< "$before")
    old_id=$(awk -F'\t' -v n="$name" '$1 == n { print $2 }' <<< "$before")
    [ -n "$new_id" ] || { echo "upload of $name.new not found in $tag" >&2; exit 1; }
    [ -z "$old_id" ] || gh api -X DELETE "repos/$repo/releases/assets/$old_id"
    gh api -X PATCH "repos/$repo/releases/assets/$new_id" -f name="$name" > /dev/null
  done
  rm -rf "$staged"
done
