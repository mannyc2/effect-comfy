/**
 * `--object-info <file>`: node classes from a saved `/object_info` body, for
 * the commands that otherwise ask the server for them.
 */
import { Effect, Schema } from "effect"
import { CliError, Flag, Primitive } from "effect/cli"
import { NodeSpec } from "effect-comfy/workflow"

const decode = Schema.decodeEffect(NodeSpec.ObjectInfoFromJson)

/**
 * The flag, read and checked as the command line is parsed. The file is what
 * `GET /object_info` returns, as `comfy get-object-info` prints it or `curl`
 * saves it. `Flag.FileSchema` would refuse the second when it has an infinity.
 */
export const objectInfoFlag = Flag.File("object-info").pipe(
  Flag.mapEffect((file) =>
    Primitive.FileText.parse(file).pipe(
      Effect.flatMap((json) => Effect.mapError(decode(json), (error) => error.toString())),
      Effect.mapError(
        (expected) => new CliError.InvalidValue({ option: "object-info", value: file, expected, kind: "flag" })
      )
    )
  ),
  Flag.withDescription(
    "Read node classes from this saved /object_info JSON (comfy get-object-info > object_info.json) instead of the server"
  ),
  Flag.optional
)
