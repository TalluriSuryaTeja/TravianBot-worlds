#!/usr/bin/env bash
# GitHub turns scheduled workflows off after 60 days without a commit. The data
# goes to releases, not commits, so after 45 quiet days this pushes an empty one.
set -euo pipefail

last=$(git log -1 --format=%ct)
age_days=$(( ( $(date +%s) - last ) / 86400 ))
if [ "$age_days" -lt 45 ]; then
  echo "last commit $age_days day(s) ago: no keepalive needed"
  exit 0
fi
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git commit --allow-empty -m "keepalive: $age_days days since the last commit"
git push
