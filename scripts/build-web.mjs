import esbuild from "esbuild";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const distDir = path.join(root, "dist");
const dbSrc = path.join(root, "public", "assets", "databases", "geovoice_offline.db");

if (!fs.existsSync(dbSrc) || process.argv.includes("--rebuild-db")) {
  console.log("[build:web] Building pre-populated SQLite database...");
  const py = spawnSync("python", ["scripts/build_offline_db.py"], {
    cwd: root,
    stdio: "inherit",
  });
  if (py.status !== 0) {
    process.exit(py.status ?? 1);
  }
}

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(path.join(distDir, "css"), { recursive: true });
fs.mkdirSync(path.join(distDir, "js"), { recursive: true });
fs.mkdirSync(path.join(distDir, "assets", "databases"), { recursive: true });

fs.copyFileSync(path.join(root, "public", "index.html"), path.join(distDir, "index.html"));
fs.copyFileSync(path.join(root, "public", "css", "tokens.css"), path.join(distDir, "css", "tokens.css"));
fs.copyFileSync(path.join(root, "public", "css", "app.css"), path.join(distDir, "css", "app.css"));
fs.copyFileSync(path.join(root, "public", "js", "boot.js"), path.join(distDir, "js", "boot.js"));
fs.copyFileSync(dbSrc, path.join(distDir, "assets", "databases", "geovoice_offline.db"));

const iconSrc = path.join(root, "assets", "icon.png");
if (fs.existsSync(iconSrc)) {
  fs.copyFileSync(iconSrc, path.join(distDir, "icon.png"));
}

await esbuild.build({
  entryPoints: [path.join(root, "public", "js", "main.js")],
  bundle: true,
  format: "esm",
  target: ["es2022"],
  minify: true,
  sourcemap: false,
  outfile: path.join(distDir, "js", "main.js"),
});

console.log("[build:web] Built dist/ (with geovoice_offline.db) successfully.");
