/**
 * Takes away the click that ends a drag, which is no press on what is under it.
 * The page hears clicks on the document, so this hears them before that, on the window.
 * What it gives is to be called at the end of each drag.
 */
export const withoutClick = (signal: AbortSignal): (() => void) => {
  let isOver = false
  addEventListener("pointerdown", () => (isOver = false), { signal, capture: true })
  addEventListener(
    "click",
    (event) => {
      // Not every drag ends with a click, and one from the keyboard, which has no detail, is a press of its own.
      if (isOver && event.detail > 0) {
        event.stopPropagation()
      }
      isOver = false
    },
    { signal, capture: true }
  )
  return () => {
    isOver = true
  }
}
