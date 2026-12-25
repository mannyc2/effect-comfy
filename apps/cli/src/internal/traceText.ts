/**
 * What `comfy trace` prints for people. Each function gives the lines of one
 * answer; none of them reads anything.
 */
import { Array, DateTime, Number, Option, Order, Record, Result, Schema, String } from "effect"
import { type RunDiff, RunRecord, type RunRecords } from "effect-comfy/records"
import { safe } from "./unusable.ts"

type Lines = ReadonlyArray<string>
type Run = RunRecord.RunRecord

/** The end of a run's id, which tells it from any other as a rule. */
export const shortId = (id: RunRecord.RunId): string => String.slice(id, -6)

const minuteMs = 60_000
const hourMs = 60 * minuteMs

/** A time as people say it: `340 ms`, `14.2 s`, `3 min 5 s`, `1 h 12 min`. */
export const duration = (ms: number): string => {
  if (ms < 1) {
    return ms > 0 ? "<1 ms" : "0 ms"
  }
  if (ms < 999.5) {
    return `${Math.round(ms)} ms`
  }
  if (ms < minuteMs - 50) {
    return `${(ms / 1000).toFixed(1)} s`
  }
  const seconds = Math.round(ms / 1000)
  return ms < hourMs
    ? `${Math.floor(seconds / 60)} min ${seconds % 60} s`
    : `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`
}

const signed = (ms: number): string => (Math.abs(ms) < 1 ? "same" : `${ms > 0 ? "+" : "-"}${duration(Math.abs(ms))}`)

const rate = (stepsPerSecond: number): string =>
  stepsPerSecond >= 1 ? `${stepsPerSecond.toFixed(1)} steps/s` : `${(1 / stepsPerSecond).toFixed(1)} s/step`

