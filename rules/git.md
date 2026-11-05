---
name: git
description: Git version control safety, atomic commit discipline, and branch management
---

# Git Engineering & Repository Hygiene

Git is an immutable ledger of engineering decisions and an audit trail for code review. Sloppy git hygiene introduces risk, destroys user work, and amplifies cognitive load. Treat git operations with the same rigor and testing discipline as production code.

---

## 1. Safety & Pre-flight Invariants

### Repository Identification
- Always verify the true repository root with `git rev-parse --show-toplevel`. Never assume the current shell working directory is the repository root.
- Inspect the repository state before staging or editing:
  ```bash
  git status --short --branch
  ```
- **Protect User Work**: Staged, unstaged, and untracked files are active user work. Never discard, overwrite, stash, or clean them without explicit authorization.

### Destructive Command Ban
- Never execute destructive operations autonomously:
  - `git reset --hard`
  - `git clean -fd`
  - `git restore .`
  - `git checkout .`
- When recovering from errors, prefer non-destructive inspection (`git diff`, `git log`, `git show`, `git status`) and create safe backup branches or stash entries first.

---

## 2. Atomic Staging & Commit Discipline

### Surgical Staging
- Stage only explicit paths: `git add <path/to/file>`.
- Avoid `git add -A` or `git add .` unless the repository root and untracked lists have been strictly verified. Unchecked staging risks committing:
  - Secrets and environment files (`.env`, credentials, private keys).
  - Local build artifacts (`dist/`, `build/`, `.tsbuildinfo`).
  - Scratch scripts, core dumps, or OS metadata (`.DS_Store`).

### The Pre-Commit Review Gate
Immediately before committing, inspect the staged diff:
```bash
git diff --cached --stat
git diff --cached
```
Confirm:
1. Every staged line is intentional, necessary, and belongs to this single logical change.
2. No accidental formatting churn or whitespace regressions.
3. No secrets, debug log statements (`console.log`, `print()`), or temporary test fixtures.

### Semantic & Atomic Commits
- **One Logical Change per Commit**: A commit should represent an atomic, coherent unit of work that can be safely reviewed, cherry-picked, or reverted.
- **Commit Messages**: Follow Conventional Commits:
  - `feat(<scope>): add streaming token rendering`
  - `fix(<scope>): resolve off-by-one error in buffer allocation`
  - `refactor(<scope>): extract terminal layout calculator`
  - `test(<scope>): add characterization tests for ANSI parser`
- The commit body should explain **why** the change was made and any non-obvious tradeoffs or design invariants.

---

## 3. Remote Tracking, Rebasing & Branches

### Trunk-Based & Short-Lived Feature Branches
- Branch names should be descriptive and scoped: `feat/issue-123-tui-scrolling`, `fix/session-token-leak`.
- Keep feature branches short-lived and rebased against upstream `main` to prevent massive merge conflicts:
  ```bash
  git fetch origin
  git rebase origin/main
  ```

### Rebase vs. Merge
- For linear history on local branches, prefer `git rebase` over merge commits.
- Never rebase a published shared branch that other developers are actively basing work upon.

### Safe Pushing & History Rewriting
- Never push unless explicitly requested by the user.
- Verify upstream destination before pushing:
  ```bash
  git branch -vv
  ```
- If a history rewrite (rebase or amend) is authorized by the user, **always** use `--force-with-lease`:
  ```bash
  git push --force-with-lease origin <branch-name>
  ```
  Never use naked `--force`, which blindsides concurrent pushes from teammates.

---

## 4. Conflict Resolution & Regression Bisecting

### Conflict Resolution Protocol
1. When encountering a conflict during merge or rebase, inspect both versions and their common ancestor (`diff3` view).
2. Never choose "ours" or "theirs" blindly. Understand the semantic intent of both branches.
3. After resolving conflict markers, run the full typecheck and test suite to ensure the combined code compiles and behaves correctly.
4. Verify the final staged resolution with `git diff --cached` before concluding the rebase or merge.

### Binary Search Debugging (`git bisect`)
When diagnosing a regression introduced across many commits:
```bash
git bisect start
git bisect bad HEAD
git bisect good <known-good-commit-or-tag>
git bisect run <test-command>
```
`git bisect` uses binary search ($O(\log N)$) to automatically identify the exact commit that introduced the failure.

---

## 5. Emergency Recovery via Reflog

If a branch pointer is accidentally moved or a commit seems lost:
```bash
git reflog
```
Git records every HEAD movement. You can restore lost commits by checking out the reflog SHA or creating a recovery branch:
```bash
git branch recovery-branch HEAD@{1}
```
Never panic; Git rarely deletes committed objects immediately.
