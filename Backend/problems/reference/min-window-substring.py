import sys
from collections import Counter
lines = sys.stdin.read().strip().splitlines()
S, T = lines[0], lines[1]
need = Counter(T)
have = {}
formed, req, l, best = 0, len(need), 0, None
for r, c in enumerate(S):
    have[c] = have.get(c, 0) + 1
    if c in need and have[c] == need[c]: formed += 1
    while formed == req:
        if best is None or r - l + 1 < len(best): best = S[l:r+1]
        lc = S[l]; l += 1
        have[lc] -= 1
        if lc in need and have[lc] < need[lc]: formed -= 1
print(best if best is not None else "NONE")
