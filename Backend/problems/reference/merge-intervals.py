import sys
lines = sys.stdin.read().strip().splitlines()
n = int(lines[0])
intervals = sorted(list(map(int, lines[i].split())) for i in range(1, n + 1))
out = [intervals[0]]
for s, e in intervals[1:]:
    if s <= out[-1][1]: out[-1][1] = max(out[-1][1], e)
    else: out.append([s, e])
print("\n".join(f"{a} {b}" for a, b in out))
