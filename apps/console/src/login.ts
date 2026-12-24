/**
 * The page the console shows to someone who isn't logged in.
 *
 * @since 0.0.0
 */

/**
 * Where the console's host takes a login.
 *
 * @since 0.0.0
 * @category constants
 */
export const sessionPath = "/session"

/**
 * Asks for the host's token, posts it to `sessionPath`, and opens the page asked
 * for with the cookie that sets. It opens it anew instead of reloading: after a
 * link from another site, Firefox reloads without the cookie, which is
 * `SameSite=Strict`. The address goes without its `#`, or only that would change.
 *
 * It is the same for everyone and loads nothing else, so it says nothing about
 * ComfyUI. The form is a `POST` and its field has no name, so the token stays
 * out of the address when the script doesn't run.
 *
 * @since 0.0.0
 * @category rendering
 */
export const loginDocument = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Log in · effect-comfy</title>
  </head>
  <body>
    <h1>effect-comfy console</h1>
    <form method="post" action="${sessionPath}">
      <label>Token <input type="password" autocomplete="current-password" required autofocus /></label>
      <button type="submit">Log in</button>
      <p role="alert"></p>
    </form>
    <script>
      const form = document.querySelector("form")
      const problem = form.querySelector("[role=alert]")
      form.addEventListener("submit", async (event) => {
        event.preventDefault()
        problem.textContent = ""
        const token = form.querySelector("input").value.trim()
        const answer = await fetch(form.action, { method: "POST", body: JSON.stringify({ token }) }).catch(() => undefined)
        if (answer?.ok) {
          const page = new URL(location.href)
          page.hash = ""
          location.replace(page)
        } else if (answer?.status === 401) problem.textContent = "Wrong token"
        else problem.textContent = answer ? "The host answered " + answer.status : "The host did not answer"
      })
    </script>
  </body>
</html>`
