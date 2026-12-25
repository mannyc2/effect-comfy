# Evals: comparing prompts, workflows and models

Status: built, not published. `effect-comfy/eval` can be imported inside this repository. The npm
package holds its files but doesn't let anyone import them, until two real benches run on it ("What is
left").

An eval runs the same cases through two or more versions of something and says which version is
better, and how sure that is. This is for programs that make images with ComfyUI and want to know
whether a change helped. [`13-compare-prompts`](../examples/src/13-compare-prompts.ts) is a complete
one.

The main choices:

1. **Effect does what it already can.** Prompts, models, judges, stored results and hashing are
   Effect's. What is written here is what Effect lacks: a key for each result, the table of cases and
   versions, and the comparison.
2. **The core knows nothing about ComfyUI.** It runs cases through steps, each a typed function whose
   result is kept. ComfyUI is one step, and what writes the prompt is another.
3. **Results are kept by a hash of what made them.** Resuming, scoring again and reusing prompts
   then need no features of their own.
4. **Versions are compared case by case,** and a failed case is never dropped without saying so.

## Where this comes from

The evidence is a private eval harness built on this library: about 23,600 lines, with separate
benches for prompts, edits, scenes, characters and stories. It shows what such a program needs, and
what each one writes again:

- Every bench has its own code to resume a run, reuse prompts, pair up two runs and print them.
- Resuming goes by file name. In most benches, resuming with a changed `cfg` keeps the old images,
  and in the main one the summary then records the new settings. Only one bench checks.
- It already evaluates the prompt side. It can write prompts without rendering, hold prompts fixed
  while the render changes, and draw several prompts per case.
- Its judge cache and its statistics are sound and general.

`Compare` was checked against that harness on its saved scores: 1,170 comparisons from the main bench
and 440 from the edits bench. The mean differences are the same. So are the p-values up to 20 cases,
where both tests are exact; above that both draw at random, and differ by less than 0.01. No verdict
changes at 0.05. In 382 of the 440, some picture had no score. The harness drops those pairs without
saying so, and `Compare` lists them.

## What Effect does, and how to use it

| Effect 4.2.0                           | In an eval                                                                                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ai` `Prompt`                          | What the language model is asked. It is a value with a schema, so put the whole of it in a step's payload: `Prompt.concat(system, request)`. A new system message is a new key |
| `ai` `LanguageModel`                   | Call it inside a step's `run`. `generateObject` gives the text for ComfyUI as a typed field                                                                                    |
| `ai` `Model`                           | A provider with its name. Provide it where the program is wired, and put `yield* Model.ModelName` in the payload. To compare models, put the name in the arm                   |
| `ai` `Decision`, `DecisionModel`       | The judge. `Decision.make` is the rubric, and `Scorer.decision` asks it with `decideSettled`, so one refused question does not lose the others                                 |
| `ai` `EmbeddingModel`                  | How far apart an arm's texts are: a step that embeds, and a `Scorer.make` over it                                                                                              |
| `ai` `Telemetry`                       | Providers already add `gen_ai.*` attributes to spans. Each cell is a span, `Eval.cell`, and each step's call one inside it, so a trace shows where time and tokens go          |
| `persistence` `KeyValueStore`          | Where results and pictures are kept. `layerSql` over SQLite between runs, `layerMemory` in tests                                                                               |
| `persistence` `PersistedCache`         | Used by `Step`: equal calls share one run, and results outlive it                                                                                                              |
| `persistence` `RateLimiter`            | For a provider's limits: wrap the call in a step's `run`, so results read back cost no tokens                                                                                  |
| `Effect.retry`, `timeout`, `Schedule`  | Inside a step's `run`, around the call that may fail. A failure that is left fails the cell, and the next run tries it again                                                   |
| `ExecutionPlan`                        | Not for a call that is compared: with a fallback model, the key would name one model and another might have answered                                                           |
| `Stream`                               | `Eval.stream` gives each cell as it starts and ends, to show progress                                                                                                          |
| `Schema`                               | `Report.Report` saves and reads a report: `Schema.fromJsonString(Report.Report)`                                                                                               |
| `Context.Reference`                    | `ComfyEval.Revision`, provided once for the program                                                                                                                            |
| `crypto` `Digest`, `encoding` `Base64` | Used by `Step` and `Artifact`: SHA-256 for keys and file names, base64 for the judge's picture                                                                                 |

`Prompt` changes the design most. The whole prompt, system message included, is part of a step's
key, so editing a system message writes the prompts again without anyone changing a version.

Three close relatives were looked at and not used:

- `RequestResolver.withCache` remembers a failure as well as a success, so a retry never runs.
- `RequestResolver.persisted` stores results, but doesn't share one run between equal calls.
- `Activity` (`effect/workflow`) keys a result by the run it belongs to. Two arms, or two runs, could
  not share a prompt.

"Prompt" has three meanings here. Effect's `Prompt` is what the language model is asked. The
**positive text** is what it writes for ComfyUI. ComfyUI also calls a queued workflow a prompt, which
this document calls a render.

## Is the prompt in scope?

Yes. In many programs a language model turns a person's request into the text ComfyUI gets. When the
picture is wrong, either the writer or the render may be at fault, and a score of the picture alone
can't say which. Three questions can:

| Question     | Compares                 | Needs a GPU | A low score blames |
| ------------ | ------------------------ | ----------- | ------------------ |
| **Coverage** | the request, the text    | no          | the writer         |
| **Fidelity** | the text, the picture    | yes         | the render         |
| **Outcome**  | the request, the picture | yes         | either             |

So a step's result can be scored wherever it is in the chain. That allows three kinds of eval:

- **Writer only.** `run` stops after the text. It costs no GPU time.
- **Writer or render, one at a time.** Two versions that share a writer share its text, so only the
  render differs.
- **Both at once.** Cross two writers with two render settings. The report shows each combination; a
  test of whether a style only helps one model comes later.

It also shows whether a cheap score of the text predicts the outcome. If it does, most writer changes
can be judged without rendering.

None of the tools read for this separates the two. ComfyBench comes closest: it can sweep a
workflow's own prompt-enhancing switch.

## The API

```ts
const Written = Schema.Struct({ positive: Schema.String })

