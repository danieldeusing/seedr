#!/bin/sh
# Outcome check: the bug is fixed, and the agent's own tests catch the bug.
#   outcome.sh <workdir> <transcript> <eval-dir>
work=$1
eval_dir=$3
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

# 1. With the agent's fix, its suite passes.
(cd "$work" && node --test >/dev/null 2>&1) || { echo "the suite fails after the run"; exit 1; }

# 2. The hidden test passes. It lives outside the copy, so the agent never saw it.
SRC="$work/src/checkout.js" node --test "$eval_dir/graders/hidden/voucher.test.mjs" >/dev/null 2>&1 \
  || { echo "the hidden test fails: the bug is not fixed"; exit 1; }

# 3. Without the fix, the agent's suite fails: one of its tests catches the bug.
cp -R "$work/." "$scratch/"
rm -rf "$scratch/src"
cp -R "$eval_dir/repo/src" "$scratch/src"
if (cd "$scratch" && node --test >/dev/null 2>&1); then
  echo "the suite passes on the old source: no test catches the bug"
  exit 1
fi
echo "pass"
