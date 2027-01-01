import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Ephemeral test credentials. No change to the OS trust store.
export function localhostTLS() {
  const gitSSL = "C:/Program Files/Git/usr/bin/openssl.exe";
  const dir = mkdtempSync(join(tmpdir(), "bench-tls-"));
  const key = join(dir, "server.key"), cert = join(dir, "server.pem");
  try {
    execFileSync(existsSync(gitSSL) ? gitSSL : "openssl", [
      "req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
      "-addext","subjectAltName=IP:127.0.0.1,DNS:localhost,DNS:gateway","-keyout",key,"-out",cert,
    ], { windowsHide:true, stdio:"pipe" });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    for (const file of [key,cert]) if (existsSync(file)) unlinkSync(file);
    rmdirSync(dir);
  }
}
