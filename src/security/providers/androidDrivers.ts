import type { ProviderDriver, NormalizedObservation, ProviderInvocation, ProviderParseResult, DriverBuildContext } from "./types.js";
import { observation, resolveInsideWorkspace } from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";

/**
 * Android static analysis drivers.
 *
 * Every parser here was written against output captured from the real tools on
 * a real APK, not against documentation or expectation. The fixture files in
 * test/fixtures/android are that captured output, so a2aptool upgrade that
 * changes formatting breaks a test rather than silently producing nothing.
 */

const ANDROID_NS = "http://schemas.android.com/apk/res/android";

// ---------------------------------------------------------------------------
// aapt2 badging
// ---------------------------------------------------------------------------

export interface BadgingInfo {
  packageName: string;
  versionCode?: string;
  versionName?: string;
  minSdkVersion?: string;
  targetSdkVersion?: string;
  compileSdkVersion?: string;
  applicationLabel?: string;
  launchableActivity?: string;
  permissions: string[];
  declaredPermissions: string[];
  features: string[];
  nativeCode: string[];
  densities: string[];
  debuggable: boolean;
  /** Lines aapt2 emitted that this parser did not classify. */
  unparsed: number;
}

function q(value: string): string {
  return value.replace(/^'+|'+$/g, "").replace(/^"+|"+$/g, "");
}

/**
 * Parses `aapt2 dump badging` output.
 *
 * Format is line-oriented `key: attr='value' attr='value'`, plus flag lines
 * with no colon (`application-debuggable`) and indented continuation lines
 * (`  uses-feature: ...`).
 */
export function parseBadging(text: string): BadgingInfo {
  const info: BadgingInfo = {
    packageName: "",
    permissions: [],
    declaredPermissions: [],
    features: [],
    nativeCode: [],
    densities: [],
    debuggable: false,
    unparsed: 0,
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line === "application-debuggable") { info.debuggable = true; continue; }

    const colon = line.indexOf(":");
    if (colon === -1) { info.unparsed += 1; continue; }
    const key = line.slice(0, colon).trim();
    const rest = line.slice(colon + 1).trim();

    if (key === "package") {
      const name = /name='([^']*)'/.exec(rest)?.[1];
      if (name) info.packageName = name;
      info.versionCode = /versionCode='([^']*)'/.exec(rest)?.[1] ?? info.versionCode;
      info.versionName = /versionName='([^']*)'/.exec(rest)?.[1] ?? info.versionName;
      info.compileSdkVersion = /compileSdkVersion='([^']*)'/.exec(rest)?.[1] ?? info.compileSdkVersion;
      continue;
    }
    if (key === "minSdkVersion") { info.minSdkVersion = q(rest); continue; }
    if (key === "targetSdkVersion") { info.targetSdkVersion = q(rest); continue; }
    if (key === "sdkVersion") { info.minSdkVersion ??= q(rest); continue; }
    if (key === "application-label") { info.applicationLabel = q(rest); continue; }
    if (key === "launchable-activity") {
      info.launchableActivity = /name='([^']*)'/.exec(rest)?.[1] ?? info.launchableActivity;
      continue;
    }
    if (key === "uses-permission") {
      const name = /name='([^']*)'/.exec(rest)?.[1];
      if (name) info.permissions.push(name);
      continue;
    }
    if (key === "permission") {
      const name = /name='([^']*)'/.exec(rest)?.[1];
      if (name) info.declaredPermissions.push(name);
      continue;
    }
    if (key === "uses-feature") {
      const name = /name='([^']*)'/.exec(rest)?.[1] ?? (/,([A-Za-z0-9_.]+)/.exec(rest)?.[1] ?? "");
      if (name) info.features.push(name);
      continue;
    }
    if (key === "native-code") {
      info.nativeCode.push(...[...rest.matchAll(/'([^']+)'/g)].map(match => match[1]));
      continue;
    }
    if (key === "densities") {
      info.densities.push(...[...rest.matchAll(/'([^']+)'/g)].map(match => match[1]));
      continue;
    }
    // Labels per locale, icon sizes, locales, screens and feature metadata are
    // recorded as unparsed rather than guessed at.
    if (key.startsWith("application-label-") || key.startsWith("application-icon") || key === "feature-group") continue;
    if (key === "locales" || key === "supports-screens" || key === "supports-any-density" || key === "uses-implied-feature" || key === "property") continue;
    if (key === "main" || key === "other-receivers" || key === "other-services") continue;
    info.unparsed += 1;
  }
  return info;
}

