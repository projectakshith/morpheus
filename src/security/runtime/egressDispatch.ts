import {
  bindStealthEgress,
  type EgressProfile,
  type ProviderTransportSupport,
  type StealthEgressBinding,
} from "./stealthEgress.js";
import type { EgressRouteReceipt } from "./egressTransport.js";

/**
 * Provider dispatch under a bound egress route.
 *
 * The data plane in egressTransport.ts carries an in-process request. This
 * module covers the other half: a spawned provider may only run when it can
 * genuinely carry the bound route, and the proxy fragment it receives is built
 * here from the validated binding — never from model output and never from an
 * ambient environment variable.
 *
 * Every provider declaration below comes from that tool's own `-h` output and
 * from captured loopback traffic (see test/egressTransport.test.ts and the
 * recorded captures), not from vendor claims.
 */

/** How a tool spells the proxy on its command line. */
export type ProxyArgumentForm =
  /** A full URL, e.g. `httpx -proxy socks5h://127.0.0.1:19070`. */
  | "url"
  /** A bare host:port, e.g. `naabu -proxy 127.0.0.1:19070`. */
  | "host-port";

export interface ProviderEgressSupport extends ProviderTransportSupport {
  /**
   * True only when a capture proved this tool hands the target hostname to the
   * proxy unresolved. A tool that resolves names itself leaks DNS, so under a
   * remote-only policy it must be refused rather than trusted.
   */
  remoteDns: boolean;
  /** The captured flag. Absent when the tool exposes no proxy option at all. */
  proxyArgument?: { flag: string; form: ProxyArgumentForm };
  /**
   * True when the provider carries the route in-process rather than as process
   * arguments. An in-process request never exposes a credential through `ps`,
   * so a credentialed route is permitted for it.
   */
  inProcess?: boolean;
  /**
   * Refusal reason when this specific invocation needs a protocol the route
   * cannot carry. Declared by the driver that owns the argument, because only
   * that driver knows what its own flags mean.
   */
  proxyRefusal?(args: Record<string, unknown>): string | null;
}

export interface EgressDispatch {
  /** Sanitized record of the route actually used. Holds no endpoint. */
  receipt: EgressRouteReceipt;
  /** Argv fragment the provider's own build() appends. Empty for direct. */
  proxyArgv: readonly string[];
  /**
   * The validated binding, for building an in-process transport. It carries the
   * endpoint, so it must never be serialized into an execution record.
   */
  binding: StealthEgressBinding;
}

export type EgressDispatchCode = "EGRESS_UNSUPPORTED" | "EGRESS_UNAVAILABLE" | "EGRESS_LEAK_DETECTED";

export type EgressDispatchOutcome =
  | { allowed: true; dispatch: EgressDispatch }
  | { allowed: false; code: EgressDispatchCode; message: string };

/** A provider that never touches the network supports no route but direct. */
const NO_TRANSPORT: ProviderTransportSupport = {
  httpProxy: false,
  socks5RemoteDns: false,
  namespace: false,
  tcp: false,
  udp: false,
  rawSockets: false,
};

const CODES: readonly EgressDispatchCode[] = ["EGRESS_UNSUPPORTED", "EGRESS_UNAVAILABLE", "EGRESS_LEAK_DETECTED"];

function refusal(code: EgressDispatchCode, message: string): EgressDispatchOutcome {
  return { allowed: false, code, message };
}

/** Reads the typed code a bind error already carries, without re-deriving it. */
function fromBindError(error: unknown): EgressDispatchOutcome {
  const text = error instanceof Error ? error.message : String(error);
  const code = CODES.find(candidate => text.startsWith(`${candidate}:`)) ?? "EGRESS_UNSUPPORTED";
  return refusal(code, text.slice(code.length + 1).trim() || text);
}

function receiptFor(binding: StealthEgressBinding, authenticated: boolean): EgressRouteReceipt {
  return {
    profileId: binding.profileId,
    profileFingerprint: binding.profileFingerprint,
    route: binding.route,
    dnsPolicy: binding.dnsPolicy,
    directFallback: false,
    authenticated,
  };
}

