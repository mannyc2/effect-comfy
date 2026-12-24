# Review instructions

Failure in this repo means a prompt that runs twice or gets lost, a token or someone's workflow that
reaches a log or another caller, or an answer from ComfyUI read as something it isn't. That's always
Important. So is a breaking change to a published package that the pull request doesn't call one.

- A claim about behaviour needs a file and a line as evidence. A claim about what ComfyUI does needs
  its source, or a recording in `packages/effect-comfy/test/fixtures/comfyui`.
- If a bug is part of a pattern, say so, so every case gets fixed.
- When `src/pool/` or `src/internal/prompts.ts` changes, check what happens when a call is interrupted,
  when two overlap, and when the answer to `POST /prompt` is lost. A retry looks the prompt id up first,
  and never queues it a second time or on a second backend.
- When `src/host/` or `src/ComfyHost.ts` changes, check that a request is authenticated before a large
  body is read, and that a host with an admin token lets only that token change backends or read
  ComfyUI's log.
- When `src/testing/` changes, check that `FakeComfy` still answers as ComfyUI does, errors included.
  Users test their own code against it.
- Skip `repos/`, `bun.lock`, `docs/suppressions.md`, recorded fixtures, and anything CI already checks.
- Style and naming are a Nit. Report five of those at most.
