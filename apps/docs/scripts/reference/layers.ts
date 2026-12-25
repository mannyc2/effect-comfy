/** The layers for a program: what each gives and needs, by its type, and how one writes it at first. */
import { Array, Effect, Option, Predicate, Record, String } from "effect"
import type { Export, Giver, LayersData, Platform, Provided } from "../../src/reference/Data.ts"
import { codeOf } from "../../src/reference/layers/code.ts"
import { drawForms } from "../../src/reference/layers/draw.ts"
import { type Givers, planOf } from "../../src/reference/layers/plan.ts"
import { DocsRoute } from "../../src/routes.ts"
import { brief, firstSentence } from "./docs.ts"
import type { Entry } from "./exports.ts"
import type { KnownNames } from "./known.ts"
import type { Provider } from "./platforms.ts"

/** What goes between a layer's brackets. */
interface Asked {
  readonly args: string
  readonly uses?: NonNullable<Giver["uses"]>
}

const comfy: Asked = { args: `{ baseUrl: new URL("http://127.0.0.1:8188") }` }
const overSocket: Asked = { args: `{ url: "wss://comfy.example.com/rpc" }` }
const overHttp: Asked = { args: `{ url: "https://comfy.example.com/rpc" }` }
const servers: Asked = {
  args: `{
  "gpu-0": { connection: { baseUrl: new URL("http://gpu-0:8188") } },
  "gpu-1": { connection: { baseUrl: new URL("http://gpu-1:8188") } }
}`
}
const noFonts: Asked = { args: "Fonts.noFiles", uses: [{ name: "Fonts", from: "effect-comfy/draw" }] }
const files: Asked = { args: `{ models: { checkpoints: ["v1-5-pruned.safetensors"] } }` }

/** What the library's layers ask for. A name that nothing imports is the reader's own. */
export const asked: Readonly<Record<string, Asked>> = {
  "Cassette.layerRecordFile": { args: `"session.json"` },
  "Cassette.layerReplay": { args: "cassette" },
  "Cassette.layerReplayFile": { args: `"session.json"` },
  "ClusterClient.layerComfyClient": overSocket,
  "ClusterClient.layerComfyClientHttp": overHttp,
  "ClusterClient.layerControlRemote": overSocket,
  "ClusterClient.layerControlRemoteHttp": overHttp,
  "ClusterClient.layerRemote": overSocket,
  "ClusterClient.layerRemoteHttp": overHttp,
  "ComfyBackends.layer": servers,
  "ComfyBackends.layerWithoutReactivity": servers,
  "ComfyClient.layer": comfy,
  "ComfyClient.layerRemote": overSocket,
  "ComfyClient.layerRemoteHttp": overHttp,
  "ComfyClient.layerReplacing": {
    args: "() => ({ Interrupt: () => Effect.void })",
    uses: [{ name: "Effect", from: "effect" }]
  },
  "ComfyConnection.layer": comfy,
  "ComfyConnection.layerWithoutReactivity": comfy,
  "ComfyRouter.layerPinned": {
    args: `PoolSchema.BackendId.make("gpu-0")`,
    uses: [{ name: "PoolSchema", from: "effect-comfy/pool" }]
  },
  "DryRun.layer": { args: "{ objectInfo }" },
  "FakeComfy.layerClientWith": files,
  "FakeComfy.layerWith": files,
  "Fonts.layerFrom": { args: "readFont" },
  "Fonts.layerWith": noFonts,
  "HostGuards.layerAdminBearerToken": { args: "token" },
  "PoolRouting.layerRouting": { args: "{ hasBackend }" },
  "RpcGuards.layerBearerToken": { args: "token" },
  "RpcGuards.layerRateLimit": { args: `{ limit: 60, window: "1 minute" }` },
  "RunRecords.layerWith": { args: `{ directory: "runs" }` },
  "WorkflowImage.layerWith": noFonts
}

/** The layers of Effect that give what the library's need. Of two for the same service, the usual one is first. */
export const platformLayers: ReadonlyArray<
  { readonly name: string; readonly on?: ReadonlyArray<Platform> } & Partial<Asked>
> = [
  { name: "NodeHttpClient.layerUndici", on: ["node"] },
  { name: "NodeHttpClient.layerNodeHttp", on: ["node"] },
  { name: "FetchHttpClient.layer" },
  { name: "NodeSocket.layerWebSocketConstructor", on: ["node"] },
  { name: "BunSocket.layerWebSocketConstructor", on: ["bun"] },
  { name: "Socket.layerWebSocketConstructorGlobal" },
  { name: "NodeServices.layer", on: ["node"] },
  { name: "BunServices.layer", on: ["bun"] },
  {
    name: "NodeHttpServer.layer",
    on: ["node"],
    args: "createServer, { port: 8188 }",
    uses: [{ name: "createServer", from: "node:http" }]
  },
  { name: "BunHttpServer.layer", on: ["bun"], args: "{ port: 8188 }" },
  { name: "KeyValueStore.layerStorage", on: ["browser"], args: "() => localStorage" },
  { name: "KeyValueStore.layerFileSystem", on: ["node", "bun"], args: `"prompts"` },
  { name: "KeyValueStore.layerMemory" },
  { name: "Reactivity.layer" }
]

