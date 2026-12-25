/**
 * The cable between two devices. It hangs from its ports, its plug can be
 * drawn out and put back in, and what goes over it can be seen: a message on
 * its way is a light in the cable, and one that gets lost falls out of the end.
 *
 * The ports are the elements with a `data-port` in the same `data-stage`. Each
 * says in its style which way it leads out: `--out: right`, `left` or `down`.
 */
import { Effect, Queue, Schema, Stream, Array, String } from "effect"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Hanging, type Hold, type Point } from "./hanging.ts"

const Args = {
  isIn: Schema.Boolean,
  /** How many messages went each way, and how many got lost on their way, so far. */
  asked: Schema.Int,
  told: Schema.Int,
  lost: Schema.Int,
  knocked: Schema.Int
}
type Args = Schema.Struct.Type<typeof Args>

const points = 26
/** From where its plug meets the port to the end of its body. */
const body = 25
const comesOutAfter = 18
const goesInWithin = 26
const travels = 520
const falls = 620
const goesBackIn = 380

const outward: ReadonlyMap<string, Point> = new Map([
  ["right", { x: 1, y: 0 }],
  ["left", { x: -1, y: 0 }],
  ["down", { x: 0, y: 1 }]
])

/** A message in the cable, or one that fell out of it. */
type Light =
  | { readonly kind: "ask" | "tell"; readonly since: number }
  | { readonly kind: "fall"; readonly since: number; readonly from: Point; readonly aside: number }

const ease = (share: number): number => 1 - (1 - share) ** 3

