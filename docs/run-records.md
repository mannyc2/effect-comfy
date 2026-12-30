# Run records

`comfy run` writes down how each run went, on the computer it runs on: what ran and on which ComfyUI, how
long it waited, how long each node took, what came from the cache, how it ended and why it failed. Nothing
is sent anywhere. The format and the code are in `effect-comfy/records`, so any program can read the
records, and one that follows runs itself can keep them the same way.

## Where they are, and how to turn them off

Each run is one JSON file in `$XDG_STATE_HOME/effect-comfy/runs`, or `~/.local/state/effect-comfy/runs`
without that variable (`%LOCALAPPDATA%\effect-comfy\runs` on Windows). `COMFY_RECORD_DIR` names another
folder. The files can be read by their owner only, and so can the folder, unless it was there before.
Nothing in it is changed or removed but the records and their key.

- `comfy run --no-record` leaves no record of that run.
- `COMFY_RECORD=false` turns records off for good, and `--record` turns them on for one run then. Any value
  that isn't `true`, `yes`, `on` or `1` counts as off: whoever set it most likely wanted that.
- Deleting the folder deletes everything.

The newest 500 runs are kept, or fewer once they take more than 50 MB together. An ordinary one takes a few
kilobytes.

A program that uses the library records nothing unless it asks to, with `RunRecorder.record`. The pool, the
host and the MCP server may not import this subpath (a lint rule), since they run what other people ask
for. When `comfy run` goes through a host, the record is made by the `comfy` command, on the computer of
whoever ran it.

## What a record shows, and what it hides

A record shows settings and model names. Every text that isn't clearly one of those is hidden, because a
prompt can be in any input of a custom node, and get from there into a title, a file name or an error.

| Shown                                                                                   | Hidden                                                                |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Numbers, booleans, links between nodes                                                  | Any other text input, of any node                                     |
| A choice ComfyUI's own nodes offer under that input name (`euler`)                      | A choice only a custom node offers                                    |
| A model file's name in an input that loaders have (`ckpt_name`)                         | The same name anywhere else, and a path out of there                  |
| An input's name that is an identifier (`ckpt_name`)                                     | Any other input's name                                                |
| A node's class                                                                          | Its title, and the class of a group node or a blueprint               |
| Ids that ComfyUI's editor or `Graph` makes (`12:5`)                                     | Any other id: it may have been made of a title                        |
| The kind of an error, its node and its input                                            | What the error said, except for known wordings                        |
| The name of a workflow from ComfyUI's template gallery                                  | The name of any other workflow                                        |
| ComfyUI's address, version and devices, and the id of the host's backend                | A login, a path or a query in the address                             |
| The classes of ComfyUI's own models (`Flux`), and which prompt ran when one was dropped | The class of a model of someone's own node, and an id that is no UUID |

- The choices are a table in `src/records/internal/settings.ts`, not what the server lists: a custom node
  can offer anything as a choice, also names of someone's files. `test/recorded/RecordSettings.test.ts`
  compares it with the ComfyUI versions in `test/fixtures`.
- The known wordings of errors are in `src/records/internal/hiding.ts`. Of `mat1 and mat2 shapes cannot be
  multiplied (77x768 and 1024x320)` everything is needed and nothing is private. Each pattern takes only
  numbers and fixed words, and only the part it matches is kept.
- The id of a backend is one that whoever set up the host chose for it, such as `gpu-1`.
- `test/records/Privacy.test.ts` puts a marked text in every place a text can come from, and looks for it in
  every byte that is written. `test/records/shown.test.ts` has a row for each thing that is shown, and for
  what is hidden beside it. A field added to the format belongs in one of them.

In place of a hidden text is a mark such as `~5f0c1ab2c3d4`. The same text has the same mark in all records
of a folder, so one can tell that a prompt changed between two runs. A plain hash would let anyone who gets
hold of a record try short texts until one fits. The mark is therefore an HMAC, with a random key in the
file `run-records.key` next to the records. **A record can be given to someone else, but never together with
that file**: who has both can test guesses, though not read a text back. Without the file a new key is
made. When it holds something else or can't be read, it stays as it is, and each run is marked with a key of
its own. Marks of different keys say nothing about each other, which a record's `key` field tells.

