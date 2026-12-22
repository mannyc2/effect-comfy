import { assert, describe, it } from "@effect/vitest"
import { Duration } from "effect"
import { sameConnection } from "../../../src/pool/internal/poolState.ts"

const baseUrl = new URL("http://127.0.0.1:8188")

describe("sameConnection", () => {
  it("reads two ways of writing the same probe interval as the same", () => {
    assert.isTrue(sameConnection({ baseUrl, probeAfter: "30 seconds" }, { baseUrl, probeAfter: Duration.seconds(30) }))
    assert.isTrue(sameConnection({ baseUrl, probeAfter: false }, { baseUrl, probeAfter: false }))
  })

  it("tells probing turned off, or at another interval, from the default", () => {
    assert.isFalse(sameConnection({ baseUrl }, { baseUrl, probeAfter: false }))
    assert.isFalse(sameConnection({ baseUrl, probeAfter: false }, { baseUrl, probeAfter: "30 seconds" }))
    assert.isFalse(sameConnection({ baseUrl, probeAfter: "10 seconds" }, { baseUrl, probeAfter: "30 seconds" }))
  })

  it("compares the headers sent, whatever their names' case and order", () => {
    assert.isTrue(
      sameConnection(
        { baseUrl, headers: { Authorization: "Bearer a", "X-Team": "art" } },
        {
          baseUrl,
          headers: [
            ["x-team", "art"],
            ["authorization", "Bearer a"]
          ]
        }
      )
    )
    // A credential that changed needs a new connection.
    assert.isFalse(
      sameConnection(
        { baseUrl, headers: { authorization: "Bearer a" } },
        { baseUrl, headers: { authorization: "Bearer b" } }
      )
    )
    assert.isFalse(sameConnection({ baseUrl }, { baseUrl, headers: { authorization: "Bearer a" } }))
    assert.isTrue(sameConnection({ baseUrl }, { baseUrl, headers: {} }))
  })
})
