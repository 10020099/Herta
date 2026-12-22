import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  packageProblems,
  runtimeProblems,
  WINDOWS_NATIVE_FILES,
  WINDOWS_RUNTIME,
} from "./tts-runtime.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const VERSION = "1.13.6";

function put(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

function nativePackage(directory, version = VERSION, name = WINDOWS_RUNTIME) {
  put(join(directory, "package.json"), JSON.stringify({ name, version }));
  const pe = Buffer.alloc(128);
  pe.write("MZ");
  pe.writeUInt32LE(64, 0x3c);
  pe.write("PE\0\0", 64);
  pe.writeUInt16LE(0x8664, 68);
  for (const file of WINDOWS_NATIVE_FILES) put(join(directory, file), pe);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "herta tts packaging "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const gui = join(root, "packages", "gui");
  const scripts = join(gui, "scripts");
  mkdirSync(scripts, { recursive: true });
  for (const name of [
    "stage-tts.mjs",
    "check-tts-payload.mjs",
    "check-win-tts-package.mjs",
    "tts-runtime.mjs",
  ]) {
    cpSync(join(HERE, name), join(scripts, name));
  }
  put(
    join(gui, "package.json"),
    JSON.stringify({
      type: "module",
      dependencies: { "sherpa-onnx-node": VERSION },
    }),
  );
  cpSync(
    join(HERE, "..", "electron-builder.yml"),
    join(gui, "electron-builder.yml"),
  );
  const wrapper = join(
    root,
    "node_modules",
    ".pnpm",
    `sherpa-onnx-node@${VERSION}`,
    "node_modules",
    "sherpa-onnx-node",
  );
  put(
    join(wrapper, "package.json"),
    JSON.stringify({ name: "sherpa-onnx-node", version: VERSION }),
  );
  put(
    join(wrapper, "sherpa-onnx.js"),
    "module.exports = { OfflineTts: class OfflineTts {} };\n",
  );
  for (const file of [
    "addon.js",
    "addon-static-import.js",
    "non-streaming-tts.js",
  ])
    put(join(wrapper, file), "// fixture\n");
  mkdirSync(join(gui, "node_modules"), { recursive: true });
  symlinkSync(
    wrapper,
    join(gui, "node_modules", "sherpa-onnx-node"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const exact = join(root, "native-exact");
  nativePackage(exact);
  const npmCli = join(root, "tools with spaces", "npm-cli.js");
  // A completely local npm double: exercises the actual child-process path on
  // Linux and Windows, including spaces, without network or lifecycle scripts.
  put(
    npmCli,
    `
    const fs = require('node:fs');
    const path = require('node:path');
    const root = path.dirname(__dirname);
    const args = process.argv.slice(2);
    fs.writeFileSync(path.join(root, 'npm-args.json'), JSON.stringify(args));
    if (fs.existsSync(path.join(root, 'fail-fetch'))) process.exit(9);
    const prefix = args[args.indexOf('--prefix') + 1];
    const name = args.at(-1).split('@')[0];
    fs.cpSync(path.join(root, 'native-exact'), path.join(prefix, 'node_modules', name), { recursive: true });
    const manifest = path.join(prefix, 'node_modules', name, 'package.json');
    fs.writeFileSync(manifest, JSON.stringify({ name, version: '${VERSION}' }));
  `,
  );
  // Synthetic PE headers exercise structural checks; only this fixture's child
  // processes replace native loading, so these offline tests also run on Windows.
  const preload = join(root, "native-fixture.cjs");
  put(
    preload,
    `
    require.extensions['.node'] = (module, filename) => {
      require('node:fs').writeFileSync(${JSON.stringify(join(root, "loaded-native"))}, filename);
      module.exports = { createOfflineTts() {} };
    };
  `,
  );
  function run(script, ...args) {
    const result = spawnSync(
      process.execPath,
      [join(scripts, script), ...args],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 15_000,
        env: {
          ...process.env,
          npm_execpath: npmCli,
          npm_config_offline: "true",
          NODE_OPTIONS: `--require ${JSON.stringify(preload)}`,
        },
      },
    );
    return {
      ...result,
      output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    };
  }
  const stage = join(gui, "tts-runtime");
  function installed(version = VERSION, name = WINDOWS_RUNTIME) {
    const directory = join(
      root,
      "node_modules",
      ".pnpm",
      `${name}@${version}`,
      "node_modules",
      name,
    );
    nativePackage(directory, version, name);
    return directory;
  }
  function stageOk() {
    installed();
    const result = run("stage-tts.mjs", "--win");
    assert.equal(result.status, 0, result.output);
    return stage;
  }
  return { root, gui, wrapper, exact, stage, run, installed, stageOk };
}

test("--win stages exact pnpm packages as real sibling directories and excludes nested node_modules", (t) => {
  const f = fixture(t);
  f.installed();
  put(join(f.wrapper, "node_modules", "do-not-copy", "index.js"), "excluded");
  put(join(f.stage, "sherpa-onnx-linux-x64", "old.node"), "stale");
  const result = f.run("stage-tts.mjs", "--win");
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(readdirSync(f.stage).sort(), [
    "sherpa-onnx-node",
    WINDOWS_RUNTIME,
  ]);
  assert.equal(
    lstatSync(join(f.stage, "sherpa-onnx-node")).isSymbolicLink(),
    false,
  );
  assert.equal(
    existsSync(join(f.stage, "sherpa-onnx-node", "node_modules")),
    false,
  );
  assert.deepEqual(runtimeProblems(f.stage, VERSION, [WINDOWS_RUNTIME]), []);
  const gate = f.run(
    "check-tts-payload.mjs",
    "--strict",
    "--expect",
    WINDOWS_RUNTIME,
  );
  assert.equal(gate.status, 0, gate.output);
  assert.equal(existsSync(join(f.root, "npm-args.json")), false);
});

test("a newer optional addon and stale cache cannot shadow an exact installed package", (t) => {
  const f = fixture(t);
  const newer = f.installed("1.13.8");
  symlinkSync(
    newer,
    join(dirname(f.wrapper), WINDOWS_RUNTIME),
    process.platform === "win32" ? "junction" : "dir",
  );
  nativePackage(
    join(f.gui, "node_modules", ".tts-fetch", "node_modules", WINDOWS_RUNTIME),
    "1.13.8",
  );
  f.stageOk();
  assert.equal(existsSync(join(f.root, "npm-args.json")), false);
  assert.equal(
    JSON.parse(
      readFileSync(join(f.stage, WINDOWS_RUNTIME, "package.json"), "utf8"),
    ).version,
    VERSION,
  );
});

test("fetches the exact pin through npm-cli.js when only a newer optional addon is installed", (t) => {
  const f = fixture(t);
  const newer = f.installed("1.13.8");
  symlinkSync(
    newer,
    join(dirname(f.wrapper), WINDOWS_RUNTIME),
    process.platform === "win32" ? "junction" : "dir",
  );
  const result = f.run("stage-tts.mjs", "--win");
  assert.equal(result.status, 0, result.output);
  const args = JSON.parse(readFileSync(join(f.root, "npm-args.json"), "utf8"));
  assert.equal(args.at(-1), `${WINDOWS_RUNTIME}@${VERSION}`);
  assert.ok(args.includes("--global=false"));
  assert.ok(args.includes("--ignore-scripts"));
  assert.ok(args.includes("--package-lock=false"));
  assert.deepEqual(runtimeProblems(f.stage, VERSION, [WINDOWS_RUNTIME]), []);
});

test("separate fetch prefixes preserve both macOS architectures", (t) => {
  const f = fixture(t);
  const result = f.run("stage-tts.mjs", "--mac");
  assert.equal(result.status, 0, result.output);
  const expected = ["sherpa-onnx-darwin-arm64", "sherpa-onnx-darwin-x64"];
  assert.deepEqual(runtimeProblems(f.stage, VERSION, expected), []);
  for (const name of expected) {
    assert.ok(
      existsSync(
        join(
          f.gui,
          "node_modules",
          ".tts-fetch",
          name,
          "node_modules",
          name,
          "package.json",
        ),
      ),
    );
  }
});

test("failed fetch leaves the previous runtime intact", (t) => {
  const f = fixture(t);
  put(join(f.stage, "keep"), "previous stage");
  put(join(f.root, "fail-fetch"), "yes");
  const result = f.run("stage-tts.mjs", "--win");
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /could not fetch/);
  assert.equal(readFileSync(join(f.stage, "keep"), "utf8"), "previous stage");
});

test("--expect fails for absent runtime or wrapper even without --strict; report mode stays optional", (t) => {
  const f = fixture(t);
  for (const args of [
    ["--expect", WINDOWS_RUNTIME],
    ["--strict"],
    ["--expect"],
  ]) {
    const result = f.run("check-tts-payload.mjs", ...args);
    assert.notEqual(result.status, 0, result.output);
  }
  assert.equal(f.run("check-tts-payload.mjs").status, 0);
  nativePackage(join(f.stage, WINDOWS_RUNTIME));
  const result = f.run("check-tts-payload.mjs", "--expect", WINDOWS_RUNTIME);
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /sherpa-onnx-node/);
});