## Reading them

`comfy trace list`, `show`, `diff`, `now` and `export` read the records of this computer, and ask ComfyUI
nothing. A run is named by any part of its id that no other has, by the start of its prompt id, or as `last`,
`last-1` and so on.

- ComfyUI doesn't say why it ran a node again, so `diff` guesses and says so: an input of the node changed, a
  node it reads from did, the runs went to different ComfyUIs, or ComfyUI was restarted (0.48 and later
  tell). Otherwise it says that the reason isn't known, and lists what it can be.
- `now` knows of the runs that `comfy run` follows on this computer, not of what else ComfyUI has to do. A
  record is up to a second old, and up to five while nothing happens.
- The times are those at which events arrived. A node's time has the loading of its model in it, which for a
  sampler is most of the time before its first step. With the add-on it is told apart, as the next section says.
- A record has the steps of a node that ran several times, in a loop, all together. So a slice of its timeline
  says how fast they were, and not how many.

In a program, `RunRecords` finds the records, `RunDiff.compare` compares two, `RunTimeline.trace` makes the
timeline, and `RunHistory` compares one run with all the others.

### What went on inside ComfyUI

ComfyUI tells which node is at work, and no more. With the [add-on](../comfyui/effect-comfy-bridge/README.md)
(0.3.1 or later) in its `custom_nodes` folder, the record also has `inside`: what the add-on noted of the run.
0.3.0 notes the same, but can crash a ComfyUI that computes on a GPU, so update it.
`comfy trace show` then begins with where the time went. The run in this example is made up, and so are its numbers:

```
Where the time went, inside ComfyUI
  38 of 51 seconds went on loading a model that ComfyUI had just dropped from memory.
  ComfyUI had ink in memory until run 5f0c1a, 60 seconds before. 9.8 GB came from the disk, at 325 MB a second. Runs with the same models one after another load them once.

  38.3 s  75%  loading drawings/ink.safetensors  CheckpointLoaderSimple (4), CLIPTextEncode (6), KSampler (3), VAEDecode (8), 9.8 GB from the disk
  10.5 s  21%  20 steps                          KSampler (3), 500 ms each
   1.1 s   2%  its own work                      VAEDecode (8)

Timeline
                              0 s      10 s     20 s     30 s     40 s     50 s
  CheckpointLoaderSimple (4)  ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒█
  CLIPTextEncode (6)                                        ▒█
  KSampler (3)                                                ▒▒▒██████████
  VAEDecode (8)                                                            █
                              ▒ loading a model   █ at work
```

- The parts add up to the whole run. Each moment belongs to the node that began last and had not ended, or to none.
- A model counts as one part, however many nodes it held up: its file is read in one, and it goes to the GPU in the next.
- Which prompt ran when ComfyUI dropped a model is known, and which run that was when this computer recorded it.
- Of a node with steps, `outside its steps` is what came before the first step and after the last, when that is much.
- When the computer had less than a tenth of its memory free, a line says so, and during which node. Of the GPU it says so
  only when the run failed for want of memory, as ComfyUI fills a GPU on purpose.
- `comfy trace diff` holds the parts of two runs next to each other and begins with what made the difference, such as "The
  later run took 39 seconds longer, nearly all of it for loading ink, which ComfyUI had just dropped from memory." Where it
  guesses otherwise why a node ran again, it knows that ComfyUI dropped its result, or that the node runs every time.
- `comfy trace list` ends with what loading took over the runs it lists: "22 of 51 minutes in 40 runs went on loading
  models, 18 minutes of it on models that ComfyUI had dropped for those of another run" (made up too). That
  second part is what running the same models one after another would save. It only counts what one of the
  listed runs drove out of memory, and only when that run used other models.
- The speed of the disk is told when most of a model came from there. A file that Linux still had in memory says
  nothing of it.
- `comfy trace now` says "loading a model" while that is what the node does.
- `comfy trace export` has more tracks: what ComfyUI's worker was busy with, each step, and which models were in place,
  from when to when. ComfyUI's notes on a model that had to go have its class and not its file, so of two of one class
  the timeline ends the one that was there longer.
