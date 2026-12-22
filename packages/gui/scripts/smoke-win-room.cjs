/** Exercise the PACKAGED room data worker under Electron, without API keys or
 * the source tree's room engine. Opens every form, checks a real data read and
 * one byte-exact rebuilt file, and verifies path/code reads are refused.
 * node scripts/smoke-win-room.cjs [release/win-unpacked/resources]
 * A development build can supply out/main and the staged data as explicit args.
 */
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { readdirSync, readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const gui = resolve(__dirname, "..");
// Electron may leave switches (for example --no-sandbox) before the script.
// Locate this entry instead of assuming Node's argv[1] layout.
const scriptIndex = process.argv.findIndex(
  (arg) => !arg.startsWith("-") && resolve(arg) === __filename,
);
const args = process.argv.slice(scriptIndex >= 0 ? scriptIndex + 1 : 2);
const resources = resolve(
  args[0] ?? join(gui, "release/win-unpacked/resources"),
);

async function runWorker() {
  const { app, utilityProcess, MessageChannelMain } = require("electron");
  await app.whenReady();
  const roomDir = args[1] ?? join(resources, "app.asar/room");
  const mainDir = args[2] ?? join(resources, "app.asar/out/main");
  const dataRoot = args[3] ?? join(resources, "room-data");
  const manifest = JSON.parse(
    readFileSync(join(roomDir, "manifest.json"), "utf8"),
  );
  const worker = readdirSync(mainDir).find((p) =>
    /^room-data-worker[^/]*\.c?js$/.test(p),
  );
  if (!worker) throw new Error("packaged room data worker missing");
  let child;
  let port;
  let finished = false;
  let seq = 0;
  const waiting = new Map();
  const finish = (error) => {
    if (finished) return;
    finished = true;
    clearTimeout(deadline);
    port?.close();
    child?.kill();
    if (error) console.error(`[room-smoke] ${error.message}`);
    app.exit(error ? 1 : 0);
  };
  const deadline = setTimeout(
    () => finish(new Error("packaged room worker timed out")),
    120_000,
  );
  const request = (m) =>
    new Promise((ok) => {
      const id = ++seq;
      waiting.set(id, ok);
      port.postMessage({ ...m, id });
    });
  async function exercise() {
    for (const form of ["flat", "rest", "live"]) {
      const result = await request({ kind: "form", form });
      if (!result.ok || !result.state?.ok)
        throw new Error(
          `room ${form} files rejected: ${JSON.stringify(result)}`,
        );
      console.log(
        `[room-smoke] ${form} data verified (${Math.round(result.state.ms)} ms)`,
      );
    }
    const stored = manifest.files.find(
      (f) => f.kind === "data" && f.bytes > 0 && f.bytes < 10_000,
    );
    if (!stored) throw new Error("no real room data fixture");
    const result = await request({ kind: "read", path: stored.path });
    const bytes = result.buf ? Buffer.from(result.buf) : Buffer.alloc(0);
    if (
      !result.ok ||
      bytes.length !== stored.bytes ||
      createHash("sha256").update(bytes).digest("hex") !== stored.sha256
    ) {
      throw new Error("packaged room worker returned incorrect stored data");
    }
    const rebuilt = manifest.built.find(
      (f) =>
        f.kind === "exact" &&
        f.bytes > 0 &&
        f.bytes < 2_000_000 &&
        f.builtSha256,
    );
    if (!rebuilt) throw new Error("no exact room reconstruction fixture");
    const made = await request({ kind: "read", path: rebuilt.path });
    const rebuiltBytes = made.buf ? Buffer.from(made.buf) : Buffer.alloc(0);
    if (
      !made.ok ||
      rebuiltBytes.length !== rebuilt.bytes ||
      createHash("sha256").update(rebuiltBytes).digest("hex") !==
        rebuilt.builtSha256
    ) {
      throw new Error(`packaged room reconstruction mismatch: ${rebuilt.path}`);
    }
    for (const path of [
      "her_3d/../../secret",
      manifest.files.find((f) => f.kind === "code").path,
    ]) {
      const refused = await request({ kind: "read", path });
      if (refused.ok)
        throw new Error(`room worker exposed a forbidden path: ${path}`);
    }
    console.log(
      `[room-smoke] PASS: packaged worker verified all forms, read ${stored.path}, reconstructed ${rebuilt.path} (${rebuiltBytes.length} bytes), refused traversal and code reads`,
    );
    finish();
  }
  child = utilityProcess.fork(join(mainDir, worker), [], {
    stdio: "pipe",
    env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
  });
  child.stderr?.on("data", (chunk) => process.stderr.write(chunk));
  child.on("exit", (code) => {
    if (!finished) finish(new Error(`room worker exited early: ${code}`));
  });
  child.on("message", (message) => {
    if (message.kind === "ready") {
      child.postMessage({
        kind: "init",
        roomDir,
        dataRoot,
        pageEngine: "/engine",
      });
    } else if (message.kind === "init-ok") {
      const { port1, port2 } = new MessageChannelMain();
      port = port1;
      port.on("message", (event) => {
        const waiter = waiting.get(event.data?.id);
        if (waiter) {
          waiting.delete(event.data.id);
          waiter(event.data);
        }
      });
      port.start();
      child.postMessage({ kind: "port", gen: 1 }, [port2]);
    } else if (message.kind === "port-ok") {
      exercise().catch(finish);
    } else if (message.kind === "init-error") {
      finish(new Error(message.error));
    }
  });
}

if (process.versions.electron) {
  runWorker().catch((error) => {
    console.error(`[room-smoke] ${error.message}`);
    require("electron").app.exit(1);
  });
} else {
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    execFileSync(require("electron"), [__filename, ...args], {
      env,
      stdio: "inherit",
      timeout: 150_000,
    });
  } catch (error) {
    console.error(`[room-smoke] ${error.message}`);
    process.exitCode = 1;
  }
}