test("rejects wrong/extra platform directories including an incomplete addon", (t) => {
  const f = fixture(t);
  f.stageOk();
  mkdirSync(join(f.stage, "sherpa-onnx-linux-x64"));
  const result = f.run(
    "check-tts-payload.mjs",
    "--strict",
    "--expect",
    WINDOWS_RUNTIME,
  );
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /expected exactly \[sherpa-onnx-win-x64\]/);
});

test("every Windows native DLL and addon is required and must be a nonempty x64 PE file", (t) => {
  const f = fixture(t);
  for (const file of WINDOWS_NATIVE_FILES) {
    const path = join(f.exact, file);
    const original = readFileSync(path);
    rmSync(path);
    assert.ok(
      packageProblems(WINDOWS_RUNTIME, f.exact, VERSION).some((problem) =>
        problem.includes(file),
      ),
    );
    put(path, Buffer.alloc(0));
    assert.ok(
      packageProblems(WINDOWS_RUNTIME, f.exact, VERSION).some((problem) =>
        problem.includes(file),
      ),
    );
    put(path, "ELF-wrong-platform");
    assert.ok(
      packageProblems(WINDOWS_RUNTIME, f.exact, VERSION).some((problem) =>
        problem.includes("Windows x64 PE"),
      ),
    );
    const arm = Buffer.from(original);
    arm.writeUInt16LE(0xaa64, 68);
    put(path, arm);
    assert.ok(
      packageProblems(WINDOWS_RUNTIME, f.exact, VERSION).some((problem) =>
        problem.includes("Windows x64 PE"),
      ),
    );
    put(path, original);
  }
  assert.deepEqual(packageProblems(WINDOWS_RUNTIME, f.exact, VERSION), []);
});

