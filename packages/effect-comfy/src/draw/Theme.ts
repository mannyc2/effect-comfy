/**
 * The colors a workflow is drawn in.
 *
 * `dark` and `light` are ComfyUI's two themes. `fromFile` reads any other from
 * the JSON that ComfyUI's Settings > Appearance exports and imports, which is
 * how its community shares themes, and fills in what the file leaves out the
 * way the editor does.
 *
 * Everything here is pure.
 *
 * @since 0.0.5
 */
import * as Color from "@effect-diagram/scene/Color"
import { Effect, Option, Predicate, Record, Schema } from "effect"
import { decodeNumber } from "./internal/saved.ts"
import * as Tiles from "./internal/tile.ts"

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * What repeats over the canvas, such as its lines: a square of `size` units, and
 * the shapes on it, each a color and SVG path data in the square's units.
 *
 * @since 0.0.5
 * @category models
 */
export interface Tile {
  readonly size: number
  readonly shapes: ReadonlyArray<{ readonly color: string; readonly path: string }>
}

/**
 * What the classic look draws with.
 *
 * @since 0.0.5
 * @category models
 */
export interface Classic {
  readonly title: string
  readonly text: string
  readonly bar: string
  readonly body: string
  readonly dot: string
  readonly shadow: string
  readonly widget: string
  readonly outline: string
  readonly value: string
  readonly label: string
  readonly disabled: string
  readonly input: string
  readonly inputText: string
  readonly markdownLink: string
  readonly badge: string
  readonly badgeText: string
}

/**
 * What Nodes 2.0 draws with, and the classic look its notes. `text` is for
 * titles and labels, `value` for what a widget holds, and `icon` for what
 * matters less than either. `panel` is the page the nodes are on and `raised` a
 * button pressed on it, `rule` a line, `edge` the one around a color, `code`
 * what is behind code in a note, `failed` what is around a node that failed,
 * and `radius` that of a node's corners.
 *
 * @since 0.0.5
 * @category models
 */
export interface Nodes2 {
  readonly header: string
  readonly body: string
  readonly text: string
  readonly value: string
  readonly icon: string
  readonly widget: string
  readonly panel: string
  readonly raised: string
  readonly rule: string
  readonly edge: string
  readonly code: string
  readonly accent: string
  readonly failed: string
  readonly shadow: string
  readonly radius: number
}

/**
 * A theme. `slots` holds the color of each socket type, and `link` that of a
 * type it does not name. `lighten` is how much lighter, from 0 to 1, the editor
 * draws the colors a workflow gives its nodes, which are picked for dark
 * themes.
 *
 * @since 0.0.5
 * @category models
 */
export interface Theme {
  readonly name: string
  readonly light: boolean
  readonly canvas: string
  readonly tile: Option.Option<Tile>
  readonly slots: Readonly<Record<string, string>>
  readonly link: string
  readonly lighten: number
  readonly classic: Classic
  readonly nodes2: Nodes2
}

// -----------------------------------------------------------------------------
// ComfyUI's themes
// -----------------------------------------------------------------------------

// The canvas under the tile.
const clear = { dark: "#141414", light: "#d3d3d3" }

/**
 * ComfyUI's dark theme, its default.
 *
 * @since 0.0.5
 * @category themes
 */
