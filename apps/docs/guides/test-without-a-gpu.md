---
title: Test without a GPU
summary: Give your program a ComfyUI that lives in the test, and have it break, wait and refuse when you say so.
section: When others depend on it
next: stop-and-retry, when-a-run-fails
---

::Result{file="slow.test"}

Your program should wait when the GPU is full, and give up when a run is stuck. Does it? To see that, you need a ComfyUI that breaks when you ask it to, and where your tests run there is often no ComfyUI at all.

`FakeComfy` comes with the library. It lives in the memory of a test and answers your program as ComfyUI does. The program in these four tests waits for eleven minutes in all, and the tests are done in less than a second.

## Let the caller choose the ComfyUI

::Program{file="main"}

`paint` is the program to test. It gives each try ten minutes. When the GPU has no memory left, it tries again a minute later, up to five times.

It asks for a `ComfyClient` and doesn't say which one. That is in its type, so the compiler makes you provide one before you can run it. Here `main.ts` does that with `Comfy`, the real one. A test provides another, and nothing in `paint` changes.

## Give it the fake one

```sh
npm install --save-dev vitest @effect/vitest
```

::Program{file="first.test"}

`FakeComfy.layerClient` is a `ComfyClient` with a small ComfyUI behind it. There is nothing to start and no port. Each test that provides it gets one of its own, so no test sees the prompts of another.

`FakeComfy.Fake` is your look inside. `submittedWorkflows` has what was queued: here this one workflow, once. The picture is always the same small PNG, `FakeComfy.imageBytes`.

`it.effect` runs a test that is an Effect. With vitest alone, run it yourself:

```ts
import { Effect } from "effect"
import { FakeComfy } from "effect-comfy/testing"
import { expect, test } from "vitest"
import { paint } from "./paint.ts"

const balloons = {
  text: "hot air balloons over a meadow",
  width: 1024,
  height: 1024
}

// ---cut---
test("paints what it is asked for", async () => {
  const run = Effect.provide(paint(balloons), FakeComfy.layerClient)
  expect(await Effect.runPromise(run)).toEqual(FakeComfy.imageBytes)
})
```

## Break a node

::Program{file="breaks.test"}

`onPrompt` is asked about each prompt, and answers with what becomes of it. `Fail` breaks the node that you name, and your program gets the `RunFailed` that it would get from ComfyUI. `Effect.flip` turns the error into the result, for the test to look at.

A full disk doesn't get better in a minute, so `paint` must not try again. Take `exceptionType` and `message` from a failure that you have seen, and the test is about something that happens. ComfyUI prints both to its console.

`ids` has the ids of the nodes that `picture` gave a name to. `sampler` is among them only for these tests.

## Skip the minute

::Program{file="again.test"}

Now the GPU is full for the first prompt, and free for the second. `Default` is what the fake does without `onPrompt`: the prompt succeeds.

In `it.effect` the clock stands still until the test moves it. `skipTime` moves it on by a second, again and again, and `Effect.raceFirst` ends that as soon as `paint` has its picture. One jump of a minute at the start would come too early: the wait begins only when the first prompt has failed.

## Let a run get stuck

::Program{file="slow.test"}

`takes` says how long a node works, by the same clock. The sampler needs an hour here, so `paint` gives up after ten minutes.

A run that nobody waits for should not keep the GPU busy. The library tells ComfyUI to stop, but your program has its error before ComfyUI has heard of it. So the test asks the fake what was `posted` to `/interrupt`, until there is something.

## Check your workflows against your own nodes

::Program{file="workflows"}

`FakeComfy` takes any workflow, even one with a model that nobody has. `DryRun` is the same fake with ComfyUI's checks in front. It needs to know your nodes, and your ComfyUI can tell you:

```sh
comfy get-object-info > object-info.json
```

In the file are all nodes with their inputs and limits, and the names of your models. Keep it with your tests, unless those names are private and your repository isn't. Save it again when you update ComfyUI or install a node.

`ComfyPreflight.checkOrFail` says which node is wrong, and what would be right. Set the height to 10 and run the test to see it. You can also run `paint` itself on `Ours`: a workflow that ComfyUI would refuse fails there with the same `PromptValidationError`.

## Keep one test for the real one

```ts beside
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { Comfy } from "./comfy.ts"
import { paint } from "./paint.ts"

const hasComfy = process.env["COMFY_TESTS"] === "1"

it.live.runIf(hasComfy)(
  "paints on a real ComfyUI",
  () =>
    Effect.gen(function* () {
      const bytes = yield* paint({
        text: "hot air balloons over a meadow",
        width: 512,
        height: 512
      })
      assert.isAbove(bytes.length, 10_000)
    }).pipe(Effect.provide(Comfy)),
  { timeout: 600_000 }
)
```

A fake can't tell you whether a picture is any good, whether it fits into your GPU, or what a custom node does with what you give it. For that, run one test on a real ComfyUI: every night, or before a release. This one is skipped unless `COMFY_TESTS` is 1. `it.live` has the real clock.

For what your own ComfyUI answers, there is something in between. `Cassette.layerRecordFile` writes the calls of a run and their answers into a file, and `Cassette.layerReplayFile` answers from that file, as long as your program asks the same.

The fake itself is tested against recordings of three versions of ComfyUI, from 0.46.0 to 0.48.0.

## What you can make it do

| You want                                 | Use                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------- |
| A node that breaks                       | `Fail`, with `nodeId`, `exceptionType` and `message`                |
| A run that somebody stops                | `Outcome.cases.Interrupt`, with the `nodeId` where it happens       |
| A workflow that is refused               | `Reject`, with `errorType` and `message`, or `DryRun`               |
| Files of your own                        | `Succeed`, with `outputs` for each node, and their bytes in `files` |
| Steps and previews                       | `progress`, for each node. A step can have its own `takes`          |
| Nodes that ran before and are skipped    | `cached`, with their ids                                            |
| A connection that breaks                 | `dropSockets`, from `FakeComfy.Fake`                                |
| A ComfyUI that doesn't answer            | `ComfyClient.layerReplacing`, with a `Run` that fails               |
| Other models or uploaded files           | `models` and `files`, next to `onPrompt`                            |
| A fake for a program in another language | `FakeComfy.layer`, which listens on a port                          |

## What can go wrong

- **The test doesn't end.** The program waits, and the clock of `it.effect` stands still. Move it, as `skipTime` does, or use `it.live`.
- **The run succeeds, and there is no picture.** `Succeed` gives only what you put into `outputs`. `Default` gives one picture.
- **`outputs[ids.picture]` is `undefined`.** `Default` doesn't look at your nodes: its picture always comes from node 9. Use `Succeed`, with `outputs` under your own ids.
- **The tests pass, and ComfyUI refuses the workflow.** `FakeComfy` doesn't check it. Use `DryRun`, and save `object-info.json` again if ComfyUI has changed since.
- **A test sees the prompts of another.** They share a fake. `layer` from `@effect/vitest` builds one for all of its tests, unless you give it `buildPerTest: true`.