- Nothing asks ComfyUI for it but `comfy run`: after three seconds, then every ten, and at the end. Without the add-on, or through a host,
  the record has no `inside`, and all else is as ever. When the add-on does not answer within a second at the end, the
  record keeps what it said last, and `show` tells of how much of the run that is.

In a program, `RunNotes.layer` around a stream that `RunRecorder.record` records does the same. `RunInside.spent` divides
the time, `RunInside.compare` holds that of two runs next to each other, and `RunInside.moments` tells it in the order
that it happened. `RunInside.loaded` sums up what loading models took over several runs. `RunWords.went`, `whyWent`,
`differed` and `loaded` say it in English. `RunHistory.slow` takes how long loading held up a run from the notes, where
its record has them.

A host does not pass the notes on, since they can name the prompts of others. A page that reaches ComfyUI through a host
gets them from a route of your server:

```ts
// The server, which has the connection to ComfyUI
const Inside = HttpRouter.add(
  "GET",
  "/inside/:prompt",
  Effect.gen(function* () {
    const { prompt = "" } = yield* HttpRouter.params
    const { look } = yield* RunNotes.RunNotes
    return Option.match(yield* look(prompt), {
      onNone: () => HttpServerResponse.empty({ status: 404 }),
      onSome: (inside) => HttpServerResponse.jsonUnsafe(inside)
    })
  })
).pipe(HttpRouter.provideRequest(RunNotes.layer))

// The page: `Stream.provide(Notes)` around the stream that it records
const Notes = Layer.effect(
  RunNotes.RunNotes,
  Effect.map(HttpClient.HttpClient, (http) =>
    RunNotes.RunNotes.of({
      look: (prompt) =>
        http.get(`/inside/${prompt}`).pipe(
          Effect.flatMap((response) => HttpClientResponse.filterStatusOk(response)),
          Effect.flatMap((response) => HttpClientResponse.schemaBodyJson(RunInside.Inside)(response)),
          Effect.option
        )
    })
  )
)
```

Whoever can open that address can ask about any prompt whose id they know. Where people should not learn of each
other's prompts, leave `by` out of the answer.

### A close look at one step

`comfy run --profile` has the add-on (0.4.0 or later) look at every operation that the GPU ran in two steps of the
first sampler. `comfy trace show` then has one more part. Here an RTX 4090 had 17 GB of its memory kept from
ComfyUI, so the model did not fit:

```
One step of KSampler (3), on the GPU
  Data was copied to the GPU for 178 of 391 ms of a step, and for 28 ms of that the GPU computed nothing. Most likely not all of the model fits there: a lighter version of it, or more of the GPU's memory free, makes a step faster.

  391 ms       on average over 2 steps
  247 ms  63%  multiplying matrices                   210 x mm
   82 ms  21%  activations, scaling, adding           400 x mul, 44 x tanh
   28 ms   7%  waiting for a copy to or from the GPU
   22 ms   6%  attention                              44 x qk_int8_sv_f8_accum_f16_fus…
```

- The first sentence says what limits a step: the GPU itself, a model that doesn't fit, or the rest of the computer. Only
  what a person can do something about is in it.
- Copies that go on while the GPU computes hold nothing up by themselves, and so are no row of their own. A step takes
  longer with them all the same: the same model took 345 ms a step when all of it fitted.
- `comfy trace export` has a track with every single operation of the two steps, up to the first 10,000, for Perfetto.
- The step that the model comes in with is not looked at. Within the two steps ComfyUI also draws two previews, when they are on.
- It needs an NVIDIA GPU and one of ComfyUI's own samplers, and says why when it saw nothing. A run whose result ComfyUI
  still has runs no sampler: give it another seed. A record is about 100 KB larger with it.
- Which part of the model an operation was for is not told. PyTorch has only one way to find out, which can leave a model
  that `torch.compile` compiles slower for good.

In a program, `RunProfile.asking` in a run's `extraData` asks for it. `RunProfile.step` sums up one step, and
`RunProfile.means` says what limits it.

