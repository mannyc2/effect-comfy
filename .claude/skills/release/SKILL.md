---
name: release
description: Release a new version of effect-comfy and effect-comfy-cli to npm, from the version bump to checking the published packages.
argument-hint: "[version]"
disable-model-invocation: true
---

Release the version below by following "Releasing" in `CONTRIBUTING.md`, all four steps. If there is no
version, read the commits since the last tag, propose one with your reason, and wait for an answer.

Version: $ARGUMENTS

What that page doesn't say:

- Make the bump in a worktree of its own, from `main`. Other agents may be working in this checkout.
- Merge the bump PR only at the commit CI passed on:
  `gh pr merge <number> --merge --match-head-commit <sha>`.
- The Release run waits for the owner's approval before it publishes, and a published version can't be
  replaced. Give the owner the link to the run and what it will publish, and let them approve it.
  Approve it yourself only if they tell you to.
- If the run fails after it published one of the packages, fix the cause and run it again. It skips
  what npm already has.
- Finish with links to the GitHub release and both npm pages, what `comfy --version` printed, and
  anything that is not done.
