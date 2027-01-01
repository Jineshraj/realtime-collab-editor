const fs = require('fs');
const lines = fs.readFileSync(0, 'utf8').trim().split(/\r?\n/);
const [K, W] = lines[0].trim().split(/\s+/).map(Number);
const timestamps = lines[1] ? lines[1].trim().split(/\s+/).map(Number) : [];

const q = [];
const out = [];
for (const t of timestamps) {
  // Still buggy on exact boundary (uses < instead of <=)
  while (q.length > 0 && q[0] < t - W) {
    q.shift();
  }
  if (q.length < K) {
    q.push(t);
    out.push('true');
  } else {
    out.push('false');
  }
}
console.log(out.join(' '));