export const dark: Theme = {
  name: "Dark",
  light: false,
  ...Tiles.laidOver(clear.dark, Tiles.dark),
  slots: {
    CLIP: "#ffd500",
    CLIP_VISION: "#a8dadc",
    CLIP_VISION_OUTPUT: "#ad7452",
    CONDITIONING: "#ffa931",
    CONTROL_NET: "#6ee7b7",
    GUIDER: "#66ffff",
    IMAGE: "#64b5f6",
    LATENT: "#ff9cf9",
    MASK: "#81c784",
    MODEL: "#b39ddb",
    NOISE: "#b0b0b0",
    SAMPLER: "#ecb4b4",
    SIGMAS: "#cdffcd",
    STYLE_MODEL: "#c2ffae",
    TAESD: "#dcc274",
    VAE: "#ff6e6e"
  },
  link: "#99aa99",
  lighten: 0,
  classic: {
    title: "#999999",
    text: "#aaaaaa",
    bar: "#333333",
    body: "#353535",
    dot: "#666666",
    shadow: "rgba(0,0,0,0.5)",
    widget: "#222222",
    outline: "#666666",
    value: "#dddddd",
    label: "#999999",
    disabled: "#666666",
    input: "#222222",
    inputText: "#dddddd",
    markdownLink: "#9e9eff",
    badge: "#0f1f0f",
    badgeText: "#ffffff"
  },
  nodes2: {
    header: "#202121",
    body: "#262729",
    text: "#a0a0a0",
    value: "#ffffff",
    icon: "#8a8a8a",
    widget: "#313235",
    panel: "#171718",
    raised: "#3c3d42",
    rule: "#494a50",
    edge: "#55565e",
    code: "#262729",
    accent: "#0b8ce9",
    failed: "#b33a3a",
    shadow: "rgba(0,0,0,0.4)",
    radius: 12
  }
}

/**
 * ComfyUI's light theme.
 *
 * @since 0.0.5
 * @category themes
 */
export const light: Theme = {
  name: "Light",
  light: true,
  ...Tiles.laidOver(clear.light, Tiles.light),
  slots: {
    CLIP: "#ffa726",
    CLIP_VISION: "#5c6bc0",
    CLIP_VISION_OUTPUT: "#8d6e63",
    CONDITIONING: "#ef5350",
    CONTROL_NET: "#66bb6a",
    GUIDER: "#66ffff",
    IMAGE: "#42a5f5",
    LATENT: "#ab47bc",
    MASK: "#9ccc65",
    MODEL: "#7e57c2",
    NOISE: "#b0b0b0",
    SAMPLER: "#ecb4b4",
    SIGMAS: "#cdffcd",
    STYLE_MODEL: "#d4e157",
    TAESD: "#dcc274",
    VAE: "#ff7043"
  },
  link: "#4caf50",
  lighten: 0.5,
  classic: {
    title: "#222222",
    text: "#444444",
    bar: "#f7f7f7",
    body: "#f5f5f5",
    dot: "#cccccc",
    shadow: "rgba(0,0,0,0.1)",
    widget: "#d4d4d4",
    outline: "#999999",
    value: "#222222",
    label: "#555555",
    disabled: "#999999",
    input: "#c9c9c9",
    inputText: "#222222",
    markdownLink: "#0000ee",
    badge: "#ffffff",
    badgeText: "#000000"
  },
  nodes2: {
    header: "#e9e9e9",
    body: "#ffffff",
    text: "#606060",
    value: "#171718",
    icon: "#494a50",
    widget: "#e1e1e1",
    panel: "#ffffff",
    raised: "#d9d9d9",
    rule: "#b4b4b4",
    edge: "#b4b4b4",
    code: "#e9e9e9",
    accent: "#31b9f4",
    failed: "#f75951",
    shadow: "rgba(0,0,0,0.15)",
    radius: 12
  }
}

// -----------------------------------------------------------------------------
// Theme files
// -----------------------------------------------------------------------------

const Colors = Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)))

// A theme as ComfyUI exports and imports it, with the parts a drawing needs.
// Each value is a CSS color; those that are not are read as left out.
const ThemeFile = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  light_theme: Schema.optional(Schema.Boolean),
  canvas_background_mode: Schema.optional(Schema.String),
  colors: Schema.Struct({
    node_slot: Colors,
    litegraph_base: Colors,
    comfy_base: Colors,
    theme: Colors
  })
})

/**
 * The value is not a ComfyUI theme.
 *
 * @since 0.0.5
 * @category errors
 */
export class ThemeInvalid extends Schema.TaggedError<ThemeInvalid, { readonly brand: unique symbol }>()(
  "ThemeInvalid",
  { reason: Schema.String }
) {
  /**
   * @since 0.0.5
   */
  override get message(): string {
    return `This is not a ComfyUI theme (Settings > Appearance exports one): ${this.reason}`
  }
}

