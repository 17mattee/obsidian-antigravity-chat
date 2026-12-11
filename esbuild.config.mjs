import path from "path";
import esbuild from "esbuild";
import process from "process";
import builtins from "builtin-modules";
import fs from "fs";
import path from "path";
import os from "os";

const prod = process.argv[2] === "production";
const vaultPluginDir = path.join(
  os.homedir(),
  "Documents/Universita/Appunti_Obsidian/.obsidian/plugins/antigravity-gemini-chat"
);

fs.mkdirSync(vaultPluginDir, { recursive: true });
fs.copyFileSync("manifest.json", path.join(vaultPluginDir, "manifest.json"));
fs.copyFileSync("styles.css", path.join(vaultPluginDir, "styles.css"));

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", ...builtins],
  format: "cjs",
  target: "es2020",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  outfile: process.env.BUILD_OUT_DIR ? path.join(process.env.BUILD_OUT_DIR, "main.js") : path.join(vaultPluginDir, "main.js"),
});

if (prod) {
  await context.rebuild();
  process.exit(0);
} else {
  await context.watch();
}
