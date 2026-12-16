import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const pkgPath = path.join(root, "package.json");
const pkgLockPath = path.join(root, "package-lock.json");
const gradlePath = path.join(root, "android", "app", "build.gradle");
const versionTsPath = path.join(root, "src", "version.ts");
const changelogPath = path.join(root, "CHANGELOG.md");

function parseCliArgs(argv) {
  const out = { bump: "patch", build: false, notes: "" };
  for (const arg of argv) {
    if (arg.startsWith("--bump=")) out.bump = arg.slice("--bump=".length).trim() || "patch";
    else if (arg === "--build") out.build = true;
    else if (arg === "--no-build") out.build = false;
    else if (arg.startsWith("--notes=")) out.notes = arg.slice("--notes=".length).trim();
  }
  return out;
}

export function bumpSemver(version, mode) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version || "").trim());
  if (!m) throw new Error(`Invalid semver: ${version}`);
  let major = Number(m[1]);
  let minor = Number(m[2]);
  let patch = Number(m[3]);
  if (mode === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (mode === "minor") {
    minor += 1;
    patch = 0;
  } else if (mode === "patch") {
    patch += 1;
  } else if (mode !== "none") {
    throw new Error(`Unsupported bump mode: ${mode}`);
  }
  return `${major}.${minor}.${patch}`;
}

function readGradleVersion(gradleText) {
  const codeMatch = /versionCode\s+(\d+)/.exec(gradleText);
  const nameMatch = /versionName\s+"([^"]+)"/.exec(gradleText);
  if (!codeMatch || !nameMatch) {
    throw new Error("Unable to locate versionCode / versionName in android/app/build.gradle");
  }
  return { versionCode: Number(codeMatch[1]), versionName: nameMatch[1] };
}

function syncAllVersions(bumpMode, releaseNote) {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const gradleText = fs.readFileSync(gradlePath, "utf8");
  const curGradle = readGradleVersion(gradleText);

  const nextVersion = bumpSemver(pkg.version || curGradle.versionName, bumpMode);
  const nextCode = bumpMode === "none" ? curGradle.versionCode : curGradle.versionCode + 1;

  if (bumpMode !== "none") {
    pkg.version = nextVersion;
    fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

    if (fs.existsSync(pkgLockPath)) {
      const lock = JSON.parse(fs.readFileSync(pkgLockPath, "utf8"));
      lock.version = nextVersion;
      if (lock.packages && lock.packages[""]) {
        lock.packages[""].version = nextVersion;
      }
      fs.writeFileSync(pkgLockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
    }

    const updatedGradle = gradleText
      .replace(/versionCode\s+\d+/, `versionCode ${nextCode}`)
      .replace(/versionName\s+"[^"]+"/, `versionName "${nextVersion}"`);
    fs.writeFileSync(gradlePath, updatedGradle, "utf8");

    if (fs.existsSync(versionTsPath)) {
      const verTs = fs.readFileSync(versionTsPath, "utf8");
      fs.writeFileSync(
        versionTsPath,
        verTs.replace(/export const APP_VERSION = "[^"]+";/, `export const APP_VERSION = "${nextVersion}";`),
        "utf8"
      );
    }

    if (fs.existsSync(changelogPath)) {
      const curLog = fs.readFileSync(changelogPath, "utf8");
      const versionHeader = `## [${nextVersion}]`;
      if (!curLog.includes(versionHeader)) {
        const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
        const noteLine = releaseNote ? `- ${releaseNote}` : `- 建置版本 v${nextVersion} (Build ${nextCode}) Release APK`;
        const entry = `\n${versionHeader} - ${today}\n${noteLine}\n`;
        const marker = "<!-- RELEASE_ENTRIES -->";
        const nextLog = curLog.includes(marker)
          ? curLog.replace(marker, `${marker}\n${entry.trimStart()}`)
          : `${curLog.trimEnd()}\n${entry}`;
        fs.writeFileSync(changelogPath, `${nextLog.trimEnd()}\n`, "utf8");
      }
    }
  }

  return { versionName: nextVersion, versionCode: nextCode };
}

function resolveAndroidEnv() {
  const env = { ...process.env };
  if (!env.JAVA_HOME) {
    const jdkRoot = path.join(os.homedir(), ".gradle", "jdks");
    if (fs.existsSync(jdkRoot)) {
      const match = fs.readdirSync(jdkRoot).find((d) => d.startsWith("eclipse_adoptium-21"));
      if (match) env.JAVA_HOME = path.join(jdkRoot, match);
    }
    if (!env.JAVA_HOME) {
      const jbr = "C:\\Program Files\\Android\\Android Studio\\jbr";
      if (fs.existsSync(jbr)) env.JAVA_HOME = jbr;
    }
  }
  if (!env.ANDROID_HOME) {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const candidate = path.join(localAppData, "Android", "Sdk");
    if (fs.existsSync(candidate)) env.ANDROID_HOME = candidate;
  }
  return env;
}

function runStep(cmd, args, cwd, env) {
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  const ver = syncAllVersions(opts.bump, opts.notes);
  console.log(`[release-apk] Active version: v${ver.versionName} (versionCode=${ver.versionCode})`);

  if (opts.build) {
    const env = resolveAndroidEnv();
    runStep("npm", ["run", "typecheck"], root, env);
    runStep("npm", ["test"], root, env);
    runStep("npm", ["run", "test:py"], root, env);
    runStep("npm", ["run", "cap:sync"], root, env);

    const gradleCmd = process.platform === "win32" ? ".\\gradlew.bat" : "./gradlew";
    runStep(gradleCmd, ["assembleRelease", "--no-daemon"], path.join(root, "android"), env);

    const apkPath = path.join(
      root,
      "android",
      "app",
      "build",
      "outputs",
      "apk",
      "release",
      `GeoVoice-v${ver.versionName}-b${ver.versionCode}-release.apk`
    );
    if (fs.existsSync(apkPath)) {
      const stat = fs.statSync(apkPath);
      console.log(`[release-apk] release: ${apkPath} (${stat.size} bytes)`);
    }
  }
}
