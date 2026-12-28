/** Files that a test uploads to a pool of fake ComfyUIs (`pools.ts`), and what became of them. */
import { Array, Effect, MutableRef, Record } from "effect"
import { ComfySchema } from "../src/index.ts"
import { PoolRouting, type PoolSchema } from "../src/pool/index.ts"
import { passes, up } from "./network.ts"
import { gpu0, gpu1, type openPool } from "./pools.ts"

export type Pool = Effect.Success<ReturnType<typeof openPool>>

export const bytesOf = (text: string) => new TextEncoder().encode(text)
export const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

/** Loads each of `images`, and saves the first. */
export const loading = (...images: Array.NonEmptyArray<string>) => ({
  ...Record.fromEntries(
    Array.map(images, (image, n) => [`${n}`, { class_type: "LoadImage", inputs: { image } }] as const)
  ),
  save: { class_type: "SaveImage", inputs: { images: ["0", 0], filename_prefix: "made" } }
})

/** Uploads a file that holds `text` to one backend. */
export const uploadTo = (
  { pool }: Pick<Pool, "pool">,
  backend: PoolSchema.BackendId,
  filename: string,
  text: string,
  options: { readonly subfolder?: string; readonly overwrite?: boolean } = {}
) => PoolRouting.withBackend(pool("UploadImage", { image: bytesOf(text), filename, ...options }), backend)

/** What each ComfyUI was given to load, `gpu-0` first: the path of each file and the text in it. */
export const filesOf = ({ fakes }: Pick<Pool, "fakes">) =>
  Effect.forEach(fakes, (fake) =>
    Effect.map(fake.uploads, (files) =>
      Array.map(files, ({ bytes, file }) => `${ComfySchema.filePath(file)}: ${textOf(bytes)}`)
    )
  )

/** How many prompts each ComfyUI queued, `gpu-0` first. */
export const queuedOn = ({ fakes }: Pick<Pool, "fakes">) =>
  Effect.forEach(fakes, (fake) => Effect.map(fake.submittedWorkflows, (workflows) => workflows.length))

/** Notes which ComfyUI is asked for a file, each time that one is. */
export const reading = Effect.fnUntraced(function* (opened: Pool) {
  const asked = MutableRef.make<ReadonlyArray<string>>([])
  yield* Effect.forEach([gpu0, gpu1], (id) =>
    opened.reach(id, {
      ...up,
      http: ({ method, path }) => {
        if (method === "GET" && path === "/api/view") {
          MutableRef.update(asked, (before) => Array.append(before, id))
        }
        return passes
      }
    })
  )
  return asked
})
