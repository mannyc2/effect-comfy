/**
 * Trees: drawn once, large, on a sheet, and then stood on the land by the
 * thousand. On the sheet, `r` is how light a place is with the light from the
 * left, `g` how much snow it catches and `a` whether there is tree at all.
 */
import { air, common, lamplight, wood } from "./common.ts"
import { places } from "./ground.ts"

/** The sheet has two rows of this many: trees above, and what grows between them below. */
export const treeKinds = 8

export const treeSheet = /* glsl */ `${common}
in vec2 at;
out vec4 color;

vec4 over(vec4 below, vec4 above) { return above + below * (1. - above.a); }

/** A conifer: tiers of drooping boughs around a trunk, each shading the one under it. */
vec4 pine(vec2 p, float kind) {
  vec4 ink = vec4(0);
  float trunk = .016 * (1.1 - p.y);
  if (abs(p.x) < trunk && p.y < .9) ink = vec4(p.x < 0. ? .5 : .12, 0, 0, 1);
  float tiers = 11. + kind * 2.;
  float wide = .20 - .022 * kind;
  for (float i = 0.; i < tiers; i++) {
    float f = i / tiers;
    float low = .07 + .86 * pow(f, .92);
    float tall = .25 * (1. - f) + .055;
    float reach = wide * pow(1. - f, .78) * (.82 + .36 * rand(vec2(i, kind + 40.))) + .008;
    float lean = (rand(vec2(i, kind + 9.)) - .5) * .02;
    float x = (p.x - lean) / reach;
    float a = abs(x);
    // The lower edge hangs at its ends and is cut into sprays.
    float spray = abs(fract(p.x * (19. + 4. * kind) / (1.2 - f) + rand(vec2(i, 3.))) - .5);
    float droop = .040 * (1. - f) * a * a + .030 * spray * (1. - .5 * f) + .012 * noise(vec2(p.x * 90., i * 7.));
    float t = (p.y - low + droop) / tall;
    float side = pow(max(1. - t, 0.), 1.25) * (1. + .22 * noise(vec2(p.y * 46., i * 3.1 + sign(p.x) * 5.)));
    if (t > 0. && t < 1. && a < side) {
      float lightSide = .62 - x * .55 / max(side, .2);
      // The next tier hides all but the ends of these boughs, and shades them near it.
      float tone = lightSide * .62 + .42 * smoothstep(.36, .04, t) - .12 + .22 * noise(p * vec2(80., 46.)) + .14 * (p.y - .5);
      float snow = smoothstep(.40, .16, t + .10 * noise(p * vec2(46., 30.))) * (.75 + .5 * noise(p * vec2(34., 60.)));
      ink = vec4(sat(tone), sat(snow), 0, 1);
    }
  }
  return ink;
}

/** A broad tree: a crown of round masses, lit from the upper left, on a forked trunk. */
vec4 broad(vec2 p, float kind) {
  vec4 ink = vec4(0);
  float bend = .012 * sin(p.y * 9. + kind * 2.);
  if (abs(p.x - bend) < .016 + .02 * smoothstep(.2, .0, p.y) && p.y < .5) ink = vec4(p.x < bend ? .4 : .1, 0, 0, 1);
  float rough = .022 * noise(p * 26. + kind) + .016 * noise(p * 58.);
  for (float i = 0.; i < 15.; i++) {
    vec2 r = rand2(vec2(i, kind + 70.));
    float ring = sqrt((i + .5) / 15.);
    float a = i * 2.4 + kind;
    vec2 c = vec2(.150 * ring * cos(a), .60 + .235 * ring * sin(a)) + (r - .5) * .03;
    float size = .105 - .035 * ring + .02 * r.x;
    vec2 q = p - c;
    float d = length(q) - size + rough;
    if (d < 0.) {
      vec2 n = q / size;
      float tone = .48 + dot(n, vec2(-.42, .55)) + (c.y - .6) * .7 + .22 * noise(p * 60.);
      ink = vec4(sat(tone), smoothstep(.25, .75, n.y + .3 * noise(p * 40.)), 0, 1);
    }
  }
  return ink;
}

/** A saguaro: a ribbed column with two raised arms. */
float limb(vec2 p, vec2 a, vec2 b, float r) {
  vec2 pa = p - a, ba = b - a;
  return length(pa - ba * sat(dot(pa, ba) / dot(ba, ba))) - r;
}
vec4 cactus(vec2 p) {
  float r = .042;
  float d = limb(p, vec2(0, 0), vec2(0, .90), r);
  float e = min(limb(p, vec2(0, .38), vec2(-.105, .40), r * .72), limb(p, vec2(-.105, .40), vec2(-.108, .66), r * .74));
  float g = min(limb(p, vec2(0, .50), vec2(.095, .53), r * .66), limb(p, vec2(.095, .53), vec2(.098, .80), r * .68));
  float x = d < 0. ? p.x : e < 0. ? p.x + .106 : p.x - .097;
  if (min(d, min(e, g)) > 0.) return vec4(0);
  float rib = abs(fract(x * 60.) - .5);
  return vec4(sat(.55 - x * 11. - .3 * step(.36, rib)), 0, 0, 1);
}

/** A palm: a leaning trunk and a head of arched fronds. */
vec4 palm(vec2 p, float kind) {
  vec4 ink = vec4(0);
  float bow = .10 * p.y * p.y - .02;
  float r = .013 + .008 * smoothstep(.25, 0., p.y);
  if (abs(p.x - bow) < r && p.y < .74) ink = vec4((p.x < bow ? .55 : .2) - .15 * step(.5, fract(p.y * 34.)), 0, 0, 1);
  vec2 head = vec2(.10 * .5476 - .02, .735);
  if (length(p - head + vec2(.012, .016)) < .017 || length(p - head + vec2(-.014, .018)) < .015) ink = vec4(.25, 0, 0, 1);
  // From the back of the crown to its front, each a rib that rises, bends and hangs, with leaflets under it.
  for (float i = 0.; i < 13.; i++) {
    float k = mod(i * 5., 13.) / 12. * 2. - 1.;
    vec2 r = rand2(vec2(i, kind + 5.));
    float a = k * 1.75 + .16 * (r.x - .5), len = .235 * (.86 + .28 * r.y);
    float reach = sin(a) * len;
    if (abs(reach) < .035) continue;
    vec2 q = p - head;
    float s = q.x / reach;
    if (s < 0. || s > 1.) continue;
    float lift = .055 + .5 * len * cos(a), fall = len * cos(a) - .045 - .075 * abs(sin(a));
    float rib = 2. * s * (1. - s) * lift + s * s * fall;
    float leaflets = (.052 * sin(3.1416 * pow(s, .7)) + .010) * (.55 + .75 * abs(fract(s * 13. + .3) - .5) * 2.) * (1. - .25 * s);
    float below = rib - q.y;
    if (below > -.010 * (1. - s) - .003 && below < leaflets) {
      float tone = .56 - .26 * sin(a) - .5 * smoothstep(.0, 1., below / leaflets) * .6 + .24 * step(below, .006);
      ink = vec4(sat(tone), 0, 0, 1);
    }
  }
  return ink;
}

/** Blades of grass or reeds from one root. */
vec4 tuft(vec2 p, float kind, float blades, float wide, float thick) {
  vec4 ink = vec4(0);
  for (float i = 0.; i < blades; i++) {
    vec2 r = rand2(vec2(i, kind + 20.)), r2 = rand2(vec2(i, kind + 60.));
    float tall = .45 + .53 * r.y * (1. - .5 * abs(r.x - .5));
    float t = p.y / tall;
    if (t < 0. || t > 1.) continue;
    float root = (r.x - .5) * wide * .55, bend = (r.x - .5) * wide * 1.3 + (r2.x - .5) * .14;
    float c = root + bend * t * t;
    float half_ = thick * (1. - t * t) * (.7 + .6 * r2.y);
    if (abs(p.x - c) < half_) ink = vec4(sat(.18 + .62 * t + .30 * (r2.y - .5) + (p.x < c ? .10 : -.10)), 0, 0, 1);
  }
  return ink;
}
/** Flowers on thin stems among a little grass. */
vec4 flowers(vec2 p, float kind, float heads, float size) {
  vec4 ink = tuft(p * vec2(1., 1.35), kind, 9., .26, .0065);
  for (float i = 0.; i < heads; i++) {
    vec2 r = rand2(vec2(i, kind + 80.));
    vec2 head = vec2((r.x - .5) * .34, .52 + .40 * r.y);
    float t = sat(p.y / head.y);
    if (p.y < head.y && abs(p.x - head.x * (.35 + .65 * t * t)) < .0045) ink = vec4(.45, 0, 0, 1);
    vec2 q = (p - head) / size;
    q.y *= 1.55;
    float a = atan(q.y, q.x);
    float petals = .74 + .26 * abs(cos(a * 3. + i));
    float d = length(q);
    if (d < petals) ink = d < .30 ? vec4(.15, .55, 0, 1) : vec4(.62 + .30 * q.y - .2 * d, 1, 0, 1);
  }
  return ink;
}
/** A low bush, or a stone: a heap of round masses, or of flat ones. */
vec4 bush(vec2 p, float kind) {
  vec4 ink = vec4(0);
  float rough = .020 * noise(p * 34. + kind) + .014 * noise(p * 80.);
  for (float i = 0.; i < 11.; i++) {
    vec2 r = rand2(vec2(i, kind + 33.));
    vec2 c = vec2((r.x - .5) * .34, .07 + .22 * r.y * (1. - 2.2 * abs(r.x - .5)));
    float size = .075 + .045 * r.y;
    vec2 o = (p - c) / size;
    if (length(p - c) + rough < size && p.y > 0.) ink = vec4(sat(.42 + dot(o, vec2(-.35, .42)) + .24 * noise(p * 70.)), smoothstep(.2, .7, o.y), 0, 1);
  }
  return ink;
}
vec4 stone(vec2 p, float kind) {
  float d = -1.;
  float tone = .5;
  for (float i = 0.; i < 7.; i++) {
    float a = i / 7. * 3.6 - .23 + .4 * (rand(vec2(i, kind + 44.)) - .5);
    vec2 way = vec2(cos(a), sin(a));
    float reach = .17 + .06 * rand(vec2(i, kind + 45.));
    float e = dot(p - vec2(0, .04), way * vec2(1., 1.25)) - reach;
    if (e > d) { d = e; tone = .46 + dot(way, vec2(-.42, .42)) + .1 * noise(p * 30.); }
  }
  if (d > 0. || p.y < 0.) return vec4(0);
  return vec4(sat(tone), step(.12, p.y) * smoothstep(.40, .62, tone), 0, 1);
}

void main() {
  vec4 sum = vec4(0);
  for (int i = 0; i < 4; i++) {
    vec2 o = vec2(float(i & 1), float(i >> 1)) * .5 - .25;
    vec2 q = at + o * vec2(1. / 2048., 1. / 1024.);
    float column = floor(q.x * ${treeKinds}.);
    float tall = q.y * 2.;
    vec2 p = vec2((fract(q.x * ${treeKinds}.) - .5) * .5, fract(tall) * 1.02 - .005);
    vec4 ink;
    if (tall > 1.) {
      ink = column < 4. ? pine(p, column) : column < 6. ? broad(p, column) : column < 7. ? cactus(p) : palm(p, column);
    } else {
      ink = column < 2. ? tuft(p, column, 17., .40, .0085) : column < 3. ? tuft(p, column, 10., .16, .0055)
        : column < 5. ? flowers(p, column, 5., .048) : column < 6. ? bush(p, column) : stone(p, column);
    }
    sum += vec4(ink.rgb * ink.a, ink.a);
  }
  color = sum * .25;
}
`

