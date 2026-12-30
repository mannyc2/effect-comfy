// @name page.ts
// oxlint-disable effecttsgo/async-function, effecttsgo/global-fetch -- the script of a web page has no Effect
// @page a red sailboat at sunset
// @press Paint
// @beside guides/show-a-run-in-a-web-page/answer
const words = document.createElement("input")
const paint = document.createElement("button")
const picture = document.createElement("img")
paint.textContent = "Paint"
document.body.append(words, paint, picture)

paint.addEventListener("click", async () => {
  const response = await fetch("/api/picture", {
    method: "POST",
    body: words.value
  })
  picture.src = URL.createObjectURL(await response.blob())
})
