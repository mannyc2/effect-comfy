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

| Shown                                                                    | Hidden                                                  |
| ------------------------------------------------------------------------ | ------------------------------------------------------- |
| Numbers, booleans, links between nodes                                   | Any other text input, of any node                       |
| A choice ComfyUI's own nodes offer under that input name (`euler`)       | A choice only a custom node offers                      |
| A model file's name in an input that loaders have (`ckpt_name`)          | The same name anywhere else, and a path out of there    |
| An input's name that is an identifier (`ckpt_name`)                      | Any other input's name                                  |
| A node's class                                                           | Its title, and the class of a group node or a blueprint |
| Ids that ComfyUI's editor or `Graph` makes (`12:5`)                      | Any other id: it may have been made of a title          |
| The kind of an error, its node and its input                             | What the error said, except for known wordings          |
| The name of a workflow from ComfyUI's template gallery                   | The name of any other workflow                          |
| ComfyUI's address, version and devices, and the id of the host's backend | A login, a path or a query in the address               |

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
  sampler is most of the time before its first step.
- A record has the steps of a node that ran several times, in a loop, all together. So a slice of its timeline
  says how fast they were, and not how many.

In a program, `RunRecords` finds the records, `RunDiff.compare` compares two, `RunTimeline.trace` makes the
timeline, and `RunHistory` holds one run against all the others.

### What the other runs tell

`RunHistory.make` takes the records to look at. Of one of those runs it then says what went wrong, why, and what
would make it work (`trouble`), why it took so long (`slow`), what about it is unusual (`unusual`), and which
others are the same but for one setting (`twins`). `troubles` and `slowRuns` say it of all runs at once, those
with the same reason together. `RunWords` puts it in English. A fix has a `patch`, which `ApiWorkflow.patch`
applies to the workflow that was sent, not to the one in the record, whose texts are hidden.

All of it is drawn from the runs. That guidance 11 was too much shows in the run most like it, which was fine
at 7. Of what a setting or a node does, it knows only what the names say that ComfyUI's own go by: a prompt takes
no memory, fewer steps take no more time, and `fp8` keeps less of a model than `fp16` (`inputs.ts`, `costs.ts`,
`memory.ts` and `precision.ts` in `src/records/internal/`). What isn't known can do anything, and it says that it
isn't sure then. So there is little to say of a first run, and each reason is a guess, a better one the fewer
settings differ.

**Which runs count.** Runs are of one workflow when at least two thirds of the nodes of either are in both. A
node is in both when it has the same class and the same place: what it reads from, and what reads from it. Its id
says so too, unless the ids were given anew, as by a program that builds the workflow for each run. The texts
have to be hidden with the same `key`, or nobody can tell whether a prompt changed. Why a run failed or took long
is read only from runs on the same ComfyUI and GPU.

**What a difference is.** A width and its height are one, and so is the same change in several nodes. Of the
nodes that only one run has, each thing that can be left out by itself is one: a LoRA and a second pass that
uses it are two, and an upscaler is one together with the loader of its model. What was put in between two
nodes is told by itself, such as a LoRA after the loader. When what goes through it comes from somewhere else
than in the other run, it is told from there on: the loader of another model, and the LoRA after it. When a
node has another in its place, the numbers that both have are compared too, so that a larger size shows next
to another node for the empty latent. The value of a `PrimitiveInt` and its like counts as that of the input
it feeds. A seed is none. What the files are called is one only for a node that failed or was refused.

**Why one failed.** A run that worked says something about one that failed when it got past the node that the
other failed in, or did without it. What differs after that node doesn't count, and neither does what can't be
the reason. The answer is one of these:

- `Setting`: one setting is left, it surely can be the reason, and no run worked with it.
- `Unclear`: one of those that are left, or several together. A single one is unclear too when a run worked with
  it, when nobody knows what it does, or when the run asked for hardly more with it.
