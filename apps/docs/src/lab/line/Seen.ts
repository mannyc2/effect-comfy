/** What can be seen of a run over a cable that someone can pull: by the program, by ComfyUI, and on the way. */
import { Schema } from "effect"

const at = {
  /** In milliseconds since the program asked for it. */
  at: Schema.Finite
}

/** What a program asks ComfyUI: whether it has the prompt, to run it, and for the picture it made. */
export const Question = Schema.Literals(["find", "run", "fetch"])
export type Question = typeof Question.Type

/** Where a prompt is that ComfyUI has. */
export const Place = Schema.Literals(["waits", "runs", "done"])
export type Place = typeof Place.Type

export const Seen = Schema.TaggedUnion({
  /** The program asks for the picture, under this id. */
  Began: { ...at, promptId: Schema.String },
  Asked: { ...at, question: Question },
  /** To `find`, without a place, it answers that it has no such prompt. */
  Answered: { ...at, question: Question, place: Schema.optional(Place) },
  /** The question got lost, or its answer. */
  Unanswered: { ...at, question: Question },
  /** The program tried to be told what happens, and could not get through. */
  Knocked: at,
  /** ComfyUI took the prompt to run it. */
  Took: at,
  /** It says at which step it is, whether or not the program hears it. */
  Stepped: { ...at, step: Schema.Int, of: Schema.Int, isHeard: Schema.Boolean },
  Finished: { ...at, isHeard: Schema.Boolean },
  /** The cable is out: since now, or since before the program asked, with which a run begins. */
  Pulled: at,
  Plugged: at,
  /** The program has the picture. */
  Got: { ...at, href: Schema.String }
})
export type Seen = typeof Seen.Type
