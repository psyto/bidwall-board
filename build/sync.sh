#!/bin/sh
# Copies the recorder's rows from the day of the last minute in data/widths.json up to today
# (UTC) into .rows/. With no data/widths.json, copies everything.
#   BIDWALL_BUCKET=... sh build/sync.sh
set -eu
: "${BIDWALL_BUCKET:?set BIDWALL_BUCKET}"
mkdir -p .rows
if [ -f data/widths.json ]; then
  last=$(node -e 'const m=require("./data/widths.json");process.stdout.write(m.at(-1).at.slice(0,10))')
  today=$(date -u +%Y-%m-%d)
  d=$last
  while :; do
    aws s3 sync "s3://$BIDWALL_BUCKET/rows/$d" ".rows/$d" --exclude '*' --include '*.json' --quiet
    [ "$d" = "$today" ] && break
    d=$(node -e 'const d=new Date(process.argv[1]+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+1);process.stdout.write(d.toISOString().slice(0,10))' "$d")
  done
else
  aws s3 sync "s3://$BIDWALL_BUCKET/rows" .rows --exclude '*' --include '*.json' --quiet
fi
find .rows -name '*.json' | wc -l | xargs echo rows in .rows:
