# Examples

Small programs that use effect-comfy the way an app would. Each one is a single file that runs on
its own, explains itself in comments, and has a test that runs it against a fake ComfyUI, so they
stay correct as the library changes.

They assume you know Effect's basics (`Effect.gen`, services, layers). Read them in order the first
time: each one introduces what the next ones take for granted.

| Example                                                                 | What it shows                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [01-generate-an-image](./src/01-generate-an-image.ts)                   | The quickstart: connect, queue a workflow, follow its progress, save the images. Handling each failure by its tag; Ctrl-C stopping the prompt too.                                                                                  |
| [02-run-a-saved-workflow](./src/02-run-a-saved-workflow.ts)             | Run a workflow saved in ComfyUI's editor, setting its inputs by name (`KSampler.steps=30`); list the inputs a workflow takes.                                                                                                       |
| [03-build-a-workflow](./src/03-build-a-workflow.ts)                     | Write a workflow in TypeScript by calling node classes, with every link, choice and required input checked by the compiler.                                                                                                         |
| [codegen](./src/codegen.ts)                                             | Write the node classes you use, as your server defines them, as a module of functions to write workflows with ([nodes.ts](./src/nodes.ts)); check in CI that it is up to date.                                                      |
| [04-convert-an-editor-workflow](./src/04-convert-an-editor-workflow.ts) | Turn a workflow saved from the editor into the API format, using the server's node definitions.                                                                                                                                     |
| [05-vary-an-image](./src/05-vary-an-image.ts)                           | Read the workflow stored in a PNG that ComfyUI saved, and run it again with new seeds and changes.                                                                                                                                  |
| [06-watch-the-queue](./src/06-watch-the-queue.ts)                       | Streams: watch the queue, and follow every prompt to its end, whoever queued it.                                                                                                                                                    |
| [07-share-comfyui](./src/07-share-comfyui.ts)                           | Serve one ComfyUI to other programs and machines over a WebSocket, behind a token.                                                                                                                                                  |
| [07-share-comfyui-client](./src/07-share-comfyui-client.ts)             | A program elsewhere that uses that host, with the same client API as a direct connection.                                                                                                                                           |
| [08-mcp-server](./src/08-mcp-server.ts)                                 | Give an AI agent ComfyUI as MCP tools: a chosen few procedures, and your saved workflows as tools that take their inputs by name.                                                                                                   |
| [09-your-own-cli](./src/09-your-own-cli.ts)                             | A command-line tool for your team: procedures as derived commands (with `--yes` on destructive ones) beside a command you write.                                                                                                    |
| [10-test-your-code](./src/10-test-your-code.ts)                         | Your own service on top of ComfyUI, mapping its failures to your error, and [its test](./test/10-test-your-code.test.ts) against `FakeComfy`.                                                                                       |
| [11-multi-backend-host](./src/11-multi-backend-host.ts)                 | Serve multiple ComfyUI GPUs behind one host with consistent-hash VRAM affinity, circuit breaking, Prometheus `/metrics`, and `ClusterControl`.                                                                                      |
| [12-dry-run](./src/12-dry-run.ts)                                       | A dry run of your app with `DryRun`: the server's classes read once, each workflow checked as ComfyUI would, nothing queued.                                                                                                        |
| [13-compare-prompts](./src/13-compare-prompts.ts)                       | An eval: which of two system messages makes a prompt writer better, judged by a second model, with every result kept in SQLite. Uses `effect-comfy/eval`, which is not published yet.                                               |
| [14-workflow-as-a-function](./src/14-workflow-as-a-function.ts)         | A workflow as a function with typed inputs and images, and the same function as an MCP tool, its arguments checked by the same schema.                                                                                              |
| [15-draw-a-workflow](./src/15-draw-a-workflow.ts)                       | Draw a workflow as a picture to share, the way the editor shows it, with the images a run made on the nodes that saved them.                                                                                                        |
| [16-benchmark-skills](./src/16-benchmark-skills.ts)                     | Benchmark prompt-writing skills (`effect-comfy/skills` or local `SKILL.md` files) across versions or against ComfyUI's rewriter: text checks, rendered picture checklists, variety, and blind A/B review. Uses `effect-comfy/eval`. |

## Running them

They need a running ComfyUI, at `http://127.0.0.1:8188` unless `COMFYUI_URL` says otherwise.
From a checkout of this repository, after `bun install`:

```sh
bun run example examples/src/01-generate-an-image.ts
COMFYUI_URL=http://192.168.1.20:8188 bun run example examples/src/06-watch-the-queue.ts
```

`bun run example` runs a file against the library's source, so no build is needed. Each file's
header shows its arguments.

In your own project, each example needs `effect`, `effect-comfy` and `@effect/platform-node`; 13 also
needs `@effect/ai-openai` and `@effect/sql-sqlite-node`, 15 `@effect-diagram/render`,
`@effect-diagram/scene`, `@effect-diagram/text` and `@resvg/resvg-wasm`, and 16 `@effect/ai-openai`,
`@effect/ai-openai-compat` and `@effect/sql-sqlite-node`.
The code below the `Wiring` line is the only part that picks a platform; the rest runs anywhere
Effect does.

## Generating `nodes.ts`

`03-build-a-workflow.ts` uses `nodes.ts`: the node classes it adds (`nodeClasses` in
`codegen.ts`), as the server it was generated from defines them. The example asks the server for
each of those classes alone (`NodeCodegen.fetchClasses`) and writes the file only when it changes
(`NodeCodegen.sync`). To generate it from yours:

```sh
bun run example examples/src/codegen.ts examples/src/nodes.ts
bun run example examples/src/codegen.ts examples/src/nodes.ts --check   # fails when it is out of date
```

The `nodes.ts` checked in here comes from the fake ComfyUI the tests use. Add a class to
`nodeClasses` before 03 uses it; `comfy codegen --classes` or `--from-workflows` does the same
from the command line.

## Tests

```sh
bun run test --project examples
```

The tests run each example against `FakeComfy` from `effect-comfy/testing`, a small ComfyUI
started inside the test, on a real HTTP server. [10-test-your-code](./test/10-test-your-code.test.ts)
shows how to do the same for your own code with `FakeComfy.layerClient`, which needs no server, and
how to make a prompt fail.
