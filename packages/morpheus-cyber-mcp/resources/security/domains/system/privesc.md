# Host & Local System Privilege Escalation Guide

This domain guide provides operational instructions for post-access system enumeration, execution environment profiling, credential hunting, and evaluating local privilege boundaries on Linux and POSIX systems.

## 1. Phase 1: Environment & Context Profiling
- **Identity & Group Membership**:
  - Check current execution context: `id`, `whoami`, `groups`.
  - Check sudo privileges: `sudo -l -n` (evaluate non-interactive sudo rules without hanging on password prompts).
  - Inspect environment variables: `env`, `printenv` (hunt for leaked tokens, AWS credentials, database passwords, or proxy settings).
- **Kernel, Architecture & OS Release**:
  - Run `uname -a`, `cat /etc/os-release`, `cat /proc/version`.
  - Note exact distro patch levels and kernel builds to evaluate specific known local privilege escalation advisories.

## 2. Phase 2: Sensitive Artifact & Credential Enumeration
- **Filesystem Credential Scrape**:
  - Shell history: `cat ~/.bash_history`, `cat ~/.zsh_history`, `cat ~/.python_history`.
  - SSH configurations and keys: `ls -la ~/.ssh/`, inspect `authorized_keys`, `id_rsa`, `id_ed25519`, `known_hosts`.
  - Application and database connection strings:
    - Search for `.env` files: `find / -name ".env" 2>/dev/null`.
    - Web root configs: `/var/www/html/`, `/app/config/`, `wp-config.php`, `settings.py`, `application.yml`.
  - Cloud provider credentials:
    - AWS CLI: `~/.aws/credentials`, `~/.aws/config`.
    - Kubernetes tokens: `/var/run/secrets/kubernetes.io/serviceaccount/token`.
    - Docker config: `~/.docker/config.json`.
- **World-Writable & Sensitive Files**:
  - World-writable files outside `/tmp`: `find / -writable -type f -not -path "/proc/*" -not -path "/sys/*" 2>/dev/null`.
  - Unshadowed password files or readable shadow files: `ls -la /etc/passwd /etc/shadow`.

## 3. Phase 3: Binary Permissions & Service Hijacking
- **SUID & SGID Binaries**:
  - Enumerate executables with SUID bit set:
    `find / -perm -4000 -type f 2>/dev/null`
  - Cross-reference discovered binaries against standard GTFOBins techniques (e.g., `find`, `vim`, `bash`, `cp`, `tar`, `awk` running with root SUID).
- **Scheduled Tasks & Automations (Cron / Systemd Timers)**:
  - System crontabs: `cat /etc/crontab`, `ls -la /etc/cron.*`, `ls -la /var/spool/cron/crontabs/`.
  - Inspect scripts executed by root: check if script files or their parent directories are writable by the current user.
- **Process & Service Inspection**:
  - Active internal processes: `ps aux` or `ps -ef` (look for daemons running as root or dedicated service accounts).
  - Local listening sockets: `netstat -tlpn` or `ss -tlpn` (identify local services bound to `127.0.0.1` not accessible externally).

## 4. Phase 4: Verification & Escalation Receipts
- When a privilege boundary is crossed or higher-level access is demonstrated:
  1. Record the exact command sequence and output showing the new identity (`uid=0(root)` or targeted service account).
  2. Document the exact precondition (e.g. SUID binary, sudo rule, or exposed credential).
  3. Emit a structured access receipt:
     ```
     === ACCESS RECEIPT ===
     PREVIOUS IDENTITY: <user/uid>
     GAINED IDENTITY: <new role/uid>
     VECTOR: <SUID / Sudo Misconfiguration / Credential Reuse>
     PRECONDITIONS: <exact file permissions or rule>
     EVIDENCE: <command output snippet>
     ```
- Never execute destructive payloads, overwrite critical operating system files, or leave lingering backdoors without explicit operator orders.
