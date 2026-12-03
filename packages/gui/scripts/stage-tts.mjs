/**
 * Stage the neural-voice native runtime for packaging (ADR 0042).
 *
 *   node scripts/stage-tts.mjs                 # this machine's platform
 *   node scripts/stage-tts.mjs --mac           # both macOS arches
 *   node scripts/stage-tts.mjs --win           # windows x64
 *   node scripts/stage-tts.mjs --linux         # linux x64 (the AppImage)
 *   node scripts/stage-tts.mjs --check         # report, stage nothing
 *
 * WHY A STAGING STEP. `sherpa-onnx-node` is the one NATIVE dependency the app
 * loads, and it cannot go through the normal path: electron-vite bundles
 * main's entire dependency graph into `out/main`, and a `.node` addon cannot
 * be bundled — the packaging invariant CI greps for ("no native refs in the
 * main bundle") depends on it never being imported there. So the worker
 * `require`s it by ABSOLUTE PATH at runtime, and this script puts a plain,
 * symlink-free copy where that path points: `<resources>/tts-runtime/`.
 *
 * A plain directory copy is also what makes it work at all in a packaged
 * app. pnpm's `node_modules` is a forest of symlinks into `.pnpm`;
 * electron-builder would either follow them into an unrelated tree or copy
 * the links themselves. And the addon finds its own platform package by
 * walking a SIBLING path (`../sherpa-onnx-<platform>-<arch>/sherpa-onnx.node`
 * — see the upstream `addon.js`), so the two packages must sit next to each
 * other as real directories. That is exactly the layout produced here.
 *
 * Cross-arch builds (an arm64 mac runner packaging the x64 app) need a
 * platform package pnpm refused to install — its `os`/`cpu` fields exclude
 * the host. Those are fetched on demand with `npm install --force` into a
 * build-local cache. Nothing is fetched when the package is already present.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { packageProblems, runtimeProblems } from "./tts-runtime.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const GUI_ROOT = resolve(HERE, "..");
const REPO_ROOT = resolve(GUI_ROOT, "../..");
const STAGE_DIR = join(GUI_ROOT, "tts-runtime");
const CACHE_DIR = join(GUI_ROOT, "node_modules", ".tts-fetch");

/** Pinned with the dependency in packages/gui/package.json. One exact
 *  version across every platform package — a mismatch between the JS wrapper
 *  and the addon is an unloadable module, not a graceful degrade. */
const VERSION = readPinnedVersion();

const argv = process.argv.slice(2);
const CHECK_ONLY = argv.includes("--check");

/** Platform packages to stage, as npm names. */
function targets() {
  if (argv.includes("--mac")) {
    return ["sherpa-onnx-darwin-arm64", "sherpa-onnx-darwin-x64"];
  }
  if (argv.includes("--win")) return ["sherpa-onnx-win-x64"];
  // Explicit, like --win/--mac (platform review 2026-09-23): the Linux build
  // used to stage "this machine's platform", so running it on the wrong host
  // packed a Windows or macOS addon into the AppImage and every gate passed.
  if (argv.includes("--linux")) return ["sherpa-onnx-linux-x64"];
  const map = {
    win32: `sherpa-onnx-win-${process.arch}`,
    darwin: `sherpa-onnx-darwin-${process.arch}`,
    linux: `sherpa-onnx-linux-${process.arch}`,
  };
  const name = map[process.platform];
  if (name === undefined) {
    fail(`unsupported platform ${process.platform}`);
  }
  return [name];
}

function readPinnedVersion() {
  const pj = JSON.parse(readFileSync(join(GUI_ROOT, "package.json"), "utf8"));
  const v = pj.dependencies?.["sherpa-onnx-node"];
  if (typeof v !== "string") {
    fail("packages/gui/package.json has no sherpa-onnx-node dependency");
  }
  // Exact pin expected (no ^ or ~): the addon and its wrapper must match.
  if (!/^\d+\.\d+\.\d+$/.test(v)) {
    fail(`sherpa-onnx-node must be pinned exactly, found "${v}"`);
  }
  return v;
}

function fail(msg) {
  console.error(`\n[stage-tts] ERROR: ${msg}\n`);
  process.exit(1);
}

/**
 * The real directory of an installed package, or null. Walks up from the GUI
 * package so both the workspace root and any nested `node_modules` are seen;
 * Only the exact pin is usable: the wrapper's optionalDependencies use ^,
 * so a frozen install can contain newer native packages than the wrapper.
 */
function findPackage(name) {
  const wrapper = join(GUI_ROOT, "node_modules", "sherpa-onnx-node");
  const roots = [
    join(CACHE_DIR, name, "node_modules", name),
    join(CACHE_DIR, "node_modules", name),
    join(GUI_ROOT, "node_modules", name),
    join(REPO_ROOT, "node_modules", name),
    ...(existsSync(wrapper)
      ? [join(dirname(realpathSync(wrapper)), name)]
      : []),
    join(
      REPO_ROOT,
      "node_modules",
      ".pnpm",
      `${name}@${VERSION}`,
      "node_modules",
      name,
    ),
  ];
  for (const root of roots) {
    const manifest = join(root, "package.json");
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    if (pkg.name === name && pkg.version === VERSION) return root;
    console.log(
      `[stage-tts] ignoring ${pkg.name}@${pkg.version}; need ${name}@${VERSION}`,
    );
  }
  return null;
}

