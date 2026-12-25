/** Pictures with a workflow in them, for someone without a file at hand. `scripts/examples.ts` writes them. */
import { Effect, Schema } from "effect"
import { HttpClient } from "effect/http"
import { Command } from "effect/ui"
import { CannotRead } from "./files.ts"
import { Inbox } from "./Inbox.ts"

export interface Example {
  readonly file: string
  /** What is in the picture. */
  readonly shows: string
}

export const examples: ReadonlyArray<Example> = [
  { file: "ComfyUI_00042_.png", shows: "A lighthouse in a storm" },
  { file: "tulips at dawn.png", shows: "Tulips at dawn" },
  { file: "regatta poster v3.png", shows: "A red sail at sunset" }
]

export const addressOf = ({ file }: Example): string => `/examples/${encodeURIComponent(file)}`

/** Opens one, as if it had been dropped on the page. */
export class OpenExample extends Command.Service<OpenExample>()("docs/open/OpenExample", {
  args: { file: Schema.String },
  error: CannotRead,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { put } = yield* Inbox
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
      return ({ file }) =>
        client.get(`/examples/${encodeURIComponent(file)}`).pipe(
          Effect.flatMap(({ arrayBuffer }) => arrayBuffer),
          Effect.mapError(() => new CannotRead({ reason: "The picture couldn’t be loaded. Try again in a moment." })),
          Effect.flatMap((bytes) => put({ file: new File([bytes], file, { type: "image/png" }), isOnDisk: false }))
        )
    })
  )
}
