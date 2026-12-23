#!/bin/sh
# Bring the rebuilt paper record up to date and print the count. Safe to run any time: it only adds windows.
#   sh daily.sh [FOLDER]      FOLDER keeps rebuilt.jsonl, rebuilt.csv and report.txt
set -e
cd "$(dirname "$0")"
OUT=${1:-/mnt/project-files/btc5m-recorder}; mkdir -p "$OUT"
export NODE_USE_ENV_PROXY=1 NODE_NO_WARNINGS=1
node rebuild.js --from 2026-12-22T11:25Z --out "$OUT/rebuilt.jsonl"
node report.js rebuilt "$OUT/rebuilt.jsonl" --csv "$OUT/rebuilt.csv" | tee "$OUT/report.txt"
