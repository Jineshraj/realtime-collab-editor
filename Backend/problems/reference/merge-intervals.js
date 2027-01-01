const fs = require('fs');
const lines = fs.readFileSync(0, 'utf8').trim().split(/\r?\n/);
const n = Number(lines[0]);
const intervals = [];
for (let i = 1; i <= n; i++) {
  intervals.push(lines[i].trim().split(/\s+/).map(Number));
}
intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const out = [intervals[0]];
for (let i = 1; i < intervals.length; i++) {
  const last = out[out.length - 1];
  if (intervals[i][0] <= last[1]) {
    last[1] = Math.max(last[1], intervals[i][1]);
  } else {
    out.push(intervals[i]);
  }
}
console.log(out.map(x => x.join(' ')).join('\n'));
