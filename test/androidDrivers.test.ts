import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  ANDROID_DRIVERS,
  analyzeManifest,
  androidDriverFor,
  androidToolRequirementFor,
  aapt2BadgingDriver,
  aapt2ManifestDriver,
  apksignerDriver,
  findElements,
  parseApksignerVerify,
  parseBadging,
  parseJadxClass,
  parseJadxErrorCount,
  parseXmlTree,
  jadxDriver,
  apktoolDriver,
  parseApktoolOutput,
} from "../src/security/providers/androidDrivers";

const FIXTURES = path.join(process.cwd(), "test", "fixtures", "android");
const read = (name: string) => fs.readFileSync(path.join(FIXTURES, name), "utf8");

const badging = read("aapt2-badging.txt");
const xmltree = read("aapt2-xmltree.txt");
const apksigner = read("apksigner-verify.txt");

// These fixtures are verbatim output captured from aapt2 2.20 / apksigner 0.9
// running against a real APK. Every assertion below is a fact the tools printed.

test("badging extracts package identity and SDK levels", () => {
  const info = parseBadging(badging);
  assert.equal(info.packageName, "com.projectakshith.trinity");
  assert.equal(info.versionCode, "1");
  assert.equal(info.versionName, "1.0");
  assert.equal(info.minSdkVersion, "24");
  assert.equal(info.targetSdkVersion, "36");
  assert.equal(info.compileSdkVersion, "36");
  assert.equal(info.applicationLabel, "Trinity");
  assert.equal(info.launchableActivity, "com.projectakshith.trinity.MainActivity");
  assert.equal(info.debuggable, true);
});

test("badging collects every declared permission and feature", () => {
  const info = parseBadging(badging);
  assert.ok(info.permissions.includes("android.permission.INTERNET"));
  assert.ok(info.permissions.includes("android.permission.SYSTEM_ALERT_WINDOW"));
  assert.ok(info.permissions.includes("com.projectakshith.trinity.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"));
  assert.equal(info.permissions.length, 9);
  assert.ok(info.features.includes("android.hardware.faketouch"));
  assert.deepEqual(info.densities, ["160", "240", "320", "480", "640", "65534"]);
});

test("xmltree resolves namespace, elements, and raw literals", () => {
  const tree = parseXmlTree(xmltree);
  assert.equal(tree.root?.element, "manifest");
  assert.equal(tree.namespaces.android, "http://schemas.android.com/apk/res/android");
  assert.ok(tree.elements > 40, `expected a full tree, saw ${tree.elements} elements`);

  const usesSdk = findElements(tree.root, node => node.element === "uses-sdk")[0];
  assert.equal(usesSdk.attributes.minSdkVersion, "24");
  assert.equal(usesSdk.attributes.targetSdkVersion, "36");
  // aapt2 prints a resource id alongside the attribute name.
  assert.equal(usesSdk.resourceIds.minSdkVersion, "0x0101020c");
});

test("manifest analysis reads application-level security flags", () => {
  const analysis = analyzeManifest(parseXmlTree(xmltree).root);
  assert.equal(analysis.packageName, "com.projectakshith.trinity");
  assert.equal(analysis.debuggable, true);
  assert.equal(analysis.allowBackup, true);
  assert.equal(analysis.minSdkVersion, "24");
  assert.equal(analysis.targetSdkVersion, "36");
});

test("manifest analysis maps components with exported state and authorities", () => {
  const analysis = analyzeManifest(parseXmlTree(xmltree).root);
  const byName = (suffix: string) => analysis.components.find(component => component.name.endsWith(suffix));

  const main = byName("MainActivity");
  assert.ok(main, "MainActivity must be present");
  assert.equal(main!.type, "activity");
  assert.equal(main!.exported, true);
  assert.ok(main!.actions.includes("android.intent.action.MAIN"));
  assert.ok(main!.categories.includes("android.intent.category.LAUNCHER"));

  const overlay = byName("TrinityOverlayService");
  assert.equal(overlay!.type, "service");
  assert.equal(overlay!.exported, false);

  const fileProvider = analysis.components.find(component => component.type === "provider" && component.authorities === "com.projectakshith.trinity.fileprovider");
  assert.ok(fileProvider, "fileprovider authority must be captured");
  assert.equal(fileProvider!.exported, false);

  // The only exported receiver carries DUMP protection and multiple filters.
  const profile = byName("ProfileInstallReceiver");
  assert.ok(profile, "profile installer receiver must be present");
  assert.equal(profile!.exported, true);
  assert.equal(profile!.permission, "android.permission.DUMP");
  assert.ok(profile!.actions.some(action => action.includes("INSTALL_PROFILE")));
});