const start = (svg: SVGSVGElement, first: Args, report: (isIn: boolean) => void) => {
  const stage = svg.closest<HTMLElement>("[data-stage]") ?? svg
  const [shade, cable, plug, lights] = [
    svg.querySelector<SVGPathElement>(".rope-shade"),
    svg.querySelector<SVGPathElement>(".rope-cable"),
    svg.querySelector<SVGGElement>(".rope-plug"),
    svg.querySelector<SVGGElement>(".rope-lights")
  ]
  const still = matchMedia("(prefers-reduced-motion: reduce)")
  const quiet = new AbortController()
  const { signal } = quiet

  let args = first
  let hanging: Hanging | undefined
  let [near, far]: [Hold, Hold] = [
    { x: 0, y: 0, out: { x: 1, y: 0 } },
    { x: 0, y: 0, out: { x: -1, y: 0 } }
  ]
  let floor = 0
  let reach = 0
  /** Who has the plug: its port, a hand, nobody, or the way back into the port. */
  let has: "port" | "hand" | "nobody" | "way" = first.isIn ? "port" : "nobody"
  let hand: { pointer: number; at: Point; from: Point; isOut: boolean; hasLeft: boolean } | undefined
  let way: { from: Point; since: number } | undefined
  let going: ReadonlyArray<Light> = []
  let frame = 0
  let last = 0
  let calm = 0

  const portOf = (name: string): Hold => {
    const port = stage.querySelector<HTMLElement>(`[data-port="${name}"]`)
    const [box, all] = [port?.getBoundingClientRect() ?? new DOMRect(), svg.getBoundingClientRect()]
    const out = outward.get(port === null ? "" : String.trim(getComputedStyle(port).getPropertyValue("--out"))) ?? {
      x: 1,
      y: 0
    }
    return {
      x: box.x - all.x + box.width / 2 + (out.x * box.width) / 2,
      y: box.y - all.y + box.height / 2 + (out.y * box.height) / 2,
      out
    }
  }
  /** Where the cable ends, behind the plug that is in the port. */
  const inPort = (): Hold => ({ x: far.x + far.out.x * body, y: far.y + far.out.y * body, out: far.out })

  const measure = (): void => {
    near = portOf("near")
    far = portOf("far")
    const end = inPort()
    const distance = Math.hypot(end.x - near.x, end.y - near.y)
    const hangs = near.out.y > 0
    floor = svg.clientHeight - 5
    reach = hangs ? Math.max(distance * 1.35, distance + 90) : distance * 1.16 + 34
    hanging ??= new Hanging(points, near, end)
    hanging.length = reach
  }

  /** Where the end of the cable is held now, if it is. */
  const held = (time: number): Hold | undefined => {
    if (has === "port") {
      return inPort()
    }
    if (has === "way" && way !== undefined) {
      const share = ease(Math.min(1, (time - way.since) / goesBackIn))
      const to = inPort()
      // It comes to the port from the front.
      const ahead = (1 - share) * 60
      return {
        x: way.from.x + (to.x + far.out.x * ahead - way.from.x) * share,
        y: way.from.y + (to.y + far.out.y * ahead - way.from.y) * share,
        out: far.out
      }
    }
    if (has === "hand" && hand !== undefined) {
      const [dx, dy] = [hand.at.x - near.x, hand.at.y - near.y]
      const away = Math.hypot(dx, dy)
      const share = away > reach * 0.98 ? (reach * 0.98) / away : 1
      const at = { x: near.x + dx * share, y: Math.min(floor, near.y + dy * share) }
      const heading = hanging?.heading ?? 0
      return { ...at, out: { x: -Math.cos(heading), y: -Math.sin(heading) } }
    }
    return undefined
  }

  const draw = (time: number): void => {
    if (hanging === undefined) {
      return
    }
    const { path } = hanging
    shade?.setAttribute("d", path)
    cable?.setAttribute("d", path)
    const end = hanging.along(1)
    const isPut = has === "port" || has === "way"
    const angle = isPut ? Math.atan2(-far.out.y, -far.out.x) : hanging.heading
    plug?.setAttribute(
      "transform",
      `translate(${end.x.toFixed(1)} ${end.y.toFixed(1)}) rotate(${((angle * 180) / Math.PI).toFixed(1)})`
    )
    svg.dataset["plug"] = has
    going = Array.filter(going, ({ kind, since }) => time - since < (kind === "fall" ? falls : travels))
    lights?.replaceChildren(
      ...Array.map(going, (light) => {
        const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle")
        const share = Math.max(0, time - light.since) / (light.kind === "fall" ? falls : travels)
        const at =
          light.kind === "fall"
            ? { x: light.from.x + light.aside * share, y: light.from.y + 90 * share ** 2 }
            : (hanging?.along(light.kind === "ask" ? share : 1 - share) ?? near)
        dot.setAttribute("cx", at.x.toFixed(1))
        dot.setAttribute("cy", at.y.toFixed(1))
        dot.setAttribute("r", light.kind === "fall" ? "3" : "2.6")
        dot.setAttribute("class", light.kind === "fall" ? "is-lost" : "")
        dot.style.opacity = light.kind === "fall" ? `${1 - share ** 2}` : "1"
        return dot
      })
    )
  }

  const tick = (time: number): void => {
    frame = 0
    if (hanging === undefined) {
      return
    }
    const seconds = Math.min(0.05, Math.max(0.004, (time - last) / 1000))
    last = time
    if (has === "way" && way !== undefined && time - way.since >= goesBackIn) {
      has = "port"
      way = undefined
    }
    for (const light of going) {
      // What the program asks while the cable is out gets as far as the plug.
      if (light.kind === "ask" && has !== "port" && has !== "way" && time - light.since > travels - 20) {
        going = [
          ...Array.filter(going, (each) => each !== light),
          { kind: "fall", since: time, from: hanging.along(1), aside: 14 }
        ]
      }
    }
    const speed = hanging.advance(seconds, near, held(time), floor)
    draw(time)
    calm = speed < 6 && has !== "hand" && has !== "way" && going.length === 0 ? calm + 1 : 0
    if (calm < 12) {
      wake()
    }
  }
  const wake = (): void => {
    if (frame === 0) {
      frame = requestAnimationFrame((time) => tick(time))
    }
  }
  const rouse = (): void => {
    calm = 0
    if (frame === 0) {
      last = performance.now()
    }
    if (still.matches) {
      settle()
    } else {
      wake()
    }
  }
  /** Shows how it hangs in the end. */
  const settle = (): void => {
    if (has === "way") {
      has = "port"
    }
    hanging?.advance(4, near, held(performance.now()), floor)
    going = []
    draw(performance.now())
  }

  const pull = (push: Point): void => {
    has = "nobody"
    hanging?.push(push)
    rouse()
  }
  const plugIn = (): void => {
    way = { from: hanging?.along(1) ?? near, since: performance.now() }
    has = "way"
    rouse()
  }

  const at = (event: PointerEvent): Point => {
    const box = svg.getBoundingClientRect()
    return { x: event.clientX - box.x, y: event.clientY - box.y }
  }
  plug?.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0 || hanging === undefined) {
        return
      }
      const pointer = at(event)
      hand = { pointer: event.pointerId, at: hanging.along(1), from: pointer, isOut: has !== "port", hasLeft: false }
      plug.setPointerCapture(event.pointerId)
      if (hand.isOut) {
        has = "hand"
      }
      rouse()
      event.preventDefault()
    },
    { signal }
  )
  plug?.addEventListener(
    "pointermove",
    (event) => {
      if (hand === undefined || event.pointerId !== hand.pointer) {
        return
      }
      const pointer = at(event)
      hand.at = pointer
      if (!hand.isOut) {
        // It sits tight until someone means it.
        if (Math.hypot(pointer.x - hand.from.x, pointer.y - hand.from.y) < comesOutAfter) {
          return
        }
        hand.isOut = true
        has = "hand"
        report(false)
      }
      const port = inPort()
      const distance = Math.hypot(pointer.x - port.x, pointer.y - port.y)
      hand.hasLeft ||= distance > goesInWithin * 1.8
      if (hand.hasLeft && distance < goesInWithin) {
        plug.releasePointerCapture(event.pointerId)
        hand = undefined
        plugIn()
        report(true)
        return
      }
      rouse()
    },
    { signal }
  )
  const release = (event: PointerEvent): void => {
    if (hand?.pointer === event.pointerId) {
      const { isOut } = hand
      hand = undefined
      if (isOut) {
        has = "nobody"
        rouse()
      }
    }
  }
  plug?.addEventListener("pointerup", (event) => release(event), { signal })
  plug?.addEventListener("pointercancel", (event) => release(event), { signal })
  still.addEventListener("change", () => rouse(), { signal })

  const resized = new ResizeObserver(() => {
    measure()
    settle()
  })
  resized.observe(stage)

  return {
    follow: (next: Args): void => {
      const now = performance.now()
      const isOut = has === "nobody" || has === "hand"
      if (next.isIn !== args.isIn && next.isIn === isOut) {
        if (next.isIn) {
          plugIn()
        } else {
          pull({ x: far.out.x * 90, y: far.out.y * 60 - 90 })
        }
      }
      const news: ReadonlyArray<Light> = still.matches
        ? []
        : [
            ...(next.asked > args.asked || next.knocked > args.knocked ? [{ kind: "ask", since: now } as const] : []),
            ...(next.told > args.told ? [{ kind: "tell", since: now } as const] : []),
            // ComfyUI talks on into its empty port.
            ...(next.lost > args.lost
              ? [{ kind: "fall", since: now, from: { x: far.x, y: far.y }, aside: far.out.x * 26 } as const]
              : [])
          ]
      args = next
      if (news.length > 0) {
        going = [...going, ...news]
        rouse()
      }
    },
    close: (): void => {
      quiet.abort()
      resized.disconnect()
      cancelAnimationFrame(frame)
    }
  }
}

