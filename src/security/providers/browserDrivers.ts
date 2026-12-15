import path from "node:path";
import { observation } from "./types.js";
import type {
  DriverBuildContext,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";
import { extractJsEndpoints, extractQueryParams } from "./nativeJsMining.js";
import { extractFormFields } from "./nativeParamMining.js";

/**
 * Chromium headless rendering (`--dump-dom`, optional `--screenshot`).
 *
 * Any Chromium-family binary works: chromium/chrome on PATH, or a macOS app
 * bundle under /Applications (see CHROMIUM_EXECUTABLES). Arc is deliberately
 * excluded: probed on macOS 2026-12, its binary hangs on
 * `--headless=new --dump-dom` instead of honouring the switch.
 *
 * Profile state goes to a throwaway `--user-data-dir` under the invocation
 * output directory, never the operator's real browser profile. The parsed
 * DOM is reduced with the same miners as the native JS/param drivers.
 *
 * Egress: Chromium spells its proxy switch with `=`
 * (`--proxy-server=<url>`), while the generic dispatch emits
 * `[flag, value]` pairs — build() re-joins them. `remoteDns` is NOT claimed:
 * Chromium's name-resolution behaviour through SOCKS was not captured here,
 * so remote-only DNS profiles refuse this driver instead of trusting it.
 */

export const CHROMIUM_EXECUTABLES: readonly string[] = [
  "chromium",
  "chromium-browser",
  "google-chrome",
  "google-chrome-stable",
  "chrome",
  // macOS app bundles, resolved via the /Applications search directory.
  "Google Chrome.app/Contents/MacOS/Google Chrome",
  "Chromium.app/Contents/MacOS/Chromium",
  "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "Brave Browser.app/Contents/MacOS/Brave Browser",
];

function stringArg(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === "string" ? args[key].trim() : "";
}

function parseUrl(value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("url must be a valid absolute http:// or https:// URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("url only allows http:// and https:// URLs.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("url must not embed credentials; use a header instead.");
  }
  return parsed;
}

function windowSizeFrom(args: Record<string, unknown>): string | null {
  const raw = stringArg(args, "windowSize");
  if (!raw) return null;
  if (!/^\d{3,5}x\d{3,5}$/.test(raw)) {
    throw new Error("windowSize must look like 1280x800.");
  }
  return raw.replace("x", ",");
}

/** Extracts <title> text with minimal entity decoding. */
export function extractDomTitle(dom: string): string | null {
  const match = /<title[^>]*>([^<]*)<\/title>/i.exec(dom);
  if (!match) return null;
  const text = match[1]
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text || null;
}

/** <script src=...> references in the rendered DOM. */
export function extractScriptSrcs(dom: string): string[] {
  const srcs = new Set<string>();
  const pattern = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(dom)) !== null) {
    srcs.add(match[1]);
    if (srcs.size >= 200) break;
  }
  return [...srcs];
}

/** <base href> if the page declares one; otherwise the first canonical-ish anchor host is not assumed. */
export function extractBaseHref(dom: string): string | null {
  const match = /<base\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(dom);
  return match ? match[1] : null;
}

