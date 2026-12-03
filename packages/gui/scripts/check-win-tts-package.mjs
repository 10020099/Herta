/**
 * Validate the actual Windows package, after extraResources have been copied.
 *
 *   node scripts/check-win-tts-package.mjs [release/win-unpacked/resources]
 *
 * Also an electron-builder afterPack hook, so local dist and CI share the gate.
 * No voice model is needed or downloaded. On Windows, load the packaged addon
 * through its wrapper from a directory outside the checkout to resolve DLLs.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  pinnedVersion,
  runtimeProblems,
  WINDOWS_RUNTIME,
} from "./tts-runtime.mjs";

const GUI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function checkWindowsTtsPackage(resources) {
  const problems = runtimeProblems(
    join(resources, "tts-runtime"),
    pinnedVersion(GUI_ROOT),
    [WINDOWS_RUNTIME],
  );
  for (const path of [join(resources, "tts"), join(resources, "data", "tts")]) {
    if (existsSync(path))
      problems.push(
        `voice model must remain a user download; packaged ${path}`,
      );
  }
  if (problems.length > 0) {
    throw new Error(`[win-tts-package] ${problems.join("\n  - ")}`);
  }
  if (process.platform === "win32") {
    // Node-API is ABI-stable; loading under the Windows CI Node proves the
    // addon and its dependent DLLs resolve without installing the model.
    execFileSync(
      process.execPath,
      [
        "-e",
        `
      const path = require('node:path');
      const entry = process.argv[1];
      const addon = require(path.join(path.dirname(entry), '../sherpa-onnx-win-x64/sherpa-onnx.node'));
      if (typeof addon.createOfflineTts !== 'function') {
        throw new Error('packaged native addon has no createOfflineTts');
      }
      const sherpa = require(entry);
      if (typeof sherpa.OfflineTts !== 'function') {
        throw new Error('packaged sherpa runtime has no OfflineTts');
      }
      console.log('[win-tts-package] packaged OfflineTts and native DLLs load');
    `,
        join(resources, "tts-runtime", "sherpa-onnx-node", "sherpa-onnx.js"),
      ],
      {
        cwd: tmpdir(),
        stdio: "inherit",
        timeout: 30_000,
      },
    );
  } else {
    console.log(
      "[win-tts-package] Windows x64 files verified; native load requires Windows",
    );
  }
  console.log(
    `[win-tts-package] OK — ${resources}/tts-runtime/${WINDOWS_RUNTIME}`,
  );
}

export default function afterPack(context) {
  if (context.electronPlatformName === "win32") {
    checkWindowsTtsPackage(join(context.appOutDir, "resources"));
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    checkWindowsTtsPackage(
      resolve(
        process.argv[2] ??
          join(GUI_ROOT, "release", "win-unpacked", "resources"),
      ),
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
