---
name: cli-scripts
category: automation
description: Writing reliable, idempotent Bash, Zsh, and Node command-line automation scripts
triggers: ["bash script", "zsh script", "shell script", "cli script", "cron job", "shell automation"]
---

# Production CLI Scripting & Shell Automation

Scripts executed by CI runners, cron jobs, or developers must be predictable, idempotent, and resilient against missing dependencies and unexpected input spaces.

---

## 1. Shell Scripting Standards (Bash & Zsh)

### The Strict Mode Prelude
Every production Bash script must start with the strict mode preamble:
```bash
#!/usr/bin/env bash
set -euo pipefail
IFS=$'\n\t'
```
- `-e`: Exit immediately if any command exits with a non-zero status.
- `-u`: Treat unset variables as errors and exit immediately.
- `-o pipefail`: Return the exit status of the *last command in the pipe that failed*, rather than the status of the final command.
- `IFS=$'\n\t'`: Prevent unexpected word splitting on space characters.

### Bash vs. Zsh Incompatibilities
- **Array Indexing**: Bash arrays are 0-indexed (`${arr[0]}`); Zsh arrays are 1-indexed by default (`${arr[1]}`).
- **Word Splitting**: Bash splits unquoted variable expansions on whitespace; Zsh does not. Always double-quote variable expansions `"$var"` regardless of shell.
- **Script Directory Resolution**:
  ```bash
  # Bash-specific
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

  # Portable / Zsh-compatible
  SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
  ```

---

## 2. Resource Cleanup with Signal Traps

Never leave temporary files, zombie child processes, or broken locks on disk when a script fails or receives `Ctrl+C`:

```bash
TMP_DIR="$(mktemp -d "/tmp/morpheus-script.XXXXXX")"

cleanup() {
  local exit_code=$?
  rm -rf "$TMP_DIR"
  # Clean up any child process jobs if needed
  if [[ -n "$(jobs -p)" ]]; then
    kill $(jobs -p) 2>/dev/null || true
  fi
  exit "$exit_code"
}

# Trap EXIT (runs on normal termination or errors) and interrupt signals
trap cleanup EXIT INT TERM HUP
```

---

## 3. Explicit Argument Parsing & Dependency Verification

### Check Required Binaries First
```bash
require_cmd() {
  local cmd="$1"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: Required executable '$cmd' is not installed or not in PATH." >&2
    exit 127
  fi
}

require_cmd jq
require_cmd curl
require_cmd git
```

### Argument Parsing with `getopts`
```bash
DRY_RUN=false
OUTPUT_FILE=""

usage() {
  cat <<EOF
Usage: $(basename "$0") [OPTIONS] <input-file>

Options:
  -o, --output FILE   Destination file path
  -n, --dry-run       Preview actions without making changes
  -h, --help          Show this help message
EOF
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -o|--output)
      OUTPUT_FILE="$2"; shift 2 ;;
    -n|--dry-run)
      DRY_RUN=true; shift ;;
    -h|--help)
      usage ;;
    -*)
      echo "Unknown option: $1" >&2; usage ;;
    *)
      INPUT_FILE="$1"; shift ;;
  esac
done
```

---

## 4. Node.js Command-Line Programs

When writing automation in Node.js/TypeScript:

### Use Native `node:util.parseArgs`
Avoid heavy third-party CLI frameworks for focused automation scripts:
```typescript
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  options: {
    output: { type: "string", short: "o" },
    dryRun: { type: "boolean", short: "n", default: false },
    help: { type: "boolean", short: "h" },
  },
  allowPositionals: true,
});
```

### Streams & Backpressure Management
For processing large files or continuous CLI output, never buffer unbounded data in memory (`fs.readFileSync`). Use streaming pipelines that handle backpressure and error propagation:
```typescript
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import readline from "node:readline";

async function processLargeLog(srcPath: string, destPath: string) {
  const readStream = fs.createReadStream(srcPath);
  const writeStream = fs.createWriteStream(destPath);

  const rl = readline.createInterface({ input: readStream, crlfDelay: Infinity });

  for await (const line of rl) {
    if (line.includes("ERROR")) {
      const canWrite = writeStream.write(`${line}\n`);
      if (!canWrite) {
        await new Promise((resolve) => writeStream.once("drain", resolve)); // Handle backpressure
      }
    }
  }
  writeStream.end();
}
```

### Process Exit Handling
- Set `process.exitCode = 1` rather than calling `process.exit(1)` abruptly. This allows the Node.js event loop to flush stdout, close file handles, and trigger teardown callbacks.