- `NotSettings`: a run worked that differs in nothing that can be the reason.
- `Surroundings`: a full disk, a network that doesn't answer or a file that ComfyUI may not open, whatever the
  settings were.
- `Unknown`: no run tells.

When ComfyUI refused the workflow, the inputs it named are the reason, and another run only shows what it took
there instead.

**What takes memory.** A difference is only blamed for sure when the node that failed was one that the other run
did without, did at once what that run did in tiles, got a larger picture for it, or used a model that takes more:
one that the other run did without, more of the same one (`fp16` where that had `fp8`), or another one in its
place, unless the names say that this is the smaller. And it is only ruled out when a name or a number shows that
it took no more: a smaller picture, no more of the same model, a decoder that works in tiles. Anything else may be
the reason. How much of a model is kept is read from its file's name, and from an option of its loader such as
`weight_dtype`. Which of two models is the larger one is in no record, and neither is what else used the GPU.

**What would help.** A fix changes three settings at most, to what they were in the run that shows that it
works (`because`), or else all that ComfyUI refused. Another model comes with the option that kept less of it
there. A node that ran out of memory can also be left out, when it only worked on a picture that a sampler had
made, and what it gave was only shown or saved. A patch can't add a node. So there is no fix when the run that
worked had one more, or another in the place of one. Neither is there when a patch would keep more nodes from
running than those it is about, or leave nodes that read from each other in a circle, as when two of them
changed places.

**When to send it again.** `Again` is a fix when it wasn't the settings, and when ComfyUI never had the prompt
(`NotQueued`) and wouldn't answer the same again. In three cases the prompt may have run, or still run, though
nobody saw it. `Again` is only offered then when another run made the same (`done`):

- Contact was lost (`Lost`) once ComfyUI had it, or may have had it: ComfyUI, or a host with several, was there when
  the run began and then didn't answer any more, or a server between them answered with a 502 or 504, which may have
  passed the prompt on.
- ComfyUI doesn't have it any more (`Dropped`). Most likely someone took it out of the queue, or ComfyUI was
  restarted, but it may have finished before that.
- It was `NotQueued`, but the program had chosen its id. ComfyUI may have it from before then (`mayBeThere`), also
  when no record tells of that.

**What may be on its way already.** No fix is offered that another run may be making, or may have made unseen, so
nothing has to run twice. That is a run which was to give all that the fix would, from the same seeds, when one of
these is true of it:

- Nobody knows how its prompt ended. It has no end yet, someone stopped it, it was `Lost` or `Dropped`, or it was
  `NotQueued` under an id that the program had chosen. When it keeps another run that was `NotQueued` from being
  sent again, that one names it (`open`).
- It worked, but its record leaves open whether it gave all of that.

A run that only looked for a prompt, and found none, isn't one of these: it sent nothing. Only the runs that `make` was
given can tell all this, so leave none out that may still be going on.

`Again` is less strict with the runs from before, since whoever asked for the same after one of them wanted it
anyway. None of them counts when a run failed by chance. When one was `NotQueued`, only those count of which nobody
knows the end. In both cases one counts too that most likely made the same but can't be named for it, as in the third
and the fifth point below. A run that was `NotQueued` names that one as well (`open`).

What has to be the same is all that leads to the results, but not the ids of the nodes, nor what the files are
called. Texts that another `key` hid may be the same, so they are taken for it.

Whoever stops a run takes its prompt off ComfyUI too, but not one that the run had only found there, nor when
ComfyUI can't be told, nor over plain HTTP to a `ComfyHost`. The record doesn't say whether it did, so the prompt
counts as one that may go on. When the prompt is interrupted on ComfyUI instead, while the run still follows it, its
end is known.

**Several runs of one prompt.** A program that lost contact can find its prompt again by the id, and another can
watch it. These runs count as one. Once one of them saw the prompt end, after another had last heard of it, nothing
is said of the one that lost contact. An end from before says nothing, since the prompt can have been sent again
under its id. Neither does an end at another address, where another ComfyUI can have got its own. `Run` sends a
prompt again when it was interrupted, and when ComfyUI doesn't have it any more, as after a restart. So once ComfyUI
said that it has none, whatever is found under the id after that is another prompt.