// Parts of a line, those that are known.
const listed = (parts: ReadonlyArray<string | undefined>): string =>
  Array.join(
    Array.filter(parts, (part) => part !== undefined),
    ", "
  )

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`

const two = (part: number): string => String.padStart(`${part}`, 2, "0")

/** `2026-03-14 15:09:26`, in the time zone of whoever reads it. */
const localTime = (time: DateTime.Utc): string => {
  const { day, hour, minute, month, second, year } = DateTime.toParts(DateTime.setZone(time, DateTime.zoneMakeLocal()))
  return `${year}-${two(month)}-${two(day)} ${two(hour)}:${two(minute)}:${two(second)}`
}

const widthAt = (widths: ReadonlyArray<number>, column: number): number =>
  Option.getOrElse(Array.get(widths, column), () => 0)

/** Rows in columns two spaces apart. Those listed in `right` line up at their ends. */
const columns = (rows: ReadonlyArray<Lines>, right: ReadonlyArray<number> = []): Lines => {
  const widths = Array.reduce(rows, Array.empty<number>(), (before, row) =>
    Array.map(row, (cell, index) => Math.max(widthAt(before, index), cell.length))
  )
  return Array.map(rows, (row) =>
    String.trimEnd(
      Array.join(
        Array.map(row, (cell, index) =>
          Array.contains(right, index)
            ? String.padStart(cell, widthAt(widths, index))
            : String.padEnd(cell, widthAt(widths, index))
        ),
        "  "
      )
    )
  )
}

const indented = (lines: Lines): Lines => Array.map(lines, (line) => `  ${line}`)

/** A part of an answer under its heading, or nothing when it has no lines. */
const section = (heading: string, lines: Lines): Lines =>
  Array.isReadonlyArrayNonEmpty(lines) ? ["", heading, ...indented(lines)] : []

// A class is hidden when a person may have named it.
const shownClass = (classType: string): string => (RunRecord.isHidden(classType) ? "a node of your own" : classType)

const inputName = (input: string): string => (RunRecord.isHidden(input) ? "(hidden)" : input)

const classOf = ({ workflow = {} }: Run, id: string): Option.Option<string> =>
  Option.map(Record.get(workflow, id), (node) => shownClass(node.class_type))

const nodeOf = (record: Run, id: string): string =>
  Option.match(classOf(record, id), { onNone: () => `node ${id}`, onSome: (name) => `${name} (${id})` })

const sourceOf = ({ source }: Run): string =>
  source === undefined
    ? "not known"
    : source.kind === "gallery"
      ? `gallery:${RunRecord.isHidden(source.name) ? "(hidden)" : source.name}`
      : source.kind === "saved"
        ? "saved in ComfyUI"
        : "a file"

const modelsOf = (record: Run): string => Array.join(RunRecord.modelsOf(record), ", ")

// -----------------------------------------------------------------------------
// list
// -----------------------------------------------------------------------------

const unreadable: Record<RunRecord.UnreadableRecord["reason"], string> = {
  damaged: "its record is damaged",
  unavailable: "its record cannot be opened",
  newer: "a newer comfy wrote its record"
}

/** The runs, newest first. */
export const list = (runs: ReadonlyArray<RunRecords.Listed>, now: DateTime.DateTime): Lines =>
  columns(
    [
      ["RUN", "STARTED", "STATUS", "TOOK", "QUEUED", "WORKFLOW", "MODELS"],
      ...Array.map(runs, ({ id, record }) =>
        Result.match(record, {
          onFailure: ({ reason }) => [shortId(id), "", "unreadable", "", "", unreadable[reason], ""],
          onSuccess: (run) => {
            const { total, waiting } = RunRecord.timesOf(run, now)
            return [
              shortId(id),
              localTime(run.startedAt),
              RunRecord.statusOf(run, now),
              duration(total),
              waiting === undefined ? "-" : duration(waiting),
              sourceOf(run),
              modelsOf(run)
            ]
          }
        })
      )
    ],
    [3, 4]
  )

// -----------------------------------------------------------------------------
// show and now
// -----------------------------------------------------------------------------

const headline = (record: Run, now: DateTime.DateTime): string => {
  const took = duration(RunRecord.lastedMs(record, now))
  const said: Record<RunRecord.Status, string> = {
    running: `has been going for ${took}`,
    succeeded: `succeeded in ${took}`,
    failed: `failed after ${took}`,
    interrupted: `was interrupted after ${took}`,
    stopped: `was stopped after ${took}`,
    refused: `was refused after ${took}`,
    broken: `ended after ${took} without a result`,
    lost: `was lost: its record ends after ${took}`
  }
  return `Run ${record.id} ${said[RunRecord.statusOf(record, now)]}`
}

const gigabytes = (bytes: number): string => `${Math.round(bytes / 1024 ** 3)} GB`

const serverOf = ({ server = {} }: Run): string => {
  const { backend, comfyui, devices = [], pytorch, url } = server
  return listed([
    `${comfyui ?? "version not known"}${url === undefined ? "" : ` at ${url}`}`,
    backend === undefined ? undefined : `backend ${backend}`,
    pytorch === undefined ? undefined : `PyTorch ${pytorch}`,
    ...Array.map(devices, ({ name, vramTotal }) => `${name} (${gigabytes(vramTotal)})`)
  ])
}

const askComfyUI = ({ promptId }: Run): string =>
  promptId === undefined || RunRecord.isHidden(promptId) ? "" : `: comfy get-job --prompt-id ${promptId}`

const problemOf = ({ classType, code, input, node }: RunRecord.Problem): string => {
  const at = listed([
    node === undefined ? undefined : classType === undefined ? `node ${node}` : `${shownClass(classType)} (${node})`,
    input === undefined ? undefined : `input ${inputName(input)}`
  ])
  return String.isEmpty(at) ? code : `${at}: ${code}`
}

const hiddenMessage = (record: Run): string =>
  `What the error said is hidden, since it may quote your prompt. ComfyUI has it, unless it was restarted${askComfyUI(record)}`

const why = (record: Run, now: DateTime.DateTime): Lines => {
  if (RunRecord.statusOf(record, now) === "lost") {
    return [
      "Nothing follows this run any more: its comfy was killed, most likely.",
      ...(record.queued === undefined
        ? ["It had not been queued yet."]
        : [`ComfyUI may still have finished it${askComfyUI(record)}`])
    ]
  }
  if (record.outcome === undefined) {
    return []
  }
  return RunRecord.Outcome.match(record.outcome, {
    Succeeded: () => [],
    Failed: ({ classType, exceptionType, message, node, outOfMemory }) => {
      const at =
        node === undefined
          ? "A node"
          : classType === undefined
            ? nodeOf(record, node)
            : `${shownClass(classType)} (${node})`
      const raised = exceptionType === undefined || RunRecord.isHidden(exceptionType) ? "an error" : exceptionType
      return [
        `${at} raised ${raised}${RunRecord.isHidden(message) ? "" : `: ${message}`}`,
        ...(outOfMemory ? ["The device ran out of memory."] : []),
        ...(RunRecord.isHidden(message) ? [hiddenMessage(record)] : [])
      ]
    },
    Interrupted: ({ node }) => [
      node === undefined ? "Someone interrupted it." : `Someone interrupted it while ${nodeOf(record, node)} ran.`
    ],
    Stopped: () => [
      "Whoever followed it stopped, as Ctrl-C does. That takes the prompt off ComfyUI, unless the run had leaveOnStop."
    ],
    Refused: ({ error, problems }) => [
      ...Array.map(problems, (problem) => problemOf(problem)),
      ...(Array.isReadonlyArrayNonEmpty(problems) ? [] : [error])
    ],
    Broken: ({ error, status }) => [
      `${error}${status === undefined ? "" : ` (HTTP ${status})`}`,
      ...(record.queued === undefined
        ? []
        : [`How the prompt ended is not known. ComfyUI may say${askComfyUI(record)}`])
    ]
  })
}

const stepsOf = (run: RunRecord.NodeRun): string => {
  const speed = RunRecord.stepsPerSecond(run)
  return listed([
    run.turns > 1 ? `${run.turns} times` : undefined,
    run.steps === undefined ? undefined : plural(run.steps, "step"),
    speed === undefined ? undefined : rate(speed),
    run.steps === undefined || run.firstStepMs === undefined ? undefined : `first after ${duration(run.firstStepMs)}`
  ])
}

// What a node that runs does now.
const active = (record: Run, now: DateTime.DateTime): Lines =>
  Array.getSomes(
    Array.map(Record.toEntries(record.nodes), ([id, run]) =>
      Option.map(Option.fromUndefinedOr(run.since), (since) => {
        const speed = RunRecord.stepsPerSecond(run)
        return listed([
          `${nodeOf(record, id)}, for ${duration(Math.max(0, RunRecord.lastedMs(record, now) - since))}`,
          run.bar === undefined ? undefined : `${run.bar.value} of ${run.bar.max}`,
          speed === undefined ? undefined : rate(speed)
        ])
      })
    )
  )

const doing = (record: Run, now: DateTime.DateTime): Lines => {
  const { queued, running } = record
  const lasted = RunRecord.lastedMs(record, now)
  if (queued === undefined && running === undefined) {
    return ["Not in ComfyUI's queue yet"]
  }
  if (running === undefined) {
    return [`In ComfyUI's queue, for ${duration(lasted - (queued ?? 0))}`]
  }
  const nodes = active(record, now)
  return Array.isReadonlyArrayNonEmpty(nodes) ? nodes : ["Between two nodes"]
}

