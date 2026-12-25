/** What a program asks of a ComfyUI, and what it hears back, in what goes over the network. */
import { Array, Option, Predicate, Schema, String } from "effect"
import { Traffic } from "../lab/Network.ts"
import { Ask, Output, Reply } from "./Output.ts"

const About = Schema.fromJsonString(Schema.Struct({ prompt_id: Schema.String }))
const promptIn = Schema.decodeUnknownOption(About)
const readCancel = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ delete: Schema.Array(Schema.String) }))
)

const Waiting = Schema.Array(Schema.Array(Schema.Unknown))
const readQueue = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ queue_running: Waiting, queue_pending: Waiting }))
)
/** Each prompt in the queue has a number, and then its id. */
const idsIn = (prompts: typeof Waiting.Type): ReadonlyArray<string> =>
  Array.getSomes(
    Array.map(prompts, ([, id]) => Option.filter(Option.fromUndefinedOr(id), (each) => Predicate.isString(each)))
  )

const history = "/api/history/"

/** What it asks for, if that is of use to someone who reads along. */
const askIn = (method: string, path: string, text: string | undefined): Option.Option<Ask> => {
  switch (`${method} ${path}`) {
    case "GET /api/queue":
      return Option.some(Ask.cases.Look.make({}))
    case "POST /api/prompt":
      return Option.map(promptIn(text), ({ prompt_id: prompt }) => Ask.cases.Run.make({ prompt }))
    case "POST /api/interrupt":
      return Option.map(promptIn(text), ({ prompt_id: prompt }) => Ask.cases.Stop.make({ prompt }))
    case "POST /api/queue":
      return Option.map(readCancel(text), ({ delete: prompts }) => Ask.cases.Cancel.make({ prompts }))
    case "POST /api/upload/image":
      return Option.some(Ask.cases.Keep.make({}))
    default:
      return method === "GET" && String.startsWith(path, history)
        ? Option.some(Ask.cases.Find.make({ prompt: String.slice(path, history.length) }))
        : Option.none()
  }
}

const replyIn = (ask: Ask, status: number, text: string): Reply => {
  if (status >= 400) {
    return Reply.cases.Refused.make({})
  }
  if (Ask.guards.Find(ask)) {
    return Reply.cases.Found.make({ isThere: text !== "{}" })
  }
  return Option.match(Ask.guards.Look(ask) ? readQueue(text) : Option.none(), {
    onNone: () => Reply.cases.Done.make({}),
    onSome: ({ queue_pending: waiting, queue_running: running }) =>
      Reply.cases.Queue.make({ running: idsIn(running), waiting: idsIn(waiting) })
  })
}

interface Call {
  readonly call: number
  readonly ask: Ask
  readonly way: string
}

/** Follows the calls of one program. An answer belongs to the first call of its kind that has none yet. */
export const following = () => {
  let count = 0
  let open: ReadonlyArray<Call> = []
  const answered = (way: string): Option.Option<Call> => {
    const found = Array.findFirst(open, (each) => each.way === way)
    open = Array.filter(open, (each) => !Option.contains(found, each))
    return found
  }
  return (traffic: Traffic, at: number): Option.Option<Output> =>
    Traffic.matchOrElse(
      traffic,
      {
        Requested: ({ host, method, path, text }) =>
          Option.map(askIn(method, path, text), (ask) => {
            count += 1
            open = Array.append(open, { call: count, ask, way: `${method} ${host}${path}` })
            return Output.cases.Asked.make({ at, call: count, ask })
          }),
        Answered: ({ host, method, path, status, text }) =>
          Option.map(answered(`${method} ${host}${path}`), ({ ask, call }) =>
            Output.cases.Answered.make({ at, call, reply: replyIn(ask, status, text) })
          ),
        Failed: ({ host, method, path }) =>
          path === "/ws"
            ? Option.some(Output.cases.Knocked.make({ at }))
            : Option.map(answered(`${method} ${host}${path}`), ({ call }) => Output.cases.Unanswered.make({ at, call }))
      },
      () => Option.none()
    )
}
