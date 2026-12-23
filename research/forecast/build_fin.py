# Official final price per window from the per-window data files (/tmp/iw/data/*.jsonl) -> /tmp/sc/fin.json
import re, json
out = {}
for f in ['aug_a1', 'aug_a2', 'aug_a3', 'aug_a4', 'hold_all', 'test_oct', 'test_nov', 'train']:
    for line in open(f'/tmp/iw/data/{f}.jsonl'):
        m = re.match(r'\{"w":(\d+),"up":(\d),"ptb":([0-9.eE+-]+|null),"fin":([0-9.eE+-]+|null)', line[:200])
        if m and m.group(4) != 'null': out[int(m.group(1))] = float(m.group(4))
json.dump(out, open('/tmp/sc/fin.json', 'w')); print(len(out))
