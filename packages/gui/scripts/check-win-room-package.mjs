/** Check the ACTUAL Windows resources after extraResources has been copied.
 * No source-stage success can make a package missing the room pass this gate.
 * node scripts/check-win-room-package.mjs [release/win-unpacked/resources]
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  checkRoomData,
  roomDataFiles,
  safeRelative,
} from "./stage-room-data.mjs";

const GUI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Resolve the ASAR reader already pinned by electron-builder, not a new tool. */
export function packageAsar(guiRoot = GUI_ROOT) {
  const requireGui = createRequire(join(guiRoot, "package.json"));
  const requireBuilder = createRequire(
    requireGui.resolve("electron-builder/package.json"),
  );
  const requirePackager = createRequire(
    requireBuilder.resolve("app-builder-lib/package.json"),
  );
  return requirePackager("@electron/asar");
}

export async function checkWindowsRoomPackage(resources, opts = {}) {
  const guiRoot = opts.guiRoot ?? GUI_ROOT;
  const archive = join(resources, "app.asar");
  if (!existsSync(archive))
    throw new Error("[win-room-package] missing app.asar");
  const asar = opts.asar ?? packageAsar(guiRoot);
  // @electron/asar 3 walks directory components with path.sep, so nested
  // manifest paths must use the host's separators even inside an archive.
  const packaged = asar.extractFile(archive, join("room", "manifest.json"));
  const expected = await readFile(join(guiRoot, "room", "manifest.json"));
  if (!packaged.equals(expected))
    throw new Error(
      "[win-room-package] packaged room manifest differs from the source",
    );
  const manifest = JSON.parse(packaged.toString("utf8"));
  const code = manifest.files.filter((f) => f.kind === "code");
  if (code.length === 0)
    throw new Error("[win-room-package] no room code files");
  for (const file of code) {
    if (!safeRelative(file.path))
      throw new Error("[win-room-package] unsafe room manifest path");
    const path = file.path.startsWith("app/")
      ? join("room", "door", ...file.path.slice(4).split("/"))
      : join("room", "code", ...file.path.split("/"));
    const data = asar.extractFile(archive, path);
    if (
      data.byteLength !== file.bytes ||
      createHash("sha256").update(data).digest("hex") !== file.sha256
    ) {
      throw new Error(
        `[win-room-package] packaged code hash mismatch: ${path}`,
      );
    }
  }
  const workers = asar
    .listPackage(archive)
    .filter((p) =>
      /^[/\\]?out[/\\]main[/\\]room-data-worker[^/\\]*\.c?js$/.test(p),
    );
  if (workers.length === 0)
    throw new Error("[win-room-package] no bundled room data worker");
  const files = roomDataFiles(manifest);
  if (files.length === 0)
    throw new Error("[win-room-package] no room data files");
  const problems = await checkRoomData(files, join(resources, "room-data"));
  if (problems.length > 0)
    throw new Error(`[win-room-package] ${problems.slice(0, 10).join("; ")}`);
  const bytes = files.reduce((sum, f) => sum + f.bytes, 0);
  console.log(
    `[win-room-package] OK: ${code.length} code files in app.asar, data worker ${workers[0]}, ${files.length} data files / ${bytes} bytes; all hashes match`,
  );
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    await checkWindowsRoomPackage(
      resolve(
        process.argv[2] ??
          join(GUI_ROOT, "release", "win-unpacked", "resources"),
      ),
    );
  } catch (error) {
    console.error(`[win-room-package] ${error.message}`);
    process.exitCode = 1;
  }
}