const decodeThemeFile = Schema.decodeUnknownEffect(ThemeFile)

type Values = Readonly<Record<string, unknown>> | null | undefined

const isColor = (value: unknown): value is string => Predicate.isString(value) && Option.isSome(Color.rgba(value))

// The first of these keys that holds a color.
const color =
  (values: Values) =>
  (...keys: ReadonlyArray<string>): string | undefined => {
    for (const key of keys) {
      const value = Option.getOrUndefined(Record.get(values ?? {}, key))
      if (isColor(value)) {
        return value
      }
    }
    return undefined
  }

// A length in pixels, which is how a theme gives the radius of a node.
const pixels = (value: unknown): Option.Option<number> =>
  Option.flatMap(
    Option.liftPredicate(value, (each) => Predicate.isString(each)),
    (text) =>
      Option.flatMap(Option.fromNullishOr(/^(\d+(?:\.\d+)?)px$/.exec(text)), ([, count]) => decodeNumber(Number(count)))
  )

// The colors of Nodes 2.0 that a theme does not set come from those of the
// classic look and the page around it, the way `resolveTheme.ts` has it.
const pageDefaults = {
  dark: { surface: "#171718", ink: "#ffffff", quiet: "#999999", contrast: "#ffffff" },
  light: { surface: "#ffffff", ink: "#222222", quiet: "#444444", contrast: "#000000" }
}

// The canvas of a theme: its color under the picture it repeats, which is `own`
// when it names none. A picture that is not in the file, or that covers the
// page instead of repeating, is left out.
const backgroundOf = ({
  covers,
  image,
  own,
  under
}: {
  readonly covers: boolean
  readonly image: unknown
  readonly own: Tiles.Picture
  readonly under: string
}): Effect.Effect<Tiles.Background> =>
  Effect.map(
    covers ? Effect.succeedNone : Predicate.isString(image) ? Tiles.read(image, own) : Effect.succeedSome(own),
    (read) =>
      Option.match(read, {
        onNone: () => ({ canvas: under, tile: Option.none() }),
        onSome: (picture) => Tiles.laidOver(under, picture)
      })
  )

/**
 * A theme from the JSON ComfyUI exports. What the file leaves out comes from
 * `dark`, or `light` for a light theme, and the colors of Nodes 2.0, which
 * older themes do not have, from the ones they do. The picture behind the
 * canvas is drawn when the file holds it as a PNG tile; ComfyUI keeps some of
 * them on its server, and those are left out.
 *
 * **Example** (Reading a theme that sets a few colors)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Theme } from "effect-comfy/draw"
 *
 * const file = { id: "mine", name: "Mine", colors: { litegraph_base: { NODE_DEFAULT_BGCOLOR: "#102030" } } }
 * const theme = Effect.runSync(Theme.fromFile(file))
 *
 * theme.classic.body // => "#102030"
 * theme.nodes2.body // => "#102030"
 * theme.classic.bar // => "#333333"
 * ```
 *
 * @since 0.0.5
 * @category decoding
 */