interface Options {
  readonly entries: ReadonlyArray<Entry>
  readonly providers: ReadonlyArray<Provider>
  readonly known: KnownNames
}

export const readLayers = ({ entries, known, providers }: Options) => {
  const own = Array.flatMap(entries, ({ channels, docs, kind, module, name, takes, to }): ReadonlyArray<Giver> => {
    if (kind !== "layer" || Option.isNone(channels) || !Predicate.isTagged(channels.value, "Layer")) {
      return []
    }
    const { fails, gives, needs } = channels.value
    const title = `${module.name}.${name}`
    const given: Partial<Asked> =
      takes.length === 0
        ? {}
        : Array.every(takes, ({ optional }) => optional === true)
          ? { args: "" }
          : // One that is new has no words of its own here yet.
            Option.getOrElse(Record.get(asked, title), () => ({ args: "\u{2026}" }))
    return [
      {
        to,
        name: title,
        from: module.from,
        says: brief(firstSentence(docs)),
        gives: gives.names,
        needs: needs.names,
        fails: fails.names,
        ...given
      }
    ]
  })
  const others = Array.flatMap(platformLayers, ({ name, ...each }): ReadonlyArray<Giver> =>
    Option.toArray(
      Option.flatMap(
        Array.findFirst(providers, ({ to }) => known.named(to).name === name),
        ({ fails, gives, needs, to }) =>
          Option.map(known.known(to), ({ from, says }) => ({
            to,
            name,
            from,
            says,
            gives: gives.names,
            needs: needs.names,
            fails: fails.names,
            ...each
          }))
      )
    )
  )
  const givers = Array.filter([...own, ...others], ({ gives }) => gives.length > 0)
  const doers = Array.filter(own, ({ gives }) => gives.length === 0)

  const nameOf = new Map(Array.map(givers, ({ name, to }) => [to, name] as const))
  const services = Array.map(
    // What the library's layers give, and then what those need besides.
    Array.dedupe([
      ...Array.flatMap(own, ({ gives }) => gives),
      ...Array.flatMap(own, ({ gives, needs }) => (gives.length > 0 ? needs : []))
    ]),
    (service): Provided => {
      const { from, name, says } = Option.getOrElse(known.known(service), () => ({
        ...known.named(service),
        from: "",
        says: []
      }))
      return {
        to: service,
        name,
        from,
        says,
        isOwn: Array.some(own, ({ gives }) => Array.contains(gives, service)),
        by: Array.appendAll(
          Array.flatMap(known.giving(service), (to) =>
            String.startsWith(to, "/reference/") ? Option.toArray(Option.fromNullishOr(nameOf.get(to))) : []
          ),
          Array.flatMap(others, ({ gives, name: giver }) => (Array.contains(gives, service) ? [giver] : []))
        )
      }
    }
  )

  return { givers, services, doers }
}

/** A layer on Node with all that it needs, or for a service the page that has it with each of its layers. */
export const makeTogether =
  (data: Givers) =>
  ({ kind, to }: Entry): Export["together"] => {
    const service = Array.findFirst(data.services, (each) => each.to === to)
    if (Option.isSome(service)) {
      return { href: DocsRoute.Layers.href({ search: { for: service.value.name } }) }
    }
    const giver = Array.findFirst(data.givers, (each) => kind === "layer" && each.to === to)
    return Option.getOrUndefined(
      Option.gen(function* () {
        const { gives, name, needs } = yield* giver
        const given = yield* Array.findFirst(data.services, (each) => Array.contains(gives, each.to))
        const plan = planOf(data, { needs: [given.to], on: "node", chosen: [name] })
        return {
          href: DocsRoute.Layers.href({ search: { for: given.name, with: name } }),
          ...(needs.length > 0 && { code: codeOf(plan, "node") })
        }
      })
    )
  }

export const layersOf = Effect.fnUntraced(function* (
  { doers, givers, services }: ReturnType<typeof readLayers>,
  known: KnownNames
) {
  const data = { givers, services }
  const client = Array.findFirst(services, ({ name }) => name === "ComfyClient")
  const plan = planOf(data, { needs: Array.map(Option.toArray(client), ({ to }) => to), on: "node", chosen: [] })
  const names = [
    ...Array.map(services, ({ to }) => to),
    ...Array.flatMap([...givers, ...doers], ({ fails, needs }) => [...fails, ...needs])
  ]
  return {
    ...data,
    doers,
    names: Record.fromEntries(
      Array.flatMap(Array.dedupe(names), (to) =>
        Option.toArray(Option.map(known.known(to), (each) => [to, each] as const))
      )
    ),
    drawings: yield* drawForms(plan, (service) => known.named(service).name)
  } satisfies LayersData
})