const card = /* glsl */ `
out vec2 leaf;
flat out vec3 mood;
flat out vec3 airInk;
flat out vec3 foot_;

/** Puts a corner of a tree's card on the page. \`row\` is its row on the sheet. */
void project(vec3 foot, float tall, float kind, float row, float shade, float chance) {
  foot_ = foot + vec3(0, tall * .4, 0);
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  float flip = light.x < 0. ? 1. : -1.;
  leaf = vec2((kind + .5 + (corner.x - .5) * flip * .98) / ${treeKinds}., (corner.y * .99 + .005 + row) * .5);
  float up = foot.y - tall * .025 + corner.y * tall;
  if (mirrored > .5) up = -up;
  vec2 page = vec2(focal * (foot.x + (corner.x - .5) * tall * .5) / foot.z, horizon + focal * (up - eye) / foot.z);
  mood = vec3(shade, chance, hazeAt(foot.z, foot.y + tall * .3));
  airInk = inHaze(vec3(0), 1e4, 0., vec2(focal * foot.x / foot.z, 0));
  float depth = depths.y / (depths.y - depths.x) * (1. - depths.x / (foot.z * .995));
  gl_Position = vec4(page.x / pageHalf, page.y / pageTop * 2. - 1., depth * 2. - 1., 1);
}
`

