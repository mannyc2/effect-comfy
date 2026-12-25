/** The sky: its inks, the sun, moon or planet, stars, a galaxy, an aurora, lightning and clouds. */
import { cloudCount } from "../Layout.ts"
import { air, common } from "./common.ts"

/** Covers the page, or as much of it as the scissor leaves. */
export const pageVertex = /* glsl */ `${common}
out vec2 at;
void main() {
  at = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
  gl_Position = vec4(at * 2. - 1., .9999, 1);
}
`

export const sky = /* glsl */ `${common}
${air}
in vec2 at;
out vec4 color;

float grain;

/** Stars of one size, one in some of the cells of a grid. */
vec3 starsAt(vec2 page, float cells, float share, float size) {
  vec2 q = page * cells;
  vec2 cell = floor(q);
  vec2 r = rand2(cell + 51.), r2 = rand2(cell + 151.);
  if (r2.x > share) return vec3(0);
  float d = length(q - cell - .2 - .6 * r) / cells;
  float wide = max(size * (.5 + r2.y), pixel * .75);
  float bright = (.35 + .65 * r2.y) * min(1., size * (.5 + r2.y) / (pixel * .75));
  return mix(vec3(.80, .88, 1.), vec3(1., .90, .78), rand(cell + 251.)) * bright * (1. - smoothstep(wide * .6, wide * 1.25, d));
}

/** The band of a galaxy seen from inside it: clouds of stars, and dust before them. */
vec3 galaxyOn(vec3 ink, vec2 page) {
  vec2 q = turn(band.x) * (page - band.yz);
  float along = q.x, off = q.y + .10 * noise(vec2(along * 1.3, 3.) + salt.xy);
  float n = fbm(q * 3.1 + salt.zw, 5), m = fbm(q * 7.3 - salt.xy, 4);
  float core = exp(-dot(q, q) * vec2(5., 5.).x);
  float wide = band.w * (1. + .55 * core + .35 * n);
  float body = exp(-pow(off / wide, 2.)) * (.52 + .34 * core);
  // Dust runs along the band in branching lanes.
  float lane = 1. - abs(noise(vec2(along * 2.4, off * 6.) + salt.wy + n * 1.1)) * 2.6;
  float dust = smoothstep(.05, .75, lane - abs(off + .02) / wide * .5) + .5 * smoothstep(.2, .8, 1. - abs(m) * 6.);
  float glow = body * (1. + 1.25 * n + .9 * m) - dust * .46 * body;
  float g = grain * .30;
  ink = mix(ink, galaxyEdge.rgb, sat(smoothstep(.06, .52, glow + g * .5) * .85));
  ink = mix(ink, galaxyGlow.rgb, sat(smoothstep(.40, 1.0, glow + g)) * .85);
  ink = mix(ink, galaxyHeart.rgb, sat(smoothstep(.70, 1.30, glow + g * .8 + core * .16)));
  vec3 dots = starsAt(page + 7.3, 150., sat(glow * .75), .0011) + starsAt(page + 3.1, 82., sat(glow * .42), .0016);
  return ink + dots * .8;
}

/** A spiral galaxy seen from outside, tilted: arms that wind out of a bright heart, with dust along their inner edges. */
vec3 spiralOn(vec3 ink, vec2 page) {
  vec2 q = turn(band.x) * (page - band.yz) / band.w;
  float bulge = exp(-dot(q * vec2(1., 1.5), q * vec2(1., 1.5)) * 150.);
  q.y /= .44;
  vec2 bent = q + .11 * vec2(noise(q * 2.3 + salt.xy), noise(q * 2.3 + salt.zw)) + .040 * vec2(noise(q * 7. + salt.xy), noise(q * 7. - salt.zw));
  float r = length(bent), a = atan(bent.y, bent.x);
  float wind = log(r + .05) * 3.6;
  float phase = a * 2. - wind;
  float n = fbm(q * 4.2 + salt.zw, 4);
  float fine = fbm(turn(-wind * .5) * q * 12. + salt.xy, 4);
  float arm = pow(.5 + .5 * cos(phase + .5 * n), 1.8), spur = pow(.5 + .5 * cos(phase + 2.9 + 1.4 * n), 3.);
  float lane = pow(.5 + .5 * cos(phase + 1.15 + .6 * fine), 4.);
  float fade = exp(-r * 1.55) * smoothstep(1.35, .55, r);
  float body = fade * (.16 + 1.10 * arm + .40 * spur) * (1. + 1.0 * n + .8 * fine);
  body *= 1. - .80 * lane * smoothstep(.06, .20, r);
  float core = exp(-r * r * 60.) * .85 + bulge * .9;
  float halo = exp(-dot(page - band.yz, page - band.yz) / (band.w * band.w) * 2.6);
  float g = grain * .20;
  float light = body + core;
  ink = mix(ink, galaxyEdge.rgb * .8, sat(halo * .75 + g * halo));
  ink = mix(ink, galaxyEdge.rgb * 1.15, sat(smoothstep(.06, .30, light + g * .5)) * .9);
  ink = mix(ink, galaxyGlow.rgb, sat(smoothstep(.22, .62, light + g)));
  // Where stars are being born, along the arms.
  float nursery = smoothstep(.60, .78, .5 + .5 * noise(turn(-wind * .4) * q * 9. + 5.)) * arm * smoothstep(.95, .5, r) * smoothstep(.10, .22, r);
  ink = mix(ink, mix(galaxyGlow.rgb, vec3(1., .50, .66), .65), sat(nursery * .9));
  ink = mix(ink, galaxyHeart.rgb, sat(smoothstep(.62, 1.15, light + g * .7)));
  float dense = sat(body * 1.2 + halo * .1);
  vec3 dots = starsAt(page + 7.3, 150., dense * .8, .0011) + starsAt(page + 3.1, 88., dense * .5, .0016) + starsAt(page + 1.7, 40., dense * .30, .0024);
  return ink + dots * .9;
}

/** Curtains of light, each hanging from a line that wanders over the sky. */
vec3 auroraOn(vec3 ink, vec2 page) {
  for (float i = 0.; i < 3.; i++) {
    float shift = salt.x + i * 13.7;
    float bend = .30 * noise(vec2(page.x * .75 + shift, i)) + .12 * noise(vec2(page.x * 2.1 + shift, i + 4.));
    float foot = horizon + (pageTop - horizon) * (.30 + .17 * i) + bend * .55;
    float up = page.y - foot;
    float fold = page.x + .16 * noise(vec2(page.x * 2.6 + shift, page.y * .7));
    float rays = .5 + .5 * noise(vec2(fold * 15. + shift, i * 3.)) + .35 * noise(vec2(fold * 43. + shift, i));
    float tall = (pageTop - horizon) * (.24 + .22 * rays);
    float veil = smoothstep(-.012, .03, up) * exp(-max(up, 0.) / tall) * (.45 + .75 * rays) * (.75 + .5 * noise(vec2(page.x * 1.3 - shift, 8.)));
    float g = grain * .16;
    vec3 tint = mix(auroraLow.rgb, auroraHigh.rgb, smoothstep(.0, 1.5, up / tall + g));
    ink = 1. - (1. - ink) * (1. - tint * sat(veil + g * veil) * auroraLow.w * (1. - i * .22));
  }
  return ink;
}

/** The face of a moon or a planet: x and y across its disk, from -1 to 1. */
vec3 faceOf(vec2 q) {
  float z = sqrt(max(1. - dot(q, q), 0.));
  vec3 n = vec3(q, z);
  float tone;
  vec3 light = orbLight.rgb, shade = orbShade.rgb;
  if (sun.w < 3.5) {
    vec2 s = q * (1. + .35 * dot(q, q));
    float seas = fbm(s * 1.5 + orb.x, 4) + .25 * noise(s * 1.1 - orb.x);
    float pits = 0.;
    for (float i = 0.; i < 7.; i++) {
      vec2 r = rand2(vec2(i, 7.) + orb.x) * 1.5 - .75;
      float size = .05 + .13 * rand(vec2(i, 9.) + orb.x) * rand(vec2(i, 11.));
      float d = length(s - r) / size;
      pits += (smoothstep(1.25, 1., d) - smoothstep(1., .75, d)) * .5 - smoothstep(1., .5, d) * .16;
    }
    tone = .86 - .42 * smoothstep(.02, .22, seas) + pits * .5 + .1 * noise(s * 9.);
  } else {
    vec2 s = turn(orb.y) * q;
    float bands = s.y * (1. + .12 * s.x * s.x) + .05 * noise(vec2(s.x * 2.2, s.y * 6.) + orb.x) + .02 * noise(vec2(s.x * 5., s.y * 19.));
    tone = .55 + .42 * noise(vec2(orb.x, bands * 4.6)) + .22 * noise(vec2(orb.x + 7., bands * 13.));
  }
  vec3 ink = mix(shade, light, edge(.50, .5, tone, grain));
  // The night side.
  float day = dot(n, normalize(vec3(orb.z, .32, orb.w)));
  return mix(mix(skyInk(vec2(sun.x, sun.y)), shade, .16), ink, edge(.10, .34, day, grain));
}

vec3 orbOn(vec3 ink, vec2 page) {
  vec2 q = (page - sun.xy) / sun.z;
  float d = length(q);
  float soft = pixel / sun.z;
  if (sun.w < 1.5) return mix(ink, sunInk.rgb, 1. - smoothstep(1. - soft, 1. + soft, d));
  bool ringed = sun.w > 3.5 && orbShade.w > .5;
  vec2 s = turn(orb.y) * q;
  s.y *= 4.2;
  float r = length(s);
  float gaps = smoothstep(1.34, 1.38, r) * smoothstep(2.28, 2.22, r) * (1. - .8 * smoothstep(.035, .015, abs(r - 1.90))) * (.62 + .38 * noise(vec2(r * 15., 2.)));
  vec3 ring = mix(orbShade.rgb, orbLight.rgb, .55 + .45 * noise(vec2(r * 9., 5.)));
  if (ringed && s.y > 0.) ink = mix(ink, ring, gaps * .9);
  if (d < 1. + soft) ink = mix(ink, faceOf(q), 1. - smoothstep(1. - soft, 1. + soft, d));
  if (ringed && s.y <= 0.) ink = mix(ink, ring, gaps * .95);
  return ink;
}

/** High clouds, spread on a ceiling that runs to the horizon. */
vec3 ceilingOn(vec3 ink, vec2 page) {
  float up = page.y - horizon;
  if (up < 0.) return ink;
  float away = 1. / (up + clouds.w);
  vec2 q = vec2(page.x * away * .8, away * 1.5) * clouds.y + salt.xy;
  vec2 bend = vec2(noise(q * .7 + 3.), noise(q * .7 + 9.)) * .6;
  float n = fbm(q + bend, 5);
  if (clouds.x > 1.) {
    // A storm's clouds hang in rolls, dark underneath, and let some light through where they part.
    vec2 p = vec2(page.x * away * .55, away * 1.25) * clouds.y + salt.xy;
    p += .55 * vec2(noise(p * .6 + 3.), noise(p * .6 + 9.));
    float roll = 1. - abs(noise(p * 1.1)) * 1.7, roll2 = 1. - abs(noise(p * 2.3 + 7.)) * 1.7;
    float mass = roll * .62 + roll2 * .26 + fbm(p * 4., 3) * .30;
    float lit = mass * .72 + .30 * exp(-up * 5.) - .10 * smoothstep(.2, .9, up / (pageTop - horizon)) + .10;
    vec3 cloud = mix(cloudShade.rgb * .80, cloudShade.rgb * 1.15, edge(.22, .16, lit, grain));
    cloud = mix(cloud, cloudMid.rgb, edge(.42, .18, lit, grain) * .9);
    cloud = mix(cloud, cloudLight.rgb, edge(.62, .18, lit, grain) * .7);
    float over = smoothstep(.0, .10, up + .05 * noise(vec2(page.x * 4., 1.) + salt.zw));
    return mix(ink, cloud, over * clouds.z);
  }
  vec2 toSun = normalize(vec2(sun.x - page.x, (page.y - sun.y) * .6) + 1e-4);
  float n2 = fbm(q + bend + toSun * .17, 4);
  float body = n * 1.6 - (1. - clouds.x) * .9 + .1;
  float cover = edge(.12, .10, body, grain) * smoothstep(0., .14, up);
  float tone = .46 + (n - n2) * 2.3 - body * .42;
  vec3 cloud = mix(cloudShade.rgb, cloudMid.rgb, edge(.26, .20, tone, grain));
  cloud = mix(cloud, cloudLight.rgb, edge(.56, .22, tone, grain));
  return mix(ink, cloud, cover * clouds.z);
}

/** A heap of round masses on a flat foot, the nearer before the farther, lit from the sun's side. */
vec3 heapOn(vec3 ink, vec2 page, vec4 cloud) {
  vec2 q = (page - cloud.xy) / cloud.z;
  if (abs(q.x) > 1.5 || q.y > 1.05 || q.y < -.30) return ink;
  vec2 rough = vec2(noise(q * 5. + cloud.w), noise(q * 5. - cloud.w)) * .045 + vec2(noise(q * 13. + cloud.w), noise(q * 13. - cloud.w)) * .018;
  vec2 p = q + rough;
  vec2 way = normalize(vec2(sun.x - cloud.x, max(sun.y - cloud.y, .1) + .25));
  float tone = 0., body = 0.;
  for (float i = 0.; i < 18.; i++) {
    vec2 r = rand2(vec2(i, cloud.w)), r2 = rand2(vec2(i, cloud.w + 5.));
    float layer = floor(i / 6.), k = mod(i, 6.) / 5. * 2. - 1.;
    float reach = 1.12 - .12 * layer, tall = (.62 - .20 * layer) * pow(max(1. - k * k * .82, 0.), .8);
    vec2 c = vec2(k * reach + (r.x - .5) * .26, tall * (.45 + .55 * r.y) - .05);
    float size = (.30 - .05 * layer) * (1.1 - .55 * abs(k)) * (.72 + .5 * r2.x);
    vec2 o = (p - c) / size;
    float d = length(o);
    if (d < 1. && p.y > -.04 - .02 * noise(vec2(p.x * 7., 3.))) {
      body = 1.;
      vec3 n = vec3(o, sqrt(max(1. - d * d, 0.)));
      tone = .42 + .52 * dot(n.xy, way) + .16 * n.z + .20 * (p.y - .1) - .1 * layer * (1. - sat(p.y * 2.));
    }
  }
  if (body < .5) return ink;
  vec3 mass = mix(cloudShade.rgb, cloudMid.rgb, edge(.30, .16, tone, grain));
  mass = mix(mass, cloudLight.rgb, edge(.56, .14, tone, grain));
  float foot = edge(.5, .9, sat((q.y + .05) * 2.6) + .25, grain);
  float far = 1. - sat((cloud.y - horizon) * 2.4);
  // What it hides is gone, also where it frays: no moon shines through a cloud.
  vec3 back = mix(ink, skyInk(page), step(length(page - sun.xy), sun.z * 1.02));
  return mix(back, mix(mass, skyInk(page), .04 + .26 * far), foot * clouds.z);
}

/** The bow stands opposite the sun, over a band of darker sky, with its red on the outside. */
vec3 rainbowOn(vec3 ink, vec2 page) {
  vec2 q = page - vec2(-sun.x * .25, horizon - .06);
  float r = length(q) / min(pageHalf * 1.2, (pageTop - horizon) * .88);
  float t = (r - .84) / .16;
  if (t < -.4 || t > 1.2) return ink;
  float band = floor(clamp(t + grain * .03, 0., .999) * 6.);
  vec3 bow = band < 1. ? vec3(.52, .36, .74) : band < 2. ? vec3(.30, .52, .82) : band < 3. ? vec3(.36, .70, .52)
    : band < 4. ? vec3(.97, .82, .36) : band < 5. ? vec3(.95, .58, .28) : vec3(.86, .33, .30);
  float a = smoothstep(-.01, .02, t) * smoothstep(1.01, .98, t) * (.80 - .35 * smoothstep(.25, .0, (page.y - horizon) / (pageTop - horizon)));
  return mix(ink, bow, a * .86);
}

float boltAt(vec2 page) {
  float down = (bolt.y - page.y) / (bolt.y - horizon + .02);
  if (bolt.w <= 0. || down > 1.) return 0.;
  if (down < 0.) return bolt.w * (exp(-length(page - bolt.xy) * 7.) * .26 + exp(-length(page - bolt.xy) * 34.) * .3);
  float sway = (.10 * noise(vec2(page.y * 3.1, bolt.z)) + .045 * noise(vec2(page.y * 11., bolt.z)) + .018 * noise(vec2(page.y * 37., bolt.z))) * smoothstep(0., .2, down);
  float d = abs(page.x - bolt.x - sway * (.3 + down));
  float fork = smoothstep(.42, .44, down);
  float sway2 = sway + (down - .43) * .34 + .05 * noise(vec2(page.y * 13., bolt.z + 8.));
  d = min(d, abs(page.x - bolt.x - sway2) + (1. - fork) * 9. + .0015);
  float core = 1. - smoothstep(.0012, .0036 + pixel, d);
  return max(core, exp(-d * 34.) * .42 + exp(-d * 7.) * .26) * bolt.w;
}

void main() {
  vec2 page = at * vec2(pageHalf * 2., pageTop) - vec2(pageHalf, 0);
  if (mirrored > .5) page.y = 2. * horizon - page.y;
  grain = speckle(gl_FragCoord.xy);

  // The sky's inks run into each other, or lie in steps as cut paper does.
  vec2 soft = page + vec2(0, grain * .045);
  if (skyShape.z > 0.) {
    float bow = .10 * exp(-pow((page.x - sun.x) * 1.1, 2.));
    float step_ = (pageTop - horizon) / skyShape.z;
    float level = (page.y - bow - horizon + .012 * noise(vec2(page.x * 1.7, 2.) + salt.xy)) / step_;
    float cut = floor(level) + .5 + (smoothstep(.93, 1., fract(level) + grain * .05));
    soft.y = mix(soft.y, horizon + bow + cut * step_, .82);
  }
  vec3 ink = skyInk(soft);

  if (heavens.y > 1.5) ink = spiralOn(ink, page);
  else if (heavens.y > 0.) ink = galaxyOn(ink, page);
  if (heavens.x > 0.) {
    float clear = heavens.x * smoothstep(.02, .30, page.y - horizon) * smoothstep(sun.z * 1.2, sun.z * 1.2 + .22, length(page - sun.xy));
    ink += (starsAt(page, 34., .34, .0021) + starsAt(page + 5., 13., .22, .0036) + starsAt(page + 9., 78., .34, .0011) * .7) * clear;
  }

  // Light around the sun or moon: an even glow, rings, or rays.
  vec2 fromSun = page - sun.xy;
  float d = length(fromSun);
  float glow = exp(-max(d - sun.z, 0.) * glowInk.w) * .85;
  if (rays.x > .5 && rays.x < 1.5) {
    float ring = 0.;
    for (float i = 1.; i < 5.; i++) ring += (1. - smoothstep(-pixel, pixel, d - sun.z * (1. + i * i * rays.y))) * (.30 - .03 * i);
    glow = glow * .35 + ring * .62;
  } else if (rays.x > 1.5) {
    float spoke = abs(fract(atan(fromSun.y, fromSun.x) / 6.2832 * rays.z + rays.y) - .5) * 2.;
    float beam = edge(.5, .05 + .02 / max(d, .02), spoke, 0.);
    glow = glow * .7 + beam * .30 * exp(-d * 1.25);
  }
  ink = mix(ink, glowInk.rgb, sat(glow * skyShape.w + grain * .05 * glow));

  if (heavens.z > 0.) ink = rainbowOn(ink, page);
  if (sun.z > 0.) ink = orbOn(ink, page);
  if (auroraLow.w > 0.) ink = auroraOn(ink, page);
  if (clouds.x > 1.) ink = ceilingOn(ink, page);
  for (int i = 0; i < ${cloudCount}; i++) if (heaps[i].z > 0.) ink = heapOn(ink, page, heaps[i]);
  if (clouds.x > 0. && clouds.x <= 1.) ink = ceilingOn(ink, page);
  // It strikes out of the clouds, and lights them.
  float strike = sat(boltAt(page));
  ink = mix(ink, vec3(.96, .97, 1.), strike * mix(1., smoothstep(-.05, .3, (bolt.y - page.y) + .12 * noise(page * 6.)), .7));
  color = vec4(ink, 1);
}
`
