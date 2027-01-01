import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import runtimes from "./runtimes.json" with { type: "json" };

const cache = new URL("./packages/", import.meta.url);
await mkdir(cache, { recursive: true });

async function checksum(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

for (const runtime of Object.values(runtimes)) {
  const filename = `${runtime.package}-${runtime.version}.pkg.tar.gz`;
  const file = new URL(filename, cache);
  if (await checksum(file).catch(() => null) === runtime.checksum) continue;
  const tmp = new URL(filename + ".part", cache);
  console.log("Fetching", filename);
  const response = await fetch(`https://github.com/engineer-man/piston/releases/download/pkgs/${filename}`, {
    signal: AbortSignal.timeout(600000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${filename}`);
  await pipeline(response.body, createWriteStream(tmp));
  if (await checksum(tmp) !== runtime.checksum) throw new Error(`Checksum mismatch for ${filename}`);
  await rename(tmp, file);
  console.log("Verified", filename);
}
