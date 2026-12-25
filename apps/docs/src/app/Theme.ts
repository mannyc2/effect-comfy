/** Light or dark: what the system says, or what someone chose for this site. */
import { Effect, Layer, Option, Schema } from "effect"
import { KeyValueStore } from "effect/persistence"
import { Atom, AtomRegistry } from "effect/reactivity"
import { Command, UiAtom } from "effect/ui"

export const ThemeId = Schema.Literals(["system", "light", "dark"])
export type ThemeId = typeof ThemeId.Type

const themeAtom = Atom.make<ThemeId>("system").pipe(Atom.keepAlive)
export const Theme = UiAtom.share(themeAtom, { name: "Theme", schema: ThemeId })

/** `index.html` reads this and sets the same attribute, for a page to have its colors before anything is drawn. */
export const themeKey = "docs/theme"

/** `tokens.css` has the colors of each scheme. */
const paint = (theme: ThemeId) =>
  Effect.sync(() => {
    const { documentElement: page } = document
    if (theme === "system") page.removeAttribute("data-scheme")
    else page.setAttribute("data-scheme", theme)
  })

export class ChooseTheme extends Command.Service<ChooseTheme>()("docs/ChooseTheme", { args: { theme: ThemeId } }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry
      const store = yield* KeyValueStore.KeyValueStore
      return ({ theme }) =>
        Effect.sync(() => registry.set(themeAtom, theme)).pipe(
          Effect.andThen(paint(theme)),
          // A browser can refuse to keep anything. The choice still holds for this visit.
          Effect.andThen(Effect.ignore(store.set(themeKey, theme)))
        )
    })
  )
}

/** Says which one the last visit chose. The page has its colors already. */
export class RecallTheme extends Command.Service<RecallTheme>()("docs/RecallTheme") {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry
      const store = yield* KeyValueStore.KeyValueStore
      return () =>
        Effect.gen(function* () {
          const kept = yield* store.get(themeKey)
          const theme = Schema.decodeUnknownOption(ThemeId)(kept)
          if (Option.isSome(theme)) registry.set(themeAtom, theme.value)
        }).pipe(
          // Every page starts with this, and none may stop because of it.
          Effect.ignoreCause
        )
    })
  )
}

export const layer = Layer.mergeAll(ChooseTheme.layer, RecallTheme.layer)