test("an intent-filter without an explicit exported flag is treated as exported", () => {
  const fixture = [
    "E: manifest (line=2)",
    "  A: package=\"com.example.legacy\" (Raw: \"com.example.legacy\")",
    "  E: application (line=3)",
    "    E: activity (line=4)",
    "      A: http://schemas.android.com/apk/res/android:name(0x01010003)=\"com.example.legacy.ShareActivity\"",
    "      E: intent-filter (line=5)",
    "        E: action (line=6)",
    "          A: http://schemas.android.com/apk/res/android:name(0x01010003)=\"android.intent.action.SEND\"",
  ].join("\n");
  const analysis = analyzeManifest(parseXmlTree(fixture).root);
  const component = analysis.components[0];
  assert.equal(component.exported, true);
  assert.equal(component.exportedImplied, true);
  assert.equal(component.name, "com.example.legacy.ShareActivity");
});

test("deep links are extracted from intent-filter data elements", () => {
  const fixture = [
    "E: manifest (line=2)",
    "  A: package=\"com.example.links\"",
    "  E: application (line=3)",
    "    E: activity (line=4)",
    "      A: http://schemas.android.com/apk/res/android:name(0x01010003)=\"com.example.links.DeepActivity\"",
    "      A: http://schemas.android.com/apk/res/android:exported(0x01010010)=true",
    "      E: intent-filter (line=5)",
    "        E: action (line=6)",
    "          A: http://schemas.android.com/apk/res/android:name(0x01010003)=\"android.intent.action.VIEW\"",
    "        E: data (line=7)",
    "          A: http://schemas.android.com/apk/res/android:scheme(0x01010027)=\"https\"",
    "          A: http://schemas.android.com/apk/res/android:host(0x01010028)=\"app.example.com\"",
    "          A: http://schemas.android.com/apk/res/android:pathPrefix(0x0101002b)=\"/reset\"",
  ].join("\n");
  const analysis = analyzeManifest(parseXmlTree(fixture).root);
  const activity = analysis.components[0];
  assert.equal(activity.deepLinks.length, 1);
  assert.deepEqual(activity.deepLinks[0], { scheme: "https", host: "app.example.com", pathPrefix: "/reset" });
});

test("apksigner verify reports schemes, signer identity, and debug signing", () => {
  const report = parseApksignerVerify(apksigner);
  assert.equal(report.verifies, true);
  assert.equal(report.schemes.v1, false);
  assert.equal(report.schemes.v2, true);
  assert.equal(report.schemes.v3, false);
  assert.equal(report.signerCount, 1);
  assert.equal(report.signers[0].dn, "C=US, O=Android, CN=Android Debug");
  assert.equal(report.signers[0].sha256, "5a577c8511e1f297b84b57ddf0dc7f964e8a664fe1e71b0c93730a09aae3eb1c");
  assert.equal(report.signers[0].keyAlgorithm, "RSA");
  assert.equal(report.signers[0].keySizeBits, 2048);
  assert.equal(report.debugSigned, true);
});

test("an unsigned or invalid APK is reported as not verifying", () => {
  const report = parseApksignerVerify("DOES NOT VERIFY\nERROR: Missing META-INF/MANIFEST.MF\n");
  assert.equal(report.verifies, false);
  assert.equal(report.signerCount, 0);
  assert.equal(report.debugSigned, false);
});

test("drivers emit derived leads separate from raw observations", () => {
  const inventory = aapt2BadgingDriver.parse(badging);
  const kinds = inventory.observations.map(item => item.kind);
  assert.ok(kinds.includes("android_package"));
  assert.ok(kinds.includes("android_permission"));
  assert.ok(kinds.includes("android_debuggable"));

  const manifest = aapt2ManifestDriver.parse(xmltree);
  const exported = manifest.observations.filter(item => item.kind === "android_exported_component");
  assert.ok(exported.length > 0, "exported components must be surfaced");
  // Every exported lead is derived, never a raw observation.
  assert.ok(exported.every(item => item.confidence === "DERIVED"));

  const signing = apksignerDriver.parse(apksigner);
  const debugCert = signing.observations.find(item => item.kind === "android_debug_certificate");
  assert.ok(debugCert, "a debug certificate must raise a lead");
  assert.equal(debugCert!.confidence, "DERIVED");
});

test("every Android driver declares a closed schema and a local artifact", () => {
  for (const driver of ANDROID_DRIVERS) {
    assert.equal(driver.schema.type, "object", driver.id);
    assert.equal(driver.schema.additionalProperties, false, `${driver.id} must reject unknown arguments`);
    assert.deepEqual(driver.schema.required, ["apk"], driver.id);
    assert.equal(driver.localArtifact, true, driver.id);
    assert.deepEqual(driver.effects, ["read"], `${driver.id} must be read-only`);
  }
  assert.equal(androidDriverFor("android.manifest")?.id, "aapt2-manifest");
  assert.equal(androidDriverFor("android.inventory")?.id, "aapt2");
  assert.equal(androidDriverFor("android.signing")?.id, "apksigner");
});