/** Stands the forest on the land, from far to near, wherever trees can grow. */
export const forestVertex = /* glsl */ `${common}
${air}
${wood}
${places}
uniform sampler2D heights;
uniform sampler2D relief;
uniform vec2 grid;
uniform int first;
${card}
void main() {
  int id = gl_InstanceID + first;
  int row = id / int(grid.x), col = id % int(grid.x);
  vec2 cell = vec2(col, row);
  vec2 r = rand2(cell + 300.), r2 = rand2(cell + 900.);
  float z = depths.x * exp((1. - (float(row) + r.y) / grid.y) * depths.z);
  float x = ((float(col) + r.x) / grid.x * 2. - 1.) * depths.w * z / focal;
  vec2 map = mapAt(vec2(x, z));
  vec4 h = texture(heights, map);
  vec4 l = texture(relief, map);
  float y = h.x + h.y;
  float want = woodAt(vec2(x, z), h.z, h.w, length(l.xy));
  float grows = smoothstep(0., .25, want) * step(.03, y);
  if (r2.y > grows * treeline.w) { gl_Position = vec4(0, 0, 2, 1); return; }
  float tall = trees.y * (.62 + .7 * r2.x * r2.x) * mix(1., trees.w, smoothstep(12., 60., z)) * (.55 + .45 * grows);
  float kind = floor(treeKind.x + treeKind.y * rand(cell + 77.));
  project(vec3(x, y, z), tall, kind, 1., l.z, r2.x);
}
`

