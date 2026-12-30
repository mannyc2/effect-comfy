# How `RunHistory` decides

What `RunHistory` tells and how to use it is in [run-records.md](./run-records.md#what-the-other-runs-tell). This page is
for whoever changes it: the rules behind its answers, and where they can still be wrong. The files are in
`packages/effect-comfy/src/records/internal/`.

Two rules hold everywhere. To blame a setting and to rule it out both need a reason, and everything else is a "maybe".
And nothing is offered that another run may still be making, or may have made unseen, since it would run twice.

## Which node is which (`pairing.ts`)

A node of one run is the same as one of the other when it has the same class and the same place: what it reads from, and
what reads from it. Its id says so too, unless the ids were given anew, as by a program that builds the workflow for each
run. When one run has more nodes of a class than the other, such as a second ControlNet, the files and texts that they
hold tell which are the same. Two runs are of one workflow when at least two thirds of the nodes of either are in both.
What goes together is kept for each two arrangements of nodes, so new ids in each run cost little.

## What a difference is (`comparing.ts`, `groups.ts`)

- A width and its height are one difference, and so is the same change in several nodes.
- Of the nodes that only one run has, each thing that can be left out by itself is one. A LoRA and a second pass that
  uses it are two. An upscaler and the loader of its model are one. A LoRA or a ControlNet is told with its file
  (`model`), since nothing else tells two of them apart.
- Nodes that were put in between two others are told by themselves, such as a LoRA after the loader. If what goes through
  them comes from somewhere else than in the other run, they are told from there on: the loader of another model, and the
  LoRA after it.
- If a node has another in its place, the numbers that both have are compared too. So a larger size still shows when the
  empty latent comes from another node.
- The value of a `PrimitiveInt` and its like counts as that of the input it feeds.
- Another seed is no difference. What the files are called is one only for a node that failed or was refused.
- A LoRA list, such as rgthree's, has a row for each LoRA. A row that is switched off counts as absent, and so does a
  text input that says `None`. A row that only one run has on is told as a LoRA that the other did without. Such a list
  numbers its rows anew when its workflow is loaded again. So rows go together by their files, whatever they are called,
  and a fix names them as the run itself does. Comfyroll's list switches a row by an input of its own (`switch_2`). What
  else belongs to a row that the other run had off isn't told.

## What can be the reason (`troubles.ts`, `memory.ts`, `precision.ts`)

A run that worked says something about one that failed when it got past the node that failed there, or did without it.
What differs after that node doesn't count. When ComfyUI refused the workflow, the inputs it named are the reason, and
another run only shows what it took there instead.

`Setting` needs a difference that surely can be the reason, with no other one left and no run that worked with it. Lack
of memory is only blamed for sure on a node that the other run did without or did in tiles, a larger picture, or more of
a model: one more of them, more of the same one (`fp16` where the other had `fp8`), or one whose name says that it is
larger (`14B`, `5B`). It is only ruled out for a smaller picture, no more of the same model, or a decoder that works in
tiles. How much of a model is kept is read from its file's name and from an option such as `weight_dtype`.

A fix that changes the model also takes over the option that kept less of it. There is no fix when a patch would keep
more nodes from running than those it is about, or leave nodes that read from each other in a circle, as when two of them
changed places. If one `PrimitiveInt` feeds the input that a fix changes, all that it feeds is changed with it, also after
the node that failed.

What was tried already is no fix: the same picture, with the same seed, that went wrong in the same way and never worked.
The reason is only `Unclear` then. A run with another seed doesn't count, since a small picture fails too while something
else uses the GPU's memory. Held against made-up runs whose reasons are known, going by those as well took back 56 right
answers and no wrong one.

A black picture comes out black again with the same seed. So `Again` is only a fix for it when another run made the same
with that seed, and it was not black. If a single run worked, and with another seed, it can just as well have been the
seed, so the reason is only `Unclear`. Only runs that made the same outputs say something about it, and only what leads to
those can be the reason. An output from the cache counts too, since the black one can be from an earlier run. A run that
failed may have saved a black picture before that, and is never told to have made it (`done`).

## Why a run took long (`slowness.ts`, `timing.ts`, `costs.ts`)

What is usual is read from one run: the middle one of those on the same ComfyUI and GPU that used the same models, were
asked for the same outputs and ran the longest of its samplers too. Once three of them had the same work, only those
count. A run that lost contact and heard of its end late has no times to go by (`missedEnd`): it shows in a node that ran
while nothing that reads from it did, and that node would count as busy until contact was back.

Each node that ran is held against the same one there. What it took longer went into one of these:

- `Loading`. ComfyUI doesn't report it. With the notes of its add-on in the record (`docs/run-records.md`) it is what they
  say. Without them it is all that a loader took, and what a sampler took longer for its first step than for each one
  after that.
- `Anew`: the other run had the result from an earlier one.
- `More`: more steps, each at the usual time, and longer steps for a setting that explains them. How much longer it can
  make them, at most, is in `costs.ts`. A node that isn't a sampler does its steps for tiles or frames, so a larger picture
  gives it more of them.
- `Busy`: each step of one of ComfyUI's own samplers took at least 1.5 times as long as in the runs with the same work.
- `Longer`: the rest. What differs for that node and what nobody knows the cost of is its `maybe`. So is a larger picture
  for a node pack's own sampler: `FaceDetailer` does its steps for each face that it finds.

What is less than a tenth of the extra time isn't told.

## What may be on its way already (`troubles.ts`, `results.ts`)

A fix is not offered when a run was to give all that it would, from the same seeds, and one of these is true of it:

- Nobody knows how its prompt ended. It has no end yet, someone stopped it, it was `Lost` or `Dropped`, or it was
  `NotQueued` under an id that the program had chosen. A run that got no answer was `Lost`, unless its record says that
  ComfyUI gave none either when it was asked what it is (`answered: false`).
- It worked, but its record leaves open whether it gave all of that, or nobody can say what it was for.
- It failed or was interrupted, and nobody saw what it had made by then, because it had lost contact or came late. That
  can be all that doesn't need the node in which it ended (`unseen`).

The trouble has the newest such run as `open`. A run that only looked for a prompt and found none sent nothing, so it
doesn't count. What has to be the same is all that leads to the results, but not the ids of the nodes, nor what the
files are called. Texts that another `key` hid may be the same, so they are taken for it. What a workflow only shows,
such as with `PreviewImage`, next to what it saves doesn't count: the other run may save the same without showing it.

`Again` differs in two ways:

- Whoever asked for the same after a run had made it wanted it anyway. So an earlier run that worked doesn't count, unless
  nobody knows what it was for. A run that only found its prompt can have come long after that had failed, so for that
  one every other run counts.
- After `Lost`, `Dropped`, or `NotQueued` under an id that the program had chosen (`mayBeThere`), the prompt may have
  run. So `Again` is only offered when another run made the same (`done`).

Stopping a run takes its prompt off ComfyUI too, but not one that the run had only found there, nor when ComfyUI can't be
told, nor over plain HTTP to a `ComfyHost`. The record doesn't say whether it did, so the prompt may go on. If it is
interrupted on ComfyUI instead, while the run still follows it, its end is known.

## Several runs of one prompt (`sent.ts`)

ComfyUI calls a queued job a prompt. A program that lost contact can find its prompt again by the id, and another can
watch it. These runs count as one.

A prompt gives what it was queued for, and a run that only found it (`found`) may have been told something else: a
program that tries again can have drawn another seed by then, or ask for only one of the outputs. So its workflow only
counts as known when all runs that asked for this id were told the same workflow and the same outputs, and each that may
have queued it was told one. Otherwise nobody can say what the prompt was for. Then no reason is given for what went wrong
with that run, nothing is offered for it, and all that was ever asked for under this id may be there already.

It would be tempting to work out from the times, the numbers in the queue and the addresses which prompt a run found. An
earlier version did, and was wrong now and then: an answer can come late, and a host has several ComfyUIs.
`RunHistory.unseen.test.ts` plays such histories by the thousand, and holds what is offered against what really happened.

A run that found its prompt may have come late, so how long the nodes took isn't read from it unless it heard ComfyUI
start the prompt (`began`). ComfyUI tells that only the client that queued it.

If a run lost contact, another one can tell how its prompt ended: one that followed the same prompt and heard of the end
later, or one that asked for the id after the first had given up. `Run` sends a prompt again under its id only when it was
interrupted, or when ComfyUI doesn't have it any more, so the one before is over by then. But it may have been made if
ComfyUI was started again in between. From 0.48 on each start has an id (`bootId`). Without it the prompt may still be on
its way. The recorder asks for it when a run begins and each time that its prompt is queued, since a run can wait, or be
tried again, for longer than ComfyUI takes to start.

If nobody knows the workflow of a run, as when ComfyUI never answered a `comfy run` of a template, it holds nothing back.

## What a run gives (`results.ts`)

ComfyUI runs a workflow for its outputs, such as `SaveImage`, and leaves a node alone that no output needs. If a run asked
for only some of the outputs, its record has their ids (`outputs`). Otherwise no record says which nodes are outputs. A
node counts as one when its class ran in some run with nothing reading from it, or is called like one. It counts as a node
to spare when it held a value for others somewhere, or when a run that was for everything worked without it.

`done` is the newest run in which all of the outputs ran, also when it failed or was interrupted in another node later
on. After those come runs that worked and had some of them from the cache, since ComfyUI didn't save them again, and runs
that came too late to see them run. An output that only shows something is done when any output showed or saved the same.

## Where it can still be wrong

- A record from before 0.0.13 doesn't tell that its run asked for only some of the outputs, or that it only found its
  prompt. So a fix can be offered although a newer run gave just those outputs, and a run can be named as `done` though it
  lacks one. Neither does it tell that ComfyUI gave no answer when the run began, so a run that got none is `Lost`.
- A host with several ComfyUIs answers although all of them are off. Contact then counts as lost, though nothing was sent.
- After someone cleared ComfyUI's history, a program can send another prompt under an id that ComfyUI had already made
  something for. If no run saw that one end, it looks as if it was never made.
- ComfyUI leaves out an output that it can't make, and no record shows that before it was tried.
- Runs that differ only in what a node takes from outside count as the same: a picture that was replaced under its name,
  or a random pick without a seed.
- What ran while the connection was gone is in no record. An output that ran only then, and whose name says nothing, can
  be taken for a node to spare.
