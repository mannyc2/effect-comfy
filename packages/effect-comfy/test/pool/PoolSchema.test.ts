import { assert, describe, it } from "@effect/vitest"
import { Array, Schema, String } from "effect"
import { PoolSchema } from "../../src/pool/index.ts"

const longest = String.repeat("a", 64)

describe("the name of a backend", () => {
  it.each(["gpu-0", "0", "a.b_c-d", longest])("can be %s", (name) => {
    assert.isTrue(Schema.is(PoolSchema.BackendId)(name))
  })

  // It is a part of the host's addresses, a header and a metric's label.
  it.each(["", "GPU-0", "-a", ".a", "a b", " a", "a\n", "a/b", "http://10.0.0.1:8188", "gpü", `${longest}a`])(
    "can't be %j",
    (name) => {
      assert.isFalse(Schema.is(PoolSchema.BackendId)(name))
    }
  )
})

describe("a tag of a backend", () => {
  it.each(["a100", "vram:80gb", "pool/fast", longest])("can be %s", (tag) => {
    assert.isTrue(Schema.is(PoolSchema.BackendTag)(tag))
  })

  it("can't have what separates it from the next", () => {
    assert.deepStrictEqual(
      Array.filter(["", "a,b", "a b", "A100", ":a", `${longest}a`], (tag) => Schema.is(PoolSchema.BackendTag)(tag)),
      []
    )
  })
})