A prompt gives what it was queued for. A program that tries again may have drawn another seed by then, or ask for
fewer of the outputs, but it gets the prompt that ComfyUI has. So a run says when it only found its prompt there
(`found`). It then goes by the workflow and the outputs of the run that queued it. A run that was only told the id
takes the workflow from the others too. How long the nodes took isn't read from it unless it heard ComfyUI start the
prompt (`began`), since it may have come late. ComfyUI tells that only the client that queued the prompt. So whoever
queues with `QueuePrompt`, and wants to know why something was slow, follows it at once with a recorded `WatchPrompt`
of the same client.

Which run queued a prompt, and for what, can't always be told:

- It was sent twice under its id, for something else each time, and one of the two never got an answer. A later run
  can have found either, whatever it was told. So its workflow counts as unknown, and its end says nothing of those two.
- No run is known to have queued it, as when that program keeps no records, or when those that asked for it before got no
  answer. The first that was told what it is for is taken at its word, whether it asked before or found the prompt, also
  when it is named as the one that made something (`done`). When it can have been any of several that were told different
  things, none is, and its end says nothing of the others. The prompt may have been for more than that, and from before
  all of them, and both count for what may be on its way.
- A run got no answer when it asked for the prompt by its id, and nobody told the recorder what it is for. Most only
  watch, but it can have sent anything. So all that was ever asked for under this id may be on its way, and a run that
  finds the prompt after that isn't named as the one that made something, unless its number in the queue tells which one
  it found. The same goes for a run that queued the prompt without telling what it was.
- No run knows the workflow of the prompt, as when ComfyUI never answered a `comfy run` of a template. Then it holds
  nothing back, since nobody can tell what it was to make.
- Nobody can tell which ComfyUI had it, or whether that one was restarted since. From 0.48 on, ComfyUI gives each
  start an id, which tells both. A host with several passes it on only to a run that asked for one of them. Without it,
  only the address (`url`), and the ComfyUI that a run asked a host for (`backend`), tell two of them apart, and nothing
  tells of a restart. What a run finds at another than the one that the prompt was sent to may be another prompt. So it
  counts for what that run was told itself, and the first may still go on. When the first was told something else, the
  run that found it isn't named as the one that made it.
- One run asked for a certain ComfyUI of a host, and another left it to the host. Most likely they had the same prompt,
  unless they were told different things. So nothing is said of the one that lost contact once the other saw the prompt
  end, and when that one saw it made, it is named (`done`). But two ComfyUIs of that host can each have got a prompt
  with this id. So what the first run sent may still go on, even when the other saw it fail.

Whoever gives a prompt its id, or watches it by its id, tells the recorder that `promptId`. A run that never gets an
answer can't know otherwise that ComfyUI may have its prompt from before, and it would look safe to send again.

**What a run gives.** ComfyUI runs a workflow for its outputs, such as `SaveImage`, and leaves a node alone that no
output needs, such as one that a patch left behind. When a run asked for only some of the outputs, as
`comfy run --only` does, its record has their ids (`outputs`). The run tells them once ComfyUI has queued the prompt.
When it never gets that far, the program has to have told the recorder, or the run counts as one for all of them.

When it was for all of them, no record says which nodes those are. So a node counts as an output when its class ran
in some run with nothing reading from it, or is called like one (`results.ts`). It counts as a node to spare when it
held a value for others somewhere, or when a run that was for everything worked without it. That something reads
from it elsewhere says nothing, since most of ComfyUI's outputs pass on what they save. Where none of this is known,
the safer answer counts: what may be the same isn't offered, and what may lack something isn't named as the run that
made it (`done`).

