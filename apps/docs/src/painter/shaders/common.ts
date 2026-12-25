/**
 * What every shader starts with: the picture's layout, chance, noise and ink.
 *
 * Chance comes from whole numbers (PCG), so it is the same on every GPU. The
 * usual `fract(sin(x) * 43758.5)` is not.
 *
 * Places are in two kinds of coordinates. On the page, the shorter side is 1
 * long, `x` is 0 in the middle and `y` is 0 at the bottom. In the world, `x`
 * is across, `y` up from the water, and `z` away from the viewer, whose eye is
 * `eye` high and looks straight ahead: the horizon moves up and down the page
 * without tilting anything, as with a view camera.
 */
import { Array } from "effect"
import { fields } from "../Layout.ts"

const block = Array.join(
  Array.map(fields, ([name, count]) => `  vec4 ${name}${count > 1 ? `[${count}]` : ""};`),
  "\n"
)

export const common = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

layout(std140) uniform Layout {
${block}
};

#define pageHalf frame.x
#define pageTop frame.y
#define pixel frame.z
#define eye camera.x
#define focal camera.y
#define horizon camera.z
#define mirrored camera.w

float sat(float x) { return clamp(x, 0., 1.); }
vec3 sat(vec3 x) { return clamp(x, 0., 1.); }
mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

vec2 rand2(vec2 cell) {
  uvec2 v = uvec2(ivec2(cell)) * 1664525u + 1013904223u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return vec2(v) / 4294967296.;
}
float rand(vec2 cell) { return rand2(cell).x; }

/** Gradient noise from about -1 to 1. */
float noise(vec2 p) {
  vec2 i = floor(p), f = p - i;
  vec2 u = f * f * f * (f * (f * 6. - 15.) + 10.);
  float a = dot(rand2(i) - .5, f);
  float b = dot(rand2(i + vec2(1, 0)) - .5, f - vec2(1, 0));
  float c = dot(rand2(i + vec2(0, 1)) - .5, f - vec2(0, 1));
  float d = dot(rand2(i + vec2(1, 1)) - .5, f - vec2(1, 1));
  return 3.2 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

const mat2 octave = mat2(1.6, 1.2, -1.2, 1.6);
float fbm(vec2 p, int octaves) {
  float sum = 0., size = .5;
  for (int i = 0; i < octaves; i++) {
    sum += size * noise(p);
    p = octave * p + 17.3;
    size *= .5;
  }
  return sum;
}

/** The speckle of a print, -.5 to .5 and even over any few pixels: noise without its own slow part. */
float speckle(vec2 at) {
  vec2 c = floor(at);
  float around = rand(c + vec2(1, 0)) + rand(c - vec2(1, 0)) + rand(c + vec2(0, 1)) + rand(c - vec2(0, 1));
  return clamp((rand(c) - .25 * around) * .8, -.5, .5) * frame.w;
}

/** Where one ink gives way to the next as \`value\` passes \`at\`, dissolving in speckle over \`width\`. */
float edge(float at, float width, float value, float grain) {
  return smoothstep(at - width * .5, at + width * .5, value + grain * width * 1.6);
}
`

/** The colors of the air: the sky behind everything, and what distance fades to. */
export const air = /* glsl */ `
vec3 skyInk(vec2 page) {
  float up = (page.y - horizon) / skyShape.x;
  vec2 fromSun = page - sun.xy;
  float near = exp(-length(fromSun * vec2(.75, 1.)) * 2.4);
  float v = sat(up) + skyShape.y * (.5 - near) * sat(up * 3. + .2);
  vec3 ink = mix(skyRim.rgb, skyLow.rgb, smoothstep(0., .26, v));
  ink = mix(ink, skyHigh.rgb, smoothstep(.16, .62, v));
  ink = mix(ink, skyTop.rgb, smoothstep(.48, 1.05, v));
  return ink;
}

/** The haze at a depth, over a height above the water. */
float hazeAt(float depth, float height) {
  float far = 1. - exp(-pow(depth / haze.w, 1.35));
  float low = exp(-max(height, 0.) / (.035 * depth + .02)) * hazeShape.x * smoothstep(3., 26., depth);
  return sat(far + low * (1. - far));
}
vec3 inHaze(vec3 ink, float depth, float height, vec2 page) {
  vec3 air = mix(skyInk(vec2(page.x, horizon + .02)), haze.rgb, .45);
  return mix(ink, air, hazeAt(depth, height) * hazeShape.y);
}
`

/** Light from a lamp, a window or a bottle on what is around it. */
export const lamplight = /* glsl */ `
vec3 lampOn(vec3 ink, vec3 place, vec3 normal, float grain) {
  if (spillInk.w <= 0.) return ink;
  vec3 way = spill.xyz - place;
  float far = length(way) / spill.w;
  float light_ = (.35 + .65 * sat(dot(normal, normalize(way)))) / (1. + 5. * far * far) * (1. - smoothstep(.8, 1.6, far));
  float level = (.30 * edge(.10, .10, light_, grain) + .30 * edge(.28, .14, light_, grain) + .40 * edge(.55, .22, light_, grain)) * spillInk.w;
  // It shows the color of what it falls on, more than its own.
  float shown = dot(ink, vec3(.30, .59, .11));
  return mix(ink * (1. + spillInk.rgb * level * 1.5), spillInk.rgb * (.30 + 1.05 * shown), level * .46);
}
`

/** How much a wood wants to grow at a place: more than 0 where it does. */
export const wood = /* glsl */ `
float woodAt(vec2 place, float rel, float rock, float steep) {
  float x = place.x / place.y, away = log(place.y);
  float clump = fbm(vec2(x * 3.2, away * 3.4) + salt.wx, 3);
  float over = smoothstep(treeline.x - .1, treeline.x + .12, rel + .16 * clump) * step(.3, rock);
  // The wood parts before the view, and keeps clear of what stands in it.
  float page = x * focal;
  float near = 1. - smoothstep(9., 26., place.y);
  float open = treeKind.w * mix(1.25, .45, smoothstep(6., 24., place.y));
  float ragged = .13 * noise(vec2(away * 5., page * 2.) + salt.xz) + .05 * noise(vec2(away * 14., page * 7.) + salt.xz);
  float gap = 1. - smoothstep(open * .55, open, abs(page - treeKind.z + ragged));
  float clear = site.w > 0. ? 1. - smoothstep(treeline.z, treeline.z * 1.3, length((place - site.xy) * vec2(1., .6))) : 0.;
  return trees.x + clump * 1.25 - 1.7 * over - smoothstep(.8, 1.35, steep)
    - 3. * (1. - smoothstep(treeline.y, treeline.y * 1.25, place.y)) - 2.2 * near * gap - 2.5 * clear;
}
`
