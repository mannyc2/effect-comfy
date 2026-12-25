/**
 * The land, as a height for every place in view. The map's columns follow the
 * page's and its rows go away from the viewer in even ratios, so that its
 * detail is as fine near as far.
 *
 * A height is kept in two halves, `x + y`, since the 16-bit floats that every
 * GPU can draw into are too coarse for slopes. `z` is how far up its mountain
 * a place is, and `w` how rocky it is.
 */
import { peakCount } from "../Layout.ts"
import { common } from "./common.ts"

/** Where a point of the map is in the world, and back. */
export const places = /* glsl */ `
// The mountains stand between the second and third of these shares of the way
// (in even ratios), where slopes face the viewer: they get half of the rows.
const vec2 rowsFrom = vec2(.36, .88), awayFrom = vec2(.555, .815);
float awayAt(float row) {
  return row < rowsFrom.x ? row / rowsFrom.x * awayFrom.x
    : row < rowsFrom.y ? mix(awayFrom.x, awayFrom.y, (row - rowsFrom.x) / (rowsFrom.y - rowsFrom.x))
    : mix(awayFrom.y, 1., (row - rowsFrom.y) / (1. - rowsFrom.y));
}
float rowAt(float away) {
  return away < awayFrom.x ? away / awayFrom.x * rowsFrom.x
    : away < awayFrom.y ? mix(rowsFrom.x, rowsFrom.y, (away - awayFrom.x) / (awayFrom.y - awayFrom.x))
    : mix(rowsFrom.y, 1., (away - awayFrom.y) / (1. - awayFrom.y));
}
vec2 placeAt(vec2 map) {
  float z = depths.x * exp(awayAt(map.y) * depths.z);
  return vec2((map.x * 2. - 1.) * depths.w * z / focal, z);
}
vec2 mapAt(vec2 place) {
  return vec2(place.x * focal / place.y / depths.w * .5 + .5, rowAt(log(place.y / depths.x) / depths.z));
}
`

const halves = /* glsl */ `
vec2 split(float height) {
  float coarse = floor(height * 64. + .5) / 64.;
  return vec2(coarse, height - coarse);
}
`

