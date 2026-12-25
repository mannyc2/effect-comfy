# `comfy app`: change a workflow, run it, compare

`comfy app` shows the settings of a ComfyUI workflow as a page in your browser. You change some, run it, and see
what the change did. Every run is kept with its settings and pictures. To change the graph, use ComfyUI.

The first part is about using it. [How it works](#how-it-works) is for whoever changes the code.

## Start it

```sh
comfy app portrait.json               # one workflow, or several
comfy app                             # choose one on the page
comfy app portrait.json --port 8200   # 8190 without the flag
```

Open the link that it prints. The link works once, within ten minutes. Then this browser stays logged in for 30
days, also when you start `comfy app` again. For another browser, start it again and use the new link.

A workflow is a JSON file that you saved or exported from ComfyUI. On the page you can also open one from
ComfyUI's own list, or drop a file. `COMFYUI_URL` says which ComfyUI to use, as for the other commands.

## Change, run, compare

- **Settings.** First come about 12: those that the file names itself
  ([template settings](workflows.md#template-settings-optional)), those you changed in earlier runs, and the
  likely ones, such as the prompt, the seed and the model. The filter finds the others by node, name or value.
- **`Run`** runs exactly what the form says. You can press it again before a run ends: the next one waits in
  ComfyUI's queue.
- **`New seed`** draws a seed, writes it into the form and runs. The seed never changes by itself. When nothing
  changed since the last run, `Run` is called `Run with a new seed`, because ComfyUI would only answer from its
  cache.
- **What changed.** The form and the pictures are compared with the run you marked as best, or else with the one
  you sent last. Beside each setting that differs stands the value of that run. Click it to take it back.
- **Earlier runs.** Click one to see its pictures and settings. That changes nothing in the form.
  `Use these settings` puts them into the form, and `Undo` brings back what was there.

When the file changes on disk, the page shows the new version. It keeps your changes for the inputs that are
still there. The runs of `comfy run` are in the list too, but without pictures and prompts: only their
[record](run-records.md) is kept, and a record hides texts.

## Stop, and come back

- **You close the page.** The run goes on, and its results are kept.
- **You press `Stop`.** The run is taken off ComfyUI's queue, or interrupted. What it finished is kept.
- **You end `comfy app`** with Ctrl-C. Its runs go on in ComfyUI. The next `comfy app` looks for them there and
  copies their results. When ComfyUI was restarted meanwhile, it has forgotten them, and they are shown as lost.

**Nothing runs twice by itself.** After a lost connection or a restart, the app asks ComfyUI what became of the
prompt. Only a button starts a new run.

## What is kept, and where

The runs are beside the [run records](run-records.md), in `~/.local/state/effect-comfy/runs` or in
`COMFY_RECORD_DIR`:

```
20261225-101502114-5f0c1a.json        the record, as `comfy run` writes it: prompts are hidden
20261225-101502114-5f0c1a.private/    what the app keeps beside it
  run.json                            the settings with their full texts, how the run ended, its files
  opened.json                         the workflow file as it was then
  workflow.json                       the workflow as ComfyUI got it. `comfy run` takes this file
  files/0001.png                      the results, copied from ComfyUI
```

**A `.private` folder holds your prompts and pictures in clear text**, and only your user can read it. You can
give a record to somebody else, but not this folder.

- The newest 500 runs are kept. When a record goes, its `.private` folder goes too.
- The results take at most 10 GB together. Above that, those of the oldest runs are deleted, and their settings
  stay. A file over 1 GB is not copied.
- With `COMFY_RECORD=false` the app does not start, since it cannot work without keeping runs.

To delete a run, end `comfy app` and delete its `.json` file and its `.private` folder. To delete everything,
delete the whole folder, which also has the records of `comfy run`. The browser keeps which run is the best and
what you changed but did not run.

## From another computer

Only the computer that runs `comfy app` can reach it. From another one, forward the port with SSH, and open the
link that `comfy app` printed:

```sh
ssh -L 8190:127.0.0.1:8190 user@server   # on the computer with the browser
```

When port 8190 is in use on your side, put another number first (`-L 9000:127.0.0.1:8190`) and write it in the
link. There is no option to open the app to the network, since its connection is not encrypted.

## What it does not do

- It sends nothing anywhere but to the ComfyUI you named, and the page loads nothing from the internet. What
  the nodes of a workflow send is up to ComfyUI.
- It never changes your workflow file.
- Not there yet: saving changes back to the file, uploading images for a workflow, comparing videos.

## How it works

```
page: apps/cli/web                  server: apps/cli/src/app
      ├── AppRpcs over /rpc ────────▶ AppServer ── Documents, AppRuns ── ComfyClient ──▶ ComfyUI
      └── GET /runs/<id>/… ─────────▶     └─────── RunFolder ──▶ <RunId>.private/
```

`src/app/contract/` is what the two sides share: the calls, their schemas, and how settings are compared. The
page imports nothing else from `src/`. [repo-layout.md](repo-layout.md) has the folders, and what to delete to
remove the app.

### The server owns the runs

The server starts a run, follows it and copies its results. The page only watches, so it can be closed, reloaded
or open twice. **This is why it gets `AppRpcs` and never `ComfyRpcs`.** A run started with `ComfyRpcs` belongs to
the stream that started it, and a reload ends the streams of a page. `ComfyRpcs` can also clear the queue and
read every saved workflow.

- One WebSocket carries all calls. A browser opens only about six HTTP/1.1 connections to a server, so the
  streams of two tabs would block the pictures.
- A stream sends whole states, not events: a page that comes late needs one message. Pictures and previews have
  addresses of their own (`contract/paths.ts`).
- The page sends only the values that were changed. A seed can be larger than the numbers JavaScript holds
  exactly, so sending all of them back could change one that nobody touched.

### What is written before what

The order decides what a crash can lose.

1. The page makes the prompt's id and calls `StartRun`. The same id again gives the first run.
2. The server writes `run.json`, with that id and the settings, and `opened.json`.
3. It answers the page. ComfyUI may still have to start, and a reload in that minute must find the run.
4. It queues the prompt with that id. From now on ComfyUI may have it, and `run.json` says what to look for.
5. When ComfyUI took it, `workflow.json` is written.
6. Each result is copied when its node reports it. ComfyUI deletes previews, and a container can lose its files
   when it stops.
7. The end goes into `run.json`.

When the server starts, it looks up each run without an end with `WatchPrompt`, which never queues. Never call
`RunTemplate` for it again, also not with the same id: that queues a prompt that was interrupted or that ComfyUI
lost. A run that ComfyUI does not know is `Lost`, also when the server ended before step 4. Without an answer it
is `Unanswered`, and `LookAgain` asks again.

`RunTemplate` runs with `leaveOnStop`. Without it, a stream that ends cancels its prompt, and Ctrl-C would throw
away an hour of work. After a restart only `run.json` is written on, so `comfy trace` does not know how such a run
ended. It also has no steps: ComfyUI sends those only to the connection that queued the prompt.

### A workflow with problems

- **ComfyUI would refuse a value**, such as a model that is gone. `DescribeTemplate` with `withProblems` gives the
  inputs all the same. The problem is shown at its input, with the closest choices.
- **No form can be made** (`Refused`). The reasons are shown in its place, and `Check again` asks anew.
- **The file holds no workflow** (`Unreadable`), or **ComfyUI does not answer** (`Unanswered`). The last good form
  stays, and so do the earlier runs.
- **ComfyUI refuses the run.** It is kept with its settings, and its problems name the inputs.

`StartRun` names the revision of the file that the form is from. When the file is another by now, it answers
`DocumentChanged`, so nobody runs something else than they see.

### ComfyUI on demand

Only the first look at a workflow, `CheckDocument` and `StartRun` may start ComfyUI. All other calls are marked
with `ComfyClient.ifRunning`, and no stream to ComfyUI is open while nothing runs. Otherwise a page that stays open
would keep the models in the GPU's memory all day.

### Security

Loopback alone protects little: other users of the computer reach it, and so does every web page in the browser.

| Rule                                                                             | What it stops                                                                              |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| It listens on loopback only                                                      | Other computers                                                                            |
| A code in the link gives a signed cookie, which scripts can't read               | Other users of this computer                                                               |
| The code works once, and is in the link's fragment, which no browser sends       | Whoever finds the link in a terminal or a log                                              |
| `Host` must be `localhost`, `127.0.0.1` or `[::1]`. Any port, for a forward      | A web site whose name is pointed at 127.0.0.1 (DNS rebinding)                              |
| `Origin` must have the address in `Host`, on `/rpc` and `/session`               | A page on another port of `localhost`. Ports share cookies, and `SameSite` lets it through |
| Only pictures, videos and sounds are shown, told by their bytes. Others download | A custom node that writes HTML or SVG, which would run as this page                        |
| No call takes a path of this computer. A result has a run and a number           | Reading other files                                                                        |

The key that signs the cookie is kept, so a restart logs nobody out. Programs of your own user are not kept out:
they can read the runs' folder anyway.

### The page

It is a static file with one script, made when the CLI is built. It holds no data, so it loads without a login and
needs no server rendering. It is one screen without a router: the address has the workflow, the run in view and
the base.

It is written with Effect UI. `web/logic/` has the calls and the form's state, and `web/views/` draws. What
changes something is a `Command`, never a `Query`: a query runs whenever a component that uses it appears, so
each reload would start the run again.

### Left out on purpose

- **The graph**: ComfyUI is better at it. **Other people's prompts, logs, lists of models**: another tool.
- **One run for each of many values**: it needs a view of its own, and a few quick runs do most of it.
- **Smaller copies of pictures**: their artefacts would look like differences.
- **A package of its own**: the app brings no dependency that the CLI doesn't have.
