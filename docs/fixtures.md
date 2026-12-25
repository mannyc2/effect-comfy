# Recorded fixtures

Most tests run against `FakeComfy`, a fake written from ComfyUI's source. That can't tell when the
fake is wrong, or when ComfyUI changes. So the repo also keeps recordings of a real ComfyUI, and
tests read the library and the fake against them. A recording comes from a clean ComfyUI that the
recorder starts in Docker, never from someone's own server, so it holds nothing personal: no
history, no models, no user files.

## What a recording holds

`packages/effect-comfy/test/fixtures/comfyui/<version>/`, one folder per ComfyUI version:

| File                 | What it is                                                                                                                                                                                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`      | The ComfyUI version, the Python packages it pins (frontend, templates, ...), the browser, the template count, the scenarios, and what the recorder normalized                                                                                              |
| `system_stats.json`  | `GET /system_stats`, with memory sizes fixed                                                                                                                                                                                                               |
| `http.json`          | Requests and ComfyUI's answers: queue, models, user data (saves, conflicts, moves, traversal probes, a `%` in a name), uploads and masks, `/view` and its channels, rejected prompts, history, jobs (filters, sorting, pages, refused queries), interrupts |
| `transcripts/*.json` | One per scenario (`success`, `cached`, `error`, `interrupt`): the prompts queued, every WebSocket message the client got, and the requests it made on the way (the queue and jobs while one prompt runs and one waits)                                     |
| `images/`            | The image the success scenario saved, for `PngMetadata`                                                                                                                                                                                                    |
| `recording.zip`      | `object_info.json`, ComfyUI's OpenAPI document (`openapi.json`), the template gallery (`templates/index.json` and every template), and the editor's conversion of each template to the API format (`editor/<name>.json`)                                   |

Beside a default recording, `<version>-assets/` (such as `0.48.0-assets/`) records the same clean
ComfyUI started with `--enable-assets --enable-asset-hashing` and without Chrome: `manifest.json`
(with `flags`), `system_stats.json`, `http.json` (the Assets API routes, filters, cursors, tags,
`tags/refine`, refusals, `/features`, `/upload/image`, and run history/jobs carrying output
`AssetId`s), `transcripts/{success,cached}.json` (with `executed` output `AssetId`s), and `images/`
(the deterministic uploaded files for exact-byte conformance replay). The default recording stays
without asset flags, because most users run ComfyUI with assets off.

The editor's conversions come from ComfyUI's own frontend. Headless Chrome loads each template into
the editor ComfyUI serves and calls `graphToPrompt`, the function the editor's Queue button calls.
The page turns its output into JSON, as the editor does when it sends a prompt. DevTools copies a
widget's reactive value (a Proxy) differently: a list arrives as an object keyed `"0"`, `"1"`, ...,
and some values arrive empty. The editor's 3D viewer fills some inputs at queue time (any
`LOAD_3D` input), so the recorder writes a marker there instead of a value.

ComfyUI describes its API in `openapi.yaml`, in its source, but does not serve it. The recorder has
the container's own Python convert it to JSON, with the PyYAML ComfyUI requires, and keeps it as
`openapi.json`.

## The tests that read it

- `test/recorded/Recorded.test.ts`: every answer decodes, every scenario's messages follow to the
  end they really had, every rejected prompt decodes as a rejection, the saved image's metadata
  holds the prompt, and the editor's save converts back to the prompt that was queued. The report
  `__snapshots__/unread-<version>.txt` lists the keys ComfyUI sends that the client's schemas do
  not read, so a key a new version adds shows up there.
- `test/recorded/Errors.test.ts`: every error the client makes of a status (`WorkflowNotFound`,
  `WorkflowExists`, `PromptValidationError`, an `ErrorStatus`), from the answer ComfyUI really
  gave, through the client's own handlers. The server it calls checks that the client asked the
  route the recorder did.
- `test/recorded/Spec.test.ts`: every recorded request against ComfyUI's OpenAPI document. Effect
  imports the document's schemas (`SchemaRepresentation.fromJsonSchemaDocument`), with every
  object closed to keys it does not name. The report, `__snapshots__/spec-<version>.txt`, lists
  where ComfyUI and its spec disagree: a route or method the spec lacks, a status it does not
  document, a body that does not match. Each line is a gap in the spec, or a place where the
  library relies on something the spec does not promise.
- `test/recorded/Gallery.test.ts`: every template, converted by `EditorWorkflow.toApi` and by the
  editor, compared input by input. The report, `__snapshots__/gallery-<version>.txt`, gives each
  template's result: `same`, how it differs, or why the library refused it.
- `test/recorded/Templates.test.ts`: every template the library converts, read by `Template.make`
  and run by `Template.apply` with `randomizeSeeds`. The recording has no model or input files, so
  each combo also offers the values the template gives it. The report,
  `__snapshots__/templates-<version>.txt`, gives each template the problems `make` finds, or the
  inputs `randomizeSeeds` draws anew and the inputs that hold a value but cannot be set.
- `test/recorded/TemplateSearch.test.ts`: `SearchTemplates` on every gallery. For 18 usual requests
  ("lip sync", "txt2img") the first three results have a tag that ComfyUI gives to templates for that
  task, and the templates marked with `apiNodes` are those that have partner nodes. When ComfyUI renames a
  tag, change the test's list.
- `test/recorded/NodeSuggestions.test.ts`: `SuggestNodes` over the node classes of every recorded
  ComfyUI. For 19 inputs and outputs of the nodes people use most, what ComfyUI's templates link there is
  among the first three it offers.
- `test/recorded/GalleryDrawing.test.ts`: every template, and what is inside each of its subgraphs,
  drawn by `WorkflowImage` in both looks, with nothing left out and all of it in the picture. What is
  the same in several versions is drawn once, and a sample is laid out in each layout too. The report, `__snapshots__/gallery-drawing-<version>.txt`, names the widgets that have only a label in
  the place of what the editor draws, and the classes that ComfyUI does not define
  ([drawing.md](drawing.md)).
- `test/recorded/Sheets.test.ts`: the workflows of `test/recorded/sheets/`, made for this, which have
  ComfyUI's own nodes in every state and shape, its widgets, its sockets and notes, drawn in both looks
  with the newest recorded `object_info`. The reports, `__snapshots__/sheet-<name>-<look>.txt`, have a
  line for each thing painted, with its place and color.
- `test/recorded/FakeConformance.test.ts`: sends every recorded request to `FakeComfy` and runs
  every scenario on it. The report, `__snapshots__/fake-<version>.txt`, lists where the fake answers
  otherwise, comparing status, kind of body, and message types and keys. Every difference must
  also be one that `known`, in the test, lists with its reason, and every listed one must still
  differ, so the list only shrinks.
- `test/recorded/Assets.test.ts`: reads every `<version>-assets/` recording in
  `Recording.recordedAssets`: decodes every Assets API response, `ServerFeatures.assets`, and output
  `AssetId` across transcripts, history and jobs; lists unread keys in
  `__snapshots__/unread-<version>-assets.txt`; verifies every recorded 404 and 400 refusal through
  `ComfyClient`; and replays all recorded exchanges and scenarios against
  `FakeComfy.layerWith({ assets: true, assetHashing: true })` (checking status, body form, error
  codes, content types, and exact fixture-scoped results against
  `__snapshots__/fake-<version>-assets.txt`).

A change to the converter, the fake or the client shows up as a change to a report. Review the
diff, then accept it with `bun run test -u`. When ComfyUI changes a format, a new recording sits
next to the old ones. Each folder listed in `Recording.recorded` (`test/recorded/Recording.ts`)
keeps its tests.

## Recording

The stack is `scripts/comfyui/`. `Dockerfile` builds ComfyUI at a pinned version and commit, with
pinned CPU torch wheels and base images, and no custom nodes. `compose.yaml` adds a pinned
`chromedp/headless-shell` and binds both ports to the Docker host's loopback (18288 for ComfyUI,
19222 for Chrome's DevTools). `compose.assets.yaml` starts the same ComfyUI image with
`--enable-assets --enable-asset-hashing` and without Chrome. Every folder either container writes is a tmpfs (ComfyUI's user data,
inputs, outputs and temp files under `/run/comfyui`, and `/tmp`), so a recording leaves nothing on
the host's disk and runs even when that disk is full. The recorder is `scripts/fixtures/`:

| File              | Job                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------ |
| `main.ts`         | The command: flags (`--assets`, `--check`, `--keep`, `--no-build`), and the layers they build                      |
| `Stack.ts`        | `docker compose up --build --wait` for the life of the recording, `down --volumes` after; the optional SSH tunnel  |
| `DevTools.ts`     | A Chrome DevTools Protocol client over `effect/socket`                                                             |
| `Editor.ts`       | A pool of editor pages, with `Math.random` and `crypto.randomUUID` seeded so ids repeat                            |
| `Session.ts`      | Requests and WebSocket transcripts, with timestamps and memory sizes normalized                                    |
| `Scenarios.ts`    | The prompts, the scenarios and the list of requests                                                                |
| `Record.ts`       | Records default ComfyUI, in an order that keeps the server's state known, and writes `<version>/`                  |
| `RecordAssets.ts` | Records assets-enabled ComfyUI, normalizing generated asset UUIDs, timestamps and cursors into `<version>-assets/` |
| `Check.ts`        | What `--check` compares, and the change it reports for each file                                                   |

```sh
bun run fixtures:update                    # default ComfyUI (Docker on this machine)
bun run fixtures:update --assets           # ComfyUI with --enable-assets --enable-asset-hashing
bun run fixtures:update --keep             # leave the stack up, to record again sooner
bun run fixtures:update --check            # fail if the recording differs from the one it replaces
bun run fixtures:update --assets --check   # check repeatability of the assets recording
bun run fixtures:update --assets --no-build # reuse an already-built ComfyUI image without rebuilding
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
compares a transcript's messages by their signature (each message type with its keys) and the rest
of it exactly (the prompts it queued, the requests it made and ComfyUI's answers), and every other
file byte for byte, against the files the version's folder held before the run: in a fresh
checkout, the committed recording.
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
5. Run `bun run node-links:update`, which counts the new version's templates for `SuggestNodes`
   ("What to link to a node" in [workflows.md](workflows.md)).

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
