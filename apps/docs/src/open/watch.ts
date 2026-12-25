/** What someone brings to a page: a file that they drag over it, drop on it or paste. */
import { Data, Effect, Queue, Stream, String } from "effect"
import { Mount } from "effect/ui"
import type { Handed } from "./files.ts"

export type Brought = Data.TaggedEnum<{
  /** It is over the page, and still in their hand. */
  Held: { readonly isPicture: boolean }
  TakenAway: {}
  Given: Handed
  /** More than one at once, and a page shows only one. */
  Several: { readonly count: number }
}>
const { Given, Held, Several, TakenAway } = Data.taggedEnum<Brought>()

const hasFiles = ({ dataTransfer }: DragEvent): boolean => dataTransfer?.types.includes("Files") === true

const inField = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("input, textarea, select, [contenteditable]") !== null

/** Text that could be a workflow gets the name that a file of it would have. */
const written = (text: string): Brought | undefined =>
  String.startsWith(String.trimStart(text), "{")
    ? Given({ file: new File([text], "Pasted.json", { type: "application/json" }), isOnDisk: false })
    : undefined

const given = (files: FileList | undefined): Brought | undefined => {
  const file = files?.[0]
  return files === undefined || file === undefined
    ? undefined
    : files.length > 1
      ? Several({ count: files.length })
      : Given({ file, isOnDisk: true })
}

const start = (scope: HTMLElement, report: (brought: Brought) => void) => {
  const quiet = new AbortController()
  const { signal } = quiet
  let isHeld = false
  const lose = (): void => {
    if (isHeld) {
      isHeld = false
      report(TakenAway())
    }
  }
  addEventListener(
    "dragover",
    (event) => {
      const { clientX, clientY, dataTransfer } = event
      // A part of the page that takes files itself has said so by now.
      if (event.defaultPrevented || !hasFiles(event) || dataTransfer === null) {
        lose()
        return
      }
      event.preventDefault()
      dataTransfer.dropEffect = "copy"
      scope.style.setProperty("--hand-x", `${clientX}px`)
      scope.style.setProperty("--hand-y", `${clientY}px`)
      if (!isHeld) {
        isHeld = true
        report(Held({ isPicture: String.startsWith(dataTransfer.items[0]?.type ?? "", "image/") }))
      }
    },
    { signal }
  )
  addEventListener(
    "dragleave",
    ({ relatedTarget }) => {
      if (relatedTarget === null) {
        lose()
      }
    },
    { signal }
  )
  addEventListener(
    "drop",
    (event) => {
      const brought = event.defaultPrevented ? undefined : given(event.dataTransfer?.files)
      if (brought === undefined) {
        lose()
        return
      }
      event.preventDefault()
      isHeld = false
      report(brought)
    },
    { signal }
  )
  addEventListener(
    "paste",
    (event) => {
      const { clipboardData, target } = event
      if (event.defaultPrevented || clipboardData === null || inField(target)) {
        return
      }
      const brought = given(clipboardData.files) ?? written(clipboardData.getData("text/plain"))
      if (brought !== undefined) {
        event.preventDefault()
        report(brought)
      }
    },
    { signal }
  )
  return { close: () => quiet.abort() }
}

/** Reports it, and has the place of the hand in `--hand-x` and `--hand-y` of its element meanwhile. */
export const WatchHands = Mount.makeStream("WatchHands", {}, (scope: HTMLElement) =>
  Stream.callback<Brought>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => start(scope, (brought) => Queue.offerUnsafe(queue, brought))),
      (each) => Effect.sync(() => each.close())
    )
  )
)