/** Reports whether the plug is in, each time a hand changes it. */
const HangCable = Mount.makeStream("HangCable", { args: Args }, (svg: SVGSVGElement, args, changes) =>
  Stream.callback<{ readonly isIn: boolean }>((queue) =>
    Effect.gen(function* () {
      const cable = yield* Effect.acquireRelease(
        Effect.sync(() => start(svg, args, (isIn) => Queue.offerUnsafe(queue, { isIn }))),
        (each) => Effect.sync(() => each.close())
      )
      yield* Effect.forkScoped(Stream.runForEach(changes, (next) => Effect.sync(() => cable.follow(next))))
    })
  )
)

export const Rope = <M>(h: Html.H<M>, options: Args & { readonly onMoved: (isIn: boolean) => M }) => {
  const { onMoved, ...args } = options
  return h.svg
    .class("rope")
    .attr("aria-hidden", "true")
    .onMount(HangCable(args).pipe(Mount.map(({ isIn }) => onMoved(isIn))))
    .children(
      h.path.class("rope-shade"),
      h.path.class("rope-cable"),
      h.g.class("rope-lights"),
      h.g
        .class("rope-plug")
        .children(
          h.rect.class("rope-prong").attrs({ x: "22", y: "-5.5", width: "12", height: "3", rx: "1" }),
          h.rect.class("rope-prong").attrs({ x: "22", y: "2.5", width: "12", height: "3", rx: "1" }),
          h.rect.class("rope-neck").attrs({ x: "-5", y: "-4.5", width: "9", height: "9", rx: "2.5" }),
          h.rect.class("rope-body").attrs({ x: "1", y: "-9.5", width: `${body - 1}`, height: "19", rx: "5" }),
          h.circle.class("rope-grip").attrs({ cx: "12", cy: "0", r: "27" })
        )
    )
}