/** Fetch a platform package npm refused to install here (cross-arch build). */
function fetchPackage(name) {
  console.log(`[stage-tts] fetching ${name}@${VERSION} (not installed here)`);
  // Separate prefixes prevent npm --no-save from pruning a previously fetched
  // architecture while staging both macOS packages in the same invocation.
  const prefix = join(CACHE_DIR, name);
  mkdirSync(prefix, { recursive: true });
  try {
    const args = [
      "install",
      "--global=false",
      "--force", // the package's own os/cpu fields exclude this host
      "--ignore-scripts",
      "--package-lock=false",
      "--no-save",
      "--no-audit",
      "--no-fund",
      "--prefix",
      prefix,
      `${name}@${VERSION}`,
    ];
    // execFileSync cannot execute npm.cmd directly on Windows (EINVAL).
    // Invoke npm's JS entry with Node instead; spaces need no shell quoting.
    const npmCli = [
      process.env.npm_execpath,
      join(
        dirname(process.execPath),
        "node_modules",
        "npm",
        "bin",
        "npm-cli.js",
      ),
      resolve(
        dirname(process.execPath),
        "../lib/node_modules/npm/bin/npm-cli.js",
      ),
    ].find((path) => path?.endsWith("npm-cli.js") && existsSync(path));
    if (npmCli !== undefined) {
      execFileSync(process.execPath, [npmCli, ...args], { stdio: "inherit" });
    } else if (process.platform !== "win32") {
      execFileSync("npm", args, { stdio: "inherit" });
    } else {
      throw new Error(
        "cannot locate npm-cli.js beside Node; install Node with npm",
      );
    }
  } catch (err) {
    fail(`could not fetch ${name}@${VERSION}: ${err.message}`);
  }
  const dir = findPackage(name);
  if (dir === null)
    fail(`fetched ${name} but cannot find it under ${CACHE_DIR}`);
  return dir;
}

function verifyPackage(name, dir) {
  const problems = packageProblems(name, dir, VERSION);
  if (problems.length > 0) fail(problems.join("\n  - "));
}

function bytes(dir) {
  let total = 0;
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else total += statSync(p).size;
    }
  };
  walk(dir);
  return total;
}

// ── run ─────────────────────────────────────────────────────────────────────

const wanted = ["sherpa-onnx-node", ...targets()];

if (CHECK_ONLY) {
  let missing = 0;
  for (const name of wanted) {
    const dir = findPackage(name);
    console.log(`[stage-tts] ${name}: ${dir ?? "MISSING"}`);
    if (dir === null) missing += 1;
    else verifyPackage(name, dir);
  }
  const staged = existsSync(STAGE_DIR);
  console.log(
    `[stage-tts] staged: ${staged ? `${(bytes(STAGE_DIR) / 1e6).toFixed(1)} MB at ${STAGE_DIR}` : "no"}`,
  );
  process.exit(missing > 0 ? 1 : 0);
}

// Resolve and verify every source before replacing an existing stage. A failed
// download must not destroy the last complete runtime on the shared tree.
const sources = [];
for (const name of wanted) {
  let dir = findPackage(name);
  if (dir === null) {
    if (name === "sherpa-onnx-node") {
      fail(
        "sherpa-onnx-node is not installed — run pnpm install from the repo root",
      );
    }
    dir = fetchPackage(name);
  }
  verifyPackage(name, dir);
  sources.push({ name, dir });
}

rmSync(STAGE_DIR, { recursive: true, force: true });
mkdirSync(STAGE_DIR, { recursive: true });
for (const { name, dir } of sources) {
  // `dereference` is the point: pnpm hands back symlinks, and the packaged
  // app must contain real files.
  cpSync(dir, join(STAGE_DIR, name), {
    recursive: true,
    dereference: true,
    // Skip a NESTED node_modules — pnpm puts the platform package there as a
    // symlink back into the store, and each package is staged in its own
    // right, side by side, which is the layout the addon's sibling lookup
    // expects. Judged on the path RELATIVE to the package: every source path
    // is itself under a node_modules, so an absolute-path test excludes
    // everything (it did, silently, and staged an empty tree).
    filter: (src) => {
      const rel = relative(dir, src);
      return rel === "" || !rel.split(sep).includes("node_modules");
    },
  });
  console.log(`[stage-tts] staged ${name} from ${dir}`);
}

const problems = runtimeProblems(STAGE_DIR, VERSION, wanted.slice(1));
if (problems.length > 0) fail(problems.join("\n  - "));
console.log(
  `[stage-tts] OK — ${(bytes(STAGE_DIR) / 1e6).toFixed(1)} MB in ${STAGE_DIR}`,
);
