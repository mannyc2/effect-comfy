# Recorded fixtures

Most tests run against `FakeComfy`, a fake written from ComfyUI's source. That can't tell when the
fake is wrong, or when ComfyUI changes. So the repo also keeps recordings of a real ComfyUI, and
tests read the library and the fake against them. A recording comes from a clean ComfyUI that the
recorder starts in Docker, never from someone's own server, so it holds nothing personal: no
history, no models, no user files.

## What a recording holds

`packages/effect-comfy/test/fixtures/comfyui/<version>/`, one folder per ComfyUI version:

| File                 | What it is                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `manifest.json`      | The ComfyUI version, the Python packages it pins (frontend, templates, ...), the browser, the template count, the scenarios, and what the recorder normalized                  |
| `system_stats.json`  | `GET /system_stats`, with memory sizes fixed                                                                                                                                   |
| `http.json`          | Requests and ComfyUI's answers: queue, models, user data (saves, conflicts, moves, traversal probes, a `%` in a name), uploads, `/view`, rejected prompts, history, interrupts |
| `transcripts/*.json` | One per scenario (`success`, `cached`, `error`, `interrupt`): the prompts queued, every WebSocket message the client got, and the requests it made on the way                  |
| `images/`            | The image the success scenario saved, for `PngMetadata`                                                                                                                        |
| `recording.zip`      | `object_info.json`, the template gallery (`templates/index.json` and every template), and the editor's conversion of each template to the API format (`editor/<name>.json`)    |

The editor's conversions come from ComfyUI's own frontend. Headless Chrome loads each template into
the editor ComfyUI serves and calls `graphToPrompt`, the function the editor's Queue button calls.
The page turns its output into JSON, as the editor does when it sends a prompt. DevTools copies a
widget's reactive value (a Proxy) differently: a list arrives as an object keyed `"0"`, `"1"`, ...,
and some values arrive empty. The editor's 3D viewer fills some inputs at queue time (any
`LOAD_3D` input), so the recorder writes a marker there instead of a value.

## The tests that read it

- `test/recorded/Recorded.test.ts`: every answer decodes, every scenario's messages follow to the
  end they really had, every rejected prompt decodes as a rejection, the saved image's metadata
  holds the prompt, and the editor's save converts back to the prompt that was queued.
- `test/recorded/Gallery.test.ts`: every template, converted by `EditorWorkflow.toApi` and by the
  editor, compared input by input. The report, `__snapshots__/gallery-<version>.txt`, gives each
  template's result: `same`, how it differs, or why the library refused it.
- `test/recorded/FakeConformance.test.ts`: sends every recorded request to `FakeComfy` and runs
  every scenario on it. The report, `__snapshots__/fake-<version>.txt`, lists where the fake answers
  otherwise, comparing status, kind of body, and message types and keys.

A change to the converter or the fake shows up as a change to a report. Review the diff, then accept
it with `bun run test -u`. When ComfyUI changes a format, a new recording sits next to the old
ones. Each folder listed in `Recording.recorded` (`test/recorded/Recording.ts`) keeps its tests.

## Recording

The stack is `scripts/comfyui/`. `Dockerfile` builds ComfyUI at a pinned version and commit, with
pinned CPU torch wheels and base images, and no custom nodes. `compose.yaml` adds a pinned
`chromedp/headless-shell` and binds both ports to the Docker host's loopback (18288 for ComfyUI,
19222 for Chrome's DevTools). Every folder either container writes is a tmpfs (ComfyUI's user data,
inputs, outputs and temp files under `/run/comfyui`, and `/tmp`), so a recording leaves nothing on
the host's disk and runs even when that disk is full. The recorder is `scripts/fixtures/`:

| File           | Job                                                                                                               |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| `main.ts`      | The command: flags, and the layers they build                                                                     |
| `Stack.ts`     | `docker compose up --build --wait` for the life of the recording, `down --volumes` after; the optional SSH tunnel |
| `DevTools.ts`  | A Chrome DevTools Protocol client over `effect/socket`                                                            |
| `Editor.ts`    | A pool of editor pages, with `Math.random` and `crypto.randomUUID` seeded so ids repeat                           |
| `Session.ts`   | Requests and WebSocket transcripts, with timestamps and memory sizes normalized                                   |
| `Scenarios.ts` | The prompts, the scenarios and the list of requests                                                               |
| `Record.ts`    | Records everything, in an order that keeps the server's state known, and writes the folder                        |

```sh
bun run fixtures:update               # Docker on this machine
bun run fixtures:update --keep        # leave the stack up, to record again sooner
bun run fixtures:update --check       # fail if the recording differs from the one it replaces
```

To use Docker on another machine, point `DOCKER_CONTEXT` at it and give `--ssh` (or
`COMFY_FIXTURES_SSH`) the SSH host. The recorder then forwards the two loopback ports through
`ssh -N -L`. If something already holds those ports locally, pick others:

```sh
DOCKER_CONTEXT=gpu bun run fixtures:update --ssh gpu --comfyui-port 38288 --devtools-port 39222
```

`--pages` sets how many editor pages convert templates side by side (4 by default). A full
recording takes a minute or two after the image is built.

Recording twice writes the same files. The recorder fixes timestamps and memory sizes, sorts what
ComfyUI sends in set order, and seeds the editor's random ids; `manifest.json` lists every such
fix. How many progress messages an interrupted prompt gets depends on timing. `--check` therefore
compares transcripts by their signature (each message type with its keys) and every other file byte
for byte, against the files the version's folder held before the run: in a fresh checkout, the
committed recording.
`.github/workflows/fixtures.yml` runs `--check` on GitHub's runners when the stack, the recorder or
a recording changes, every week, and by hand. When the check fails, it uploads what it recorded.

## A new ComfyUI version

1. Bump `COMFYUI_VERSION` and `COMFYUI_COMMIT` in `scripts/comfyui/Dockerfile`, and the image tag in
   `compose.yaml`. The torch versions and the base images (pinned by digest, since a rebuilt tag
   changes what `system_stats` reports) move only when you move them; bump Chrome too if it is old.
2. Run `bun run fixtures:update`. It writes `test/fixtures/comfyui/<new version>/` and leaves the
   older folders alone.
3. Add the version to `Recording.recorded`, run the tests, and read the new reports against the old
   ones: a new message type, a changed answer, a template that now converts differently.
4. Fix what the recording shows, in the library or in `FakeComfy`. Keep the old folder as long as
   that ComfyUI version is supported.

## An older version again

After a change to the recorder, an older recording can be redone with the version and commit it
was made from, which `compose.yaml` passes to the Dockerfile in place of its pins. `--check` lists
what changed against the folder it replaces:

```sh
COMFYUI_VERSION=0.46.0 COMFYUI_COMMIT=a277b5bf213e8a44fa34817b7770b54f86ef4cea \
  bun run fixtures:update --check
```

That builds a second image, a few GB, next to the current one.

The 0.46.0 folder was last recorded from an image built otherwise, for lack of that room: the 0.46.4
image with 0.46.0's source and requirements installed over it. Its `object_info`, templates and
answers match those of the first 0.46.0 recording, which a clean build made. If a `--check` from a
clean build ever differs, keep the clean build's recording.
