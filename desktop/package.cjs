const { execFileSync } = require("node:child_process");
const { cp, mkdir, rename, rm, writeFile } = require("node:fs/promises");
const { basename, dirname, join } = require("node:path");
const { name, productName, version: packageVersion, main } = require("./package.json");

async function build() {
  const macOS = process.platform === "darwin";
  const makeDiskImage = process.argv.includes("--dmg");
  const version = process.env.ZORID_RELEASE_VERSION ?? process.env.KLAC_RELEASE_VERSION ?? packageVersion;
  if (makeDiskImage && !macOS) {
    throw new Error("Building a macOS disk image requires macOS.");
  }
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error("ZORID_RELEASE_VERSION must use major.minor.patch.");
  }
  const electron = require("electron");
  const electronDist = macOS ? dirname(dirname(dirname(electron))) : dirname(electron);
  const target = join(__dirname, "dist", `Zorid-${process.platform}-${process.arch}`);
  const app = join(target, "Zorid.app");
  const resources = macOS ? join(app, "Contents", "Resources") : join(target, "resources");
  const windows = process.platform === "win32";
  const executable = macOS ? join(app, "Contents", "MacOS", "Zorid") : windows ? "Zorid.exe" : "Zorid";

  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  await cp(electronDist, macOS ? app : target, { recursive: true, verbatimSymlinks: true });
  if (!macOS) {
    await rename(join(target, basename(electron)), join(target, executable));
  }
  const appDir = join(resources, "app");
  await mkdir(appDir, { recursive: true });
  for (const file of [main, "preload.cjs", "native-auth.cjs"]) {
    await cp(join(__dirname, file), join(appDir, file));
  }
  await writeFile(join(appDir, "package.json"), JSON.stringify({ name, productName, version, main }));
  await cp(join(__dirname, "../web/dist"), join(resources, "web"), { recursive: true });
  const cliDir = macOS ? join(app, "Contents", "Helpers") : join(resources, "bin");
  await mkdir(cliDir, { recursive: true });
  const goArch = { x64: "amd64", ia32: "386" }[process.arch] ?? process.arch;
  execFileSync("go", ["build", "-trimpath", "-o", join(cliDir, windows ? "zorid.exe" : "zorid"), "."], {
    cwd: join(__dirname, "../cli"),
    env: { ...process.env, CGO_ENABLED: "0", GOOS: windows ? "windows" : process.platform, GOARCH: goArch, GOWORK: "off" },
    stdio: "inherit",
  });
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
