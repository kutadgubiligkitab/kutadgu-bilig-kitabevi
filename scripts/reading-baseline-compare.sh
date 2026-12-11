#!/bin/bash
# Runs every command of the `test:unit` chain on a BASELINE commit and on the working tree, and lists every difference in outcome.
# Usage: scripts/reading-baseline-compare.sh [baseline-ref]   (default 128ef75: the commit this feature branch started from)
# Needs a node_modules with wrangler (cd to a scratch dir, copy package.json + package-lock.json, `npm ci --ignore-scripts`, export NODE_MODULES=<that>/node_modules).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; BASE_REF="${1:-128ef75}"; NM="${NODE_MODULES:-$ROOT/node_modules}"
WT="$(mktemp -d)"; trap 'git -C "$ROOT" worktree remove --force "$WT" >/dev/null 2>&1; rm -rf "$WT"' EXIT
git -C "$ROOT" worktree add --detach "$WT" "$BASE_REF" >/dev/null 2>&1 || { echo "cannot create baseline worktree for $BASE_REF" >&2; exit 2; }
[[ -d "$NM" ]] && ln -s "$NM" "$WT/node_modules"
mapfile -t TESTS < <(node -e 'for (const c of require(process.argv[1]).scripts["test:unit"].split(" && ")) console.log(c)' "$ROOT/package.json")
run() { ( cd "$1" && timeout 180 bash -c "$2" >"$3" 2>&1; echo $? ); }
same=0; diff_n=0; both_fail=0; only_feature=0
printf '%-62s %-9s %-9s %s\n' "test" "baseline" "feature" "verdict"
for t in "${TESTS[@]}"; do
  name="${t#node scripts/}"; f="$ROOT/scripts/${name%% *}"
  b="$(mktemp)"; w="$(mktemp)"
  if [[ ! -e "$WT/scripts/${name%% *}" ]]; then rb="absent"; else rb="$(run "$WT" "$t" "$b")"; fi
  rw="$(run "$ROOT" "$t" "$w")"
  if [[ "$rb" == "absent" ]]; then only_feature=$((only_feature+1)); verdict="new in feature ($([[ $rw == 0 ]] && echo pass || echo FAIL))"; [[ $rw != 0 ]] && diff_n=$((diff_n+1))
  elif [[ "$rb" == "$rw" ]]; then
    if [[ "$rb" != 0 ]]; then
      if diff -q <(grep -E '^FAIL' "$b" | cut -c1-90 | sort) <(grep -E '^FAIL' "$w" | cut -c1-90 | sort) >/dev/null; then verdict="fails identically on both"; both_fail=$((both_fail+1)); else verdict="FAILS DIFFERENTLY"; diff_n=$((diff_n+1)); fi
    else same=$((same+1)); continue; fi
  else verdict="OUTCOME CHANGED"; diff_n=$((diff_n+1)); fi
  printf '%-62s %-9s %-9s %s\n' "${name%% *}" "$rb" "$rw" "$verdict"
  rm -f "$b" "$w"
done
echo "identical passes: $same | fail identically on both: $both_fail | new in feature: $only_feature | DIFFERENCES: $diff_n"
[[ $diff_n == 0 ]]