test("artifact paths cannot escape the workspace", () => {
  const context = { workspaceRoot: "/tmp/engagement", artifactRoot: "/tmp/engagement/artifacts" };
  assert.throws(
    () => aapt2BadgingDriver.build({ apk: "../../etc/passwd" }, context),
    /inside the engagement workspace/,
  );
  assert.throws(() => aapt2BadgingDriver.build({ apk: "" }, context), /required/);
  assert.throws(() => aapt2BadgingDriver.build({ apk: "/etc/passwd" }, context), /inside the engagement workspace/);

  const ok = aapt2BadgingDriver.build({ apk: "sample.apk" }, context);
  assert.deepEqual(ok.argv, ["dump", "badging", "/tmp/engagement/artifacts/sample.apk"]);
  assert.equal(ok.targets.length, 1);
});

test("Android SDK tool requirements demand the SDK and Java environments", () => {
  for (const driver of [aapt2BadgingDriver, aapt2ManifestDriver, apksignerDriver]) {
    const requirement = androidToolRequirementFor(driver);
    assert.equal(requirement.tool, driver.executable);
    assert.ok(requirement.requiredEnv?.includes("ANDROID_HOME"), driver.id);
    assert.ok(requirement.requiredEnv?.includes("JAVA_HOME"), driver.id);
    assert.ok(requirement.sdkRelativePaths?.includes(driver.executable), driver.id);
  }
});

test("jadx is a standalone PATH provider with a strict version fingerprint", () => {
  const requirement = androidToolRequirementFor(jadxDriver);
  assert.equal(requirement.tool, "jadx");
  assert.deepEqual(requirement.executables, ["jadx"]);
  assert.equal(requirement.requiredEnv, undefined);
  assert.equal(requirement.sdkRelativePaths, undefined);
  assert.match("1.5.6", requirement.versionPattern);
  assert.doesNotMatch("unrelated jadx wrapper", requirement.versionPattern);
});

test("apktool is a closed smali/resource provider with bounded output parsing", async () => {
  const requirement = androidToolRequirementFor(apktoolDriver);
  assert.equal(requirement.tool, "apktool");
  assert.deepEqual(requirement.executables, ["apktool"]);
  assert.match("2.9.3", requirement.versionPattern!);

  const invocation = apktoolDriver.build({ apk: "sample.apk" }, {
    workspaceRoot: "/tmp/engagement",
    outputRoot: "/tmp/evidence/invocation/derived",
  });
  assert.deepEqual(invocation.argv, [
    "d", "--force", "--no-debug-info", "-o", "/tmp/evidence/invocation/derived", "/tmp/engagement/sample.apk",
  ]);
  assert.equal(invocation.writesFiles, true);
  assert.equal(invocation.targets[0], "/tmp/engagement/sample.apk");

  const parsed = parseApktoolOutput([
    "AndroidManifest.xml",
    "apktool.yml",
    "smali/com/example/MainActivity.smali",
    "smali_classes2/com/example/Other.smali",
    "res/layout/main.xml",
    "unknown.bin",
  ], "<manifest package=\"com.example.app\"></manifest>");
  assert.equal(parsed.smaliFiles, 2);
  assert.equal(parsed.resourceFiles, 1);
  assert.equal(parsed.manifestPackage, "com.example.app");
});

test("jadx parses captured JSON classes and partial-decompilation banners", () => {
  const info = parseJadxClass(read("jadx-class.json"));
  assert.ok(info);
  assert.equal(info.name, "androidx.webkit.PrerenderOperationCallback");
  assert.equal(info.package, "androidx.webkit");
  assert.equal(info.type, "interface");
  assert.equal(info.dex, "classes.dex");
  assert.equal(info.methodCount, 2);
  assert.equal(info.fieldCount, 0);
  assert.equal(parseJadxErrorCount("ERROR - finished with errors, count: 98"), 98);
  assert.equal(parseJadxErrorCount("INFO - finished"), null);
  assert.equal(parseJadxClass("{truncated"), null);
});

test("parsers tolerate malformed input without throwing", () => {
  assert.equal(parseBadging("").packageName, "");
  assert.equal(parseXmlTree("").root, null);
  assert.equal(analyzeManifest(null).components.length, 0);
  assert.equal(parseApksignerVerify("").verifies, false);

  // A truncated tree must still yield the elements it did contain.
  const truncated = "E: manifest (line=2)\n  E: application (line=3)\n    E: activity (line=4)";
  const partial = parseXmlTree(truncated);
  assert.equal(partial.root?.element, "manifest");
  assert.equal(partial.elements, 3);
});

test("xmltree attributes keep the resource id for downstream evidence", () => {
  const tree = parseXmlTree(xmltree);
  const application = findElements(tree.root, node => node.element === "application")[0];
  assert.equal(application.attributes.debuggable, "true");
  assert.equal(application.resourceIds.debuggable, "0x0101000f");
  const provider = findElements(tree.root, node => node.element === "provider")
    .find(node => node.attributes.authorities !== undefined);
  assert.ok(provider, "a provider with an authority must exist");
  assert.equal(provider!.resourceIds.authorities, "0x01010018");
});
