import type { ToolDefinition } from "../core/types";
import { backgroundTasks } from "../core/backgroundTasks";

export function createManageTaskTool(sessionId?: string): ToolDefinition {
  return {
    name: "manage_task",
    description:
      "Inspect, interact with, or stop background shell tasks started with bash({ background: true }). Actions: 'list' (all tasks), 'status' (tail stdout/stderr of taskId), 'send_input' (write stdin line to taskId), 'kill' (terminate taskId).",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "status", "send_input", "kill"],
          description: "Operation to perform on background tasks",
        },
        taskId: {
          type: "string",
          description: "Background task ID (e.g. 'bg_1'), required for status, send_input, and kill",
        },
        input: {
          type: "string",
          description: "Input text to send to stdin (required for send_input)",
        },
        tailLines: {
          type: "number",
          description: "Number of trailing stdout/stderr lines to return for status (default 40)",
        },
      },
      required: ["action"],
    },
    execute: async (params: Record<string, any>) => {
      const action = String(params.action ?? "");
      const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
      const tailLines = typeof params.tailLines === "number" && params.tailLines > 0 ? Math.min(200, params.tailLines) : 40;

      if (action === "list") {
        const items = backgroundTasks.list(sessionId);
        if (items.length === 0) return "No background tasks.";
        return items
          .map(
            (t) =>
              `${t.id} [${t.status}] pid=${t.pid ?? "?"} exit=${t.exitCode ?? "-"} (${Math.round(t.elapsedMs / 1000)}s) :: ${t.command}${t.lastLine ? `\n  last: ${t.lastLine}` : ""}`
          )
          .join("\n");
      }

      if (!taskId) return `Error: taskId is required for action '${action}'.`;

      if (action === "status") {
        const st = backgroundTasks.status(taskId, tailLines);
        if (!st) return `Error: background task '${taskId}' not found.`;
        const parts = [
          `Task ${st.id} [${st.status}] pid=${st.pid ?? "?"} exit=${st.exitCode ?? "-"} elapsed=${Math.round(st.elapsedMs / 1000)}s`,
          `Command: ${st.command}`,
        ];
        if (st.stdoutTail) parts.push(`STDOUT (tail):\n${st.stdoutTail}`);
        if (st.stderrTail) parts.push(`STDERR (tail):\n${st.stderrTail}`);
        return parts.join("\n\n");
      }

      if (action === "send_input") {
        const input = typeof params.input === "string" ? params.input : "";
        const res = backgroundTasks.sendInput(taskId, input);
        return res.ok ? `Delivered input to ${taskId}.` : `Error: ${res.error}`;
      }

      if (action === "kill") {
        const res = backgroundTasks.kill(taskId);
        return res.ok ? `Terminated ${taskId}.` : `Error: ${res.error}`;
      }

      return `Error: unsupported action '${action}'.`;
    },
  };
}