const write = Step.make("write", {
  version: 1,
  payload: { model: Schema.String, prompt: Prompt.Prompt },
  success: Written,
  run: ({ model, prompt }) =>
    LanguageModel.generateObject({ prompt, schema: Written }).pipe(
      Effect.map((response) => response.value),
      Effect.provide(AnthropicLanguageModel.model(model))
    )
})

const rubric = Decision.make({
  input: Schema.Struct({ request: Schema.String, image: Artifact.Image }),
  decisions: {
    adherence: Decision.probability({ instructions: "The image shows everything the request asks for" })
  }
})
const judge = Scorer.decision(rubric, { model: OpenAiDecisionModel.model("gpt-6-luna") })

const writers = Eval.make({
  name: "writers",
  cases, // each with an `id`; the rest is yours
  arms: { v8: { system: systemV8, cfg: 4 }, v9: { system: systemV9, cfg: 4 } },
  trials: [
    { id: "1", seed: 1 },
    { id: "2", seed: 2 },
    { id: "3", seed: 3 }
  ],
  run: Effect.fnUntraced(function* (cell) {
    const { positive } = yield* write({
      model: "claude-sonnet-5-6",
      prompt: Prompt.concat(cell.arm.system, cell.case.request)
    })
    const workflow = yield* Template.apply(portrait, { prompt: positive, seed: cell.trial.seed, cfg: cell.arm.cfg })
    const image = yield* ComfyEval.image(yield* ComfyEval.render(workflow))
    return { positive, image }
  })
})

