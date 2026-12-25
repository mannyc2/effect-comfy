/**
 * What there is to know of the value that someone chose, under its line: what
 * it may be, what others set it to, what it does to a run, and a way to set it.
 */
import { Array, Number, Option, Order, String, Predicate } from "effect"
import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import type { Usage } from "../data/Collection.ts"
import type { Input, Key, Setting, Value } from "../data/Doc.ts"
import type { ModelFile } from "../data/RecipePage.ts"
import type { Finding } from "../describe/findings.ts"
import { short, spoken } from "../data/Time.ts"
import { type Bar, Bars } from "../ui/Bars.ts"
import { Button } from "../ui/Button.ts"
import { Choice } from "../ui/Choice.ts"
import { NumberBox } from "../ui/NumberBox.ts"
import { OnOff } from "../ui/OnOff.ts"
import { Pick } from "../ui/Pick.ts"
import { TextBox } from "../ui/TextBox.ts"
import { hostOf } from "./hostOf.ts"
import { Remark } from "./Remark.ts"

/** What feeds an input, for one that has no value of its own. */
export interface Feed {
  readonly key: Key["node"]
  readonly title: string
  readonly type: string
}

export interface About {
  readonly input: Input
  /** What it is set to now. */
  readonly value: Option.Option<Value>
  /** What the recipe has, where that is something else. */
  readonly before: Option.Option<Value>
  readonly setting: Option.Option<Setting>
  readonly usage: Option.Option<Usage>
  readonly file: Option.Option<ModelFile>
  readonly feed: Option.Option<Feed>
  /** How long a run takes with a value in its place. */
  readonly secondsWith: (value: Value) => number
  /** What there is to say of the value that it has now. */
  readonly remarks: ReadonlyArray<Finding>
}

/** The card, to go to when a button in it goes away. */
export const CardRef = Html.ref("ValueCard", "div")

export interface Actions<M> {
  readonly onSet: (value: Value) => M
  readonly onSetAll: (values: NonNullable<Finding["fix"]>["values"]) => M
  /** Puts back what the recipe has. */
  readonly onReset: M
  /** Another seed. */
  readonly onRoll: M
  /** Someone is done with this value. */
  readonly onLeave: M
  readonly onGo: (node: string) => M
}

const isNumber = (value: Value): value is number => Predicate.isNumber(value)
const byValue = Order.mapInput(Number.Order, ({ value }: Bar) => (isNumber(value) ? value : 0))

/** The values used most, with the one that is set and the one that was, and how long each takes if that differs. */
const barsOf = ({ before, secondsWith, usage, value }: About): ReadonlyArray<Bar> =>
  Option.match(usage, {
    onNone: () => [],
    onSome: ({ values }) => {
      const own = Array.getSomes([value, before])
      const areNumbers = Array.every(values, (each) => isNumber(each.value))
      const often = Array.take(values, areNumbers ? 8 : 6)
      const missing = Array.filter(own, (each) => !Array.some(often, ({ value: known }) => known === each))
      const all = [
        ...often,
        ...Array.map(Array.dedupe(missing), (each) => ({
          value: each,
          count: Option.match(
            Array.findFirst(values, ({ value: known }) => known === each),
            { onNone: () => 0, onSome: ({ count }) => count }
          )
        }))
      ]
      const seconds = Array.map(all, (each) => secondsWith(each.value))
      const isSame = Math.max(...seconds) < Math.min(...seconds) * 1.03
      const bars = Array.zipWith(all, seconds, (each, time): Bar => ({
        ...each,
        note: isSame ? undefined : short(time)
      }))
      return areNumbers ? Array.sort(bars, byValue) : bars
    }
  })

const isSeed = (key: string): boolean => /(?:^|_)seed$/.test(key)

// More than these are quicker to find by name.
const mostToSee = 12

