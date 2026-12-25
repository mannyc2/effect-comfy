// @page a red sailboat at sunset
// @press Paint
// @beside guides/show-a-run-in-a-web-page/route
import { statesOf } from "./states.ts"

const words = document.createElement("input")
const paint = document.createElement("button")
const bar = document.createElement("progress")
const note = document.createElement("p")
const picture = document.createElement("img")
paint.textContent = "Paint"
bar.value = 0
document.body.append(words, paint, bar, note, picture)

paint.addEventListener("click", async () => {
  const response = await fetch("/api/picture", {
    method: "POST",
    body: words.value
  })
  for await (const state of statesOf(response)) {
    bar.value = state.overallProgress ?? 0
    note.textContent = state.currentNodeTitle ?? state.status
    if (state.status === "succeeded") {
      picture.src = `/api/picture?id=${state.promptId}`
    }
  }
})