test("rejects a staged addon version mismatch, symlinks, and embedded model", (t) => {
  const f = fixture(t);
  f.stageOk();
  nativePackage(join(f.stage, WINDOWS_RUNTIME), "1.13.8");
  let result = f.run(
    "check-tts-payload.mjs",
    "--strict",
    "--expect",
    WINDOWS_RUNTIME,
  );
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /1\.13\.8/);
  nativePackage(join(f.stage, WINDOWS_RUNTIME));
  symlinkSync(
    f.exact,
    join(f.stage, "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  put(join(f.stage, "herta-best-e72", "model.int8-81mb.onnx"), "model fixture");
  result = f.run(
    "check-tts-payload.mjs",
    "--strict",
    "--expect",
    WINDOWS_RUNTIME,
  );
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /symlink/);
  assert.match(result.output, /user download/);
});

test("model extraResources remain forbidden in report mode", (t) => {
  const f = fixture(t);
  put(
    join(f.gui, "electron-builder.yml"),
    "extraResources:\n  - from: ../../data/tts\n    to: tts\n",
  );
  const result = f.run("check-tts-payload.mjs");
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /MODEL/);
});

test("checks actual packaged resources instead of accepting a complete source stage", async (t) => {
  const f = fixture(t);
  f.stageOk();
  const resources = join(f.gui, "release", "win-unpacked", "resources");
  let result = f.run("check-win-tts-package.mjs");
  assert.notEqual(result.status, 0, result.output);
  cpSync(f.stage, join(resources, "tts-runtime"), { recursive: true });
  result = f.run("check-win-tts-package.mjs");
  assert.equal(result.status, 0, result.output);
  if (process.platform === "win32") {
    assert.equal(
      readFileSync(join(f.root, "loaded-native"), "utf8"),
      join(resources, "tts-runtime", WINDOWS_RUNTIME, "sherpa-onnx.node"),
    );
  }
  rmSync(join(resources, "tts-runtime", WINDOWS_RUNTIME, "onnxruntime.dll"));
  result = f.run("check-win-tts-package.mjs");
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /onnxruntime\.dll/);
  const { default: afterPack } = await import(
    pathToFileURL(join(f.gui, "scripts", "check-win-tts-package.mjs")).href
  );
  assert.throws(
    () =>
      afterPack({
        electronPlatformName: "win32",
        appOutDir: dirname(resources),
      }),
    /onnxruntime\.dll/,
  );
  assert.doesNotThrow(() =>
    afterPack({ electronPlatformName: "linux", appOutDir: dirname(resources) }),
  );
  cpSync(f.stage, join(resources, "tts-runtime"), { recursive: true });
  put(join(resources, "tts", "model.int8-81mb.onnx"), "must not ship");
  result = f.run("check-win-tts-package.mjs");
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /user download/);
});