### What the other runs tell

`RunHistory` tells from all your runs why one failed or took long, and what would help. `RunWords` says it in
English.

- `make` reads the records. Read them again once there are new ones.
- `trouble` says what went wrong with a run, why, and what would make it work. `troubles` says it of all runs,
  those with the same reason together. What was made already (`done`) and what may be (`open`) is said of each run. One
  whose program was killed isn't there: nobody knows how it ended, and `RunRecord.statusOf` says that it is `lost`.
- `slow` says why a run took long, and `slowRuns` says it of all that did.
- `unusual` says what a run did differently from most of the others.
- `twins` finds the runs with the same seed and one thing different.

From a run that failed to a button that makes it work:

```ts
import { Array, Effect, Option, Result } from "effect"
import { RunHistory, type RunRecord, RunRecords, RunWords } from "effect-comfy/records"
import { ApiWorkflow } from "effect-comfy/workflow"

/** `workflow` is the one that was sent. The record can't give it back, since its texts are hidden. */
const explain = Effect.fnUntraced(function* (id: RunRecord.RunId, workflow: ApiWorkflow.ApiWorkflow) {
  const records = yield* RunRecords.RunRecords
  const recent = yield* records.recent(500)
  // A record that this version can't read is a failure in the list.
  const history = RunHistory.make(Array.getSuccesses(Array.map(recent, ({ record }) => record)))
  return Option.map(RunHistory.trouble(history, id), (trouble) => ({
    // It ran out of memory. It happened in the sampler. 1536 × 1024 is most likely too large: 1152 × 768 worked.
    text: `It ${RunWords.what(trouble)}. ${RunWords.why(trouble)}`,
    // The surest first: Make it at 1152 × 768
    buttons: Array.map(trouble.fixes, (fix) => ({
      label: `Make it ${RunWords.fix(fix)}`,
      workflow: Result.getOrThrow(ApiWorkflow.patch(workflow, fix.patch)),
      // A run that made exactly this already. Show what it gave instead of making it again.
      done: fix.done
    })),
    // Another run that may be making what would help, so there is no button for it. Show that run instead.
    open: trouble.open
  }))
})
```

**Which workflow was sent.** Never send the one in the record: ComfyUI would take the marks of its hidden texts for the
prompt. Keep what you send under the prompt id that the run's `Queued` event tells. The record has the same one as
`promptId`. Or ask ComfyUI, which keeps it as it was queued until its history is cleared or it is restarted:
`comfy("GetJob", { promptId })` gives it as `workflow.prompt` once the run has ended, to decode with
`ApiWorkflow.ApiWorkflow`. A run that ComfyUI never queued has no such id, and your
program still has its workflow when it fails. Don't put your texts back in place of the marks: a mark doesn't tell a
text from a list or an object, and what the record leaves out, such as titles, stays away.

**What it goes by.** Everything is drawn from your own runs. If guidance 11 was too much, it knows that because the
most similar run worked at 7. So there is little to say about a first run, and the fewer settings differ, the better
the guess. About settings and nodes in general it knows only what the names of ComfyUI's own ones tell, such as that a
prompt takes no memory and that `fp8` keeps less of a model than `fp16`. For anything else it says that it isn't sure.

It compares runs of the same workflow: those that share at least two thirds of their nodes, and whose texts were hidden
with the same `key`. To say why one failed or was slow, they also have to be from the same ComfyUI and GPU. A record only
knows the GPU when the recorder was given `comfy` and ComfyUI answered. Through a host with several ComfyUIs, it only
knows which one it was when the run asked for one of them. No record tells what else used the GPU, which of two models is
larger, or that a picture was replaced under its old name.

**Why it failed** is one of five answers, here with what `RunWords` says:

