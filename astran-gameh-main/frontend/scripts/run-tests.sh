#!/bin/sh
# Ruleaza toate testele .test.mts (rezolva aliasul @/). Din frontend/: sh scripts/run-tests.sh
fail=0; n=0
for f in $(find src -name '*.test.mts'); do
  n=$((n+1)); node --experimental-transform-types --import ./scripts/ts-alias-loader.mjs "$f" >/dev/null 2>&1 || { echo "FAIL $f"; fail=$((fail+1)); }
done
echo "teste: $n, esuate: $fail"; exit $fail
