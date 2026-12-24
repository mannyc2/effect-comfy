---
name: verify
description: Check a change by running the comfy CLI or an example the way a user would, against a fake ComfyUI. Use before committing a change to packages/effect-comfy, apps/cli or examples.
---

The tests call the code in process. This runs the real program: its own process, HTTP and WebSocket,
what it prints, and its exit code. It needs no ComfyUI, GPU or screen. In a fresh clone, run
`bun install` first.

1. Start a fake ComfyUI in the background. It prints its URL once it answers. The port is a free one,
   so other checkouts can run their own at the same time.

   ```sh
   bun run fake-comfy
   ```

2. Run the part you changed against that URL. Give the URL in every command, since variables don't
   carry over between your shell calls. Send files to a temporary folder: the examples otherwise write to
   `out/` in the repo.

   ```sh
   COMFY_RECORD=false COMFYUI_URL=<url> bun run comfy run gallery:default --out "$(mktemp -d)"   # queue, follow, save an image
   COMFYUI_URL=<url> bun run comfy run gallery:default --params               # read a workflow's inputs
   bun run comfy <command> --help                                             # any other command
   (repo=$PWD; cd "$(mktemp -d)" && COMFYUI_URL=<url> bun --conditions=@effect-comfy/source "$repo/examples/src/01-generate-an-image.ts")
   ```

   `comfy run` keeps a record of each run in the user's own folder. Add `COMFY_RECORD_DIR="$(mktemp -d)"` to
   look at one, or `COMFY_RECORD=false`, so that runs of the fake don't mix with theirs.

   For the pool or the host, start two fakes, serve both in the background, and send commands to the
   host:

   ```sh
   COMFY_HOST_TOKEN=verify-on-loopback-only bun run comfy serve --port <port> --backend a=<url 1> --backend b=<url 2>
   COMFY_HOST_TOKEN=verify-on-loopback-only COMFY_HOST_URL=ws://127.0.0.1:<port>/rpc COMFY_RECORD=false bun run comfy run gallery:default --out "$(mktemp -d)"
   COMFY_HOST_TOKEN=verify-on-loopback-only COMFY_HOST_URL=ws://127.0.0.1:<port>/rpc bun run comfy backends list-backends
   ```

3. Try something that should fail, close to what you changed, and check that the message says what went
   wrong. For example, `COMFYUI_URL=<url> bun run comfy run saved:nope.json` exits with 1 and
   `WorkflowNotFound`, and the host answers a wrong token with a 401.

4. Stop what you started, and show the commands you ran with what they printed.

The fake answers as ComfyUI does, but it draws no images and has few node classes. If the change
depends on a real model, a custom node or ComfyUI's editor, say that this did not cover it, and ask
which ComfyUI to use.