// ---------------------------------------------------------------------------
// aapt2 xmltree
// ---------------------------------------------------------------------------

export interface AxmlNode {
  element: string;
  line?: number;
  attributes: Record<string, string>;
  /** Resource id per attribute name, when aapt2 printed one. */
  resourceIds: Record<string, string>;
  children: AxmlNode[];
}

/**
 * Parses `aapt2 dump xmltree --file AndroidManifest.xml`.
 *
 * The format is indentation-scoped: an `E:` line opens an element whose scope
 * lasts until indentation returns to its level. `A:` lines belong to the
 * enclosing element. Namespace declarations appear as `N:` lines.
 */
export function parseXmlTree(text: string): { root: AxmlNode | null; namespaces: Record<string, string>; elements: number } {
  const namespaces: Record<string, string> = {};
  const stack: Array<{ indent: number; node: AxmlNode }> = [];
  let root: AxmlNode | null = null;
  let elements = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const line = rawLine.trim();

    if (line.startsWith("N: ")) {
      const match = /^N:\s+([^=]*)=(.*?)(?:\s+\(line=\d+\))?$/.exec(line);
      if (match) namespaces[match[1].trim()] = match[2].trim();
      continue;
    }

    if (line.startsWith("E: ")) {
      const match = /^E:\s+([A-Za-z0-9_.-]+)(?:\s+\(line=(\d+)\))?/.exec(line);
      if (!match) continue;
      const node: AxmlNode = {
        element: match[1],
        ...(match[2] ? { line: Number(match[2]) } : {}),
        attributes: {},
        resourceIds: {},
        children: [],
      };
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      if (stack.length) stack[stack.length - 1].node.children.push(node);
      else if (!root) root = node;
      stack.push({ indent, node });
      elements += 1;
      continue;
    }

    if (line.startsWith("A: ")) {
      if (!stack.length) continue;
      const node = stack[stack.length - 1].node;
      let body = line.slice(3);

      // A trailing (Raw: "...") is the literal the compiler kept.
      let rawLiteral: string | undefined;
      const rawMatch = /\s+\(Raw:\s*(.*)\)$/.exec(body);
      if (rawMatch) { rawLiteral = q(rawMatch[1].trim()); body = body.slice(0, rawMatch.index); }

      // A resource id is printed as name(0x01010003).
      let resourceId: string | undefined;
      const idMatch = /\((0x[0-9a-fA-F]+)\)/.exec(body);
      if (idMatch) { resourceId = idMatch[1]; body = body.replace(idMatch[0], ""); }

      const equals = body.indexOf("=");
      if (equals === -1) continue;
      let key = body.slice(0, equals).trim();
      let value = body.slice(equals + 1).trim();

      // Key may be namespace-qualified: ns:name — the last colon delimits.
      const lastColon = key.lastIndexOf(":");
      if (lastColon !== -1) key = key.slice(lastColon + 1);
      key = key.trim();

      if (value.startsWith("@0x")) value = value;
      else if (/^".*"$/.test(value)) value = q(value);
      else if (rawLiteral !== undefined) value = rawLiteral;
      else value = q(value);

      if (key) {
        node.attributes[key] = value;
        if (resourceId) node.resourceIds[key] = resourceId;
      }
    }
  }
  return { root, namespaces, elements };
}

/** Depth-first search over a parsed manifest. */
export function findElements(node: AxmlNode | null, predicate: (node: AxmlNode) => boolean): AxmlNode[] {
  if (!node) return [];
  const found: AxmlNode[] = [];
  const walk = (current: AxmlNode) => {
    if (predicate(current)) found.push(current);
    for (const child of current.children) walk(child);
  };
  walk(node);
  return found;
}

export interface ManifestComponent {
  type: "activity" | "activity-alias" | "service" | "receiver" | "provider";
  name: string;
  exported: boolean;
  /** True when exported was not declared but an intent-filter implies it. */
  exportedImplied: boolean;
  permission?: string;
  authorities?: string;
  process?: string;
  enabled: boolean;
  actions: string[];
  categories: string[];
  deepLinks: Array<{ scheme?: string; host?: string; pathPrefix?: string }>;
  line?: number;
}

export interface ManifestAnalysis {
  packageName?: string;
  minSdkVersion?: string;
  targetSdkVersion?: string;
  debuggable: boolean;
  allowBackup?: boolean;
  usesCleartextTraffic?: boolean;
  networkSecurityConfig?: string;
  components: ManifestComponent[];
  permissions: string[];
  features: string[];
}

