// @name page.ts
// @page a red sailboat at sunset
// @press Paint
// @press 2000 Stop
// @beside guides/show-a-run-in-a-web-page/route
import { statesOf } from "./states.ts"

const words = document.createElement("input")
const paint = document.createElement("button")
const stop = document.createElement("button")
const bar = document.createElement("progress")
const note = document.createElement("p")
const picture = document.createElement("img")
paint.textContent = "Paint"
stop.textContent = "Stop"
stop.disabled = true
bar.value = 0
document.body.append(words, paint, stop, bar, note, picture)

let run = new AbortController()
stop.addEventListener("click", () => run.abort())

paint.addEventListener("click", async () => {
  run = new AbortController()
  paint.disabled = true
  stop.disabled = false
  try {
    const response = await fetch("/api/picture", {
      method: "POST",
      body: words.value,
      signal: run.signal
    })
    for await (const state of statesOf(response)) {
      bar.value = state.overallProgress ?? 0
      note.textContent = state.currentNodeTitle ?? state.status
      if (state.status === "succeeded") {
        picture.src = `/api/picture?id=${state.promptId}`
      }
    }
  } catch (error) {
    note.textContent = run.signal.aborted ? "stopped" : `${error}`
  } finally {
    paint.disabled = false
    stop.disabled = true
  }
})
