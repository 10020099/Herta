import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkWindowsRoomPackage,
  packageAsar,
} from "./check-win-room-package.mjs";
import {
  downloadRoomRelease,
  fileMatches,
  ROOM_SOURCE,
} from "./fetch-room-data.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const hash = (data) => createHash("sha256").update(data).digest("hex");
const put = async (path, text) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), "herta room packaging "));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function fakeDownload(data) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    fetch: async () => {
      calls += 1;
      return new Response(data);
    },
  };
}

test("the installer is hash-checked and an exact cache never downloads or executes it", async (t) => {
  const root = temporary(t);
  const bytes = Buffer.from("fixture installer never executed");
  const source = {
    url: "https://fixture.invalid/no-network",
    bytes: bytes.length,
    sha256: hash(bytes),
  };
  const file = join(root, "installer.exe");
  const response = fakeDownload(bytes);
  await downloadRoomRelease(file, source, response.fetch);
  assert.equal(response.calls, 1);
  assert.equal(await fileMatches(file, source), true);
  await downloadRoomRelease(file, source, response.fetch);
  assert.equal(response.calls, 1);
  assert.deepEqual(await readFile(file), bytes);
});

test("a truncated, oversized or altered download cannot replace the prior cache", async (t) => {
  const root = temporary(t);
  const file = join(root, "installer.exe");
  await writeFile(file, "prior download");
  const expected = Buffer.from("fixture");
  const source = {
    url: "https://fixture.invalid/no-network",
    bytes: expected.length,
    sha256: hash(expected),
  };
  for (const bytes of [
    expected.subarray(1),
    Buffer.concat([expected, expected]),
    Buffer.from("altered"),
  ]) {
    await assert.rejects(
      downloadRoomRelease(file, source, fakeDownload(bytes).fetch),
      /pinned size|SHA-256/,
    );
    assert.equal(await readFile(file, "utf8"), "prior download");
  }
});

async function packageFixture(t, opts = {}) {
  const root = temporary(t);
  const gui = join(root, "gui");
  const app = join(root, "app");
  const resources = join(root, "win-unpacked", "resources");
  await mkdir(resources, { recursive: true });
  const code = Buffer.from("export const fixture = true;\n");
  const data = Buffer.from("room fixture data");
  const manifest = {
    files: [
      {
        kind: "code",
        path: "her_3d/start.mjs",
        bytes: code.length,
        sha256: hash(code),
        tiers: ["flat"],
      },
      {
        kind: "code",
        path: "app/nested/door.mjs",
        bytes: code.length,
        sha256: hash(code),
        tiers: ["flat"],
      },
      {
        kind: "data",
        path: "her_3d/data.bin",
        bytes: data.length,
        sha256: hash(data),
        tiers: ["flat"],
      },
    ],
    built: [],
  };
  const text = JSON.stringify(manifest);
  await put(join(gui, "room", "manifest.json"), text);
  await put(join(app, "room", "manifest.json"), opts.manifest ?? text);
  await put(
    join(app, "room", "code", "her_3d", "start.mjs"),
    opts.code ?? code,
  );
  await put(join(app, "room", "door", "nested", "door.mjs"), code);
  if (!opts.noWorker)
    await put(
      join(app, "out", "main", "room-data-worker-fixture.cjs"),
      "// fixture worker",
    );
  if (!opts.noData)
    await put(join(resources, "room-data", "her_3d", "data.bin"), data);
  const asar = packageAsar();
  await asar.createPackage(app, join(resources, "app.asar"));
  t.after(() => asar.uncacheAll());
  return { gui, app, resources, asar };
}

test("the actual package must carry its exact manifest, code, worker and data", async (t) => {
  const f = await packageFixture(t);
  await checkWindowsRoomPackage(f.resources, { guiRoot: f.gui, asar: f.asar });
  await writeFile(
    join(f.resources, "room-data", "her_3d", "data.bin"),
    "tampered",
  );
  await assert.rejects(
    checkWindowsRoomPackage(f.resources, { guiRoot: f.gui, asar: f.asar }),
    /manifest|bytes|SHA-256/,
  );
});

test("a source manifest does not cover absent or mismatched files inside app.asar", async (t) => {
  for (const opts of [
    { noWorker: true },
    { noData: true },
    { code: "changed source" },
    { manifest: "{}" },
  ]) {
    const f = await packageFixture(t, opts);
    await assert.rejects(
      checkWindowsRoomPackage(f.resources, { guiRoot: f.gui, asar: f.asar }),
      /worker|missing|differs|hash mismatch/,
    );
  }
});

test("Windows CI and local dist enforce room resources without dropping voice gates", () => {
  const workflow = readFileSync(
    resolve(HERE, "../../../.github/workflows/ci.yml"),
    "utf8",
  );
  const windows = workflow.slice(workflow.indexOf("\n  package:"));
  let previous = -1;
  for (const gate of [
    "fetch-room-data.mjs",
    "stage-room-data.mjs --check",
    "stage-tts.mjs --win",
    "electron-builder --win --x64",
    "check-win-room-package.mjs",
    "smoke-win-room.cjs",
    "smoke-win-tts.cjs",
    "actions/upload-artifact",
  ]) {
    const index = windows.indexOf(gate);
    assert.ok(index > previous, `missing or out-of-order Windows gate ${gate}`);
    previous = index;
  }
  const hook = readFileSync(join(HERE, "check-win-package.mjs"), "utf8");
  assert.match(hook, /checkWindowsTtsPackage\(resources\)/);
  assert.match(hook, /await checkWindowsRoomPackage\(resources\)/);
  const builder = readFileSync(
    join(HERE, "..", "electron-builder.yml"),
    "utf8",
  );
  assert.match(builder, /afterPack: \.\/scripts\/check-win-package\.mjs/);
  assert.match(
    builder,
    /win:[\s\S]*extraResources:\n {4}- from: room-data\n {6}to: room-data/,
  );
  assert.match(builder, /from: tts-runtime\n {4}to: tts-runtime/);
  assert.ok(ROOM_SOURCE.bytes > 600_000_000);
  assert.equal(ROOM_SOURCE.sha256.length, 64);
  assert.ok(!existsSync(join(HERE, "..", "room", "data")));
});
