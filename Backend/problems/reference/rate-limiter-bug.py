import sys
from collections import deque

lines = sys.stdin.read().strip().splitlines()
K, W = map(int, lines[0].split())
timestamps = list(map(int, lines[1].split())) if len(lines) > 1 else []

q = deque()
out = []
for t in timestamps:
    while q and q[0] <= t - W:
        q.popleft()
    if len(q) < K:
        q.append(t)
        out.append("true")
    else:
        out.append("false")
print(" ".join(out))
