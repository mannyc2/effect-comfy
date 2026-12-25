/** Whether a ComfyUI is at an address, and if not, why the browser says so. */
import { Context, Effect, Layer, Option, Predicate, Schema, String } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"
import { asked } from "../app/asked.ts"
import { isNearby, isNextDoor } from "./address.ts"
import { Comfys, withComfy } from "./Comfys.ts"
import { type Server, serverOf } from "./Server.ts"

const Why = Schema.Literals([
  "silent",
  "unsaid",
  "apple",
  "shut",
  "other",
  "far",
  "kept",
  "unloaded"
])
type Why = typeof Why.Type

export class CannotReach extends Schema.TaggedError<CannotReach, { readonly brand: unique symbol }>()("CannotReach", {
  /**
   * - `silent`: nothing answers there.
   * - `unsaid`: nothing answers, or someone closed what the browser asked without an answer.
   * - `apple`: nothing answers, or Safari keeps this page out, which doesn't say so.
   * - `shut`: something answers, and doesn't let this page read what it says.
   * - `other`: something answers that isn't ComfyUI.
   * - `far`: it is on another computer, and a page on https can't call that over http.
   * - `kept`: the browser keeps this page away from the network it is in.
   * - `unloaded`: the code that calls it didn't load.
   */
  why: Why
}) {}

export class Reach extends Context.Service<
  Reach,
  {
    readonly reach: (address: string) => Effect.Effect<Server, CannotReach>
    /** Whether the browser is going to ask someone first if this page may call there. */
    readonly asksFirst: (address: string) => Effect.Effect<boolean>
  }
>()("docs/comfy/Reach") {}

type Network = "loopback-network" | "local-network"

declare global {
  interface Permissions {
    query(descriptor: { readonly name: Network }): Promise<PermissionStatus>
  }
}

/** What someone told the browser about calls like this. Only some browsers ask, and only those know the names. */
const permissionFor = (address: string): Effect.Effect<Option.Option<PermissionState>> =>
  Effect.option(
    Effect.map(
      asked(() => navigator.permissions.query({ name: isNextDoor(address) ? "loopback-network" : "local-network" })),
      ({ state }) => state
    )
  )

/** Why no ComfyUI could be read at an address, from all that a page can find out about that. */
export const whyNot = (found: {
  readonly address: string
  /** Something answers, even if the page can't read what. */
  readonly answers: boolean
  readonly permission: Option.Option<PermissionState>
  /** The page came over https. */
  readonly isSecure: boolean
  /** The browser is Safari, or another one on an iPhone. */
  readonly isApple: boolean
}): Why => {
  const { address, answers, isApple, isSecure, permission } = found
  if (answers) {
    return "shut"
  }
  if (Option.contains(permission, "denied")) {
    return "kept"
  }
  const isMixed = isSecure && String.startsWith(address, "http:")
  // A browser that asks lets a page on https call its own network over http, if the address says that it is there.
  if (isMixed && !isNextDoor(address) && !(Option.isSome(permission) && isNearby(address))) {
    return "far"
  }
  return Option.contains(permission, "prompt")
    ? "unsaid"
    : // https://bugs.webkit.org/show_bug.cgi?id=171934
      isMixed && isApple && Option.isNone(permission)
      ? "apple"
      : "silent"
}

export const layer = Layer.effect(
  Reach,
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const comfys = yield* Comfys

    /** Calls it without a wish to read the answer, which every server allows. */
    const knock = (address: string) =>
      http
        .get(address)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { mode: "no-cors" }),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false)
        )

    const asksFirst = (address: string) =>
      Effect.map(
        permissionFor(address),
        (permission) => Option.contains(permission, "prompt") && (isNextDoor(address) || isNearby(address))
      )

    const refuse = Effect.fnUntraced(function* (address: string) {
      const answers = yield* Effect.isSuccess(Effect.timeout(knock(address), "3 seconds"))
      return yield* new CannotReach({
        why: whyNot({
          address,
          answers,
          permission: yield* permissionFor(address),
          isSecure: location.protocol === "https:",
          isApple: String.startsWith(navigator.vendor, "Apple")
        })
      })
    })

    const call = Effect.fnUntraced(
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
      (self, address) => withComfy(self, comfys, address),
      Effect.catchTag("DidNotLoad", () => Effect.fail(new CannotReach({ why: "unloaded" })))
    )

    return Reach.of({
      asksFirst,
      reach: Effect.fn("reach")(function* (address: string) {
        // The browser holds this until someone has answered it, and nobody knows how long they take.
        if (yield* asksFirst(address)) {
          yield* Effect.ignore(knock(address))
        }
        return yield* call(address)
      })
    })
  })
)
