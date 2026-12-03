/** Exercise the packaged voice worker under Electron with the pinned download.
 * The temporary model never enters the installer or release artifacts.
 * Usage: node scripts/smoke-win-tts.cjs [release/win-unpacked/resources]
 */
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const gui = resolve(__dirname, "..");
const resources = resolve(
  process.argv[2] ?? join(gui, "release/win-unpacked/resources"),
);

async function downloadAndRun() {
  if (process.platform !== "win32")
    throw new Error("Windows voice smoke must run on Windows");
  const paths = readFileSync(join(gui, "src/main/tts/tts-path.ts"), "utf8");
  const release = readFileSync(
    join(gui, "src/main/tts/tts-release.ts"),
    "utf8",
  );
  const stringConstant = (source, name) => {
    const value = source.match(new RegExp(`${name}\\s*=\\s*"([^"]+)"`))?.[1];
    if (!value) throw new Error(`Missing ${name}`);
    return value;
  };
  const id = stringConstant(paths, "TTS_BUNDLE_ID");
  const modelFile = stringConstant(paths, "TTS_MODEL_FILE");
  const effect = stringConstant(paths, "TTS_EFFECT");
  const hash = stringConstant(release, "TTS_ARCHIVE_SHA256");
  const size = Number(
    release.match(/TTS_ARCHIVE_BYTES\s*=\s*([\d_]+)/)?.[1]?.replaceAll("_", ""),
  );
  const temp = mkdtempSync(join(tmpdir(), "herta-win-voice-smoke-"));
  try {
    const response = await fetch(
      `https://github.com/PersonaCLI/Herta/releases/download/voice-${id}/${id}.tar.gz`,
      {
        signal: AbortSignal.timeout(180_000),
      },
    );
    if (!response.ok) throw new Error(`Voice download HTTP ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    if (
      data.length !== size ||
      createHash("sha256").update(data).digest("hex") !== hash
    ) {
      throw new Error(
        "Voice download does not match the pinned size and SHA-256",
      );
    }
    const archive = join(temp, "voice.tar.gz");
    writeFileSync(archive, data);
    execFileSync("tar", ["-xzf", archive, "-C", temp], { timeout: 60_000 });
    const manifest = JSON.parse(
      readFileSync(join(temp, "manifest.json"), "utf8"),
    );
    if (manifest.release !== id || manifest.model !== modelFile)
      throw new Error("Unexpected voice manifest");
    console.log(
      `[voice-smoke] verified download ${id}: ${size} bytes, SHA-256 ${hash}`,
    );
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    execFileSync(
      require("electron"),
      [__filename, resources, temp, modelFile, effect],
      {
        env,
        stdio: "inherit",
        timeout: 180_000,
      },
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

async function runElectronWorker() {
  const { app, utilityProcess } = require("electron");
  await app.whenReady();
  let child;
  let finished = false;
  const finish = (error) => {
    if (finished) return;
    finished = true;
    clearTimeout(deadline);
    if (error) console.error(`[voice-smoke] ${error.message}`);
    child?.kill();
    app.exit(error ? 1 : 0);
  };
  const deadline = setTimeout(
    () => finish(new Error("Voice worker timed out")),
    120_000,
  );
  child = utilityProcess.fork(
    join(resources, "app.asar/out/main/tts-worker.cjs"),
    [],
    { stdio: "pipe" },
  );
  child.stderr?.on("data", (chunk) => process.stderr.write(chunk));
  child.on("exit", (code) => {
    if (!finished)
      finish(new Error(`Voice worker exited before audio: ${code}`));
  });
  child.on("message", (message) => {
    if (message.type === "ready") {
      child.postMessage({
        type: "synth",
        id: "smoke",
        utteranceId: "smoke",
        seq: 0,
        text: "黑塔空间站，语音测试。",
        lang: "zh",
      });
    } else if (message.type === "audio") {
      const { samples, sampleRate, durationMs } = message;
      if (
        !samples?.length ||
        !Number.isFinite(durationMs) ||
        durationMs <= 0 ||
        !Number.isFinite(sampleRate) ||
        sampleRate <= 0 ||
        !samples.some((v) => v !== 0)
      ) {
        finish(new Error("Voice worker returned empty or silent audio"));
        return;
      }
      console.log(
        `[voice-smoke] PASS: packaged Electron worker synthesized ${samples.length} samples, ${sampleRate} Hz, ${Math.round(durationMs)} ms`,
      );
      finish();
    } else if (message.type === "initError" || message.type === "synthError") {
      finish(new Error(message.message ?? message.type));
    }
  });
  child.postMessage({
    type: "init",
    modelRoot: process.argv[3],
    modelFile: process.argv[4],
    effect: process.argv[5],
    sherpaPath: join(resources, "tts-runtime/sherpa-onnx-node/sherpa-onnx.js"),
  });
}

(process.versions.electron ? runElectronWorker() : downloadAndRun()).catch(
  (error) => {
    console.error(error.message);
    if (process.versions.electron) require("electron").app.exit(1);
    else process.exitCode = 1;
  },
);