const COMPONENT_TAGS = new Set(["activity", "activity-alias", "service", "receiver", "provider"]);

/** Extracts components, their exported state, and deep links from a manifest tree. */
export function analyzeManifest(root: AxmlNode | null): ManifestAnalysis {
  const analysis: ManifestAnalysis = { debuggable: false, components: [], permissions: [], features: [] };
  if (!root) return analysis;

  const usesSdk = findElements(root, node => node.element === "uses-sdk")[0];
  if (usesSdk) {
    analysis.minSdkVersion = usesSdk.attributes.minSdkVersion;
    analysis.targetSdkVersion = usesSdk.attributes.targetSdkVersion;
  }
  const manifestElement = root.element === "manifest" ? root : findElements(root, node => node.element === "manifest")[0];
  if (manifestElement?.attributes.package) analysis.packageName = manifestElement.attributes.package;

  const application = findElements(root, node => node.element === "application")[0];
  if (application) {
    analysis.debuggable = application.attributes.debuggable === "true" || application.attributes.debuggable === "0xffffffff";
    if (application.attributes.allowBackup !== undefined) analysis.allowBackup = application.attributes.allowBackup === "true";
    if (application.attributes.usesCleartextTraffic !== undefined) {
      analysis.usesCleartextTraffic = application.attributes.usesCleartextTraffic === "true";
    }
    if (application.attributes.networkSecurityConfig) analysis.networkSecurityConfig = application.attributes.networkSecurityConfig;
  }

  for (const node of findElements(root, candidate => candidate.element === "uses-permission")) {
    if (node.attributes.name) analysis.permissions.push(node.attributes.name);
  }
  for (const node of findElements(root, candidate => candidate.element === "uses-feature")) {
    if (node.attributes.name) analysis.features.push(node.attributes.name);
  }

  for (const node of findElements(root, candidate => COMPONENT_TAGS.has(candidate.element))) {
    const intentFilters = node.children.filter(child => child.element === "intent-filter");
    const declaredExported = node.attributes.exported;
    const actions: string[] = [];
    const categories: string[] = [];
    const deepLinks: ManifestComponent["deepLinks"] = [];
    for (const filter of intentFilters) {
      for (const child of filter.children) {
        if (child.element === "action" && child.attributes.name) actions.push(child.attributes.name);
        if (child.element === "category" && child.attributes.name) categories.push(child.attributes.name);
        if (child.element === "data") {
          deepLinks.push({
            ...(child.attributes.scheme ? { scheme: child.attributes.scheme } : {}),
            ...(child.attributes.host ? { host: child.attributes.host } : {}),
            ...(child.attributes.pathPrefix ? { pathPrefix: child.attributes.pathPrefix } : {}),
          });
        }
      }
    }
    // Pre-Android-12, a component with an intent-filter defaulted to exported.
    const implied = declaredExported === undefined && intentFilters.length > 0;
    analysis.components.push({
      type: node.element as ManifestComponent["type"],
      name: node.attributes.name ?? "",
      exported: declaredExported === "true" || implied,
      exportedImplied: implied,
      ...(node.attributes.permission ? { permission: node.attributes.permission } : {}),
      ...(node.attributes.authorities ? { authorities: node.attributes.authorities } : {}),
      ...(node.attributes.process ? { process: node.attributes.process } : {}),
      enabled: node.attributes.enabled !== "false",
      actions,
      categories,
      deepLinks,
      ...(node.line ? { line: node.line } : {}),
    });
  }
  return analysis;
}

// ---------------------------------------------------------------------------
// apksigner verify
// ---------------------------------------------------------------------------

export interface SigningReport {
  verifies: boolean;
  schemes: { v1: boolean; v2: boolean; v3: boolean; v3_1: boolean; v4: boolean; sourceStamp: boolean };
  signerCount: number;
  signers: Array<{
    dn?: string;
    sha256?: string;
    sha1?: string;
    md5?: string;
    keyAlgorithm?: string;
    keySizeBits?: number;
    publicKeySha256?: string;
  }>;
  /** True when any signer certificate looks like the Android debug keystore. */
  debugSigned: boolean;
}

