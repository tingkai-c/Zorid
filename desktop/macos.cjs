const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } = require("node:fs/promises");
const { basename, dirname, join } = require("node:path");

// Keep the macOS signing identity across the rename.
const bundleID = "dev.klac.desktop";

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw new Error(`${command} could not run: ${result.error.code}`);
  if (result.status !== 0) {
    // Keep the generated keychain password and import arguments out of logs.
    const details = command === "security" ? args[0] : result.stderr || result.stdout || args[0];
    throw new Error(`${command} failed (${result.status}): ${details.trim()}`);
  }
  return result.stdout;
}

function setPlistString(plist, key, value) {
  run("plutil", ["-replace", key, "-string", value, plist]);
}

async function updateBundle(app, executable, version) {
  const contents = join(app, "Contents");
  await rename(join(contents, "MacOS", "Electron"), executable);
  const info = join(contents, "Info.plist");
  setPlistString(info, "CFBundleExecutable", "Zorid");
  setPlistString(info, "CFBundleDisplayName", "Zorid");
  setPlistString(info, "CFBundleName", "Zorid");
  setPlistString(info, "CFBundleIdentifier", bundleID);
  setPlistString(info, "CFBundleShortVersionString", version);
  setPlistString(info, "CFBundleVersion", version);

  const frameworks = join(contents, "Frameworks");
  for (const entry of await readdir(frameworks)) {
    if (!entry.startsWith("Electron Helper") || !entry.endsWith(".app")) continue;
    const electronName = basename(entry, ".app");
    const helperName = electronName.replace(/^Electron/, "Zorid");
    const helperApp = join(frameworks, entry);
    const helperContents = join(helperApp, "Contents");
    await rename(join(helperContents, "MacOS", electronName), join(helperContents, "MacOS", helperName));
    const helperInfo = join(helperContents, "Info.plist");
    const electronID = run("plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", helperInfo]).trim();
    const helperID = electronID.replace(/^com\.github\.Electron(?=\.)/i, bundleID);
    if (helperID === electronID) throw new Error(`Unexpected Electron helper bundle ID: ${electronID}`);
    setPlistString(helperInfo, "CFBundleExecutable", helperName);
    setPlistString(helperInfo, "CFBundleDisplayName", helperName);
    setPlistString(helperInfo, "CFBundleName", helperName);
    setPlistString(helperInfo, "CFBundleIdentifier", helperID);
    setPlistString(helperInfo, "CFBundleShortVersionString", version);
    setPlistString(helperInfo, "CFBundleVersion", version);
    await rename(helperApp, join(frameworks, `${helperName}.app`));
  }
}

function releaseCredentials() {
  const env = process.env;
  const certificate = env.ZORID_MAC_P12_BASE64 || env.KLAC_MAC_P12_BASE64;
  const password = env.ZORID_MAC_P12_PASSWORD || env.KLAC_MAC_P12_PASSWORD;
  const key = env.ZORID_NOTARY_KEY_BASE64 || env.KLAC_NOTARY_KEY_BASE64;
  const keyID = env.ZORID_NOTARY_KEY_ID || env.KLAC_NOTARY_KEY_ID;
  const issuer = env.ZORID_NOTARY_ISSUER_ID || env.KLAC_NOTARY_ISSUER_ID;
  const values = [certificate, password, key, keyID, issuer];
  if (!values.some(Boolean)) return null;
  if (!values.every(Boolean)) {
    throw new Error("Developer ID releases require ZORID_MAC_P12_BASE64, ZORID_MAC_P12_PASSWORD, ZORID_NOTARY_KEY_BASE64, ZORID_NOTARY_KEY_ID and ZORID_NOTARY_ISSUER_ID together.");
  }
  return { certificate, password, key, keyID, issuer };
}

