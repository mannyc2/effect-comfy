/** Whether a ComfyUI is at an address, and if not, why the browser says so. */
import { Context, Effect, Layer, Predicate, Schema, String } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"
import { asked } from "../app/asked.ts"
import { isNextDoor } from "./address.ts"
import { Comfys, withComfy } from "./Comfys.ts"
import { type Server, serverOf } from "./Server.ts"

export class CannotReach extends Schema.TaggedError<CannotReach, { readonly brand: unique symbol }>()("CannotReach", {
  /**
   * - `silent`: nothing answers there.
   * - `shut`: something answers, and doesn't let this page read what it says.
   * - `other`: something answers that isn't ComfyUI.
   * - `far`: it is on another computer, and a page on https can't call that over http.
   * - `kept`: the browser keeps this page away from the network it is in.
   */
  why: Schema.Literals(["silent", "shut", "other", "far", "kept"])
}) {}

export class Reach extends Context.Service<
  Reach,
  { readonly reach: (address: string) => Effect.Effect<Server, CannotReach> }
>()("docs/comfy/Reach") {}

type Network = "loopback-network" | "local-network"

declare global {
  interface Permissions {
    query(descriptor: { readonly name: Network }): Promise<PermissionStatus>
  }
}

/** Whether someone said no when the browser asked. Only some browsers ask, and only those know the name. */
const isRefused = (name: Network) =>
  asked(() => navigator.permissions.query({ name })).pipe(
    Effect.map(({ state }) => state === "denied"),
    Effect.orElseSucceed(() => false)
  )

export const layer = Layer.effect(
  Reach,
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const comfys = yield* Comfys

    /** Something answers, even if the page can't read what. */
    const isThere = (address: string) =>
      http
        .get(address)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { mode: "no-cors" }),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
          Effect.timeout("3 seconds"),
          Effect.isSuccess
        )

    const whyNot = Effect.fnUntraced(function* (address: string) {
      if (yield* isThere(address)) {
        return "shut"
      }
      const [atHome, nearby] = yield* Effect.all([isRefused("loopback-network"), isRefused("local-network")])
      if (isNextDoor(address) ? atHome : nearby) {
        return "kept"
      }
      return location.protocol === "https:" && String.startsWith(address, "http:") && !isNextDoor(address)
        ? "far"
        : "silent"
    })

    const refuse = (address: string) => Effect.flatMap(whyNot(address), (why) => Effect.fail(new CannotReach({ why })))

    const reach = Effect.fn("reach")(
      function* (address: string) {
        const comfy = yield* ComfyClient.ComfyClient
        const stats = yield* comfy("GetSystemStats").pipe(
          Effect.timeout("6 seconds"),
          Effect.catchTags({
            TimeoutError: () => refuse(address),
            ComfyRequestError: ({ reason }) =>
              Predicate.isTagged(reason, "ComfyUnreachable")
                ? refuse(address)
                : Effect.fail(new CannotReach({ why: "other" }))
          })
        )
        return serverOf(address, stats)
      },
      (self, address) => withComfy(self, comfys, address)
    )
    return Reach.of({ reach })
  })
)