/** The large shapes: ground, shore, dunes, mountains, and the place the subject stands on. */
export const shape = /* glsl */ `${common}
${places}
${halves}
in vec2 at;
out vec4 result;

float smoothMax(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.) / k;
  return max(a, b) + h * h * k * .25;
}

/** A dune field: long backs up the wind, short steep faces down it, and a sharp crest between. */
float duneAt(vec2 w) {
  vec2 p = turn(dunes.z) * w / dunes.y;
  p += .55 * vec2(noise(p * .45 + salt.xy), noise(p * .5 - salt.zw)) + .12 * noise(p * 1.7 + salt.zw);
  float phase = fract(p.x), cell = floor(p.x);
  float crest = .72;
  float up = phase / crest;
  float body = phase < crest ? up * up * (3. - 2. * up) * .35 + up * .65 : 1. - smoothstep(0., 1., (phase - crest) / (1. - crest));
  float tall = .62 + .5 * noise(vec2(cell * 3.7, p.y * .55) + salt.yx);
  return max(body * tall, 0.);
}

void main() {
  vec2 w = placeAt(at);
  float z = w.y;
  float rel = 0., rock = 0.;

  // Ground: it rises away from the viewer and rolls.
  float roll = fbm(w * ground.z + salt.xy, 3);
  float h = ground.x + ground.w * smoothstep(4., 60., z) * z * .1 + ground.y * roll * smoothstep(2., 9., z);
  if (dunes.x > 0.) h += dunes.x * duneAt(w) * smoothstep(1.5, 6., z);

  // Water lies where the ground is below 0: between a near and a far shore, or along a river.
  if (shore.y > 0.) {
    float wander = shore.z * (fbm(vec2(w.x / max(z, 1.) * 2.2, z * .05) + salt.zw, 3));
    float near = shore.x * (1. + wander) * (1. + shore.w * w.x / z), far = shore.y * (1. + 1.7 * wander);
    float bed = min((z - near) / (near * .22), (far - z) / (far * .10));
    h = mix(h, -.4, smoothstep(-.6, 1., bed));
  }
  if (river.x > 0.) {
    // It winds down the page, as wide there at every depth as the eye expects.
    float away = log(z);
    float middle = river.z + river.y * sin(away * 3.1 + river.w) * smoothstep(5., 1.6, away) + .05 * noise(vec2(away * 5., 3.) + salt.xy);
    float wide = river.x * (.34 + 1.6 / z) * (1. + .3 * noise(vec2(away * 4., 9.) + salt.zw));
    float off = abs(w.x * focal / z - middle) - wide;
    float open = 1. - smoothstep(26., 34., z);
    h = mix(h, min(h, .05 + .5 * sat(off - .05)), open * (1. - smoothstep(.1, .5, off)));
    h = mix(h, -.3, open * (1. - smoothstep(-.03, .035, off)));
  }

  // Mountains: pyramids with bent edges, the highest of which wins, with
  // lower ridges of their own that run every way.
  float top = -1., stony = 0.;
  for (int i = 0; i < ${peakCount}; i++) {
    vec4 k = peaks[i], s = peakShapes[i];
    if (k.z <= 0.) continue;
    // Flat from front to back, or a slope toward the viewer would hide its own foot.
    vec2 q = (w - k.xy) / (k.w * vec2(1., s.z < 0. ? .8 : .5));
    if (dot(q, q) > 5.) continue;
    vec2 n = w / s.w + salt.xy;
    q += .26 * vec2(noise(n), noise(n + 31.7)) + .09 * vec2(noise(n * 2.7), noise(n * 2.7 + 11.3));
    q = turn(s.x) * q;
    q.x *= q.x > 0. ? 1. + s.y : 1. - s.y * .5;
    if (s.z < 0.) {
      // A hill: round, and nothing but soil.
      float hill = mix(-1., k.z * (1. + .25 * noise(n * 1.4)), 1. - smoothstep(0., 1.15, length(q)));
      if (hill > top) { top = hill; rel = 0.; stony = 0.; }
      continue;
    }
    float d = length(vec2(mix(abs(q.x) + abs(q.y), length(q) * 1.2, .25), .055));
    float up = 1. - d;
    float peak = up > 0. ? k.z * pow(up, s.z) : up * k.z * .35;
    if (s.z > 5. && up > 0.) {
      // A mesa: a wall on a slope of its own rubble, flat on top.
      float stack = up + .05 * noise(n * 3.1);
      peak = k.z * (.42 * smoothstep(-.05, .40, stack) + .46 * smoothstep(.36, .43, stack) + .12 * smoothstep(.50, .54, stack));
    }
    // Spurs run down from the summit to every side, and fork. (The seam between the angles is behind.)
    float round_ = atan(q.x, -q.y), out_ = length(q);
    vec2 m = vec2(round_ * 1.7 + salt.x + k.x, out_ * 1.3 - salt.y);
    m.x += .45 * noise(vec2(round_ * 1.1, out_ * 2.6) + salt.zw);
    float ridge = 1. - abs(noise(m)) * 1.5;
    float ridge2 = 1. - abs(noise(vec2(m.x * 2.3, out_ * 2.4) + 9.)) * 1.5;
    float rough = 1. - abs(noise(turn(.6) * n * 2.3)) * 1.5;
    if (s.z < 5.) {
      float spurs = (ridge - .62 + .5 * (ridge2 - .6) * sat(ridge)) * smoothstep(.02, .45, out_);
      peak += k.z * carve.w * smoothstep(-.1, .35, up) * (spurs + .34 * (rough - .6));
    }
    if (peak > top) { top = peak; rel = peak / k.z; stony = 1.; }
  }
  if (top > -1.) {
    float before = h;
    h = smoothMax(h, top + ground.x, .12 + .02 * z);
    rock = smoothstep(.0, .22, rel) * step(before, h) * stony;
  }

  // The rock, knoll or bank that the subject stands on.
  if (site.w > 0.) {
    vec2 q = (w - site.xy) / site.w;
    q.x -= siteShape.z * max(abs(q.x) - .2, 0.) * sign(q.x) * step(0., q.x * siteShape.z) * .55;
    float ragged = fbm(w * 1.6 / site.w + salt.yz, 4);
    float d = length(q * vec2(1., 1.25)) + ragged * siteShape.y;
    float on = 1. - smoothstep(siteShape.x, 1., d);
    float pad = site.z + ragged * siteShape.y * .3 * site.z * smoothstep(.2, .7, d);
    h = mix(h, pad, on);
    rock = max(rock, smoothstep(.02, .3, on) * (1. - smoothstep(.93, 1., on)) * siteShape.w);
  }
  result = vec4(split(h), rel, rock);
}
`

