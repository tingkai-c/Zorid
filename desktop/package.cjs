const { cp, mkdir, rename, rm, writeFile } = require("node:fs/promises");
const { basename, dirname, join } = require("node:path");
const { name, productName, version: packageVersion, main } = require("./package.json");

async function build() {
  const macOS = process.platform === "darwin";
  const makeDiskImage = process.argv.includes("--dmg");
  const version = process.env.KLAC_RELEASE_VERSION ?? packageVersion;
  if (makeDiskImage && !macOS) {
    throw new Error("Building a macOS disk image requires macOS.");
  }
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error("KLAC_RELEASE_VERSION must use major.minor.patch.");
  }
  const electron = require("electron");
  const electronDist = macOS ? dirname(dirname(dirname(electron))) : dirname(electron);
  const target = join(__dirname, "dist", `Klac-${process.platform}-${process.arch}`);
  const app = join(target, "Klac.app");
  const resources = macOS ? join(app, "Contents", "Resources") : join(target, "resources");
  const executable = macOS ? join(app, "Contents", "MacOS", "Klac")
    : process.platform === "win32" ? "Klac.exe" : "Klac";

  await rm(target, { recursive: true, force: true });
  await cp(electronDist, target, { recursive: true, verbatimSymlinks: true });
  if (macOS) {
    await rename(join(target, "Electron.app"), join(target, "Klac.app"));
  } else {
    await rename(join(target, basename(electron)), join(target, executable));
  }
  const appDir = join(resources, "app");
  await mkdir(appDir, { recursive: true });
  await cp(join(__dirname, main), join(appDir, main));
  await writeFile(join(appDir, "package.json"), JSON.stringify({ name, productName, version, main }));
  await cp(join(__dirname, "../web/dist"), join(resources, "web"), { recursive: true });
  if (macOS) {
    const { packageMac } = require("./macos.cjs");
    await packageMac({ app, executable, version, makeDiskImage });
  }
  console.log(macOS ? executable : join(target, executable));
}

build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