const program = Effect.gen(function* () {
  const { report } = yield* Eval.run(writers, {
    headline: "adherence",
    scorers: [
      Scorer.make("words", (cell) => String.split(cell.output.positive, " ").length),
      Scorer.mapInput(judge, (cell) => ({ request: cell.case.request, image: cell.output.image }))
    ]
  })
  return Compare.arms(report, "v8", "v9", "adherence")
})
```

- A **case** is something to try. An **arm** is a version being compared. A **trial** is a repeat.
  A **cell** is one of each, and `run` makes one cell's output. `run` also gets the arm's name, as
  `cell.armId`.
- `run` is an ordinary Effect, with no graph to declare. Retries, timeouts and services work as they
  do anywhere else.
- `systemV8` and `systemV9` are `Prompt`s. To compare two models instead, put the model's name in the
  arm. The model is part of the step's payload, so nothing else changes.
- Scorers go to `Eval.run`, not `Eval.make`. TypeScript can't carry the output type of a `run` written
  with `Effect.fnUntraced` into another field of the same object, but it can into the next call. It
  also makes it easy to score one eval in several ways.
- `trials` is required, even for one. With a default, TypeScript gives `cell` the type `any` in a
  `run` written with `Effect.fnUntraced`, and typos in it compile.
- `Eval.run` gives the report and the cells, with their outputs. `Eval.stream` gives an event as each
  cell starts and ends, and last a `Finished` event with what `Eval.run` gives.
- `concurrency`, an option of both, says how many cells run at once: 4 unless told otherwise.
- `Eval.layer` keeps results and pictures in one `KeyValueStore`; `Eval.layerMemory` keeps them in
  memory.
- `Compare.format` writes a comparison as text. `Compare.scores` compares scores that didn't come from
  a report, such as those of runs made before this.

## Steps and the cache

`Step.make` takes a `payload` and a `success` schema, as `Rpc.make` does. It takes no schema for the
error, since failures are never stored: the step fails with whatever `run` fails with. It makes a
`Persistable` request, answered by a `PersistedCache`. Its key is the SHA-256 of its name, its
`version` and its payload, as JSON with the keys sorted.

**What a result depends on goes in the payload.** That is the one rule. A model's name, its
temperature and the whole `Prompt` are data, so they can. A service can't, and the key doesn't see it:
two arms that provide different models around the same call would share one result.

- **Successes are kept; failures are not.** A failed cell is tried again next time.
- **A store that fails ends the eval,** with a `StoreError`. It says nothing about an arm, so it is not
  counted as one arm's failure.
- **Equal calls share one run.** A reference picture ten cells need is made once.
- **Results go to `Persistence`,** so SQLite, files or memory is a choice of layer.
- **A step can note how a result was made,** with `Step.annotate`: `ComfyEval` notes ComfyUI's version,
  and `Scorer.decision` the model that answered and the tokens it took. Notes are kept with the result
  and are not in the key. A text names what made a result, and a comparison says when it differs between
  the arms' outputs. A number is an amount, such as a cost, and may differ.
- **Images go to `Artifacts`,** a `KeyValueStore` keyed by the hash of the bytes. A step's result
  holds an `Artifact` (hash, media type, size), so a report over a thousand images stays small.
  ComfyUI's own output folder is not relied on, because people empty it.

**Use SQLite:** `Eval.layer` over `KeyValueStore.layerSql`. `KeyValueStore.layerFileSystem` writes each
file in place. A run stopped in the middle of a write leaves half a file, and `Persistence` then fails
on that entry each time instead of making it again. SQLite writes all or nothing. For the same reason,
reading an `Artifact` checks its size.

### What the cache replaces

| Feature in the harness        | With kept steps                                                  |
| ----------------------------- | ---------------------------------------------------------------- |
| resume a run                  | run it again; finished steps are read back                       |
| resume with changed settings  | the key changes, so it renders again                             |
| reuse another run's prompts   | arms with the same writer payload get the same text              |
| write prompts, render later   | an eval that stops after `write`; the full one finds its results |
| score again without rendering | change the scorers and run again, with ComfyUI off               |

### What can go wrong

- **Code changes the key can't see.** Editing `run` without changing `version` returns old results.
  `version` is therefore required. It matters less than it might, since the prompt is in the key.
- **Trials that aren't different.** If the writer should give a new text per trial, the trial must be
  in its payload. Otherwise every trial gets the same text. That is right when only the seed should
  vary, and a mistake when it should not. The comparison warns when every trial of a case was one
  result.
- **Arms that aren't different.** Two arms that made the same step calls, with no failure and the same
  scores, are reported as identical, not as a tie. When their scores differ all the same, the test's
  answer stands, with a warning that the difference comes from outside their steps.
- **Two steps of one name.** They read each other's results. Name a step after what it does in this
  program, and keep one store per program.
- **A dry run that fills the real cache.** `DryRun` answers as the real server would, so its made-up
  pictures would be kept as real ones. The next real run would be served them, and the judge paid to
  grade them. A dry run is therefore given its own store and a fake judge: `Eval.layerMemory` beside
  `DryRun.layerFromClient`. Nothing stops a program that forgets. Give `layerFromClient` one server: it
  asks for system stats, which a pool of several refuses.

## The ComfyUI step

`ComfyEval.render(workflow)` takes a finished API-format workflow, so it works with `Template`, the
typed builder or plain JSON. It works over any `ComfyClient`: one server, a host or a pool. It gives
the images of each output node, and `ComfyEval.image` takes the only one, or that of a node you name.
It fails when there is not exactly one, rather than judge a preview by mistake.

**Its key** is the workflow and `ComfyEval.Revision`, a reference:

- `_meta` is left out, and every `filename_prefix` is `eval/render`, both in the key and in what is
  sent. They don't change the picture.
- Model files count only as names, because ComfyUI reports no hash. **Give each training of a model a
  file name of its own.** ComfyUI's cache of earlier results goes by the name too, so after a model is
  replaced under its name, a ComfyUI that stayed up answers with the old model's pictures, and the eval
  would keep them as the new one's. If you did replace one, restart ComfyUI (in a pool, each one that
  ran the old model), then change `ComfyEval.Revision`. `FreeMemory` is no sure way out: ComfyUI acts on
  it only once its queue is empty.
- After updating a custom node, which restarts ComfyUI anyway, change `ComfyEval.Revision`.
- ComfyUI's version is recorded with each picture but is not in the key, and nor is the GPU. Asking
  for the version needs a running server, so scoring again would too, and a pool of several servers
  refuses the question. A comparison between pictures from different versions says so.

**Input photos** are sent only when there is something to render. `ComfyEval.renderWith` takes them as
`Artifact`s, and builds the workflow from the names they will have:

```ts
ComfyEval.renderWith({ photo: cell.case.photo }, ({ photo }) =>
  Template.apply(edit, { image: photo, prompt: cell.case.instruction, seed: cell.trial.seed })
)
```

`ComfyUploads` names a file by its hash, so the name, and with it the key, is known before anything is
sent. On a miss the upload happens inside `ComfyUploads.retryStale`, as it asks. An `Artifact` whose
media type is wrong would get another name, so that is an error.

**Renders are not grouped by model.** An eval runs the arms of a pair one after the other, so that one
stopped early has whole pairs. When the arms are two checkpoints on one GPU, that loads a model for
every picture. Then run one eval for each checkpoint, with the same arm name, and compare the two with
`Compare.reports`.

Grouping waiting renders by `PoolAffinity.workflowKey` could come later. `RequestResolver.makeGrouped`
can: in a prototype, eight renders for two models went from seven model changes to one. It needs a
lock, so that one group runs at a time, and a short wait for renders to gather. On a pool that would
leave servers idle, so it should be asked for and not the default.

## Scores

A score is a number, a yes or no, or a label, with an optional note. It may also be skipped, with a
reason. A label is made with `Scorer.label`, so that returning a text by mistake doesn't compile.

- **`Scorer.make`** takes a function of the cell, which may be an Effect. A judge that isn't a
  `Decision`, such as a `LanguageModel` or a local model, is a step called here.
- **`Scorer.grade`** is for a judge whose one answer gives several scores. It asks once, with a function
  of the cell, and reads each score from the answer with a function of its own. The whole answer comes
  back typed in the cells `Eval.run` gives, as `cell.grades` under the scorer's name, for what is not a
  score, such as a list of defects.
- **`Scorer.decision`** takes a `Decision` definition from `effect/ai`, and the `Model` that answers
  it. It adds one score per decision: a probability as it is, a rating scaled to 0 to 1, and a
  classification as a label. A decision that locates something in a picture is refused by its type.
- **`Scorer.mapInput`** fits a scorer to a cell, so one judge serves several evals, or none.
- **`Scorer.prefix`** renames its scores and grades, so two judges can answer the same rubric.

**Grade in a scorer, not in `run`.** A judge that fails in `run` fails the whole cell: the report loses
the picture, and every score of it counts as that arm's failure. A judge that fails in a scorer leaves
its own scores without an answer, which counts against no arm, and is asked again on the next run.

A scorer sees one cell. A measurement made over all the pictures at once, such as by a script that
loads its model once, is not a scorer: run it over the cells `Eval.run` gives, and compare its numbers
with `Compare.scores`.

**A judge is a step.** Its key covers the rubric, the input, and the provider and name of its model.
The model is given to the scorer and not read from the context, where Effect keeps one `ModelName` for
everything: the writer's name could take the judge's place there, and a new judge would be served the
old one's answers.

**`Artifact.Image` is `Decision.Image` for an `Artifact`.** The judge gets the picture's bytes, but the
key gets its hash. The schema asks a service for the bytes, and while a key is made that service
answers with the hash. In the prototype, reading a grade back opened no picture.

**Which text the judge gets matters.** To compare writers, give it the person's request. Given the
written text, it measures fidelity, and an arm can win by asking for less.

**One refused decision fails that score only,** through `DecisionModel.decideSettled`, and is asked
again on the next run. Its pair is left out and counted as `unscored`. It is never a zero, whatever
`onFailure` says.

In Effect 4.2.0 the OpenAI, Cloudflare and TypeSafe providers accept images in a `Decision`. The
OpenRouter one does not.

## Comparing two arms

- **Pairs.** A cell of one arm is compared with the cell of the other that has the same case `id` and
  trial `id`. `Compare.reports` does it for one arm in two saved reports. A case edited in between is
  left out, and the result names it.
- **The case is the unit.** Differences are averaged within each case first, then across cases. Ten
  seeds of one case are not ten pieces of evidence.
- **The answer** is the mean difference, a sign-flip test (exact up to 20 cases), a 95% interval, and
  wins, ties and losses by case. The interval holds every difference the test would not reject, so the
  two never disagree. (A t interval beside the same test did, in 29 of the 665 comparisons above that
  had enough cases.)
- **What the answer assumes:** a case is as likely to differ by more than the mean as by less. Scores
  that take few values break that, yes or no most of all. When every case differs by the same amount,
  the interval would be that amount alone, so there is none: the result says how many other cases may
  still differ otherwise, such as 31% after 8. When they differ by 2 or 3 amounts, it warns that the
  interval is rough. The same holds for the verdict of an arm that gains a little in most cases and
  loses a lot in a few: until one of the few shows up, it looks better. How often the interval holds
  the true difference, over 1,500 simulated evals each:

  | Scores                                             | 8 cases | 12 cases | 18 cases |
  | -------------------------------------------------- | ------- | -------- | -------- |
  | yes or no, better in 90% of cases                  | 100.0%  | 99.9%    | 99.3%    |
  | yes or no, better in 80% of cases                  | 100.0%  | 100.0%   | 91.7%    |
  | yes or no, better in 50% and worse in 10%          | 90.8%   | 94.5%    | 93.2%    |
  | yes or no in 3 trials, each better 90% of the time | 99.5%   | 88.6%    | 91.8%    |
  | numbers spread as a normal distribution            | 95.4%   | 95.1%    | 94.6%    |

  These are of the evals that gave an interval. In the first row 44% gave none with 8 cases, and 16%
  with 18. Counting an interval of that one amount as given, its first figure would be 55%.

- **It says when it can't tell.** With 5 cases the smallest p-value this test can give is 0.0625, so
  it can never pass 0.05. At least 6 are needed, not counting ties: a tied case adds nothing to the
  test. With fewer, the result says so and gives no verdict.
- **It says what it could have found:** the smallest difference with an 80% chance of being found. The
  usual figure is 2.8 standard errors, but that is for many cases. For this test it is 4.4 with 6
  cases and 3.2 with 10, so it is worked out for the number of cases there are.
- **Failures count.** An arm that fails its hardest cases is flattered by the rest. A score can say
  what a failed cell is worth (`onFailure: 0`). When it doesn't, the pair is left out, the result is
  marked incomplete, and how often each arm failed is compared beside it. A score skipped by one arm
  only is left out too.
- **A judge's failure is not the arm's.** A cell that was made but not scored, because its judge was
  down or refused, is left out as `unscored` and counted apart from the cells that failed. `onFailure`
  never applies to it: a judge out of quota would otherwise make the arm it was grading look worse. A
  cache that can't be read or written ends the run: it says nothing about an arm.
- **Two scores for one cell are none.** `Eval` can't give two, but a program that hands its own to
  `Compare.scores` can. Nothing says which is right, so the pair is left out as `repeated`.
- **Labels** have no difference to test. They are counted by arm, over the pairs where both arms have
  one, and the result says what it left out, as it does for numbers.
- **One headline score.** With many scores, one of them will look better by chance. An eval names the
  score that decides; the others explain, and a comparison by one of them says that it is not the
  headline. The same goes for many arms, so say which is the baseline.
- **Like with like.** Scores made with different rubrics or judge models are not compared. A model
  goes by the name it was asked for. When its provider answers with another version of it, the scores
  are compared, with a warning that names both.

## The report

The report is a `Schema`: the arms' names, and for each cell its scores, its error, the `Artifact`s in
its output, and each step's key, time, notes and whether it was read back. So a saved report can still
show its pictures, and people's labels or a second judge can be added later.

The steps that made the output (`steps`) are listed apart from those its scorers called (`scorerSteps`).
Only the first say whether two arms were made alike. A step that calls another has that call listed
too, with the outer call's key in `within`, in the run that made it. Comparisons pass over those: when
the outer step is read back, there are none.

What a run cost is in the notes of both, for the calls that are not `kept`. Of equal calls at one time,
one is listed as made and the others as `kept`, even when the one that started it was interrupted. A
call that failed is not listed, so neither is its cost, but the calls that ended well inside it are.

It holds no other outputs and no grades, so `run` and a judge can return anything without a schema for
it. To get those again, use the cells `Eval.run` gives, or run the eval: each step is read back. Texts written by an arm that
is no longer in the code can't be made again, though its scores and pictures remain.

A case is compared with its older self by a hash of its JSON, so it must hold nothing else: a photo in
it is an `Artifact`, and a date is a text. `Eval.run` dies, before it makes anything, for a case with a
`Date`, a `Map`, a function, `NaN` or bytes in it, whose edits would go unseen.

## Ideas taken from other tools

| Idea                                                       | From                                 | Here                                |
| ---------------------------------------------------------- | ------------------------------------ | ----------------------------------- |
| Versions are values given to the task                      | [Evalite][ev-variants]               | `arms`                              |
| Bytes in an output are saved as files                      | [Evalite][ev-files]                  | `Artifact`                          |
| A score can be skipped, and carries its reason             | [autoevals][autoevals]               | the same                            |
| Score a finished run again                                 | [Inspect][in-score]                  | follows from the cache              |
| Run the same command to finish the work                    | [Inspect][in-sets]                   | follows from the cache              |
| The repeat's number is in the cache key                    | [Inspect][in-cache], [promptfoo][pf] | only if the step's payload holds it |
| Errors are not cached                                      | [promptfoo][pf]                      | the same                            |
| A headline metric; errors clustered by group               | [Inspect][in-metrics]                | a headline score; clustered by case |
| Checks on which steps ran, not only the output             | [Pydantic Evals][py-spans]           | the report lists each cell's steps  |
| Cases carry facts to check (objects, counts, colours)      | [GenEval][geneval]                   | a case is any JSON with an `id`     |
| Judgements go stale when the question or the model changes | [ComfyBench][comfybench]             | the judge's key                     |
| Paired differences, clustering, and power                  | [Miller 2024][miller]                | the comparison's defaults           |

Three things they do that this avoids:

- [Braintrust][bt-key] pairs rows by exact `input` unless told otherwise, so editing a case leaves a
  blank. Here the `id` pairs, and an edit is reported.
- Neither Inspect's nor Pydantic Evals' pages, where read, describe a paired comparison of two runs.
  Here it is the main result. Miller shows why clustering matters: on one benchmark the clustered
  error was three times the simple one (1.34 against 0.44).
- [HPSv2][hpsv2]'s scores only mean something between pictures of the same prompt. Here differences
  are taken within a case, and arms with different writers are scored against the request.

Evalite is the closest in shape, but it is no longer maintained, so it is a source of ideas and not
something to build on. No eval library for Effect turned up.

## Where it lives

`effect-comfy/eval`, a subpath, because it needs only `effect`.

```
src/eval/
  Step.ts        a kept function, over PersistedCache
  Artifact.ts    image bytes by hash, and the image field for a Decision
  Scorer.ts      make, grade, decision, mapInput, prefix
  Eval.ts        make, run, stream, and the layers that keep results
  Report.ts      the report's Schema
  Compare.ts     pairing, the result, and the result as text
  EvalError.ts   StoreError, NotOneImage
  ComfyEval.ts   render; the only file that imports the rest of effect-comfy
  internal/      statistics, JSON with sorted keys, and how a step tells the eval of its calls
