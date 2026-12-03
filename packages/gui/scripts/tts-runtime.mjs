/** Shared, filesystem-only checks for staged and packaged voice runtimes. */
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export const WINDOWS_RUNTIME = "sherpa-onnx-win-x64";
export const WINDOWS_NATIVE_FILES = [
  "sherpa-onnx.node",
  "onnxruntime.dll",
  "onnxruntime_providers_shared.dll",
  "sherpa-onnx-c-api.dll",
  "sherpa-onnx-cxx-api.dll",
];

export function pinnedVersion(guiRoot) {
  const manifest = JSON.parse(
    readFileSync(join(guiRoot, "package.json"), "utf8"),
  );
  const version = manifest.dependencies?.["sherpa-onnx-node"];
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error("sherpa-onnx-node must be pinned to an exact version");
  }
  return version;
}

/** Source packages may be pnpm symlinks; the staged tree may not be. */
export function packageProblems(name, directory, version) {
  const problems = [];
  try {
    const manifest = JSON.parse(
      readFileSync(join(directory, "package.json"), "utf8"),
    );
    if (manifest.name !== name || manifest.version !== version) {
      problems.push(
        `${name} must be ${name}@${version}, found ${manifest.name}@${manifest.version}`,
      );
    }
  } catch (error) {
    problems.push(`${name}: cannot read package.json (${error.message})`);
  }
  const required =
    name === "sherpa-onnx-node"
      ? [
          "sherpa-onnx.js",
          "addon.js",
          "addon-static-import.js",
          "non-streaming-tts.js",
        ]
      : name === WINDOWS_RUNTIME
        ? WINDOWS_NATIVE_FILES
        : ["sherpa-onnx.node"];
  for (const file of required) {
    const path = join(directory, file);
    if (
      !existsSync(path) ||
      !lstatSync(path).isFile() ||
      lstatSync(path).size === 0
    ) {
      problems.push(`${name}/${file} is missing, empty, or not a regular file`);
      continue;
    }
    // A renamed Linux/ARM binary must not pass a Windows-x64 package check.
    if (name === WINDOWS_RUNTIME) {
      const bytes = readFileSync(path);
      const pe = bytes.length >= 64 ? bytes.readUInt32LE(0x3c) : -1;
      if (
        bytes.toString("ascii", 0, 2) !== "MZ" ||
        pe < 64 ||
        pe + 6 > bytes.length ||
        bytes.toString("ascii", pe, pe + 4) !== "PE\0\0" ||
        bytes.readUInt16LE(pe + 4) !== 0x8664
      ) {
        problems.push(`${name}/${file} is not a Windows x64 PE binary`);
      }
    }
  }
  return problems;
}

export function runtimeProblems(directory, version, expected = null) {
  if (!existsSync(directory) || !lstatSync(directory).isDirectory()) {
    return [
      `no native runtime at ${directory} — run node scripts/stage-tts.mjs with the matching platform flag`,
    ];
  }
  const problems = [];
  const names = readdirSync(directory)
    .filter(
      (name) => name.startsWith("sherpa-onnx-") && name !== "sherpa-onnx-node",
    )
    .sort();
  if (names.length === 0)
    problems.push("runtime has no platform addon (sherpa-onnx.node)");
  if (expected !== null && names.join(",") !== [...expected].sort().join(",")) {
    problems.push(
      `runtime addons are [${names.join(", ")}], expected exactly [${expected.join(", ")}]`,
    );
  }
  for (const name of ["sherpa-onnx-node", ...names]) {
    problems.push(...packageProblems(name, join(directory, name), version));
  }
  function walk(current) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      const label = relative(directory, path);
      if (entry.isSymbolicLink())
        problems.push(`runtime contains a symlink: ${label}`);
      else if (entry.name === "node_modules")
        problems.push(`runtime contains nested node_modules: ${label}`);
      else if (
        /\.onnx(?:$|\.)/i.test(entry.name) ||
        entry.name === "voices.bin"
      ) {
        problems.push(`voice model must remain a user download: ${label}`);
      } else if (entry.isDirectory()) walk(path);
    }
  }
  walk(directory);
  return problems;
}
