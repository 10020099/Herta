/** Fetch room DATA from the public, hash-pinned Windows release without running
 * its installer. The engine/manifest in this fork is d0905223, compatible with
 * v0.2.0's 319 data files. e213134e's smaller data set is not public yet.
 *
 * node scripts/fetch-room-data.mjs [--7zip /path/to/7zz] [--cache /path]
 * On Windows CI, 7-Zip is preinstalled; other hosts can name their own binary.
 * No data, installer, or extraction cache is written into git or release/.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  checkRoomData,
  roomDataFiles,
  stageRoomData,
} from "./stage-room-data.mjs";

const GUI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const ROOM_SOURCE = Object.freeze({
  url: "https://github.com/PersonaCLI/Herta/releases/download/v0.2.0/Herta-Setup-0.2.0.exe",
  file: "Herta-Setup-0.2.0.exe",
  bytes: 670_340_340,
  sha256: "caccedc57eb7d5398b129ffb5881503edb61b364740b1016e185dd63b1db337f",
});

export async function fileMatches(file, source = ROOM_SOURCE) {
  try {
    if ((await stat(file)).size !== source.bytes) return false;
    const hash = createHash("sha256");
    for await (const part of createReadStream(file)) hash.update(part);
    return hash.digest("hex") === source.sha256;
  } catch {
    return false;
  }
}

/** A bounded download is verified BEFORE extraction or replacement of a cache. */
export async function downloadRoomRelease(
  file,
  source = ROOM_SOURCE,
  fetchImpl = fetch,
) {
  if (await fileMatches(file, source)) return;
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.part-${process.pid}-${Date.now()}`;
  let handle;
  try {
    const response = await fetchImpl(source.url, {
      signal: AbortSignal.timeout(600_000),
    });
    if (!response.ok || response.body === null)
      throw new Error(`Room release download HTTP ${response.status}`);
    handle = await open(temporary, "wx", 0o600);
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const part of response.body) {
      bytes += part.byteLength;
      if (bytes > source.bytes)
        throw new Error("Room release exceeds its pinned size");
      hash.update(part);
      await handle.writeFile(part);
    }
    if (bytes !== source.bytes || hash.digest("hex") !== source.sha256) {
      throw new Error(
        "Room release does not match the pinned size and SHA-256",
      );
    }
    await handle.close();
    handle = undefined;
    await rename(temporary, file);
  } finally {
    await handle?.close();
    await rm(temporary, { force: true });
  }
}

export function sevenZipPath(given) {
  if (given) return given;
  if (process.platform === "win32") {
    const installed = join(
      process.env.ProgramFiles ?? "C:\\Program Files",
      "7-Zip",
      "7z.exe",
    );
    if (existsSync(installed)) return installed;
  }
  return process.platform === "win32" ? "7z.exe" : "7zz";
}

export async function fetchRoomData(opts = {}) {
  const guiRoot = opts.guiRoot ?? GUI_ROOT;
  const files = roomDataFiles(
    JSON.parse(await readFile(join(guiRoot, "room", "manifest.json"), "utf8")),
  );
  if (files.length === 0)
    throw new Error("Room manifest contains no data files");
  const stage = join(guiRoot, "room-data");
  if ((await checkRoomData(files, stage)).length === 0) {
    console.log(
      `[fetch-room-data] already verified ${files.length} staged files`,
    );
    return;
  }
  const cache = resolve(
    opts.cache ?? join(tmpdir(), "herta-room-release-v0.2.0"),
  );
  await mkdir(cache, { recursive: true });
  const archive = join(cache, ROOM_SOURCE.file);
  await downloadRoomRelease(archive);
  console.log(
    `[fetch-room-data] verified ${ROOM_SOURCE.file} (${ROOM_SOURCE.bytes} bytes, SHA-256 ${ROOM_SOURCE.sha256})`,
  );
  const extractor = sevenZipPath(opts.sevenZip);
  const unpack = await mkdtemp(join(cache, "extract-"));
  try {
    execFileSync(
      extractor,
      ["x", archive, "$PLUGINSDIR/app-64.7z", `-o${unpack}`, "-y"],
      {
        stdio: "inherit",
        timeout: 180_000,
      },
    );
    execFileSync(
      extractor,
      [
        "x",
        join(unpack, "$PLUGINSDIR", "app-64.7z"),
        "resources/room-data/*",
        `-o${join(unpack, "app")}`,
        "-y",
      ],
      {
        stdio: "inherit",
        timeout: 300_000,
      },
    );
    const source = join(unpack, "app", "resources", "room-data");
    const problems = await checkRoomData(files, source);
    if (problems.length > 0)
      throw new Error(
        `Room release and source manifest differ: ${problems.slice(0, 8).join("; ")}`,
      );
    const staged = await stageRoomData(files, source, stage);
    const remaining = [
      ...staged.problems,
      ...(await checkRoomData(files, stage)),
    ];
    if (remaining.length > 0)
      throw new Error(
        `Room data staging failed: ${remaining.slice(0, 8).join("; ")}`,
      );
    const bytes = files.reduce((sum, f) => sum + f.bytes, 0);
    console.log(
      `[fetch-room-data] OK: ${files.length} files, ${bytes} bytes (${(bytes / 1e6).toFixed(1)} MB); each size and SHA-256 match`,
    );
  } finally {
    await rm(unpack, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const index = args.indexOf(name);
    if (index < 0) return undefined;
    const value = args[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error(`${name} needs a value`);
    return value;
  };
  try {
    await fetchRoomData({
      sevenZip: option("--7zip"),
      cache: option("--cache"),
    });
  } catch (error) {
    console.error(`[fetch-room-data] ${error.message}`);
    process.exitCode = 1;
  }
}