const Editor = <M>(h: Html.H<M>, about: About, { onLeave, onRoll, onSet }: Actions<M>) => {
  const { input, setting } = about
  const { key } = input
  const value = Option.getOrUndefined(about.value)
  const { choices = [], max, min, step, type } = Option.getOrElse(setting, (): Setting => ({ key, type: input.type }))
  if (Predicate.isNumber(value) && choices.length === 0) {
    return [
      NumberBox(h, { name: key, value, min, max, step, onSet, onEscape: onLeave }),
      isSeed(key) && Button(h, { look: "quiet", small: true, icon: "dice", onPress: onRoll }).children("Another seed")
    ]
  }
  if (Predicate.isBoolean(value)) {
    return OnOff(h, { label: value ? "On" : "Off", name: key, on: value, onSet })
  }
  if (Predicate.isString(value) && choices.length === 0 && type !== "COMBO") {
    return TextBox(h, { name: key, value, onSet })
  }
  const shown = `${value ?? ""}`
  const props = {
    name: key,
    look: "field" as const,
    value: shown,
    options: Array.map(choices, (each) => ({ value: `${each}`, label: `${each}` }))
  }
  const onEmit = {
    Picked: ({ value: picked }: { readonly value: string }) =>
      onSet(
        Option.getOrElse(
          Array.findFirst(choices, (each) => `${each}` === picked),
          () => picked
        )
      )
  }
  return choices.length > mostToSee
    ? Pick(h, { key: `pick-${key}`, props, onEmit })
    : choices.length > 1 && Choice(h, { key: `choice-${key}`, props: { ...props, shown }, onEmit })
}

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`)

const Wired = <M>(h: Html.H<M>, { key, title, type }: Feed, { onGo }: Actions<M>) =>
  h.div
    .class("card-row")
    .children(
      h.p("It comes from ", h.span.class("wired").attr("data-wire", type).children(title), "."),
      Button(h, { look: "outline", small: true, onPress: onGo(key) }).children("Go there")
    )

export const ValueCard = <M, R>(
  h: Html.H<M>,
  about: About & {
    /** What went wrong with the value that was set last. */
    readonly trouble: View.Content<M, R> | false
  },
  actions: Actions<M>
) => {
  const { before, feed, file, input, remarks, secondsWith, setting, trouble, usage, value } = about
  const text = Option.flatMap(setting, ({ text: own }) => Option.fromUndefinedOr(own))
  const bars = barsOf(about)
  const now = Option.map(value, (each) => secondsWith(each))
  const was = Option.map(before, (each) => secondsWith(each))
  const isOther = Option.exists(Option.all([now, was]), ([one, other]) => Math.abs(one / other - 1) > 0.02)
  return h.div
    .ref(CardRef)
    .class("card")
    .attr("tabindex", "-1")
    .children(
      trouble,
      Option.getOrUndefined(Option.map(feed, (each) => Wired(h, each, actions))),
      Option.isNone(feed) &&
        h.div
          .class("card-row")
          .children(
            Editor(h, about, actions),
            Option.getOrUndefined(
              Option.map(before, (own) =>
                Button(h, { look: "quiet", small: true, icon: "undo", onPress: actions.onReset }).children(
                  Predicate.isString(own) && own.length > 24 ? "Back to what it was" : `Back to ${own}`
                )
              )
            )
          ),
      remarks.length > 0 &&
        h.div
          .class("remarks")
          .attr("role", "status")
          .children(Array.map(remarks, (each) => Remark(h, each, { onSetAll: actions.onSetAll }).key(each.id))),
      isOther &&
        h.p
          .class("card-effect")
          .children(
            `A run takes ${spoken(Option.getOrElse(now, () => 0))} now. It was ${spoken(Option.getOrElse(was, () => 0))}.`
          ),
      Option.isNone(feed) &&
        bars.length > 1 &&
        h.figure.class("card-usage").children(
          Bars(h, {
            name: `Set ${input.key}`,
            bars,
            value: Option.getOrUndefined(value),
            onPick: (picked) => actions.onSet(picked)
          }),
          h.figcaption.children(
            Option.match(usage, {
              onNone: () => "",
              onSome: ({ classType, values }) => {
                const all = Number.sumAll(Array.map(values, ({ count }) => count))
                const isTimed = Array.some(bars, ({ note }) => note !== undefined)
                return `What the ${all} ${classType} nodes of this collection are set to${
                  isTimed ? ", and how long a run takes with it" : ""
                }.`
              }
            })
          )
        ),
      Option.getOrUndefined(
        Option.map(file, ({ folder, url }) =>
          h.p(
            "It goes in ",
            h.code(folder === "" ? "models" : `models/${folder}`),
            ". ",
            url !== undefined && h.a.attr("href", url).children(`Get it from ${hostOf(url)}`)
          )
        )
      ),
      Option.getOrUndefined(
        Option.map(
          Option.filter(text, (own) => String.trim(own) !== ""),
          (own) => h.p.class("card-text").children(sentence(String.trim(own)))
        )
      )
    )
}