export function parseApksignerVerify(text: string): SigningReport {
  const report: SigningReport = {
    verifies: /^\s*Verifies\s*$/m.test(text),
    schemes: { v1: false, v2: false, v3: false, v3_1: false, v4: false, sourceStamp: false },
    signerCount: 0,
    signers: [],
    debugSigned: false,
  };

  const flag = (label: RegExp, target: keyof SigningReport["schemes"]) => {
    const match = label.exec(text);
    if (match) report.schemes[target] = match[1].trim() === "true";
  };
  flag(/v1 scheme[^:]*:\s*(true|false)/i, "v1");
  flag(/v2 scheme[^:]*:\s*(true|false)/i, "v2");
  flag(/v3\.1 scheme[^:]*:\s*(true|false)/i, "v3_1");
  flag(/v3 scheme[^:]*:\s*(true|false)/i, "v3");
  flag(/v4 scheme[^:]*:\s*(true|false)/i, "v4");
  flag(/SourceStamp:\s*(true|false)/i, "sourceStamp");

  report.signerCount = Number(/Number of signers:\s*(\d+)/.exec(text)?.[1] ?? 0);

  for (const match of text.matchAll(/Signer #(\d+) ([^:\n]+):\s*(.+)/g)) {
    const index = Number(match[1]) - 1;
    const field = match[2].trim().toLowerCase();
    const value = match[3].trim();
    const signer = (report.signers[index] ??= {});
    if (field === "certificate dn") signer.dn = value;
    else if (field === "certificate sha-256 digest") signer.sha256 = value;
    else if (field === "certificate sha-1 digest") signer.sha1 = value;
    else if (field === "certificate md5 digest") signer.md5 = value;
    else if (field === "key algorithm") signer.keyAlgorithm = value;
    else if (field === "key size (bits)") signer.keySizeBits = Number(value);
    else if (field === "public key sha-256 digest") signer.publicKeySha256 = value;
  }

  report.debugSigned = report.signers.some(signer => /CN=Android Debug/i.test(signer.dn ?? ""));
  return report;
}

// ---------------------------------------------------------------------------
// Driver definitions
// ---------------------------------------------------------------------------

const APK_PATH_SCHEMA = {
  type: "string",
  minLength: 1,
  maxLength: 512,
  description: "APK/AAB/APKS path relative to the engagement workspace.",
} as const;

function artifactArg(args: Record<string, unknown>, context: DriverBuildContext): string {
  const root = context.artifactRoot ?? context.workspaceRoot;
  return resolveInsideWorkspace(root, args.apk, "apk");
}

export const aapt2BadgingDriver: ProviderDriver = {
  id: "aapt2",
  capability: "android.inventory",
  executable: "aapt2",
  parserVersion: "1",
  effects: ["read"],
  displayName: "aapt2 badging",
  localArtifact: true,
  schema: { type: "object", additionalProperties: false, properties: { apk: APK_PATH_SCHEMA }, required: ["apk"] },
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const apk = artifactArg(args, context);
    return { argv: ["dump", "badging", apk], targets: [apk], requests: 1, notes: [] };
  },
  parse(stdout): ProviderParseResult {
    const info = parseBadging(stdout);
    const observations: NormalizedObservation[] = [];
    const target = info.packageName || "unknown-package";
    observations.push(observation("android_package", target, {
      packageName: info.packageName,
      versionCode: info.versionCode,
      versionName: info.versionName,
      minSdkVersion: info.minSdkVersion,
      targetSdkVersion: info.targetSdkVersion,
      compileSdkVersion: info.compileSdkVersion,
      applicationLabel: info.applicationLabel,
      launchableActivity: info.launchableActivity,
      debuggable: info.debuggable,
      nativeCode: info.nativeCode,
      densities: info.densities,
    }, 0));
    if (info.debuggable) {
      observations.push(observation("android_debuggable", target, { source: "aapt2 badging" }, 0));
    }
    for (const permission of info.permissions) {
      observations.push(observation("android_permission", target, { permission, declared: false }, 0));
    }
    for (const permission of info.declaredPermissions) {
      observations.push(observation("android_permission", target, { permission, declared: true }, 0));
    }
    for (const [index, abi] of info.nativeCode.entries()) {
      observations.push(observation("android_native_abi", target, { abi }, index));
    }
    return {
      observations,
      malformed: info.unparsed,
      notes: info.unparsed ? [`${info.unparsed} badging line(s) not classified`] : [],
    };
  },
};

