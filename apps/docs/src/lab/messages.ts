/** What ComfyUI says over its socket, as far as a figure shows it. */
import { Option, Schema, Predicate } from "effect"

const Message = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.String,
    data: Schema.Struct({
      prompt_id: Schema.optional(Schema.String),
      node: Schema.optional(Schema.NullOr(Schema.String)),
      value: Schema.optional(Schema.Unknown),
      max: Schema.optional(Schema.Unknown)
    })
  })
)
const read = Schema.decodeUnknownOption(Message)
const isWhole = Schema.is(Schema.Int)

export type Said =
  | { readonly kind: "starts" | "done"; readonly promptId: string }
  | { readonly kind: "node"; readonly promptId: string; readonly node: string }
  | { readonly kind: "step"; readonly promptId: string; readonly step: number; readonly of: number }

export const saidIn = (text: string): Option.Option<Said> =>
  Option.flatMap(read(text), ({ data: { max, node, prompt_id: promptId, value }, type }): Option.Option<Said> => {
    if (promptId === undefined) {
      return Option.none()
    }
    return type === "progress" && isWhole(value) && isWhole(max)
      ? Option.some({ kind: "step", promptId, step: value, of: max })
      : type === "executing" && Predicate.isString(node)
        ? Option.some({ kind: "node", promptId, node })
        : type === "execution_start"
          ? Option.some({ kind: "starts", promptId })
          : type === "execution_success"
            ? Option.some({ kind: "done", promptId })
            : Option.none()
  })