/** Gullies that run down the slopes and branch, on whatever is rock. */
export const carve = /* glsl */ `${common}
${places}
${halves}
uniform sampler2D shape;
in vec2 at;
out vec4 result;

float heightAt(ivec2 p) {
  ivec2 size = textureSize(shape, 0);
  vec4 t = texelFetch(shape, clamp(p, ivec2(0), size - 1), 0);
  return t.x + t.y;
}

/** Waves across the slope, each cell's a little out of step with the next. Gives the height and its slope across. */
vec2 furrows(vec2 p, vec2 across) {
  vec2 i = floor(p), f = p - i;
  vec2 sum = vec2(0);
  float total = 0.;
  for (int y = -1; y <= 2; y++) {
    for (int x = -1; x <= 2; x++) {
      vec2 o = vec2(x, y);
      vec2 r = f - o + (rand2(i + o) - .5) * .9;
      float weight = exp(-dot(r, r) * 1.9);
      // Sides that are flat and meet in an edge, as cut stone has, rather than round waves.
      float phase = fract(dot(r, across) + .5) - .5;
      sum += weight * vec2(1. - 4. * abs(phase), -sign(phase) * .8);
      total += weight;
    }
  }
  return sum / total;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 size = vec2(textureSize(shape, 0));
  vec4 here = texelFetch(shape, p, 0);
  float h = here.x + here.y;
  if (here.w > 0. && carve.x > 0.) {
    vec2 a = placeAt((vec2(p) + vec2(1.5, .5)) / size), b = placeAt((vec2(p) + vec2(-.5, .5)) / size);
    vec2 c = placeAt((vec2(p) + vec2(.5, 1.5)) / size), d = placeAt((vec2(p) + vec2(.5, -.5)) / size);
    float dx = (heightAt(p + ivec2(1, 0)) - heightAt(p - ivec2(1, 0))) / (a.x - b.x);
    // A row's places lie on a slant, since the map widens as it goes away.
    float along = (heightAt(p + ivec2(0, 1)) - heightAt(p - ivec2(0, 1)));
    float dz = (along - dx * (c.x - d.x)) / (c.y - d.y);
    float steep = length(vec2(dx, dz));
    // On a slope toward the viewer, what runs straight down looks like a curtain: let it run aside.
    vec2 slope = vec2(dx, dz * .42);
    vec2 w = placeAt(at);
    float scale = 1. / (carve.y * w.y);
    vec2 q = w * scale + salt.zw;
    vec2 across = vec2(-slope.y, slope.x) / max(length(slope), 1e-4);
    float amount = carve.x * w.y * here.w * smoothstep(.08, .6, steep);
    float sum = 0., share = 1.;
    vec2 bent = slope;
    for (int i = 0; i < 4; i++) {
      vec2 f = furrows(q, across);
      sum += share * f.x;
      // The next, finer furrows run down the sides of these.
      bent += across * f.y * share * carve.z;
      across = vec2(-bent.y, bent.x) / max(length(bent), 1e-4);
      q = q * 2.03 + 7.7;
      share *= .5;
    }
    h += amount * sum;
  }
  result = vec4(split(h), here.zw);
}
`

/** What light needs: the slope across and away, the light that arrives, and how hollow the place is. */
export const relief = /* glsl */ `${common}
${places}
uniform sampler2D heights;
in vec2 at;
out vec4 result;

float heightAt(ivec2 p) {
  ivec2 size = textureSize(heights, 0);
  vec4 t = texelFetch(heights, clamp(p, ivec2(0), size - 1), 0);
  return t.x + t.y;
}
float smoothHeight(vec2 map) {
  vec4 t = texture(heights, map);
  return t.x + t.y;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 size = vec2(textureSize(heights, 0));
  float h = heightAt(p);
  vec2 a = placeAt((vec2(p) + vec2(1.5, .5)) / size), b = placeAt((vec2(p) + vec2(-.5, .5)) / size);
  vec2 c = placeAt((vec2(p) + vec2(.5, 1.5)) / size), d = placeAt((vec2(p) + vec2(.5, -.5)) / size);
  float left = heightAt(p - ivec2(1, 0)), right = heightAt(p + ivec2(1, 0));
  float down = heightAt(p - ivec2(0, 1)), up = heightAt(p + ivec2(0, 1));
  float dx = (right - left) / (a.x - b.x);
  float dz = (up - down - dx * (c.x - d.x)) / (c.y - d.y);

  // Walk toward the light, and see how far under the land it passes.
  vec2 w = placeAt(at);
  vec2 way = normalize(light.xz + 1e-5);
  float climb = light.y / max(length(light.xz), 1e-3);
  float lit = 1., far = .012 * w.y;
  for (int i = 0; i < 26; i++) {
    vec2 q = w + way * far;
    vec2 m = mapAt(q);
    if (m.x < 0. || m.x > 1. || m.y < 0. || m.y > 1.) break;
    float over = h + climb * far - smoothHeight(m);
    lit = min(lit, .5 + over / (far * .16));
    far *= 1.21;
  }

  // How far this place lies under the mean of its surroundings.
  float ring = 0.;
  for (int i = 0; i < 8; i++) {
    vec2 o = turn(float(i) * .785) * vec2(1, 0);
    ring += smoothHeight(mapAt(w + o * .035 * w.y));
  }
  float hollow = (ring / 8. - h) / (.035 * w.y);
  result = vec4(dx, dz, sat(lit), hollow);
}
`

/** The map as a surface: strips of triangles, one instance a row, from near to far. */
export const landVertex = /* glsl */ `${common}
${places}
uniform sampler2D heights;
uniform vec2 grid;
uniform float first;
out vec3 world;
out vec2 map;
void main() {
  map = vec2(float(gl_VertexID >> 1) / grid.x, (first + float(gl_InstanceID + (gl_VertexID & 1))) / grid.y);
  vec2 size = vec2(textureSize(heights, 0));
  map = (map * (size - 1.) + .5) / size;
  vec2 w = placeAt(map);
  vec4 h = texture(heights, map);
  world = vec3(w.x, h.x + h.y, w.y);
  float y = horizon + focal * ((mirrored > .5 ? -world.y : world.y) - eye) / world.z;
  float x = focal * world.x / world.z;
  float depth = depths.y / (depths.y - depths.x) * (1. - depths.x / world.z);
  gl_Position = vec4(x / pageHalf, y / pageTop * 2. - 1., depth * 2. - 1., 1) * world.z;
}
`
