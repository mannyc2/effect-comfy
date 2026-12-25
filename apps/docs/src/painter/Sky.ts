/** What a plan makes of the sky: sun, moon or planet, clouds, stars, and the weather. */
import { colors, hex, type Ink, mix } from "./Inks.ts"
import type { Block, Vec4 } from "./Layout.ts"
import { clamp, type Plan, several, vec } from "./Plan.ts"

const nothing: Vec4 = [0, 0, 0, 0]

/** How high the sun or the moon stands in the sky, and how steeply its light falls. */
const heights = { dawn: 0.24, day: 0.72, sunset: 0.2, dusk: 0.3, night: 0.62 }
const climbs = { dawn: 0.4, day: 0.5, sunset: 0.38, dusk: 0.4, night: 0.44 }

const orbOf = (plan: Plan) => {
  const { across, colorOf, d, dark, has, horizon, hour, land, mood, overcast, room, setting, sunX, top } = plan
  const planet = has("planet")
  const crescent = has("crescent")
  const moon = has("moon") || crescent
  const large = planet || moon
  const size = planet
    ? d.between("planet size", 0.14, 0.2)
    : moon
      ? d.between("big moon", 0.11, 0.17)
      : dark
        ? d.between("moon size", 0.045, 0.075)
        : d.between("sun size", 0.05, 0.085) * (has("sun") ? 1.35 : 1)
  // Another light has the sky to itself.
  const hidden = !large && (overcast || has("aurora") || has("galaxy") || has("rainbow"))
  // In a bottle it keeps clear of the neck.
  const within = setting === "within"
  const x = within ? sunX * 0.6 : clamp(sunX, -across / 2 + size * 0.9, across / 2 - size * 0.9)
  const y = large
    ? clamp(horizon + room * d.between("orb y", 0.5, 0.72) * (within ? 0.65 : 1), horizon + size, top - size * 0.8)
    : horizon + room * clamp(heights[hour] + d.between("sun y", -0.08, 0.12), 0.08, within ? 0.42 : 0.84)
  const own = colorOf(planet ? "planet" : crescent ? "crescent" : moon ? "moon" : "sun")
  const light: Ink = own
    ? mix(colors[own].ink, hex("#ffffff"), 0.25)
    : planet
      ? d.pick("planet ink", [hex("#f2b98a"), hex("#8fd0c8"), hex("#e8a0b4"), hex("#f0d59a")])
      : mood.sun
  const style = d.roll("light around the sun")
  const rays: Vec4 =
    hidden || (style < 0.42 && !has("sun"))
      ? nothing
      : dark || style < 0.7
        ? [1, d.between("ring", 0.4, 0.7), 0, 0]
        : [2, d.roll("ray turn"), Math.round(d.between("rays", 14, 24)), 0]
  return {
    sun: [x, y, hidden ? 0 : size, planet ? 4 : dark || moon ? 2 : 1],
    sunInk: vec(own && !large ? light : mood.sun),
    glowInk: vec(mix(mood.sky[3], mood.sun, dark ? 0.12 : 0.45), dark ? 3.6 : 2.6),
    rays,
    orb: [
      d.between("face", 0, 90),
      d.between("tilt", -0.5, 0.5),
      -Math.sign(x) * d.between("phase x", 0.2, 0.9),
      planet ? 0.62 : crescent ? -0.25 : d.between("phase", 1.1, 1.6)
    ],
    orbLight: vec(light),
    orbShade: vec(
      planet ? mix(light, mood.shade, 0.45) : mix(light, mood.sky[2], 0.42),
      d.chance("ringed", 0.72) ? 1 : 0
    ),
    skyShape: [
      Math.max(room * 0.92, 0.45),
      0.25,
      d.chance("cut sky", 0.3) && !hidden ? Math.round(d.between("cuts", 6, 10)) : 0,
      hidden ? 0 : dark ? 0.6 : 0.85
    ],
    // Dunes want a low light to show their shape.
    light: [Math.sign(x) * 0.87, climbs[hour] * (land === "desert" ? 0.55 : 1), 0.07, 0]
  } satisfies Partial<Block>
}

const cloudsOf = ({ across, bars, d, dark, has, horizon, mood, overcast, room, storm }: Plan) => {
  const clear = bars("clouds") || has("galaxy") || has("aurora")
  const large = has("planet") || has("moon") || has("crescent")
  const count = clear
    ? 0
    : storm
      ? 5
      : overcast
        ? 3
        : has("clouds")
          ? 5
          : has("rainbow")
            ? 3
            : Math.floor(d.between("heaps", 0, large ? 2.4 : 4.4))
  // Under a closed sky they come nearer and grow as they go up; else they stand side by side.
  const heapAt = (i: number): Vec4 => {
    const h = d.of(`heap ${i}`)
    const form = h.between("form", 0, 90)
    if (!overcast) {
      return [
        ((i + 0.5) / count - 0.5) * across * 1.1 + h.between("x", -0.16, 0.16),
        horizon + h.between("y", 0.03, large ? 0.16 : 0.34) * room,
        h.between("size", 0.16, 0.34),
        form
      ]
    }
    const aside = (d.roll("first heap") + i * 0.618) % 1
    return [
      (aside - 0.5) * across * 1.15,
      horizon + (0.1 + 0.5 * (i / (count - 1)) + h.between("y", -0.05, 0.05)) * room,
      (0.2 + 0.055 * i) * h.between("size", 0.9, 1.25),
      form
    ]
  }
  return {
    cloudLight: vec(
      dark
        ? mix(mood.sky[2], mood.key, overcast ? 0.3 : 0.62)
        : mix(mood.key, overcast ? mood.sky[2] : mood.sun, storm ? 0.45 : overcast ? 0.1 : 0.6)
    ),
    cloudMid: vec(mix(mix(mood.sky[2], mood.key, dark ? 0.18 : 0.45), mood.haze, 0.25)),
    cloudShade: vec(mix(mix(mood.sky[1], mood.sky[2], 0.45), mood.shade, storm ? 0.6 : overcast ? 0.3 : 0.12)),
    clouds: overcast
      ? [1.2, 0.62, 0.97, 0.16]
      : [clear ? 0 : has("clouds") ? 0.85 : large ? 0.15 : d.between("cloud cover", 0.2, 0.62), 0.9, 0.94, 0.1],
    heaps: several(count, (i) => heapAt(i))
  } satisfies Partial<Block>
}

