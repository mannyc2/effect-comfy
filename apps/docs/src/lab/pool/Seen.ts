/** What can be seen of a program that sends its prompts to several servers through one client. */
import { Schema } from "effect"

const at = {
  /** In milliseconds since the program began. */
  at: Schema.Finite
}
const prompt = {
  /** Which of the prompts, from 0. */
  prompt: Schema.Int
}
const server = {
  /** Which of the servers, from 0. */
  server: Schema.Int
}

export const Seen = Schema.TaggedUnion({
  /** The program asks for a picture. */
  Asked: { ...at, ...prompt },
  /** A server has the prompt in its queue, and will have to load its model first or not. */
  Took: { ...at, ...prompt, ...server, loads: Schema.Boolean },
  Started: { ...at, ...prompt, ...server },
  Stepped: { ...at, ...prompt, ...server, step: Schema.Int },
  Finished: { ...at, ...prompt, ...server },
  /** The program has the picture. */
  Got: { ...at, ...prompt },
  Pulled: { ...at, ...server },
  Plugged: { ...at, ...server },
  /** The client has a connection to a server, or has none any more. */
  Reached: { ...at, ...server },
  Missed: { ...at, ...server }
})
export type Seen = typeof Seen.Type

/** Where a prompt goes: to the server with the fewest of them, or to the one that has its model. */
export const Router = Schema.Literals(["load", "model"])
export type Router = typeof Router.Type
