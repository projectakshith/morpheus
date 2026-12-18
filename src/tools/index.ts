import path from "node:path";
import fs from "node:fs/promises";
import type { ToolDefinition, Skill, Finding } from "../core/types";
import { createReadTool } from "./read";
import { createWriteTool } from "./write";
import { createEditTool } from "./edit";
import { createBashTool } from "./bash";
import { createManageTaskTool } from "./taskTools";
import { createListTool } from "./list";
import { createGrepTool, createRipgrepTool } from "./grep";
import { createOutlineTool } from "./outline";
import { createHttpTool, createSecurityHttpTool } from "./http";
import { createFindingTool } from "./finding";
import { createSkillTool } from "./skill";
import { createSecurityReconTool } from "./security";
import { createReconProviderTools } from "./reconProviders";
import {
  createProviderInstallPlanTool,
  createProviderStatusTool,
  createProviderTools,
} from "./providerTools";
import { createSecurityStateTool } from "../core/securityState";
import { createCampaignLogTool } from "./campaignLog";
import { createFieldGuideTool } from "../security/playbooks/index";
import { createQueryCveTool } from "./cve";
import { createArmEngagementTool } from "./armEngagement";
import { createAskQuestionsTool } from "./askQuestions";
import type { QuestionSpec } from "../core/questions";
import type { Engagement } from "../core/engagement";
import type { SecurityState } from "../core/securityState";
import { getSecuritySession } from "../core/securitySession";
import {
  createUplinkSearchTool,
  createUplinkBrowseTool,
  createUplinkTools,
} from "./uplink";


export {
  createReadTool,
  createWriteTool,
  createEditTool,
  createBashTool,
  createListTool,
  createGrepTool,
  createOutlineTool,
  createHttpTool,
  createSecurityHttpTool,
  createFindingTool,
  createSkillTool,
  createSecurityReconTool,
  createReconProviderTools,
  createProviderTools,
  createProviderStatusTool,
  createProviderInstallPlanTool,
  createSecurityStateTool,
  createUplinkSearchTool,
  createUplinkBrowseTool,
  createUplinkTools,
};

