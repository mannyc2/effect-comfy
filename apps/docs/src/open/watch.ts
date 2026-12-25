/** What someone brings to a page: a file that they drag over it, drop on it or paste. */
import { Data, Effect, Queue, Stream, String } from "effect"
import { Mount } from "effect/ui"

export type Brought = Data.TaggedEnum<{
  /** It is over the page, and still in their hand. */
  Held: { readonly isPicture: boolean }
  TakenAway: {}
  Given: { readonly file: File }
}>
const { Given, Held, TakenAway } = Data.taggedEnum<Brought>()

const hasFiles = ({ dataTransfer }: DragEvent): boolean => dataTransfer?.types.includes("Files") === true

const inField = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("input, textarea, select, [contenteditable]") !== null

/** Text that could be a workflow gets the name that a file of it would have. */
const written = (text: string): File | undefined =>
  String.startsWith(String.trimStart(text), "{")
    ? new File([text], "Pasted.json", { type: "application/json" })
    : undefined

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
  const hold = (event: DragEvent): void => {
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
  }
  const take = (event: DragEvent): void => {
    const file = event.defaultPrevented ? undefined : event.dataTransfer?.files[0]
    if (file === undefined) {
      lose()
      return
    }
    event.preventDefault()
    isHeld = false
    report(Given({ file }))
  }
  addEventListener("dragover", (event) => hold(event), { signal })
  addEventListener("drop", (event) => take(event), { signal })
  // Here a file is opened, even over a part that would take it for something else.
  const first = { capture: true, signal }
  const isOver = (event: DragEvent): boolean =>
    hasFiles(event) && event.target instanceof Element && event.target.closest("[data-opens-files]") !== null
  addEventListener("dragenter", (event) => isOver(event) && event.stopPropagation(), first)
  addEventListener(
    "dragover",
    (event) => {
      if (isOver(event)) {
        event.stopPropagation()
        hold(event)
      }
    },
    first
  )
  addEventListener(
    "drop",
    (event) => {
      if (isOver(event)) {
        event.stopPropagation()
        take(event)
      }
    },
    first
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
    "paste",
    (event) => {
      const { clipboardData, target } = event
      if (event.defaultPrevented || clipboardData === null || inField(target)) {
        return
      }
      const file = clipboardData.files[0] ?? written(clipboardData.getData("text/plain"))
      if (file !== undefined) {
        event.preventDefault()
        report(Given({ file }))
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
