const fs = require('fs');
const lines = fs.readFileSync(0, 'utf8').trim().split(/\r?\n/);
const T = Number(lines[0]);
const out = [];

for (let i = 1; i <= T; i++) {
  let [h, m, step] = lines[i].trim().split(/\s+/).map(Number);
  let nextM = (Math.floor(m / step) + 1) * step;
  let nextH = h;
  if (nextM >= 60) {
    nextM = 0;
    nextH += 1;
    // Still buggy: missing % 24 day rollover
  }
  out.push(String(nextH).padStart(2, '0') + ':' + String(nextM).padStart(2, '0'));
}
console.log(out.join('\n'));
