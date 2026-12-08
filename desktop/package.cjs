const { cp, mkdir, rename, rm, writeFile } = require("node:fs/promises");
const { basename, dirname, join } = require("node:path");
const electron = require("electron");
const { name, productName, version, main } = require("./package.json");

async function build() {
  const macOS = process.platform === "darwin";
  const electronDist = macOS ? dirname(dirname(dirname(electron))) : dirname(electron);
  const target = join(__dirname, "dist", `Klac-${process.platform}-${process.arch}`);
  const resources = macOS ? join("Klac.app", "Contents", "Resources") : "resources";
  const executable = macOS ? join("Klac.app", "Contents", "MacOS", "Electron")
    : process.platform === "win32" ? "Klac.exe" : "Klac";

  await rm(target, { recursive: true, force: true });
  await cp(electronDist, target, { recursive: true, verbatimSymlinks: true });
  if (macOS) {
    await rename(join(target, "Electron.app"), join(target, "Klac.app"));
  } else {
    await rename(join(target, basename(electron)), join(target, executable));
  }
  const appDir = join(target, resources, "app");
  await mkdir(appDir, { recursive: true });
  await cp(join(__dirname, main), join(appDir, main));
  await writeFile(join(appDir, "package.json"), JSON.stringify({ name, productName, version, main }));
  await cp(join(__dirname, "../web/dist"), join(target, resources, "web"), { recursive: true });
  console.log(join(target, executable));
}

build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