/** Renders the bound endpoint in the form this tool accepts. */
function proxyValue(binding: StealthEgressBinding, form: ProxyArgumentForm): string | null {
  if (!binding.proxyUrl) return null;
  if (form === "url") return binding.proxyUrl;
  const endpoint = new URL(binding.proxyUrl);
  if (!endpoint.hostname || !endpoint.port) return null;
  return `${endpoint.hostname}:${endpoint.port}`;
}

/**
 * Decides whether one provider invocation may run under one profile.
 *
 * Returns a refusal rather than throwing, so the executor can report a typed
 * diagnostic without using exceptions for control flow.
 */
export function dispatchEgress(input: {
  profile: EgressProfile;
  egress: ProviderEgressSupport | undefined;
  args: Record<string, unknown>;
}): EgressDispatchOutcome {
  // ProviderEgressSupport extends ProviderTransportSupport, so the capability
  // fields are the object itself. An undeclared provider gets no transport.
  const transport: ProviderTransportSupport = input.egress ?? NO_TRANSPORT;

  let binding: StealthEgressBinding;
  try {
    binding = bindStealthEgress(input.profile, transport);
  } catch (error) {
    return fromBindError(error);
  }

  // An explicit direct profile needs no proxy fragment and stays observable.
  if (binding.route === "direct") {
    return { allowed: true, dispatch: { receipt: receiptFor(binding, false), proxyArgv: [], binding } };
  }

  const declared = input.egress;
  if (!declared) {
    return refusal(
      "EGRESS_UNSUPPORTED",
      "this provider declares no transport, so it cannot carry the bound route.",
    );
  }

  // An in-process provider carries the route inside this process, so no routing
  // material reaches argv and a credential is safe to apply.
  if (declared.inProcess === true) {
    if (binding.dnsPolicy === "remote-only" && declared.remoteDns !== true) {
      return refusal(
        "EGRESS_LEAK_DETECTED",
        "this provider resolves target names locally, so a remote-only DNS policy cannot be honoured for it.",
      );
    }
    return {
      allowed: true,
      dispatch: { receipt: receiptFor(binding, Boolean(binding.credentialRef)), proxyArgv: [], binding },
    };
  }

  // A spawned provider receives its route as process arguments, which are
  // readable by any local user through `ps`. Passing a secret there would leak
  // it, so a credentialed route is refused for spawned tools instead.
  if (binding.credentialRef) {
    return refusal(
      "EGRESS_UNSUPPORTED",
      "the bound route carries a credential, and this provider can only receive routing as process arguments, where a secret would be visible to other local users.",
    );
  }

  if (!declared.proxyArgument) {
    return refusal(
      "EGRESS_UNSUPPORTED",
      "this provider exposes no proxy option, so it cannot carry the bound route.",
    );
  }

  // The most specific refusal wins: a SYN scan is rejected because of what the
  // scan itself emits, regardless of how the route resolves names.
  const protocolRefusal = declared.proxyRefusal?.(input.args);
  if (protocolRefusal) return refusal("EGRESS_UNSUPPORTED", protocolRefusal);

  // A profile that requires the proxy to resolve names cannot be carried by a
  // tool that resolves names locally: that is the leak the policy exists to
  // prevent, and it is invisible from the tool's exit status.
  if (binding.dnsPolicy === "remote-only" && declared.remoteDns !== true) {
    return refusal(
      "EGRESS_LEAK_DETECTED",
      "this provider resolves target names locally, so a remote-only DNS policy cannot be honoured for it.",
    );
  }

  const value = proxyValue(binding, declared.proxyArgument.form);
  if (!value) {
    return refusal("EGRESS_UNAVAILABLE", "the bound profile has no endpoint this provider can be pointed at.");
  }

  return {
    allowed: true,
    dispatch: {
      receipt: receiptFor(binding, false),
      proxyArgv: [declared.proxyArgument.flag, value],
      binding,
    },
  };
}
