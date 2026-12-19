import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mode = process.argv[2] || "lease";
const leaseSeconds = Number(process.argv[3]) || 150;
const ts = readFileSync(new URL("../../src/host-files.ts", import.meta.url), "utf8");
const grab = (name) => {
  const m = ts.match(new RegExp("export const " + name + " = `([\\s\\S]*?)`;"));
  if (!m) throw new Error("cannot read " + name);
  return m[1];
};

const dir = mkdtempSync(join(tmpdir(), "ambient-repro-"));
const hostFile = join(dir, "host.js");
const pageFile = join(dir, "player.html");
writeFileSync(hostFile, grab("HOST_JS"));
writeFileSync(pageFile, grab("PLAYER_HTML"));
const style = { id: "repro", scale: "0 2 4", prog: "0", wave: "sine", chord: 4, beat: 0.5, root: 40 };
const player = (playing) =>
  writeFileSync(
    join(dir, "player.json"),
    JSON.stringify({ playing, style, volume: 0, quality: "light", crew: 0, chime: { n: 0, k: 0 } }),
  );
const lease = () => writeFileSync(join(dir, "lease"), String(Date.now()));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pg = () => spawnSync("pgrep", ["-fl", hostFile], { encoding: "utf8" }).stdout.trim() || "(none)";
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

player(true);
lease();
const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", hostFile, dir, pageFile, String(leaseSeconds)], {
  stdio: "ignore",
});
const started = Date.now();
await sleep(3);
console.log("mode=" + mode + " lease=" + leaseSeconds + "s");
console.log("pgrep after start:  " + pg());
if (!alive(child.pid)) throw new Error("helper did not start");

if (mode === "stop") {
  player(false);
  while (alive(child.pid) && Date.now() - started < 30000) await sleep(0.5);
  console.log("exited " + ((Date.now() - started) / 1000).toFixed(1) + "s after start (stop written at 3s)");
} else {
  if (mode === "renew") {
    const until = Date.now() + leaseSeconds * 2.5 * 1000;
    while (Date.now() < until) {
      lease();
      await sleep(leaseSeconds / 4);
      if (!alive(child.pid)) throw new Error("helper exited while the lease was renewed");
    }
    console.log("alive after " + ((Date.now() - started) / 1000).toFixed(0) + "s of renewing: " + pg());
    console.log("renewing stopped");
  }
  const quit = Date.now();
  while (alive(child.pid) && Date.now() - quit < (leaseSeconds + 30) * 1000) await sleep(1);
  console.log("exited " + ((Date.now() - quit) / 1000).toFixed(1) + "s after the last lease write");
}
console.log("pgrep after exit:   " + pg());
process.exit(alive(child.pid) ? 1 : 0);