const heard = (record: Run, now: DateTime.DateTime): Lines =>
  record.lastEvent === undefined
    ? []
    : [
        `ComfyUI was last heard from ${duration(Math.max(0, RunRecord.lastedMs(record, now) - record.lastEvent))} ${
          RunRecord.statusOf(record, now) === "lost" ? "before the record ends" : "ago"
        }`
      ]

// More would not fit on a screen.
const maxNodes = 15

const nodeRows = (record: Run, now: DateTime.DateTime): Lines => {
  const { running = 0 } = RunRecord.timesOf(record, now)
  const lasted = RunRecord.lastedMs(record, now)
  const nodes = Array.map(Record.toEntries(record.nodes), ([id, run]) => ({
    id,
    run,
    ms: run.ms + (run.since === undefined ? 0 : Math.max(0, lasted - run.since))
  }))
  const sorted = Array.sortWith(nodes, ({ ms }) => -ms, Order.Number)
  const [shown, rest] = Array.splitAt(sorted, maxNodes)
  return [
    ...columns(
      Array.map(shown, ({ id, ms, run }) => [
        nodeOf(record, id),
        duration(ms),
        running > 0 ? `${Math.round((100 * ms) / running)}%` : "",
        stepsOf(run)
      ]),
      [1, 2]
    ),
    ...(Array.isReadonlyArrayNonEmpty(rest)
      ? [
          `and ${plural(rest.length, "more node")}, ${duration(Number.sumAll(Array.map(rest, ({ ms }) => ms)))} together`
        ]
      : [])
  ]
}

const timeRows = ({ outsideNodes, preparing, running, waiting }: RunRecord.Times): Lines =>
  columns(
    Array.getSomes([
      Option.some(["before the queue", duration(preparing), ""]),
      Option.map(Option.fromUndefinedOr(waiting), (ms) => ["in the queue", duration(ms), ""]),
      Option.map(Option.fromUndefinedOr(running), (ms) => [
        "running",
        duration(ms),
        outsideNodes === undefined ? "" : `${duration(outsideNodes)} of it in no node`
      ])
    ]),
    [1]
  )

