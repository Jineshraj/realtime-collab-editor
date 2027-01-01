import { createRequire } from "node:module";
import { createServer } from "node:http";
import { createReadStream } from "node:fs";

// The pinned Piston installer accepts an HTTP URL. Serve only the cached
// archives on the build step's isolated loopback and let Piston recheck them.
const require = createRequire("/piston_api/package.json");
require("nocamel");
const Package = require("./src/package");
const packages = require("./runtimes.json");
const files = new Map(Object.entries(packages).map(([key, pkg]) => [
  "/" + key, `/archives/${pkg.package}-${pkg.version}.pkg.tar.gz`,
]));
const server = createServer((req, res) => {
  if (!files.has(req.url)) return res.writeHead(404).end();
  const stream = createReadStream(files.get(req.url));
  stream.on("error", () => res.writeHead(404).end());
  stream.pipe(res);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  for (const [key, pkg] of Object.entries(packages)) {
    const download = `http://127.0.0.1:${server.address().port}/${key}`;
    await new Package({ ...pkg, language: pkg.package, download }).install();
  }
} finally {
  server.close();
}