```

`ComfyEval.ts` uses the client and `workflow`. A lint rule keeps the other files free of ComfyUI, so
they can become their own package if something without ComfyUI wants them.

The package's `exports` give `./eval` only for `@effect-comfy/source`, the condition this workspace
uses. An npm user who imports it gets an error. Publishing it is adding `types` and `default` there.

**Not included:** rubrics, case sets, a labelling page, prompt optimisation and a `comfy eval` command.
An eval is a program, run like the ones in `examples/`.

**Not a fit yet:** long sequences scored frame by frame, such as stories. `run` can make one, and
each frame would be kept, but scores belong to the cell and not to a frame.

## What is left

1. **Port two of the harness's benches,** the main one and edits. From the same images and grades, the
   ports must give the same comparison.
   - **The main one is ported,** on a branch of the harness. A second run makes nothing, and another
     judge renders nothing and works with ComfyUI off. On the harness's saved scores the means are the
     same, and so are the p-values where both tests are exact. Where both draw at random, one verdict of
     a borderline pair changed. It has run with fake services, and rendered one picture on a real
     ComfyUI. It has not run with a real writer or judge. It is where `Scorer.grade` and `scorerSteps`
     come from.
   - **The edits one is not ported.** It was sketched, in 101 lines, and only type-checked. It measures
     faces over all pictures at once ("Scores").
   - **Still missing, by the main port:** `run` can fail its cell but has no typed way to end the eval,
     as when ComfyUI is gone and every cell left would fail. The port dies and catches it outside.
2. **Then decide whether to publish.** Neither bench may still have its own code to resume, make keys,
   pair runs or do statistics. Both must score again with ComfyUI off.
3. **Then, if wanted:** a blind judge of two pictures shown in both orders, grouping renders by model,
   sweeps over several settings, tests across several arms, and labels from people.

## Decided

The owner settled these on December 23, 2026:

1. **`effect-comfy/eval` is its home,** unpublished until the ports work, with the core kept separate by
   lint. `AGENTS.md` makes something a package only when it brings dependencies, and this brings none.
   The case against is that most of it isn't about ComfyUI.
2. **A failed cell is worth nothing when a score doesn't say.** The pair is left out, the result is
   marked incomplete, and the failure rates are compared. Zero is simpler, but wrong for a score where
   lower is better.
3. **The bar for the ports is the one in "What is left".** An earlier draft asked for half the main
   bench's lines to go, but moving the statistics out could do much of that whatever the API was like.

[ev-variants]: https://www.evalite.dev/guides/variant-comparison
[ev-files]: https://www.evalite.dev/guides/multi-modal
[autoevals]: https://github.com/braintrustdata/autoevals
[in-score]: https://inspect.aisi.org.uk/scoring-workflow.html
[in-sets]: https://inspect.aisi.org.uk/eval-sets.html
[in-cache]: https://inspect.aisi.org.uk/caching.html
[in-metrics]: https://inspect.aisi.org.uk/metrics.html
[pf]: https://www.promptfoo.dev/docs/configuration/caching/
[py-spans]: https://pydantic.dev/docs/ai/evals/evaluators/span-based/
[geneval]: https://github.com/djghosh13/geneval
[comfybench]: https://github.com/Cyberschorsch/comfybench
[miller]: https://arxiv.org/abs/2411.00640
[bt-key]: https://docs.braintrust.dev/kb/blank-comparison-rows-due-to-mismatched-inputs.md
[hpsv2]: https://github.com/tgxs002/HPSv2