/** One run, on a screen. */
export const show = (record: Run, now: DateTime.DateTime): Lines => {
  const status = RunRecord.statusOf(record, now)
  const models = modelsOf(record)
  const { cached, leftOut = [], turnsLeftOut } = record
  return [
    headline(record, now),
    ...indented(
      columns([
        ["started", localTime(record.startedAt)],
        ["workflow", sourceOf(record)],
        ...(String.isEmpty(models) ? [] : [["models", models]]),
        ["ComfyUI", serverOf(record)],
        ...(record.promptId === undefined ? [] : [["prompt", record.promptId]])
      ])
    ),
    ...section("Why", why(record, now)),
    ...section(
      status === "lost" ? "How far it got" : "Now",
      status === "running" || status === "lost" ? [...doing(record, now), ...heard(record, now)] : []
    ),
    ...section(
      "Outputs ComfyUI left out",
      Array.map(leftOut, (problem) => problemOf(problem))
    ),
    ...section("Time", timeRows(RunRecord.timesOf(record, now))),
    ...section("Nodes", nodeRows(record, now)),
    ...section(
      `From the cache: ${plural(cached.length, "node")}`,
      Array.isReadonlyArrayNonEmpty(cached)
        ? [
            Array.join(
              Array.map(cached, (id) => nodeOf(record, id)),
              ", "
            )
          ]
        : []
    ),
    ...(turnsLeftOut === undefined
      ? []
      : ["", `The record leaves out when ${plural(turnsLeftOut, "turn")} of nodes began, but counts their time.`])
  ]
}

/** What the runs in progress do now. */
export const inProgress = (runs: ReadonlyArray<Run>, now: DateTime.DateTime): Lines =>
  Array.isReadonlyArrayNonEmpty(runs)
    ? Array.flatMap(runs, (record, index) => [
        ...(index === 0 ? [] : [""]),
        headline(record, now),
        ...indented([
          ...doing(record, now),
          ...(record.running === undefined
            ? []
            : [
                `${plural(Record.size(Record.filter(record.nodes, ({ since }) => since === undefined)), "node")} done, ${record.cached.length} from the cache`
              ]),
          ...heard(record, now)
        ])
      ])
    : [
        "No comfy run on this computer is in progress.",
        "ComfyUI may be busy with a prompt from elsewhere: comfy get-queue"
      ]

// -----------------------------------------------------------------------------
// diff
// -----------------------------------------------------------------------------

// An input that another node feeds, `[nodeId, outputSlot]`.
const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Finite]))

const toJson = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

const inputValue = (record: Run, value: unknown): string =>
  isLink(value)
    ? `output ${value[1]} of ${nodeOf(record, value[0])}`
    : value === undefined
      ? "none"
      : RunRecord.isHidden(value)
        ? "(hidden)"
        : Option.getOrElse(toJson(value), () => "(hidden)")

const statusRow = (when: string, record: Run, now: DateTime.DateTime): Lines => [
  when,
  shortId(record.id),
  localTime(record.startedAt),
  RunRecord.statusOf(record, now),
  duration(RunRecord.lastedMs(record, now))
]

const workflowChanges = (before: Run, after: Run, { notCompared, workflow }: RunDiff.RunDiff): Lines => {
  if (workflow === undefined) {
    return ["One of the records does not have its workflow, so they cannot be compared."]
  }
  const changes = [
    ...Array.map(
      workflow.changed,
      (change) =>
        `${nodeOf(after, change.after)}: ${Array.join(
          Array.map(change.inputs, (input) =>
            RunRecord.isHidden(input.before) && RunRecord.isHidden(input.after)
              ? `${inputName(input.input)} changed (hidden)`
              : `${inputName(input.input)} ${inputValue(before, input.before)} -> ${inputValue(after, input.after)}`
          ),
          ", "
        )}`
    ),
    ...Array.map(workflow.added, (id) => `added ${nodeOf(after, id)}`),
    ...Array.map(workflow.removed, (id) => `removed ${nodeOf(before, id)}`)
  ]
  return [
    ...(Array.isReadonlyArrayNonEmpty(changes) ? changes : ["Nothing changed that the records show."]),
    ...(Array.isReadonlyArrayNonEmpty(notCompared)
      ? [
          `Not known, since the records hide texts with different keys: ${Array.join(
            Array.map(notCompared, ({ input, node }) => `${inputName(input)} of ${nodeOf(after, node)}`),
            ", "
          )}`
        ]
      : [])
  ]
}