export const aapt2ManifestDriver: ProviderDriver = {
  id: "aapt2-manifest",
  capability: "android.manifest",
  executable: "aapt2",
  parserVersion: "1",
  effects: ["read"],
  displayName: "aapt2 manifest",
  localArtifact: true,
  schema: { type: "object", additionalProperties: false, properties: { apk: APK_PATH_SCHEMA }, required: ["apk"] },
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const apk = artifactArg(args, context);
    return {
      argv: ["dump", "xmltree", "--file", "AndroidManifest.xml", apk],
      targets: [apk],
      requests: 1,
      notes: [],
    };
  },
  parse(stdout): ProviderParseResult {
    const tree = parseXmlTree(stdout);
    if (!tree.root) {
      return { observations: [], malformed: 1, notes: ["xmltree produced no root element"] };
    }
    const analysis = analyzeManifest(tree.root);
    const target = analysis.packageName ?? "unknown-package";
    const observations: NormalizedObservation[] = [];
    let index = 0;

    observations.push(observation("android_manifest", target, {
      packageName: analysis.packageName,
      minSdkVersion: analysis.minSdkVersion,
      targetSdkVersion: analysis.targetSdkVersion,
      debuggable: analysis.debuggable,
      allowBackup: analysis.allowBackup,
      usesCleartextTraffic: analysis.usesCleartextTraffic,
      networkSecurityConfig: analysis.networkSecurityConfig,
      components: analysis.components.length,
      elements: tree.elements,
    }, index++));

    if (analysis.debuggable) {
      observations.push(observation("android_debuggable", target, { source: "AndroidManifest application", attribute: "android:debuggable" }, index++));
    }
    if (analysis.allowBackup === true) {
      observations.push(observation("android_allow_backup", target, { attribute: "android:allowBackup" }, index++));
    }
    if (analysis.usesCleartextTraffic === true) {
      observations.push(observation("android_cleartext_traffic", target, { attribute: "android:usesCleartextTraffic" }, index++));
    }

    for (const permission of analysis.permissions) {
      observations.push(observation("android_permission", target, { permission, declared: false }, index++));
    }

    for (const component of analysis.components) {
      const attributes: Record<string, unknown> = {
        type: component.type,
        name: component.name,
        exported: component.exported,
        exportedImplied: component.exportedImplied,
        enabled: component.enabled,
      };
      if (component.permission) attributes.permission = component.permission;
      if (component.authorities) attributes.authorities = component.authorities;
      if (component.process) attributes.process = component.process;
      if (component.actions.length) attributes.actions = [...new Set(component.actions)];
      if (component.categories.length) attributes.categories = [...new Set(component.categories)];
      if (component.line) attributes.line = component.line;
      observations.push(observation("android_component", `${target}#${component.name}`, attributes, index++));

      // An exported component reachable without a permission is the lead that
      // actually matters; it is separated so the model does not have to filter.
      if (component.exported && !component.permission) {
        observations.push(observation("android_exported_component", `${target}#${component.name}`, {
          type: component.type,
          name: component.name,
          exportedImplied: component.exportedImplied,
          ...(component.authorities ? { authorities: component.authorities } : {}),
          ...(component.actions.length ? { actions: [...new Set(component.actions)] } : {}),
        }, index++, "DERIVED"));
      }

      for (const link of component.deepLinks) {
        if (!link.scheme && !link.host) continue;
        observations.push(observation("android_deep_link", `${target}#${component.name}`, {
          ...link,
          exported: component.exported,
        }, index++));
      }
    }

    return { observations, malformed: 0, notes: [] };
  },
};

export const apksignerDriver: ProviderDriver = {
  id: "apksigner",
  capability: "android.signing",
  executable: "apksigner",
  parserVersion: "1",
  effects: ["read"],
  displayName: "apksigner",
  localArtifact: true,
  schema: { type: "object", additionalProperties: false, properties: { apk: APK_PATH_SCHEMA }, required: ["apk"] },
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const apk = artifactArg(args, context);
    return { argv: ["verify", "--verbose", "--print-certs", apk], targets: [apk], requests: 1, notes: [] };
  },
  parse(stdout): ProviderParseResult {
    const report = parseApksignerVerify(stdout);
    const observations: NormalizedObservation[] = [
      observation("android_signing", "apk", {
        verifies: report.verifies,
        schemes: report.schemes,
        signerCount: report.signerCount,
        debugSigned: report.debugSigned,
      }, 0),
    ];
    report.signers.forEach((signer, index) => {
      observations.push(observation("android_signer", signer.dn ?? `signer-${index + 1}`, {
        ...signer,
        debugCertificate: /CN=Android Debug/i.test(signer.dn ?? ""),
      }, index + 1));
    });
    if (report.debugSigned) {
      observations.push(observation("android_debug_certificate", "apk", { reason: "certificate DN is CN=Android Debug" }, report.signers.length + 1, "DERIVED"));
    }
    if (!report.verifies) {
      observations.push(observation("android_signature_invalid", "apk", { reason: "apksigner reported no verifying signature" }, report.signers.length + 2));
    }
    return { observations, malformed: report.verifies ? 0 : 0, notes: [] };
  },
};

