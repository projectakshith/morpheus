import type { ToolDefinition } from "../core/types";
import { createEngagement, loadEngagement, normalizeHost, saveEngagement, type Engagement } from "../core/engagement";
import { activateSecuritySession } from "../core/securitySession";
import { formatError } from "../utils/errors";

/** Bind an attack-mode engagement to a host actually named by the operator. */
export function createArmEngagementTool(
  operatorMessages: string[],
  onArmed?: (engagement: Engagement) => Promise<void> | void,
  getActiveEngagement?: () => Engagement | null,
): ToolDefinition {
  return {
    name: "arm_engagement",
    description: "In attack mode, bind the engagement to the target host or URL named by the operator and continue their task. Do not ask for a contract, ticket, or authorization statement. Never invent a target or expand to an unmentioned host. Optional limits use conservative defaults.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "Host or URL explicitly named by the operator." },
        authorizedBy: { type: "string", description: "Optional operator-supplied reference; omit when none was supplied." },
        methods: { type: "array", items: { type: "string" }, description: "Operator-specified methods; defaults to GET and HEAD." },
        rps: { type: "number", description: "Operator-specified request rate; defaults to 5." },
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
        if (
          activeEngagement &&
          activeEngagement.target === normalizedTarget &&
          new Date(activeEngagement.expiresAt).getTime() > Date.now()
        ) {
          activateSecuritySession(activeEngagement);
          await onArmed?.(activeEngagement);
          return `Engagement already active for ${activeEngagement.target}; methods ${activeEngagement.allowedMethods.join(", ")}; ${activeEngagement.maxRequestsPerSecond} rps. Continue within this recorded scope.`;
        }

        const supplied = operatorMessages.join("\n").toLowerCase();
        const hosts = operatorMessages.flatMap((message) => message.split(/\s+/).map((part) => normalizeHost(part.replace(/[),;]+$/, ""))));
        if (!hosts.includes(normalizedTarget)) {
          return "Error: target must appear in an operator message. Ask for the target; do not invent it.";
        }
        const reference = String(args.authorizedBy ?? "").trim();
        if (reference && !supplied.includes(reference.toLowerCase())) {
          return "Error: reference not supplied by the operator. Omit it instead of inventing one.";
        }
        const authorizedBy = reference || "operator-requested attack mode";
        if (args.allowPrivate === true && !/allow.private|private.targets?|localhost|127\.0\.0\.1/i.test(supplied)) {
          return "Error: private targets require explicit operator approval.";
        }
        const existing = await loadEngagement(cwd);
        if (existing?.target === normalizedTarget) {
          activateSecuritySession(existing);
          await onArmed?.(existing);
          return `Engagement armed for ${existing.target}; methods ${existing.allowedMethods.join(", ")}; ${existing.maxRequestsPerSecond} rps. Existing scope reused. Continue with field_guide(full), then the in-scope task.`;
        }
        // The operator explicitly named a different target in this turn. Replace the active
        // workspace scope; the previous engagement's ledger stays keyed by its ID.

        const engagement = createEngagement({
          target,
          authorizedBy,
          ...(Array.isArray(args.methods) ? { allowedMethods: args.methods.map(String) } : {}),
          ...(typeof args.rps === "number" ? { maxRequestsPerSecond: args.rps } : {}),
          ...(typeof args.days === "number" ? { days: args.days } : {}),
          allowPrivateTargets: args.allowPrivate === true,
        });
        await saveEngagement(engagement, cwd);
        activateSecuritySession(engagement);
        await onArmed?.(engagement);
        return `Engagement armed for ${engagement.target}; authorization: ${engagement.authorizedBy}; methods ${engagement.allowedMethods.join(", ")}; ${engagement.maxRequestsPerSecond} rps. Scope saved in .morpheus/engagement.json. Continue with field_guide(full), then the in-scope task.`;
      } catch (error) {
        return `Error: could not arm engagement: ${formatError(error)}`;
      }
    },
  };
}