const sideTime = (side: RunDiff.Side | undefined): string =>
  side === undefined ? "-" : side.did === "ran" ? duration(side.ms) : side.did === "cached" ? "cached" : "not run"

const speeds = ({ after, before }: RunDiff.NodeTime): string =>
  listed([
    before?.stepsPerSecond === undefined || after?.stepsPerSecond === undefined
      ? undefined
      : `${rate(before.stepsPerSecond)} -> ${rate(after.stepsPerSecond)}`,
    before?.firstStepMs === undefined || after?.firstStepMs === undefined
      ? undefined
      : `first step after ${duration(before.firstStepMs)} -> ${duration(after.firstStepMs)}`
  ])

const timeChanges = (before: Run, after: Run, { nodes, times }: RunDiff.RunDiff): Lines => {
  const phase = (name: string, was: number | undefined, is: number | undefined): ReadonlyArray<Lines> =>
    was === undefined && is === undefined
      ? []
      : [
          [
            name,
            was === undefined ? "-" : duration(was),
            is === undefined ? "-" : duration(is),
            was === undefined || is === undefined ? "" : signed(is - was),
            ""
          ]
        ]
  // Less than a hundredth of the run is noise.
  const least = Math.max(times.before.total, times.after.total) / 100
  const [large, small] = Array.splitAt(
    nodes,
    Math.min(
      maxNodes,
      Array.countBy(nodes, ({ difference }) => Math.abs(difference) >= least)
    )
  )
  return [
    ...columns(
      [
        ["", "BEFORE", "AFTER", "", ""],
        ...phase("all of it", times.before.total, times.after.total),
        ...phase("before the queue", times.before.preparing, times.after.preparing),
        ...phase("in the queue", times.before.waiting, times.after.waiting),
        ...phase("running", times.before.running, times.after.running),
        ...phase("in no node", times.before.outsideNodes, times.after.outsideNodes),
        ...Array.map(large, (time) => [
          time.after === undefined ? nodeOf(before, time.before?.node ?? "") : nodeOf(after, time.after.node),
          sideTime(time.before),
          sideTime(time.after),
          signed(time.difference),
          speeds(time)
        ])
      ],
      [1, 2, 3]
    ),
    ...(Array.isReadonlyArrayNonEmpty(small)
      ? [
          `${plural(small.length, Array.isReadonlyArrayNonEmpty(large) ? "other node" : "node")} differ little: ${signed(
            Number.sumAll(Array.map(small, ({ difference }) => difference))
          )} together`
        ]
      : [])
  ]
}

const guesses: Record<RunDiff.Guess, string> = {
  changed: "probably because of changed inputs",
  upstream: "probably because of changes before it in the workflow",
  otherServer: "probably because the runs went to different ComfyUIs, each with its own cache",
  restarted: "probably because ComfyUI was restarted, which empties its cache",
  unknown:
    "not known. Such a node may always run, or read a file that changed, or ComfyUI dropped its result, for want of memory or for another prompt in between"
}

const ranAgain = (after: Run, { ranAgain: again }: RunDiff.RunDiff): Lines => {
  const nodesOf = (ids: ReadonlyArray<string>) =>
    Array.join(
      Array.map(ids, (id) => nodeOf(after, id)),
      ", "
    )
  // One line for the nodes with the same reason.
  return Array.map(
    Record.values(Array.groupBy(again, ({ from = [], guess }) => Array.join([guess, ...from], " "))),
    (group) => {
      const [{ from, guess }] = group
      return `${nodesOf(Array.map(group, ({ node }) => node))}: ${guesses[guess]}${from === undefined ? "" : `: ${nodesOf(from)}`}`
    }
  )
}

/** Two runs next to each other. */
export const diff = (before: Run, after: Run, compared: RunDiff.RunDiff, now: DateTime.DateTime): Lines => [
  ...columns([statusRow("before", before, now), statusRow("after", after, now)]),
  ...section(
    "ComfyUI",
    Array.map(
      compared.server,
      (change) => `${change.what} ${change.before ?? "not known"} -> ${change.after ?? "not known"}`
    )
  ),
  ...section("Workflow", workflowChanges(before, after, compared)),
  ...section("Time", timeChanges(before, after, compared)),
  ...section("Ran again (ComfyUI does not say why, so these are guesses)", ranAgain(after, compared))
]

/** Lines as one text that is safe to print. */
export const print = (lines: Lines): string =>
  Array.join(
    Array.map(lines, (line) => safe(line)),
    "\n"
  )