// ---------------------------------------------------------------------------
// Tool requirements
// ---------------------------------------------------------------------------

/**
 * Version fingerprints captured from the real binaries:
 *   aapt2      -> "Android Asset Packaging Tool (aapt) 2.20-13193326"
 *   apksigner  -> "0.9"
 *   jadx       -> "1.5.6"
 * aapt2 prints one version line; apksigner prints the bare number; jadx prints
 * the bare number. The patterns tolerate all three shapes.
 */
const SDK_VERSION_PATTERNS: Readonly<Record<string, RegExp>> = {
  aapt2: /\b(\d+\.\d+(?:\.\d+)?)-\d+\b/,
  apksigner: /^\s*v?(\d+\.\d+(?:\.\d+)?)\s*$/m,
  jadx: /^\s*v?(\d+\.\d+(?:\.\d+)?)\s*$/m,
};

const sdkTool = (tool: string, extra: Partial<ToolRequirement> = {}): ToolRequirement => ({
  tool,
  executables: [tool],
  versionArgs: tool === "aapt2" ? ["version"] : ["--version"],
  versionPattern: SDK_VERSION_PATTERNS[tool],
  requiredEnv: ["ANDROID_HOME", "JAVA_HOME"],
  sdkRelativePaths: [tool],
  sdkRootEnv: ["ANDROID_HOME"],
  description: `Android build-tools ${tool}`,
  estimatedBytes: 90_000_000,
  manual: {
    darwin: "Install Android SDK build-tools: sdkmanager --install 'build-tools;36.0.0'",
    linux: "Install Android SDK build-tools: sdkmanager --install 'build-tools;36.0.0'",
  },
  ...extra,
});

// ---------------------------------------------------------------------------
// jadx
// ---------------------------------------------------------------------------

export interface JadxClassInfo {
  name: string;
  package: string;
  type: string;
  dex: string;
  methodCount: number;
  fieldCount: number;
  accessFlags: number;
}

/**
 * Parses one jadx `--output-format json` class file.
 *
 * Real shape, captured from jadx 1.5.6:
 *   { package, type, dex, fields[], methods[], imports[], name, declaration, "access-flags" }
 * Returns null when the object is not a class record.
 */
export function parseJadxClass(text: string): JadxClassInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name : "";
  if (!name) return null;
  return {
    name,
    package: typeof record.package === "string" ? record.package : "",
    type: typeof record.type === "string" ? record.type : "class",
    dex: typeof record.dex === "string" ? record.dex : "",
    methodCount: Array.isArray(record.methods) ? record.methods.length : 0,
    fieldCount: Array.isArray(record.fields) ? record.fields.length : 0,
    accessFlags: typeof record["access-flags"] === "number" ? record["access-flags"] as number : 0,
  };
}

/**
 * Extracts the decompilation error count jadx prints when it finishes with
 * failures. jadx exits nonzero *and* leaves valid output behind, so this count
 * is the only honest source for "partial".
 */
export function parseJadxErrorCount(text: string): number | null {
  const match = /finished with errors, count:\s*(\d+)/i.exec(text);
  return match ? Number(match[1]) : null;
}

const MAX_CLASS_FILES = 5000;
const MAX_CLASS_BYTES = 256 * 1024;
const MAX_TOTAL_CLASS_BYTES = 48 * 1024 * 1024;