export const chromiumDriver: ProviderDriver = {
  id: "chromium",
  capability: "browser.render",
  executable: "chromium",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "Chromium headless renderer",
  // See header: the equals spelling is re-joined in build(); remote DNS is
  // not claimed because Chromium's SOCKS resolution was not captured here.
  egress: {
    httpProxy: true,
    socks5RemoteDns: true,
    namespace: false,
    tcp: true,
    udp: false,
    rawSockets: false,
    remoteDns: false,
    proxyArgument: { flag: "--proxy-server", form: "url" },
  },
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      url: {
        type: "string",
        minLength: 1,
        maxLength: 4096,
        description: "Absolute http:// or https:// URL to render headlessly.",
      },
      screenshot: {
        type: "boolean",
        description: "Also capture screenshot.png into the invocation output (collected as a derived artifact).",
      },
      virtualTimeMs: {
        type: "integer",
        minimum: 0,
        maximum: 30000,
        description: "Virtual time budget for page load/scripts (default 5000).",
      },
      windowSize: {
        type: "string",
        maxLength: 16,
        description: "Viewport like 1280x800 (default 1280x800).",
      },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 300000 },
    },
    required: ["url"],
  },
  requestCeiling: () => 1,
  build(args, context: DriverBuildContext): ProviderInvocation {
    const url = parseUrl(stringArg(args, "url") || "");
    const screenshot = args.screenshot === true;
    const virtualTimeMs = Math.min(30_000, Math.max(0, Math.floor(Number(args.virtualTimeMs ?? 5000) || 0)));
    const windowSize = windowSizeFrom(args) ?? "1280,800";

    const profileDir = context.outputRoot
      ? path.join(context.outputRoot, "chromium-profile")
      : path.join(context.workspaceRoot, ".morpheus", "chromium-profile");

    const argv: string[] = [
      "--headless",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--mute-audio",
      `--user-data-dir=${profileDir}`,
      `--window-size=${windowSize}`,
      `--virtual-time-budget=${virtualTimeMs}`,
    ];

    if (context.egress && context.egress.proxyArgv.length >= 2) {
      // Dispatch emits [flag, value]; Chromium wants --proxy-server=<value>.
      argv.push(`--proxy-server=${context.egress.proxyArgv[1]}`);
    } else if (context.egress) {
      argv.push(...context.egress.proxyArgv);
    }

    let screenshotPath: string | null = null;
    if (screenshot) {
      if (!context.outputRoot) {
        throw new Error("screenshot requires an invocation output directory (outputRoot).");
      }
      screenshotPath = path.join(context.outputRoot, "screenshot.png");
      argv.push(`--screenshot=${screenshotPath}`);
    }

    argv.push("--dump-dom", url.toString());

    return {
      argv,
      targets: [url.toString()],
      requests: 1,
      notes: [
        "headless Chromium with a throwaway profile under the invocation output directory",
        ...(screenshotPath ? [`screenshot will be written to ${screenshotPath}`] : []),
      ],
      ...(screenshot ? { writesFiles: true } : {}),
    };
  },
  async parse(stdout: string, context): Promise<ProviderParseResult> {
    const dom = stdout;
    if (!dom.trim()) {
      return { observations: [], malformed: stdout.trim() ? 1 : 0, notes: ["Chromium produced no DOM output"] };
    }
    const endpoints = extractJsEndpoints(dom);
    const baseHref = extractBaseHref(dom);
    const attributes: Record<string, unknown> = {
      title: extractDomTitle(dom),
      baseHref,
      endpoints,
      endpointCount: endpoints.length,
      queryParams: extractQueryParams(endpoints),
      formFields: extractFormFields(dom),
      scriptSrcs: extractScriptSrcs(dom),
      domBytes: dom.length,
    };
    if (context?.outputDirectory && context.listFiles) {
      const files = await context.listFiles(context.outputDirectory).catch(() => [] as string[]);
      if (files.includes("screenshot.png")) attributes.screenshotFile = "screenshot.png";
    }
    const observationRecord: NormalizedObservation = observation(
      "browser_dom",
      baseHref ?? "(rendered dom)",
      attributes,
      0,
    );
    return {
      observations: [observationRecord],
      malformed: 0,
      notes: ["DOM reduced to title/endpoints/form fields/script srcs; raw DOM is retained in the provider stdout artifact"],
    };
  },
};

export const BROWSER_TOOL_REQUIREMENTS: Readonly<Record<string, ToolRequirement>> = {
  chromium: {
    tool: "chromium",
    executables: [...CHROMIUM_EXECUTABLES],
    versionArgs: ["--version"],
    versionPattern: /(\d+\.\d+\.\d+\.\d+)/,
    description: "Chromium-family headless browser (Chrome/Chromium/Edge/Brave)",
    manual: {
      darwin: "Install Google Chrome from https://www.google.com/chrome/ or Chromium via 'brew install --cask chromium'. No automatic installer is defined.",
      linux: "Install chromium or google-chrome-stable via your distribution package manager. No automatic installer is defined.",
      win32: "Install Google Chrome from https://www.google.com/chrome/. No automatic installer is defined.",
    },
  },
};

export const BROWSER_DRIVERS: readonly ProviderDriver[] = [chromiumDriver];