export const fromFile = Effect.fnUntraced(function* (file: unknown): Effect.fn.Return<Theme, ThemeInvalid> {
  const { canvas_background_mode, colors, id, light_theme, name } = yield* Effect.mapError(
    decodeThemeFile(file),
    (error) => new ThemeInvalid({ reason: error.message })
  )
  const base = light_theme === true ? light : dark
  const defaults = light_theme === true ? pageDefaults.light : pageDefaults.dark
  const canvas = color(colors.litegraph_base)
  const page = color(colors.comfy_base)
  const token = color(colors.theme)
  const background = yield* backgroundOf({
    under: canvas("CLEAR_BACKGROUND_COLOR") ?? (base.light ? clear.light : clear.dark),
    image: Option.getOrUndefined(Record.get(colors.litegraph_base ?? {}, "BACKGROUND_IMAGE")),
    covers: canvas_background_mode === "cover",
    own: base.light ? Tiles.light : Tiles.dark
  })
  const classic: Classic = {
    title: canvas("NODE_TITLE_COLOR") ?? base.classic.title,
    text: canvas("NODE_TEXT_COLOR") ?? base.classic.text,
    bar: canvas("NODE_DEFAULT_COLOR") ?? base.classic.bar,
    body: canvas("NODE_DEFAULT_BGCOLOR") ?? base.classic.body,
    dot: canvas("NODE_DEFAULT_BOXCOLOR") ?? base.classic.dot,
    shadow: canvas("DEFAULT_SHADOW_COLOR") ?? base.classic.shadow,
    widget: canvas("WIDGET_BGCOLOR") ?? base.classic.widget,
    outline: canvas("WIDGET_OUTLINE_COLOR") ?? base.classic.outline,
    value: canvas("WIDGET_TEXT_COLOR") ?? base.classic.value,
    label: canvas("WIDGET_SECONDARY_TEXT_COLOR") ?? base.classic.label,
    disabled: canvas("WIDGET_DISABLED_TEXT_COLOR") ?? base.classic.disabled,
    input: page("comfy-input-bg") ?? base.classic.input,
    inputText: page("input-text") ?? base.classic.inputText,
    markdownLink: base.classic.markdownLink,
    badge: canvas("BADGE_BG_COLOR") ?? base.classic.badge,
    badgeText: canvas("BADGE_FG_COLOR") ?? base.classic.badgeText
  }
  // ComfyUI's own two keep the colors of Nodes 2.0 whatever the rest says.
  const isOwn = id === "dark" || id === "light"
  const surface = page("interface-panel-surface", "comfy-menu-bg") ?? defaults.surface
  // Mixes `share` of the contrast color over `surface`, as CSS mixes in sRGB.
  const raised = (share: number): string => Color.over(page("contrast-mix-color") ?? defaults.contrast, surface, share)
  const nodes2: Nodes2 = isOwn
    ? base.nodes2
    : {
        header: classic.bar,
        body: classic.body,
        text: classic.text,
        value: page("fg-color") ?? defaults.ink,
        icon: page("descrip-text") ?? defaults.quiet,
        widget: classic.widget,
        panel: surface,
        raised: page("interface-panel-selected-surface") ?? raised(0.125),
        rule: page("interface-stroke") ?? raised(0.245),
        edge: classic.outline,
        code: classic.bar,
        accent: base.nodes2.accent,
        failed: base.nodes2.failed,
        shadow: base.nodes2.shadow,
        radius: base.nodes2.radius
      }
  return {
    name: name ?? id,
    light: base.light,
    ...background,
    slots: {
      ...base.slots,
      ...Record.filter(colors.node_slot ?? {}, (value): value is string => isColor(value))
    },
    link: canvas("LINK_COLOR") ?? base.link,
    lighten: Option.getOrElse(
      Option.flatMap(Record.get(colors.litegraph_base ?? {}, "NODE_LIGHTNESS"), (value) => decodeNumber(value)),
      () => base.lighten
    ),
    classic,
    nodes2: {
      header: token("node-header") ?? nodes2.header,
      body: token("node") ?? nodes2.body,
      text: token("node-foreground") ?? nodes2.text,
      value: token("foreground") ?? nodes2.value,
      icon: token("muted-foreground") ?? nodes2.icon,
      widget: token("input") ?? nodes2.widget,
      panel: token("background") ?? nodes2.panel,
      raised: token("muted") ?? nodes2.raised,
      rule: token("border") ?? nodes2.rule,
      edge: token("node-border") ?? nodes2.edge,
      code: token("secondary") ?? nodes2.code,
      accent: token("primary") ?? nodes2.accent,
      failed: token("destructive") ?? nodes2.failed,
      shadow: token("shadow-color") ?? nodes2.shadow,
      radius: Option.getOrElse(
        Option.flatMap(Record.get(colors.theme ?? {}, "node-radius"), (value) => pixels(value)),
        () => nodes2.radius
      )
    }
  }
})
