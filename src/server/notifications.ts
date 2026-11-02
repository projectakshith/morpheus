import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function appleScriptString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/[\r\n]+/g, " ");
}

/** Send a best-effort desktop notification without invoking a shell. */
export async function notifyDesktop(title: string, body: string): Promise<void> {
  const safeTitle = title.slice(0, 160);
  const safeBody = body.slice(0, 500);

  try {
    if (process.platform === "darwin") {
      await execFileAsync("/usr/bin/osascript", [
        "-e",
        `display notification "${appleScriptString(safeBody)}" with title "${appleScriptString(safeTitle)}"`,
      ], { timeout: 5_000 });
      return;
    }

    if (process.platform === "linux") {
      await execFileAsync("notify-send", [safeTitle, safeBody], { timeout: 5_000 });
      return;
    }

    // Windows notifications are not supported yet. Keep the daemon functional.
    if (process.platform === "win32") return;
  } catch {
    // Notifications are optional; missing desktop services must not affect runs.
  }
}
