import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Ref, String } from "effect"
import { Digest } from "effect/crypto"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { RpcTest } from "effect/rpc"
import { Samples } from "effect-comfy/testing"
import { PageMissing, Pages } from "../../src/data/Pages.ts"
import { Opening } from "../../src/open/Opening.ts"
import { layer as openingLayer } from "../../src/open/opens.ts"
import { jsonOf } from "../../src/value/json.ts"

/** How many typefaces were asked for. */
class Asked extends Context.Service<Asked, Ref.Ref<number>>()("test/Asked") {}

/** A site that has none of its files any more. */
const gone = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(Asked, (asked) =>
    HttpClient.mapRequest(
      HttpClient.make((request) =>
        Effect.as(
          Ref.update(asked, (count) => (String.includes(request.url, ".ttf") ? count + 1 : count)),
          HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }))
        )
      ),
      (request) => HttpClientRequest.prependUrl(request, "http://localhost")
    )
  )
)
const noPages = Layer.succeed(Pages, Pages.of({ read: (page) => Effect.fail(new PageMissing({ page })) }))

const worker = openingLayer.pipe(
  Layer.provide([gone, noPages, Digest.layerWebCrypto]),
  Layer.provideMerge(Layer.effect(Asked, Ref.make(0)))
)

layer(worker)("the worker that opens workflows", (it) => {
  it.effect("opens one without the typefaces and the site's own files, and asks for them again the next time", () =>
    Effect.gen(function* () {
      const asked = yield* Asked
      const { Open } = yield* RpcTest.makeClient(Opening)
      const bytes = new TextEncoder().encode(jsonOf(Samples.txt2imgEditor))
      const open = Open({ name: "fox.json", isOnDisk: true, bytes, at: 0 })
      const { page } = yield* open
      assert.include(
        Array.map(page.doc.levels[0].nodes, ({ classType }) => classType),
        "KSampler"
      )
      const before = yield* Ref.get(asked)
      assert.isAbove(before, 0)
      yield* open
      assert.isAbove(yield* Ref.get(asked), before)
    })
  )
})