test("Windows CI stages, strictly checks, and verifies packages before uploading; legacy resources remain", () => {
  const workflow = readFileSync(
    resolve(HERE, "../../..", ".github", "workflows", "ci.yml"),
    "utf8",
  );
  const packageJob = workflow.slice(workflow.indexOf("\n  package:"));
  const steps = [
    "stage-tts.mjs --win",
    `check-tts-payload.mjs --strict --expect ${WINDOWS_RUNTIME}`,
    "electron-builder --win --x64 --publish never",
    "node packages/gui/scripts/check-win-tts-package.mjs",
    "actions/upload-artifact@",
  ];
  let previous = -1;
  for (const step of steps) {
    const index = packageJob.indexOf(step);
    assert.ok(
      index > previous,
      `missing or out-of-order Windows gate: ${step}`,
    );
    previous = index;
  }
  const builder = readFileSync(
    join(HERE, "..", "electron-builder.yml"),
    "utf8",
  );
  assert.match(builder, /afterPack: \.\/scripts\/check-win-package\.mjs/);
  const hook = readFileSync(join(HERE, "check-win-package.mjs"), "utf8");
  assert.match(hook, /checkWindowsTtsPackage\(resources\)/);
  assert.match(hook, /checkWindowsRoomPackage\(resources\)/);
  assert.match(builder, /- "!node_modules\/\*\*"/);
  assert.match(
    builder,
    /from: \.\.\/\.\.\/data\/voice\n\s+to: voice\n\s+filter:\n\s+- "\*\*\/\*\.opus"/,
  );
  assert.match(builder, /from: tts-runtime\n\s+to: tts-runtime/);
  assert.doesNotMatch(builder, /^\s*-\s*from:\s*.*data\/tts\b/m);
});
