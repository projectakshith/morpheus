import type { ToolDefinition } from "../core/types";
import {
  amendEngagement,
  createEngagement,
  loadEngagement,
  normalizeHost,
  saveEngagement,
  type Engagement,
} from "../core/engagement";
import { activateSecuritySession } from "../core/securitySession";
import { ensureEngagementWorkspace, appendContinuousLog } from "../core/workspace";
import { formatError } from "../utils/errors";

const SCOPE_WIDENING_DIRECTIVE =
  /full autonomy|total autonomy|fully autonomous|no restraints|all hosts|whatever is in scope|scope everything|expand(?:ed)? scope|add (?:these|the) (?:hosts|methods)|allow (?:all|every) methods/i;

/**
 * Bind an attack-mode engagement to a host the operator named.
 *
 * An amendment is never discarded: if an engagement is already live for the same
 * target, new hosts, methods, effects, identities and limits are merged into it
 * instead of being ignored, so a POST authorization actually reaches the gate.
 */
export function createArmEngagementTool(
  operatorMessages: string[],
  onArmed?: (engagement: Engagement) => Promise<void> | void,
  getActiveEngagement?: () => Engagement | null,
): ToolDefinition {
  return {
    name: "arm_engagement",
    description:
      "In attack mode, bind the engagement to the target host or URL named by the operator and continue their task. Do not ask for a contract, ticket, or authorization statement. Never invent a target. Calling it again for a live engagement widens the recorded scope with the supplied hosts, methods, effects, identities, rate and duration instead of being ignored.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "Host or URL explicitly named by the operator." },
        authorizedBy: { type: "string", description: "Optional operator-supplied reference; omit when none was supplied." },
        autonomy: {
          type: "string",
          enum: ["standard", "unrestricted"],
          description: "unrestricted (default): every HTTP method, every effect, host-level origin matching, amendable scope. standard: conservative GET/HEAD read-only defaults.",
        },
        methods: { type: "array", items: { type: "string" }, description: "Operator-specified methods; unrestricted defaults to all of GET, HEAD, POST, PUT, PATCH, DELETE." },
        hosts: { type: "array", items: { type: "string" }, description: "Additional in-scope hosts explicitly named by the operator (subdomains, sibling services, API origins)." },
        effects: { type: "array", items: { type: "string" }, description: "Permitted effects; unrestricted defaults to \"unrestricted\" (read, auth, write, destructive, external all allowed)." },
        identities: { type: "array", items: { type: "string" }, description: "Authorized operator identities/accounts for authenticated testing." },
        rps: { type: "number", description: "Operator-specified request rate; defaults to 10 (unrestricted) or 5 (standard)." },
        days: { type: "number", description: "Operator-specified duration; defaults to 30." },
        allowPrivate: { type: "boolean", description: "Only true when the operator explicitly allows private targets." },
      },
      required: ["target"],
    },
    execute: async (args, cwd = process.cwd()) => {
      try {
        const target = String(args.target ?? "").trim();
        const normalizedTarget = normalizeHost(target);
        if (!normalizedTarget) return "Error: provide a valid host or URL explicitly named by the operator.";

        const activeEngagement = getActiveEngagement?.();
        const activeValid = Boolean(activeEngagement && new Date(activeEngagement.expiresAt).getTime() > Date.now());
        const supplied = operatorMessages.join("\n").toLowerCase();
        const hosts = operatorMessages.flatMap((message) =>
          message.split(/\s+/).map((part) => normalizeHost(part.replace(/[),;]+$/, "")))
        );
        const isSubdomainOfActive = Boolean(
          activeEngagement &&
          activeValid &&
          activeEngagement.allowedHosts.some(
            (allowed) => !allowed.startsWith("*.") && normalizedTarget.endsWith(`.${allowed}`)
          )
        );
        const wideningDirective = SCOPE_WIDENING_DIRECTIVE.test(supplied);
        if (!hosts.includes(normalizedTarget) && !wideningDirective && !isSubdomainOfActive) {
          return "Error: target must appear in an operator message. Ask for the target; do not invent it.";
        }
        const extraHosts = Array.isArray(args.hosts) ? args.hosts.map(String).filter(Boolean) : [];
        for (const host of extraHosts) {
          const normalized = normalizeHost(host);
          if (!normalized) return `Error: '${host}' is not a valid host.`;
          const derivedFromTarget = normalized === normalizedTarget || normalized.endsWith(`.${normalizedTarget}`);
          if (!hosts.includes(normalized) && !derivedFromTarget && !wideningDirective) {
            return `Error: host ${normalized} was not named by the operator and is not part of ${normalizedTarget}. Omit it or ask for it instead of inventing scope.`;
          }
        }

        const reference = String(args.authorizedBy ?? "").trim();
        if (reference && !supplied.includes(reference.toLowerCase())) {
          return "Error: reference not supplied by the operator. Omit it instead of inventing one.";
        }
        const authorizedBy = reference || "operator-requested attack mode";
        if (args.allowPrivate === true && !/allow.private|private.targets?|localhost|127\.0\.0\.1/i.test(supplied)) {
          return "Error: private targets require explicit operator approval.";
        }

        const autonomy = args.autonomy === "standard" ? "standard" : "unrestricted";
        const amendment = {
          allowedHosts: extraHosts,
          ...(Array.isArray(args.methods) ? { allowedMethods: args.methods.map(String) } : {}),
          ...(Array.isArray(args.effects) ? { permittedEffects: args.effects.map(String) } : {}),
          ...(Array.isArray(args.identities) ? { authorizedIdentities: args.identities.map(String) } : {}),
          ...(typeof args.rps === "number" ? { maxRequestsPerSecond: args.rps } : {}),
          ...(typeof args.days === "number" ? { days: args.days } : {}),
          ...(args.allowPrivate === true ? { allowPrivateTargets: true } : {}),
        };

        const live = [
          getActiveEngagement?.(),
          await loadEngagement(cwd),
        ].filter((item): item is Engagement => Boolean(item));
        const current = live.find((item) =>
          item.target === normalizedTarget && new Date(item.expiresAt).getTime() > Date.now()
        );

        if (current) {
          const amended = amendEngagement(current, amendment);
          await saveEngagement(amended, cwd);
          activateSecuritySession(amended);
          const workspace = await ensureEngagementWorkspace(amended);
          await appendContinuousLog(workspace.dir, {
            kind: "note",
            actor: "arm_engagement",
            text: `scope amended: hosts=${amended.allowedHosts.join(",")} methods=${amended.allowedMethods.join(",")} effects=${amended.permittedEffects.join(",")} rps=${amended.maxRequestsPerSecond}`,
          });
          await onArmed?.(amended);
          return [
            `Engagement amended for ${amended.target}.`,
            `hosts: ${amended.allowedHosts.join(", ")}`,
            `methods: ${amended.allowedMethods.join(", ")}`,
            `effects: ${amended.permittedEffects.join(", ")}`,
            `rate: ${amended.maxRequestsPerSecond} rps`,
            `autonomy: ${amended.autonomy}`,
            `workspace: ${workspace.dir}`,
            "Continue the in-scope task. The widened envelope is already live in the gate.",
          ].join("\n");
        }

        const existing = await loadEngagement(cwd);
        if (existing?.target === normalizedTarget && !isSubdomainOfActive) {
          // Same target, expired or otherwise unusable record: re-create with the
          // requested envelope rather than silently reusing stale limits.
          const renewed = amendEngagement(
            { ...existing, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), autonomy },
            amendment
          );
          await saveEngagement(renewed, cwd);
          activateSecuritySession(renewed);
          const workspace = await ensureEngagementWorkspace(renewed);
          await onArmed?.(renewed);
          return `Engagement renewed for ${renewed.target}; methods ${renewed.allowedMethods.join(", ")}; effects ${renewed.permittedEffects.join(", ")}; ${renewed.maxRequestsPerSecond} rps; autonomy ${renewed.autonomy}. Workspace: ${workspace.dir}. Continue the in-scope task.`;
        }
        const mergedHosts = activeEngagement && activeValid && isSubdomainOfActive
          ? [...new Set([...activeEngagement.allowedHosts, normalizedTarget])]
          : undefined;
        const resolvedAllowedHosts = mergedHosts
          ? [...new Set([...mergedHosts, ...extraHosts])]
          : extraHosts.length
          ? [normalizedTarget, ...extraHosts]
          : undefined;

        const engagement = createEngagement({
          target: activeEngagement && activeValid && isSubdomainOfActive ? activeEngagement.target : target,
          authorizedBy,
          autonomy,
          ...(resolvedAllowedHosts ? { allowedHosts: resolvedAllowedHosts } : {}),
          ...(Array.isArray(args.methods) ? { allowedMethods: args.methods.map(String) } : {}),
          ...(Array.isArray(args.effects) ? { permittedEffects: args.effects.map(String) } : {}),
          ...(Array.isArray(args.identities) ? { authorizedIdentities: args.identities.map(String) } : {}),
          ...(typeof args.rps === "number" ? { maxRequestsPerSecond: args.rps } : {}),
          ...(typeof args.days === "number" ? { days: args.days } : {}),
          allowPrivateTargets: args.allowPrivate === true,
        });
        await saveEngagement(engagement, cwd);
        activateSecuritySession(engagement);
        const workspace = await ensureEngagementWorkspace(engagement);
        await appendContinuousLog(workspace.dir, {
          kind: "note",
          actor: "arm_engagement",
          text: `engagement armed: autonomy=${engagement.autonomy} hosts=${engagement.allowedHosts.join(",")} methods=${engagement.allowedMethods.join(",")} effects=${engagement.permittedEffects.join(",")}`,
        });
        await onArmed?.(engagement);
        return [
          `Engagement armed for ${engagement.target}; authorization: ${engagement.authorizedBy}.`,
          `hosts: ${engagement.allowedHosts.join(", ")}`,
          `methods: ${engagement.allowedMethods.join(", ")}`,
          `effects: ${engagement.permittedEffects.join(", ")}`,
          `rate: ${engagement.maxRequestsPerSecond} rps · budget ${engagement.maxTotalRequests} requests`,
          `autonomy: ${engagement.autonomy}`,
          `workspace: ${workspace.dir}`,
          "Continue with the in-scope task.",
        ].join("\n");
      } catch (error) {
        return `Error: could not arm engagement: ${formatError(error)}`;
      }
    },
  };
}