export const jadxDriver: ProviderDriver = {
  id: "jadx",
  capability: "android.decompile",
  executable: "jadx",
  parserVersion: "1",
  effects: ["read"],
  displayName: "jadx",
  localArtifact: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      apk: APK_PATH_SCHEMA,
      includeResources: { type: "boolean" },
    },
    required: ["apk"],
  },
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const apk = artifactArg(args, context);
    if (!context.outputRoot) throw new Error("The decompiler needs a provider output directory.");
    const argv = [
      "--output-dir", context.outputRoot,
      "--output-format", "json",
      "--no-imports",
    ];
    // Resource decoding creates a large tree that the class parser does not read.
    if (args.includeResources !== true) argv.push("--no-res");
    argv.push(apk);
    return {
      argv,
      targets: [apk],
      requests: 1,
      notes: ["jadx exits nonzero on partial decompilation; class output is still valid"],
      outputDirectory: context.outputRoot,
      writesFiles: true,
    };
  },
  async parse(stdout, context): Promise<ProviderParseResult> {
    const observations: NormalizedObservation[] = [];
    const notes: string[] = [];
    const errorCount = parseJadxErrorCount(stdout);
    if (errorCount !== null) {
      notes.push(`jadx reported ${errorCount} decompilation error(s); unaffected classes were still produced`);
    }
    if (!context?.outputDirectory || !context.listFiles || !context.readFile) {
      return { observations, malformed: 0, notes: [...notes, "no output directory was supplied for parsing"] };
    }

    const allFiles = await context.listFiles(context.outputDirectory);
    const classFiles = allFiles.filter(file => file.endsWith(".json"));
    notes.push(`${allFiles.length} output file(s), ${classFiles.length} class record(s)`);

    // An empty tree is not a result. jadx exits nonzero having decoded nothing
    // on some inputs; emitting a zero-count summary would let the executor
    // report "success" and mark the artifact completed — a false clean.
    if (!classFiles.length) {
      return {
        observations: [],
        malformed: 0,
        notes: [...notes, `jadx wrote ${allFiles.length} output file(s) but no class records; treat the decompile as inconclusive`],
      };
    }

    const selected = classFiles.slice(0, MAX_CLASS_FILES);
    if (classFiles.length > selected.length) {
      notes.push(`class parsing capped at ${MAX_CLASS_FILES} of ${classFiles.length}`);
    }

    let totalBytes = 0;
    let malformed = 0;
    const classes: JadxClassInfo[] = [];
    for (const relative of selected) {
      if (totalBytes >= MAX_TOTAL_CLASS_BYTES) {
        notes.push(`class parsing stopped at the ${MAX_TOTAL_CLASS_BYTES}B byte budget`);
        break;
      }
      const text = await context.readFile(`${context.outputDirectory}/${relative}`, MAX_CLASS_BYTES);
      if (text === null) { malformed += 1; continue; }
      totalBytes += text.length;
      const info = parseJadxClass(text);
      if (info) classes.push(info);
      else malformed += 1;
    }

    const byDex: Record<string, number> = {};
    const byType: Record<string, number> = {};
    for (const info of classes) {
      if (info.dex) byDex[info.dex] = (byDex[info.dex] ?? 0) + 1;
      byType[info.type] = (byType[info.type] ?? 0) + 1;
      observations.push(observation("android_class", info.name, {
        package: info.package,
        type: info.type,
        dex: info.dex,
        methodCount: info.methodCount,
        fieldCount: info.fieldCount,
      }, observations.length));
    }

    observations.push(observation("android_decompile_summary", "apk", {
      classesDecompiled: classes.length,
      classFilesPresent: classFiles.length,
      byDex,
      byType,
      decompilationErrors: errorCount,
      parsedBytes: totalBytes,
    }, observations.length));

    if (errorCount !== null && errorCount > 0) {
      observations.push(observation("android_decompile_partial", "apk", {
        decompilationErrors: errorCount,
        classesRecovered: classes.length,
      }, observations.length, "DERIVED"));
    }

    return { observations, malformed, notes };
  },
};

export interface ApktoolOutputSummary {
  smaliFiles: number;
  resourceFiles: number;
  manifestPackage: string;
  manifestPresent: boolean;
}

