import sys
from collections import OrderedDict

lines = sys.stdin.read().strip().splitlines()
cap = int(lines[0].split()[0])
cache = OrderedDict()
out = []
for line in lines[1:]:
    p = line.split()
    if p[0] == "GET":
        out.append(str(cache[p[1]]) if p[1] in cache else "-1")
    else:
        k, v = p[1], int(p[2])
        if k in cache: del cache[k]
        cache[k] = v
        if len(cache) > cap:
            cache.popitem(last=False)
print("\n".join(out))
