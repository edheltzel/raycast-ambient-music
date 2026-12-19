import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { linkSync, lstatSync, mkdtempSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : ".");
const checkOnly = process.argv.includes("--check");

const RAY_SKIPS = [
  ".git",
  ".github",
  "node_modules",
  "raycast-env.d.ts",
  ".direnv",
  ".raycast-swift-build",
  ".swiftpm",
  "compiled_raycast_swift",
  "compiled_raycast_rust",
];

// What the Store extension may contain. Sources: developers.raycast.com/information/file-structure
// and /basics/prepare-an-extension-for-store.
const ALLOW = [
  /^package\.json$/,
  /^package-lock\.json$/,
  /^README\.md$/,
  /^CHANGELOG\.md$/,
  /^tsconfig\.json$/,
  /^\.prettierrc$/,
  /^\.gitignore$/,
  /^eslint\.config\.(m?js|cjs)$/,
  /^assets\/icon\.png$/,
  /^metadata\/[\w.-]+\.png$/,
  /^src\/(?:[\w.-]+\/)*[\w.-]+\.tsx?$/,
];

const REQUIRED = ["package.json", "package-lock.json", "README.md", "assets/icon.png", "src/host-files.ts"];

const REPO_ONLY = ["LICENSE", "todo.txt", "done.txt"];

function walk(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (RAY_SKIPS.includes(name)) continue;
    const path = join(dir, name);
    const rel = base ? base + "/" + name : name;
    const info = lstatSync(path);
    if (info.isDirectory()) out.push(...walk(path, rel));
    else if (info.isFile() || (info.isSymbolicLink() && safeIsFile(path))) out.push(rel);
  }
  return out;
}

function safeIsFile(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const files = walk(root).sort();
const aside = files.filter((f) => REPO_ONLY.includes(f));
const shipped = files.filter((f) => !REPO_ONLY.includes(f));
const stray = shipped.filter((f) => !ALLOW.some((re) => re.test(f)));
const missing = REQUIRED.filter((f) => !shipped.includes(f));

console.log("Files ray publish would copy to the Store (" + shipped.length + "):");
shipped.forEach((f) => console.log("  " + f));
if (aside.length) console.log("Repo-only files, moved aside while publishing: " + aside.join(", "));

if (stray.length || missing.length) {
  if (stray.length) console.error("\nNot allowed in the Store copy:\n  " + stray.join("\n  "));
  if (missing.length) console.error("\nMissing from the Store copy:\n  " + missing.join("\n  "));
  console.error("\nStore check failed. Nothing was published.");
  process.exit(1);
}
console.log("\nStore check passed.");
if (checkOnly) process.exit(0);

const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
const stash = mkdtempSync(join(tmpdir(), "ambient-music-publish-"));
const flagged = new Map<string, boolean>();
const moved: string[] = [];
let child: ChildProcess | null = null;
let cancelled: NodeJS.Signals | null = null;

function restore() {
  let failed = 0;
  for (let file = moved.pop(); file !== undefined; file = moved.pop()) {
    const from = join(stash, file);
    const to = join(root, file);
    try {
      linkSync(from, to);
      unlinkSync(from);
    } catch {
      failed++;
      console.error("Not restoring " + file + ". Your copy is at " + from);
    }
  }
  for (const [file, was] of flagged) {
    if (!was && git("update-index", "--no-skip-worktree", file).status !== 0) {
      failed++;
      console.error("Git still skips " + file + ". Run: git update-index --no-skip-worktree " + file);
    }
  }
  flagged.clear();
  return failed;
}

for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    cancelled = sig;
    if (child) child.kill(sig);
  });

let code = 1;
let restoreFailures = 0;
try {
  for (const file of aside) {
    flagged.set(file, /^[Ss] /.test(git("ls-files", "-v", "--", file).stdout));
    if (git("update-index", "--skip-worktree", file).status !== 0) throw new Error("git could not skip " + file);
    renameSync(join(root, file), join(stash, file));
    moved.push(file);
  }
  await new Promise<void>((done) => setTimeout(done, 50));
  if (!cancelled) {
    const publisher = spawn("npx", ["@raycast/api@latest", "publish"], { cwd: root, stdio: "inherit" });
    child = publisher;
    code = await new Promise<number>((done) => {
      publisher.on("error", () => done(1));
      publisher.on("close", (status) => done(status ?? 1));
    });
  }
} finally {
  restoreFailures = restore();
}
process.exit(cancelled ? 130 : code || (restoreFailures ? 2 : 0));