/** The few trees close by, which frame the page. Their feet can be below it. */
export const nearVertex = /* glsl */ `${common}
${air}
${card}
void main() {
  vec4 t = nearTrees[gl_InstanceID];
  if (t.z <= 0.) { gl_Position = vec4(0, 0, 2, 1); return; }
  project(vec3(t.x * t.y / focal, eye + (t.w - horizon) * t.y / focal, t.y), t.z * t.y / focal, floor(treeKind.x + treeKind.y * rand(vec2(gl_InstanceID, 5) + floor(salt.xy))), 1., .55, .3);
}
`

/** Grass, flowers, bushes and stones on the ground close by, from far to near. */
export const growthVertex = /* glsl */ `${common}
${air}
${wood}
${places}
uniform sampler2D heights;
uniform sampler2D relief;
uniform vec2 grid;
uniform int first;
${card}
void main() {
  int id = gl_InstanceID + first;
  int row = id / int(grid.x), col = id % int(grid.x);
  vec2 cell = vec2(col, row);
  vec2 r = rand2(cell + 500.), r2 = rand2(cell + 1300.), r3 = rand2(cell + 1700.);
  float away = log(growth.w / depths.x) / depths.z;
  float z = depths.x * exp((1. - (float(row) + r.y) / grid.y) * away * depths.z);
  float x = ((float(col) + r.x) / grid.x * 2. - 1.) * depths.w * z / focal;
  vec2 map = mapAt(vec2(x, z));
  vec4 h = texture(heights, map);
  vec4 l = texture(relief, map);
  float y = h.x + h.y;
  float patch_ = fbm(vec2(x, z) * .9 + salt.yw, 3);
  float shore = 1. - smoothstep(.0, .14, y);
  bool rocky = h.w > .3;
  float want = growth.x + patch_ * 1.2 + shore * .5 * step(.001, waves.y);
  // What stands on the ground close by, and gives light, is not to be hidden.
  if (spillInk.w > 0.) want -= 2.4 * (1. - smoothstep(.20, .42, length((vec2(x, z) - spill.xz) * vec2(.8, .9)) / spill.w));
  if (y < .012 || r2.y > want || length(l.xy) > 1.2) { gl_Position = vec4(0, 0, 2, 1); return; }
  // Grass everywhere, reeds along the water, flowers in drifts, and now and then a stone or a bush.
  float drift = fbm(vec2(x, z) * .55 + salt.zx, 2) + growth.y;
  float kind = r3.x < .5 ? 0. : 1.;
  float tall = growth.z * (.6 + .8 * r2.x);
  if (shore > .3 && r3.y < .55) { kind = 2.; tall *= 1.35; }
  else if (drift > .55 && r3.y < .75) { kind = r3.x < .6 ? 3. : 4.; tall *= 1.15 + .35 * petal.w; }
  if (r3.y > .985) { kind = 5.; tall *= 1.5; }
  if (r3.y > .965 && r3.y < .985) { kind = r3.x < .5 ? 6. : 7.; tall *= .9; }
  if (rocky && r2.y > want * .34 - .06) { gl_Position = vec4(0, 0, 2, 1); return; }
  project(vec3(x, y, z), tall, kind, 0., l.z, r2.x);
  if (kind > 4.5) mood.y = kind > 5.5 ? 2. : 3.;
}
`

