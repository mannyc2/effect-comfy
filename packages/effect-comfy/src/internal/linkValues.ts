/**
 * The lists that ComfyUI takes in a link's place, for the types whose values
 * are lists.
 *
 * A server's definitions do not tell which types those are: an `ARRAY` is
 * declared just as an `IMAGE` is, which only another node can give, and ComfyUI
 * hands a value given to either on to the node unchecked. So these are what its
 * own nodes read (v0.48.0). `Graph.link` and `Graph.widget` have their types
 * from here, and `Graph.toSchema`, the code generators and
 * `NodeSpec.valueSchema` their checks, so that a value one of them takes the
 * others take too.
 */
import { Array, Option, Record, Schema, String } from "effect"
import { isNoLink } from "./apiGraph.ts"

// A list of whatever the node reads. JSON Schema says nothing of the items of a list of any JSON unless they are
// described, and OpenAI's models refuse a tool with such a list.
const List = Schema.Array(Schema.Json.annotate({ description: "Any JSON value" })).check(isNoLink)

/** What an input of each of these types takes. `Graph` has its types from this. */
export const linkValues = {
  // What goes where in a picture (`PromptElement`), names, or anything to write out as text.
  ARRAY: List,
  // What the editor's own widgets hold: a canvas the boxes drawn on it, in pixels, and a palette its colors, each as
  // `#RRGGBB`. No node gives either.
  BOUNDING_BOXES: List,
  COLORS: Schema.Array(Schema.String)
}

const schemas: Readonly<Record<string, Schema.Codec<ReadonlyArray<Schema.Json>>>> = linkValues

/** What a link takes in its place, for the types as a class names them, such as `BOUNDING_BOX,ARRAY`. */
export const linkValueSchema = (types: string): Option.Option<Schema.Codec<ReadonlyArray<Schema.Json>>> => {
  const taken = Array.getSomes(Array.map(String.split(types, ","), (type) => Record.get(schemas, type)))
  return Option.map(Array.head(taken), (first) => (taken.length === 1 ? first : Schema.Union(taken)))
}

const AnyJson = Schema.Json.check(isNoLink)

/** What an input with a widget of its own takes: any JSON, unless its type's values are lists. */
export const widgetValueSchema = (type: string): Schema.Codec<Schema.Json> =>
  Option.getOrElse(Record.get(schemas, type), () => AnyJson)
