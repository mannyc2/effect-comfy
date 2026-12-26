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

In a program, `RunRecords` finds the records, `RunDiff.compare` compares two, and `RunTimeline.trace` makes the
timeline.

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

`version` is in every file. A new optional field needs no new version. Any other change does: raise it, keep
the old schema in `RunRecord.ts` with a step to the new one in `decode`, and add a sample of the new version
to `test/fixtures/records/` next to the old ones, which stay. A program that meets a newer version than it
knows says so and reads the other records.
