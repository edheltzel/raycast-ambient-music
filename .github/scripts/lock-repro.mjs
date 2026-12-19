import { build } from "esbuild";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "ambient-lock-"));
const stub = join(work, "raycast-stub.js");
writeFileSync(
  stub,
  'export const environment = { supportPath: process.env.SUPPORT, assetsPath: "" };' +
    "export const getPreferenceValues = () => ({});" +
    "export const launchCommand = async () => {};" +
    "export const LaunchType = { Background: 0, UserInitiated: 1 };",
);
const bundle = join(work, "lib.mjs");
await build({
  entryPoints: [join(root, "src/lib.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: bundle,
  alias: { "@raycast/api": stub },
  logLevel: "error",
});
const support = join(work, "support");
const worker = join(work, "worker.mjs");
writeFileSync(
  worker,
  'import { writeState, setVolume } from "' +
    bundle +
    '";' +
    "const [, , op] = process.argv;" +
    'try { if (op === "play") writeState({ playing: true }); if (op === "stop") writeState({ playing: false }); if (op === "volume") setVolume(55); console.log(op + " ok"); }' +
    'catch (e) { console.log(op + " failed: " + e.message); }',
);

const env = { ...process.env, SUPPORT: support };
const run = (op) =>
  new Promise((done) => {
    let out = "";
    const c = spawn("node", [worker, op], { env });
    c.stdout.on("data", (d) => (out += d));
    c.on("close", () => done(out.trim()));
  });
const helpers = () =>
  spawnSync("pgrep", ["-f", join(support, "host.js")], { encoding: "utf8" })
    .stdout.trim()
    .split("\n")
    .filter(Boolean);
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

let failed = false;
const check = (label, ok, detail) => {
  console.log((ok ? "PASS " : "FAIL ") + label + (detail ? ": " + detail : ""));
  if (!ok) failed = true;
};

const plays = await Promise.all([run("play"), run("play"), run("play"), run("play")]);
await sleep(1);
check(
  "4 simultaneous Plays leave one helper",
  helpers().length === 1,
  plays.join(", ") + "; helpers=" + helpers().length,
);

await Promise.all([run("stop"), run("volume"), run("volume"), run("stop")]);
await sleep(8);
const player = JSON.parse(readFileSync(join(support, "player.json"), "utf8"));
check(
  "Stop racing Volume leaves playing=false in the player file",
  player.playing === false,
  "playing=" + player.playing,
);
check("helper is gone after the race", helpers().length === 0, "helpers=" + helpers().length);

mkdirSync(join(support, "lock"), { recursive: true });
writeFileSync(join(support, "lock", "owner"), "999999:dead");
const began = Date.now();
const afterCrash = await run("volume");
check(
  "a lock left by a dead process is taken at once",
  afterCrash === "volume ok" &&
    JSON.parse(readFileSync(join(support, "state.json"), "utf8")).volume === 55 &&
    Date.now() - began < 1500,
  afterCrash + " in " + (Date.now() - began) + "ms",
);

spawnSync("pkill", ["-f", join(support, "host.js")]);
process.exit(failed ? 1 : 0);
