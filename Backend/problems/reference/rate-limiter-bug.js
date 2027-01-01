const fs = require('fs');
const lines = fs.readFileSync(0, 'utf8').trim().split(/\r?\n/);
const [K, W] = lines[0].trim().split(/\s+/).map(Number);
const timestamps = lines[1] ? lines[1].trim().split(/\s+/).map(Number) : [];

const q = [];
let head = 0;
const out = [];
for (const t of timestamps) {
  while (head < q.length && q[head] <= t - W) {
    head++;
  }
  if (q.length - head < K) {
    q.push(t);
    out.push('true');
  } else {
    out.push('false');
  }
}
console.log(out.join(' '));
