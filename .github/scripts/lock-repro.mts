import { build } from "esbuild";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
    "export const LaunchType = { Background: 0, UserInitiated: 1 };" +
    "export const showToast = async () => {};" +
    "export const Toast = { Style: { Failure: 0 } };",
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
  'import { writeState, setVolume, setFavorite, locked } from "' +
    bundle +
    '";' +
    "const [, , op] = process.argv;" +
    'try { if (op === "play") writeState({ playing: true }); if (op === "stop") writeState({ playing: false }); if (op === "volume") setVolume(55); if (op === "favA") setFavorite("deep-drift", true); if (op === "favB") setFavorite("star-cruise", true); if (op === "volume61") setVolume(61); if (op === "hold") locked(() => { console.log("held"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); }); console.log(op + " ok"); }' +
    'catch (e) { console.log(op + " failed: " + e.message); }',
);

const env = { ...process.env, SUPPORT: support };
const run = (op: string) =>
  new Promise<string>((done) => {
    let out = "";
    const c = spawn("node", [worker, op], { env });
    c.stdout.on("data", (d) => (out += d));
    c.on("close", () => done(out.trim()));
  });
const hold = () =>
  new Promise<ChildProcess>((done) => {
    const c = spawn("node", [worker, "hold"], { env, stdio: ["ignore", "pipe", "ignore"] });
    c.stdout.on("data", (d) => String(d).includes("held") && done(c));
  });
const helpers = () =>
  spawnSync("pgrep", ["-f", join(support, "host.js")], { encoding: "utf8" })
    .stdout.trim()
    .split("\n")
    .filter(Boolean);
const sleep = (s: number) => new Promise<void>((r) => setTimeout(r, s * 1000));

let failed = false;
const check = (label: string, ok: boolean, detail?: string) => {
  console.log((ok ? "PASS " : "FAIL ") + label + (detail ? ": " + detail : ""));
  if (!ok) failed = true;
};

const plays = await Promise.all([run("play"), run("play"), run("play"), run("play")]);
await sleep(1);
check(
  "4 simultaneous Plays all succeed and leave one helper",
  plays.every((p) => p === "play ok") && helpers().length === 1,
  plays.join(", ") + "; helpers=" + helpers().length,
);

const raced = await Promise.all([run("stop"), run("volume"), run("volume"), run("stop")]);
await sleep(8);
const stored = JSON.parse(readFileSync(join(support, "state.json"), "utf8"));
const player = JSON.parse(readFileSync(join(support, "player.json"), "utf8"));
check(
  "Stop racing Volume leaves playing=false in the player file",
  player.playing === false,
  "playing=" + player.playing,
);
check(
  "all four racing commands succeed and the volume is saved",
  raced.join() === "stop ok,volume ok,volume ok,stop ok" && stored.volume === 55 && player.volume === 55,
  raced.join(", ") + "; volume=" + stored.volume,
);
const favs = await Promise.all([run("favA"), run("favB")]);
const keptFavs = JSON.parse(readFileSync(join(support, "state.json"), "utf8")).favs;
check(
  "two simultaneous favorites are both kept",
  favs.join() === "favA ok,favB ok" && keptFavs.length === 2,
  "favs=" + keptFavs.join(","),
);
check("helper is gone after the race", helpers().length === 0, "helpers=" + helpers().length);

const holder = await hold();
holder.kill("SIGKILL");
const began = Date.now();
const afterCrash = await run("volume61");
const volume = JSON.parse(readFileSync(join(support, "state.json"), "utf8")).volume;
check(
  "a lock held by a killed process is free at once",
  afterCrash === "volume61 ok" && volume === 61 && Date.now() - began < 1500,
  afterCrash + ", volume=" + volume + " in " + (Date.now() - began) + "ms",
);

const blocker = await hold();
const waited = Date.now();
const busy = await run("volume");
blocker.kill("SIGKILL");
check(
  "a live holder makes others wait, then fail with a message",
  /failed: Another Ambient Music command is busy/.test(busy) && Date.now() - waited > 2500,
  busy + " after " + (Date.now() - waited) + "ms",
);

spawnSync("pkill", ["-f", join(support, "host.js")]);
process.exit(failed ? 1 : 0);
