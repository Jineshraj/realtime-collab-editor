const fs = require('fs');
const lines = fs.readFileSync(0, 'utf8').trim().split(/\r?\n/);
const S = lines[0] || '';
const T = lines[1] || '';
const need = new Map();
for (const c of T) need.set(c, (need.get(c) || 0) + 1);
let formed = 0, req = need.size, l = 0, bestStart = -1, bestLen = Infinity;
const win = new Map();
for (let r = 0; r < S.length; r++) {
  const c = S[r];
  win.set(c, (win.get(c) || 0) + 1);
  if (need.has(c) && win.get(c) === need.get(c)) formed++;
  while (formed === req) {
    if (r - l + 1 < bestLen) { bestLen = r - l + 1; bestStart = l; }
    const lc = S[l++];
    win.set(lc, win.get(lc) - 1);
    if (need.has(lc) && win.get(lc) < need.get(lc)) formed--;
  }
}
console.log(bestStart === -1 ? 'NONE' : S.slice(bestStart, bestStart + bestLen));