export const forest = /* glsl */ `${common}
${air}
${lamplight}
uniform sampler2D sheet;
in vec2 leaf;
flat in vec3 mood;
flat in vec3 airInk;
flat in vec3 foot_;
out vec4 color;
void main() {
  vec4 t = texture(sheet, leaf);
  if (t.a < .02) discard;
  t.rgb /= t.a;
  float grain = speckle(gl_FragCoord.xy);
  // A wood is darker the deeper you look into it.
  float up = fract(leaf.y * 2.);
  bool stony = mood.y > 1.5 && mood.y < 2.5, low = leaf.y < .5 && mood.y < 1.5;
  float tone = t.r * (.40 + .60 * mood.x) + (mood.y > 1.5 ? 0. : (mood.y - .5) * .30) - (leaf.y < .5 ? 0. : .42 * (1. - smoothstep(.0, .75, up))) + .10;
  vec3 ink = mix(leafShade.rgb, leafMid.rgb, edge(.22, .22, tone, grain));
  ink = mix(ink, leafLight.rgb, edge(.56, .22, tone, grain));
  if (low) ink = mix(ink, mix(soilShade.rgb, soilLight.rgb, sat(tone * 1.15)), .55);
  if (stony) ink = mix(mix(rockShade.rgb, rockMid.rgb, edge(.30, .14, tone, grain)), rockLight.rgb, edge(.52, .14, tone, grain));
  vec3 snow = mix(snowShade.rgb, snowLight.rgb, edge(.40, .2, tone, grain));
  if (!low || stony) ink = mix(ink, snow, edge(.45, .3, t.g * leafShade.w, grain));
  else if (t.g > .3) ink = t.g > .8 ? mix(mix(petal.rgb, leafShade.rgb, .5), petal.rgb, edge(.45, .3, tone, grain)) : sunInk.rgb;
  ink = lampOn(ink, foot_, vec3(0, .6, -.8), grain);
  ink = mix(ink, airInk, mood.z * hazeShape.y);
  color = vec4(ink * t.a, t.a);
}
`