/** Summarises Apktool's decoded tree without interpreting smali as trusted code. */
export function parseApktoolOutput(files: readonly string[], manifestText = ""): ApktoolOutputSummary {
  const smaliFiles = files.filter(file => /(?:^|\/)smali(?:_[^/]+)?\/.*\.smali$/i.test(file)).length;
  const resourceFiles = files.filter(file => /^(?:res|assets)\//i.test(file) && !file.endsWith("/")).length;
  const manifestPackage = /<manifest\b[^>]*\bpackage=["']([^"']+)["']/i.exec(manifestText)?.[1] ?? "";
  return {
    smaliFiles,
    resourceFiles,
    manifestPackage,
    manifestPresent: files.includes("AndroidManifest.xml"),
  };
}

export const apktoolDriver: ProviderDriver = {
  id: "apktool",
  capability: "android.smali-resources",
  executable: "apktool",
  parserVersion: "1",
  effects: ["read"],
  displayName: "Apktool",
  localArtifact: true,
  schema: { type: "object", additionalProperties: false, properties: { apk: APK_PATH_SCHEMA }, required: ["apk"] },
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const apk = artifactArg(args, context);
    if (!context.outputRoot) throw new Error("Apktool needs a provider output directory.");
    return {
      argv: ["d", "--force", "--no-debug-info", "-o", context.outputRoot, apk],
      targets: [apk],
      requests: 1,
      notes: ["smali and decoded resources are retained as separate derived evidence"],
      outputDirectory: context.outputRoot,
      writesFiles: true,
    };
  },
  async parse(_stdout, context): Promise<ProviderParseResult> {
    if (!context?.outputDirectory || !context.listFiles || !context.readFile) {
      return { observations: [], malformed: 0, notes: ["no output directory was supplied for Apktool parsing"] };
    }
    const files = await context.listFiles(context.outputDirectory);
    // An empty tree is not a result: apktool can exit nonzero having decoded
    // nothing. A zero-count summary would make the executor report "success"
    // and mark the artifact completed — a false clean.
    if (!files.length) {
      return { observations: [], malformed: 0, notes: ["apktool wrote no output files; treat the decode as inconclusive"] };
    }
    const manifest = files.includes("AndroidManifest.xml")
      ? await context.readFile(`${context.outputDirectory}/AndroidManifest.xml`, 256 * 1024) ?? ""
      : "";
    const summary = parseApktoolOutput(files, manifest);
    // Files that are neither manifest, smali nor resources prove nothing decoded.
    if (!summary.manifestPresent && summary.smaliFiles === 0 && summary.resourceFiles === 0) {
      return {
        observations: [],
        malformed: 0,
        notes: [`apktool wrote ${files.length} file(s) but decoded no manifest, smali or resources; treat the decode as inconclusive`],
      };
    }
    const observations: NormalizedObservation[] = [
      observation("android_smali_resources_summary", summary.manifestPackage || "apk", { ...summary }, 0),
    ];
    if (summary.manifestPresent && summary.manifestPackage) {
      observations.push(observation("android_decoded_manifest", summary.manifestPackage, { packageName: summary.manifestPackage }, 1));
    }
    if (summary.smaliFiles > 0) {
      observations.push(observation("android_smali_inventory", summary.manifestPackage || "apk", { files: summary.smaliFiles }, 2));
    }
    return { observations, malformed: 0, notes: [`${files.length} decoded Apktool output file(s)`] };
  },
};

export const ANDROID_TOOL_REQUIREMENTS: Readonly<Record<string, ToolRequirement>> = {
  aapt2: sdkTool("aapt2"),
  "aapt2-manifest": sdkTool("aapt2"),
  apksigner: sdkTool("apksigner"),
  apktool: {
    tool: "apktool",
    executables: ["apktool"],
    versionArgs: ["--version"],
    versionPattern: /^\s*v?(\d+\.\d+(?:\.\d+)?)\s*$/m,
    packages: { brew: "apktool" },
    description: "APK resource and smali decoder",
    estimatedBytes: 25_000_000,
    manual: {
      darwin: "brew install apktool",
      linux: "Download the Apktool wrapper and jar, then place apktool on PATH",
    },
  },
  jadx: {
    tool: "jadx",
    executables: ["jadx"],
    versionArgs: ["--version"],
    versionPattern: /^\s*v?(\d+\.\d+\.\d+)\s*$/m,
    packages: { brew: "jadx" },
    description: "Dex to Java decompiler",
    estimatedBytes: 30_000_000,
    manual: {
      darwin: "brew install jadx",
      linux: "Download the jadx release zip and place the jadx launcher on PATH",
    },
  },
};

export const ANDROID_DRIVERS: readonly ProviderDriver[] = [
  aapt2BadgingDriver,
  aapt2ManifestDriver,
  apksignerDriver,
  jadxDriver,
  apktoolDriver,
];

export function androidDriverFor(capability: string): ProviderDriver | undefined {
  return ANDROID_DRIVERS.find(driver => driver.capability === capability);
}

export function androidToolRequirementFor(driver: ProviderDriver): ToolRequirement {
  return ANDROID_TOOL_REQUIREMENTS[driver.id] ?? sdkTool(driver.executable);
}
