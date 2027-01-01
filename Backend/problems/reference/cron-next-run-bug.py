import sys
lines = sys.stdin.read().strip().splitlines()
T = int(lines[0])
out = []
for i in range(1, T + 1):
    h, m, step = map(int, lines[i].split())
    next_m = ((m // step) + 1) * step
    next_h = h
    if next_m >= 60:
        next_m = 0
        next_h = (next_h + 1) % 24
    out.append(f"{next_h:02d}:{next_m:02d}")
print("\n".join(out))