async function importSigningIdentity(credentials, temp, keychain) {
  const certificate = join(temp, "developer-id.p12");
  await writeFile(certificate, Buffer.from(credentials.certificate, "base64"), { mode: 0o600 });
  const password = randomBytes(24).toString("hex");
  run("security", ["create-keychain", "-p", password, keychain]);
  run("security", ["unlock-keychain", "-p", password, keychain]);
  const searchList = run("security", ["list-keychains", "-d", "user"])
    .split("\n").map(line => line.trim().replace(/^"|"$/g, "")).filter(Boolean);
  run("security", ["list-keychains", "-d", "user", "-s", keychain, ...searchList]);
  run("security", ["import", certificate, "-k", keychain, "-P", credentials.password, "-T", "/usr/bin/codesign"]);
  run("security", ["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password, keychain]);
  const identities = run("security", ["find-identity", "-v", "-p", "codesigning", keychain]);
  const matches = [...identities.matchAll(/^\s*\d+\) ([A-Fa-f\d]{40}) "Developer ID Application: .+"$/gm)];
  if (matches.length !== 1) {
    throw new Error("The signing keychain must contain exactly one valid Developer ID Application identity.");
  }
  return matches[0][1];
}

async function signApp(app, identity, keychain) {
  const { sign } = await import("@electron/osx-sign");
  await sign({
    app,
    platform: "darwin",
    identity,
    keychain,
    // The release identity provides a Team ID, so it can use library validation.
    identityValidation: identity !== "-",
    preAutoEntitlements: false,
    optionsForFile: identity === "-" ? () => ({
      entitlements: join(__dirname, "macos-adhoc-entitlements.plist"),
      timestamp: "none",
    }) : undefined,
  });
}

async function createDiskImage(app, temp, version) {
  const stage = join(temp, "image");
  await mkdir(stage);
  run("ditto", [app, join(stage, "Zorid.app")]);
  await symlink("/Applications", join(stage, "Applications"));
  const image = join(temp, `Zorid-${version}-mac-${process.arch}.dmg`);
  run("hdiutil", ["create", "-volname", "Zorid", "-srcfolder", stage, "-fs", "HFS+", "-format", "UDZO", image]);
  return image;
}

async function notarizeDiskImage(image, credentials, identity, keychain, temp) {
  const keyFile = join(temp, "notary.p8");
  await writeFile(keyFile, Buffer.from(credentials.key, "base64"), { mode: 0o600 });
  run("codesign", ["--sign", identity, "--keychain", keychain, "--timestamp", image]);
  const result = JSON.parse(run("xcrun", [
    "notarytool", "submit", image, "--key", keyFile, "--key-id", credentials.keyID,
    "--issuer", credentials.issuer, "--wait", "--timeout", "30m", "--output-format", "json",
  ]));
  if (result.status !== "Accepted") {
    const log = run("xcrun", [
      "notarytool", "log", result.id, "--key", keyFile, "--key-id", credentials.keyID, "--issuer", credentials.issuer,
    ]);
    throw new Error(`Apple notarization ${result.status}: ${log}`);
  }
  run("xcrun", ["stapler", "staple", image]);
  run("xcrun", ["stapler", "validate", image]);
}

async function packageMac({ app, executable, version, makeDiskImage }) {
  const credentials = makeDiskImage ? releaseCredentials() : null;
  await updateBundle(app, executable, version);
  if (!makeDiskImage) {
    await signApp(app, "-");
    return;
  }

  const dist = dirname(dirname(app));
  const temp = await mkdtemp(join(dist, ".macos-"));
  const keychain = credentials ? join(temp, "signing.keychain-db") : undefined;
  try {
    const identity = credentials ? await importSigningIdentity(credentials, temp, keychain) : "-";
    await signApp(app, identity, keychain);
    const image = await createDiskImage(app, temp, version);
    if (credentials) await notarizeDiskImage(image, credentials, identity, keychain, temp);
    run("hdiutil", ["verify", image]);
    const output = join(dist, basename(image));
    await rename(image, output);
    console.log(output);
  } finally {
    if (keychain) spawnSync("security", ["delete-keychain", keychain], { stdio: "ignore" });
    await rm(temp, { recursive: true, force: true });
  }
}

module.exports = { packageMac };
