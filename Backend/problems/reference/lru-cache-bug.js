const fs = require('fs');
const lines = fs.readFileSync(0, 'utf8').trim().split(/\r?\n/);
const [cap] = lines[0].trim().split(/\s+/).map(Number);
const cache = new Map();
const out = [];

for (let i = 1; i < lines.length; i++) {
  const parts = lines[i].trim().split(/\s+/);
  if (parts[0] === 'GET') {
    const k = parts[1];
    if (!cache.has(k)) {
      out.push('-1');
    } else {
      const v = cache.get(k);
      cache.delete(k);
      cache.set(k, v);
      out.push(String(v));
    }
  } else {
    const k = parts[1], v = Number(parts[2]);
    if (cache.has(k)) cache.delete(k);
    cache.set(k, v);
    if (cache.size > cap) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
  }
}
console.log(out.join('\n'));