| `why`          | What it means                                                                           | For example                                                                                                              |
| -------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `Setting`      | One difference is left that can be the reason, and no run worked with it                | Guidance 11 is most likely too high: 7 worked.                                                                           |
| `Unclear`      | It is one of these differences, or several together                                     | The most similar run that worked was made with 20 steps instead of 30 and without the LoRA ink, which may be the reason. |
| `NotSettings`  | A run worked that differs in nothing that can be the reason                             | The same settings had enough memory there in another run, so something else most likely used it.                         |
| `Surroundings` | A full disk, a network that doesn't answer, or a file that ComfyUI isn't allowed to use | The disk of ComfyUI's computer is full.                                                                                  |
| `Unknown`      | No run tells, or the record doesn't say which GPU it was (`isGpuUnknown`)               | The other runs don't show why.                                                                                           |

**What would help.** A fix changes at most three settings to what they were in a run that worked, leaves out a node
that ran out of memory once the picture itself was made, or makes the same again. There is none when:

- nobody knows the reason, unless a node ran out of memory that can be left out,
- nobody knows what the run was for: several runs asked for one prompt id, each for something else,
- it would go wrong the same way again, or did already,
- a patch can't do it, such as adding a node,
- another run may be making the same already, or may have finished it with nobody there to see. So nothing runs twice.
  `open` is that run. One that differs only in texts hidden with another `key` counts too, since nobody can tell whether
  they are the same.

Someone who stops the run that makes a fix, or kills its program, leaves such an `open` run. Watch its prompt once more:
`comfy("WatchPrompt", { promptId })` through `RunRecorder.record({ promptId, comfy, url })`. Then it is known how the run
ended, and the fix is there again, or it is `done`.

For the last one, `make` has to see every run, also those that have no end yet. And the recorder has to be told what it
can't see:

- the `workflow`, if you run a template, which only tells it once ComfyUI has it, or watch a prompt. A run holds nothing
  back when nobody knows its workflow,
- the `promptId` if your program watches a prompt by it, or chose it and may have sent it before. Leave out a new one, such
  as from `randomPromptId`: when ComfyUI doesn't answer, an earlier try may have reached it, so nothing would be offered,
- the `outputs` if a run asks for only some of them,
- `comfy`, the client. It asks ComfyUI what it is, and so finds out when it is off. Without it, any run that got no answer
  may have been started,
- the `url` if you use more than one ComfyUI.

**Black pictures.** ComfyUI counts a black picture as a success, and a record has no picture. If your program has it,
it can say so with `isBlack`, also of a run that saved one and then failed.

**Unusual** is what more than half of the others did in one other way. There have to be three others at least. Settings
are compared with those of the runs that used the same models, once there are three of them.

**Slow** is a run that took at least 1.5 times as long as usual, and at least two seconds longer. Usual is the middle one
of the runs that used the same models and ran the longest of its samplers too, or of those among them that had the same
work, once there are three. There have to be three at least.
The time went into loading models (`Loading`), into nodes whose results are usually there from an earlier run (`Anew`),
into more work (`More`), into steps that each took longer than the settings explain (`Busy`), or into a node that took
longer for a reason that isn't sure (`Longer`). How long loading took is known with the add-on. Without it, it is all that
a loader did, and what came before a sampler's first step.

[run-history.md](./run-history.md) says how all of this is decided, for whoever changes it.

## When a record is written

At the start, when ComfyUI has queued the prompt, about once a second while something happens, every 5
seconds while nothing does, and at the end. So a run that hangs, or whose `comfy` was killed, leaves a
record that says how far it got. When a record without an outcome was last written more than 20 seconds
ago, the run counts as `lost`: nobody follows it any more, and what became of the prompt is unknown.

Recording can't fail a run, change what it prints or change its exit code. A record that can't be written is
skipped, and Effect's log says why at the debug level. The end of a run waits at most a quarter of a second
for ComfyUI to say what it is, a second for the add-on's notes, and another for the last write. One case is left: when the folder is
on a disk that never answers, such as a network drive that went away, `comfy` prints everything but can't
exit, because Node can't exit during a file operation. Interrupt it, or set `COMFY_RECORD_DIR`.

## Changing the format

`version` is in every file. A new optional field needs no new version, only a sample that has it. Any other
change needs one: raise it, keep the old schema in `RunRecord.ts` with a step to the new one in `decode`, and add a
sample of the new version. The samples are in `test/fixtures/records/`, and the old ones stay as they are. A program
that meets a newer version than it knows says so and reads the other records.
