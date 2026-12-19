import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, renameSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : ".");
const checkOnly = process.argv.includes("--check");

// ray publish copies the whole extension folder, skipping only these names at every level.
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

// Tracked in the GitHub repo but never part of the Store copy. They are moved aside while publishing.
const REPO_ONLY = ["LICENSE", "todo.txt", "done.txt"];

function walk(dir, base = "") {
  const out = [];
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

function safeIsFile(path) {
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

const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
const stash = mkdtempSync(join(tmpdir(), "ambient-music-publish-"));
const moved = [];

function restore() {
  while (moved.length) {
    const { file, flagged } = moved.pop();
    const from = join(stash, file);
    if (existsSync(join(root, file))) {
      console.error("Not restoring " + file + ": a new one exists. Your copy is at " + from);
      if (!flagged) git("update-index", "--no-skip-worktree", file);
      continue;
    }
    renameSync(from, join(root, file));
    if (!flagged) git("update-index", "--no-skip-worktree", file);
  }
}

let code = 1;
try {
  for (const file of aside) {
    const flagged = git("ls-files", "-v", "--", file).stdout.startsWith("S ");
    moved.push({ file, flagged });
    if (git("update-index", "--skip-worktree", file).status !== 0) throw new Error("git could not skip " + file);
    renameSync(join(root, file), join(stash, file));
  }
  const child = spawn("npx", ["@raycast/api@latest", "publish"], { cwd: root, stdio: "inherit" });
  const forward = (sig) => () => child.kill(sig);
  process.on("SIGINT", forward("SIGINT"));
  process.on("SIGTERM", forward("SIGTERM"));
  code = await new Promise((done) => {
    child.on("error", () => done(1));
    child.on("close", (status) => done(status ?? 1));
  });
} finally {
  restore();
}
process.exit(code);