const lightsOf = (plan: Plan) => {
  const { bars, colorOf, d, has, horizon, hour, mood, overcast, room, setting, side, storm, subjectX, tint, top } = plan
  const within = setting === "within"
  const galaxy = has("galaxy")
  const spiral = within || d.chance("spiral", 0.45)
  const stars = has("stars") ? 1 : hour === "night" ? 0.9 : galaxy ? 0.8 : hour === "dusk" ? 0.45 : 0
  // A color said of the galaxy or the aurora is its own.
  const dyed = (ink: Ink, word: "galaxy" | "aurora", share: number) => {
    const own = colorOf(word)
    return own ? mix(tint(ink, share), colors[own].ink, share * 0.75) : tint(ink, share)
  }
  return {
    heavens: [
      bars("stars") || overcast ? 0 : has("fog") ? stars * 0.35 : stars,
      galaxy ? (spiral ? 2 : 1) : 0,
      has("rainbow") ? 1 : 0,
      0
    ],
    band: spiral
      ? [
          side * d.between("tilt of the spiral", 0.2, 0.7),
          within ? d.between("spiral x", -0.06, 0.06) : -subjectX * 0.5,
          horizon + room * (within ? d.between("spiral y", 0.4, 0.48) : d.between("spiral y", 0.5, 0.62)),
          within ? 0.62 : 0.44
        ]
      : [
          side * d.between("band turn", 0.5, 1.05),
          -subjectX * 0.4,
          horizon + room * d.between("band y", 0.5, 0.66),
          d.between("band width", 0.13, 0.2)
        ],
    galaxyGlow: vec(mix(dyed(hex("#a98ae0"), "galaxy", 0.7), hex("#ffffff"), colorOf("galaxy") ? 0.22 : 0)),
    galaxyEdge: vec(dyed(mix(mood.sky[2], hex("#5a4ab0"), 0.5), "galaxy", 0.8)),
    galaxyHeart: vec(tint(hex("#ffe6d2"), 0.12)),
    auroraLow: vec(
      dyed(d.pick("aurora", [hex("#4df0a0"), hex("#5cf2c0"), hex("#8af07a")]), "aurora", 0.75),
      has("aurora") ? 1 : 0
    ),
    auroraHigh: vec(dyed(d.pick("aurora top", [hex("#7a4ae0"), hex("#c04ab8"), hex("#3a7ae0")]), "aurora", 0.4)),
    bolt: [
      -subjectX + d.between("bolt x", -0.1, 0.1),
      top - room * d.between("bolt y", 0.2, 0.34),
      d.between("bolt", 0, 90),
      has("lightning") || (storm && !bars("lightning") && d.chance("lightning", within ? 1 : 0.6)) ? 1 : 0
    ]
  } satisfies Partial<Block>
}

const weatherOf = ({ across, bars, d, dark, has, hero, horizon, land, room, setting, side, storm, subjectX }: Plan) => {
  const cold = land === "snow"
  const wet = has("rain") || (storm && !bars("rain"))
  const lively = setting !== "around" && !dark && !storm && !has("rain") && hero !== "balloon" && d.chance("birds", 0.3)
  return {
    weather: [
      wet && !cold ? (storm ? 1 : 0.8) : 0,
      side * d.between("slant of the rain", 0.12, 0.3),
      has("snowfall") || (wet && cold) ? 1 : 0,
      0
    ],
    birds:
      has("birds") || (lively && !bars("birds"))
        ? [
            clamp(
              -subjectX * (setting === "around" ? 1.7 : d.between("birds x", 0.1, 0.9)),
              -across * 0.36,
              across * 0.36
            ),
            horizon + room * d.between("birds y", 0.4, 0.66),
            has("birds") ? 0.034 : 0.02,
            has("birds") ? 11 : Math.round(d.between("flock", 4, 7))
          ]
        : nothing
  } satisfies Partial<Block>
}

export const skyOf = (plan: Plan) => {
  const { hour, mood } = plan
  return {
    skyTop: vec(mood.sky[0]),
    skyHigh: vec(mood.sky[1]),
    skyLow: vec(mood.sky[2]),
    skyRim: vec(mood.sky[3]),
    haze: vec(mood.haze, plan.has("fog") ? 14 : plan.storm ? 48 : hour === "dawn" ? 54 : 62),
    hazeShape: [plan.has("fog") ? 0.8 : 0.6, 0.93, 1, 0],
    ...orbOf(plan),
    ...cloudsOf(plan),
    ...lightsOf(plan),
    ...weatherOf(plan)
  } satisfies Partial<Block>
}
