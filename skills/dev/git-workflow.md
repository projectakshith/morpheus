---
name: git-workflow
category: dev
description: High-velocity team Git workflows, atomic branches, interactive rebasing, and PR hygiene
triggers: ["git commit", "commit changes", "make a commit", "branch", "pull request", "stash", "rebase", "cherry-pick"]
---

# Git Team Workflows & Release Engineering

A clean Git workflow enables rapid delivery, painless rollbacks, and effortless bisecting. Treat repository history as a curated narrative of architectural evolution.

---

## 1. Branching Strategy: Trunk-Based Development

### Short-Lived Feature Branches
- Avoid long-lived development branches that drift for weeks and result in "merge hell."
- Keep feature branches focused, small, and merged back into `main` within 1–2 days:
  ```bash
  git checkout -b feat/add-token-streaming main
  ```
- Continuously sync with `main` via interactive rebase rather than creating noisy merge commits:
  ```bash
  git fetch origin
  git rebase origin/main
  ```

---

## 2. Interactive Rebasing & History Curation

Before submitting a branch for review or merging, clean up local "checkpoint" commits into a logical narrative:

```bash
git rebase -i HEAD~4
```

### Commit Actions in Rebase:
- **`pick`**: Keep the commit as is.
- **`reword`**: Edit the commit message to conform to Conventional Commits.
- **`squash`**: Melds the commit into the previous one, combining messages. Use this to absorb minor typo fixes and checkpoint saves into the parent feature commit.
- **`fixup`**: Like squash, but discards the log message (ideal for absorbing small formatting fixes).
- **`drop`**: Deletes accidental or test-only commits.

### The Golden Rule of Rebasing
- **Never rebase commits that have been pushed to a public/shared branch where teammates are actively basing their branches**. Only rebase local or private feature branches.

---

## 3. Cherry-Picking & Hotfix Protocols

When a critical bug fix in `main` must be deployed to a production maintenance branch (`v1.4.x`):
1. Locate the exact commit hash on `main`:
   ```bash
   git log --oneline main -n 5
   ```
2. Switch to the release branch and cherry-pick:
   ```bash
   git checkout release/v1.4.x
   git cherry-pick -x <commit-sha>
   ```
   *Note*: The `-x` flag automatically appends `(cherry picked from commit ...)` to preserve provenance.
3. Run verification tests and push the hotfix.

---

## 4. Pull Request Hygiene & Review Readiness

### The Ideal Pull Request Size
- **Aim for <300 lines of change**. Reviewer comprehension drops drastically above 400 lines, leading to superficial reviews and missed bugs.
- If a task is large, break it into sequenced stacked PRs:
  - *PR 1: Domain models and types.*
  - *PR 2: Core service implementation with unit tests.*
  - *PR 3: UI/CLI integration.*

### Pull Request Description Template
A senior PR description provides context and evidence:
1. **Summary**: What does this PR change and why?
2. **Key Changes**: Bulleted list of architectural decisions or migrations.
3. **Verification**: Exact commands run and outputs observed (test suites, build times, benchmarks).
4. **Screenshots / Terminal Recordings**: Visual evidence for any UI/TUI modifications.