export function createTools(
  cwd: string = process.cwd(),
  onRecordFinding?: (finding: Finding) => void,
  skills?: Skill[],
  onActivateSkill?: (skill: Skill) => void,
  options: {
    delegateTool?: ToolDefinition;
    access?: "readOnly" | "scopedWrite";
    allowedWritePaths?: string[];
    readOutputBudgetBytes?: () => number;
    useRipgrep?: boolean;
    onSecurityState?: (state: SecurityState) => void;
    operatorMessages?: string[];
    onEngagementArmed?: (engagement: Engagement) => Promise<void> | void;
    getActiveEngagement?: () => Engagement | null;
    askQuestions?: (questions: QuestionSpec[], signal?: AbortSignal) => Promise<Record<string, string>>;
    /** Attack mode: expose the scoped security surface for this run. */
    securityMode?: boolean;
    sessionId?: string;
  } = {}
): Record<string, ToolDefinition> {
  const uplink = createUplinkTools();
  const tools: Record<string, ToolDefinition> = {
    read_file: createReadTool(cwd, options.readOutputBudgetBytes),
    write_file: createWriteTool(cwd),
    edit_file: createEditTool(cwd),
    bash: createBashTool(cwd, options.sessionId),
    manage_task: createManageTaskTool(options.sessionId),
    list_dir: createListTool(cwd),
    grep_code: options.useRipgrep ? createRipgrepTool(cwd) : createGrepTool(cwd),
    outline_code: createOutlineTool(cwd),
    record_finding: createFindingTool(onRecordFinding),
    ask_questions: createAskQuestionsTool(options.askQuestions),
    http_request: createHttpTool(),
    uplink_search: uplink.uplink_search,
    uplink_browse: uplink.uplink_browse,
  };

  if (skills && skills.length > 0) {
    tools.load_skill = createSkillTool(skills, onActivateSkill);
  }

  if (options.securityMode ?? getSecuritySession().active) {
    // Attack-mode HTTP tooling must use the engagement-scoped adapter.
    // The shell stays available for scripts, payload generation and scanner
    // CLIs (on Windows it resolves to WSL bash); it is not wrapped by the
    // engagement adapter, so scope discipline is enforced by policy, operator
    // approval for destructive commands, and the active-stage tool gate.
    delete tools.http_request;
    delete tools.uplink_browse;
    tools.arm_engagement = createArmEngagementTool(
      options.operatorMessages ?? [],
      options.onEngagementArmed,
      options.getActiveEngagement,
    );
    tools.http_probe = createSecurityHttpTool();
    tools.security_recon = createSecurityReconTool();
    // One closed-schema tool per registered capability. Provider selection,
    // authorization, budgets, artifact persistence and coverage stay inside the
    // runtime, never the model. Names already taken by a legacy tool are not
    // shadowed: the provider is exposed as `provider_<name>` instead.
    Object.assign(tools, createProviderTools({
      cwd,
      reservedNames: new Set(Object.keys(tools)),
    }));
    tools.provider_status = createProviderStatusTool();
    tools.provider_install_plan = createProviderInstallPlanTool();
    tools.security_state = createSecurityStateTool(options.onSecurityState);
    tools.campaign_log = createCampaignLogTool();
    tools.field_guide = createFieldGuideTool();
    tools.query_cve = createQueryCveTool();
  }

  if (options.access === "readOnly") {
    for (const name of ["write_file", "edit_file", "bash", "http_request", "uplink_browse"]) {
      delete tools[name];
    }
  } else if (options.access === "scopedWrite") {
    const allowed = new Set((options.allowedWritePaths ?? []).map((file) => path.resolve(cwd, file)));
    for (const name of ["write_file", "edit_file"]) {
      const tool = tools[name];
      if (!tool) continue;
      const execute = tool.execute;
      tools[name] = {
        ...tool,
        description: `${tool.description} Only these files may be changed: ${[...allowed].map((file) => path.relative(cwd, file)).join(", ")}.`,
        execute: async (args, toolCwd, signal) => {
          const target = typeof args.filePath === "string" ? path.resolve(cwd, args.filePath) : "";
          if (!allowed.has(target)) return `Error: worker may not modify '${String(args.filePath ?? "")}'.`;
          const relativeToCwd = path.relative(path.resolve(cwd), target);
          const insideCwd =
            relativeToCwd !== ".." &&
            !relativeToCwd.startsWith(`..${path.sep}`) &&
            !path.isAbsolute(relativeToCwd);
          if (insideCwd) {
            let current = path.resolve(cwd);
            for (const component of relativeToCwd.split(path.sep)) {
              current = path.join(current, component);
              try {
                if ((await fs.lstat(current)).isSymbolicLink()) {
                  return `Error: worker may not modify a path that traverses a symbolic link: '${String(args.filePath)}'.`;
                }
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
                return `Error: cannot verify worker write path '${String(args.filePath)}'.`;
              }
            }
          }
          return execute(args, toolCwd, signal);
        },
      };
    }
  }

  if (options.access !== "readOnly" && options.access !== "scopedWrite" && options.delegateTool) {
    tools.delegate_tasks = options.delegateTool;
  }

  // Worker roles are capability sets, not merely wrappers around file writes.
  // Apply this after mode-specific tools have been composed so a later registry
  // addition cannot accidentally escape the worker's grant.
  if (options.access === "readOnly" || options.access === "scopedWrite") {
    const readable = new Set([
      "read_file", "list_dir", "grep_code", "outline_code", "uplink_search",
      "field_guide", "query_cve", "mcp_status",
    ]);
    if (options.access === "scopedWrite") {
      readable.add("write_file");
      readable.add("edit_file");
    }
    for (const name of Object.keys(tools)) {
      const isReadOnlySeraph = name.startsWith("mcp_seraph_") && tools[name]?.parallelSafe === true;
      if (!readable.has(name) && !isReadOnlySeraph) delete tools[name];
    }
  }

  return tools;
}