`done` is the newest run in which all of the outputs ran. A run that had some of them from the cache comes after
those, since ComfyUI didn't save them again, and so does one that came too late to see them run.

This can still go wrong where a record doesn't tell all:

- One from before 0.0.13 doesn't say that its run asked for only some of the outputs. What would help it can be
  offered although a newer run gave just those. And it can be named as `done` though it lacks an output: one whose
  name says nothing while no run shows what it is, or any when the run that saw the prompt end came too late to see
  what ran.
- Neither does one from before 0.0.13, or over a `ComfyHost` from before then, say that its run only found the prompt.
  It counts as the run that queued it, for what it was told itself.
- Nor does one from before 0.0.13 say that a host with several ComfyUIs was there when its run began. When contact was
  lost before the prompt was known to be queued, it looks as if ComfyUI never had it. So does a ComfyUI that came up
  only after the run had begun, and was lost again just as it got the prompt.
- A host with several ComfyUIs answers although all of them are off. Contact then counts as lost, though nothing was
  sent.
- After someone cleared ComfyUI's history, a program can send another prompt under an id that ComfyUI had already
  made something for. When no run saw that one end, it looks as if it was never made.
- A run that failed or was interrupted after it had given one of its results doesn't count as having made it. So that
  one can be made again.
- ComfyUI leaves out an output that it can't make, and no record shows that before it was tried. So what would help
  can be offered although another run gave everything but such an output.
- What a node takes from outside is in none: another picture that was put in the place of one, under its name, or a
  random pick without a seed. Runs that differ only in that count as the same.
- What ran while the connection was gone is in none either. When an output ran only then, and its name says nothing,
  it can be taken for a node to spare.

**What comes out black.** ComfyUI counts a black picture as a success, and a record has no picture. A program
that has it says so with `isBlack`. With the same seed it comes out black again, so `Again` is only a fix when
another run made the same with that seed, and it was not black.

**What is unusual.** More than half of the others did it in one other way, and there are three others at least.
Once three of them used the same models, settings are held against those only.

**What is slow.** A run that took half as long again as usual, and two seconds more. Usual is what the middle one
of the runs took that used the same models and did the main part of its work too: the longest of its samplers that
three others ran. Of a run without a sampler, it is the longest of its nodes. Once three of them had just as much to
do, only these count. The reasons say where the time went:

- `Loading`: into loading models. ComfyUI doesn't report that. It shows in the nodes that read a model's file, and
  in a sampler's first step, as far as that took longer than the next ones.
- `Anew`: into nodes whose results are usually there from an earlier run.
- `More`: into more work, also that of nodes which the others did without.
- `Busy`: into steps that each took longer than the settings explain, most likely because something else used the
  GPU. Only ComfyUI's own samplers show it. What another one does in a step isn't known.
- `Longer`: into nodes that took longer, with the settings that may be why, or none.

## When a record is written

At the start, when ComfyUI has queued the prompt, about once a second while something happens, every 5
seconds while nothing does, and at the end. So a run that hangs, or whose `comfy` was killed, leaves a
record that says how far it got. When a record without an outcome was last written more than 20 seconds
ago, the run counts as `lost`: nobody follows it any more, and what became of the prompt is unknown.

Recording can't fail a run, change what it prints or change its exit code. A record that can't be written is
skipped, and Effect's log says why at the debug level. The end of a run waits at most a quarter of a second
for ComfyUI to say what it is, and at most a second for the last write. One case is left: when the folder is
on a disk that never answers, such as a network drive that went away, `comfy` prints everything but can't
exit, because Node can't exit during a file operation. Interrupt it, or set `COMFY_RECORD_DIR`.

## Changing the format

`version` is in every file. A new optional field needs no new version, only a sample that has it. Any other
change needs one: raise it, keep the old schema in `RunRecord.ts` with a step to the new one in `decode`, and add a
sample of the new version. The samples are in `test/fixtures/records/`, and the old ones stay as they are. A program
that meets a newer version than it knows says so and reads the other records.
