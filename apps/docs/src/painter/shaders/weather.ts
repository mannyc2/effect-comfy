/** What is in the air before everything else: a lighthouse's beams, rain, falling snow and birds. */
import { air, common } from "./common.ts"

export const beams = /* glsl */ `${common}
${air}
in vec2 at;
out vec4 color;

float beamAt(vec2 q, float angle, float grain) {
  vec2 p = turn(-angle) * q;
  if (p.x < 0.) return 0.;
  float wide = lantern.z * .7 + p.x * beams.y;
  float off = abs(p.y) / wide;
  // A bright core in a fainter sheath, both dissolving at their edges.
  float body = .40 * (1. - edge(.92, .14, off, grain)) + .60 * (1. - edge(.46, .30, off, grain));
  float dust = .88 + .30 * noise(vec2(p.x * 4., p.y * 13.) + salt.xy);
  return body * dust * exp(-p.x / beams.z * 1.6) * smoothstep(0., lantern.z * 1.2, p.x);
}

void main() {
  vec2 page = at * vec2(pageHalf * 2., pageTop) - vec2(pageHalf, 0);
  if (mirrored > .5) page.y = 2. * horizon - page.y;
  float grain = speckle(gl_FragCoord.xy + 17.);
  vec2 q = page - lantern.xy;
  float light_ = beamAt(q, beams.x, grain) + beams.w * beamAt(q, beams.x + 3.05, grain);
  float d = length(q) / lantern.z;
  float halo = .80 * exp(-d * d * .30) + .32 * exp(-d * .38);
  float a = sat((light_ * .74 + halo * (1. + grain * .4)) * lantern.w);
  // Screened, so that what is behind it still shows.
  color = vec4(lanternInk.rgb * a, a * .74);
}
`

export const weather = /* glsl */ `${common}
in vec2 at;
out vec4 color;

vec4 sheet = vec4(0);
void lay(vec3 ink, float a) { sheet = vec4(ink * a, a) + sheet * (1. - a); }

float rainAt(vec2 page) {
  float sum = 0.;
  for (float i = 0.; i < 3.; i++) {
    float size = 1. + i * .8;
    vec2 q = turn(weather.y + .03 * i) * page * vec2(66., 4.6) / size + i * 19.3;
    float column = floor(q.x);
    q.y += rand(vec2(column, i)) * 40.;
    vec2 r = rand2(vec2(column, floor(q.y)) + i * 57.);
    float along = fract(q.y), off = abs(fract(q.x) - .2 - .6 * r.x);
    float drop = (1. - smoothstep(.04, .11, off)) * smoothstep(.0, .6, along) * smoothstep(1., .75, along) * step(r.y, .5);
    sum = max(sum, drop * (.22 + .12 * i));
  }
  return sum * (.65 + .6 * noise(page * 1.3 + salt.xy));
}

float snowAt(vec2 page) {
  float sum = 0.;
  for (float i = 0.; i < 5.; i++) {
    float cells = 40. / (1. + i * .55);
    vec2 q = turn(.2 * i + weather.y) * page * cells + i * 13.1 + .3 * noise(page * 3. + i);
    vec2 cell = floor(q), r = rand2(cell + i * 41.);
    float size = .05 + .11 * r.x * r.x;
    float d = length(q - cell - .25 - .5 * rand2(cell + i * 91.));
    float soft = i > 3. ? size * 1.4 : size * .35 + pixel * cells;
    sum = max(sum, (1. - smoothstep(size, size + soft, d)) * step(r.y, i > 3. ? .16 : .5) * (i > 3. ? .42 : .55 + .1 * i));
  }
  return sum;
}

/** A bird far off: two bent strokes. */
float birdAt(vec2 q, float beat) {
  float x = abs(q.x);
  float wing = beat * (x * 1.5 - x * x * 1.9) - .16 * x;
  float thick = .085 * (1. - x) + .012;
  return max(abs(q.y - wing) - thick, x - 1.);
}

void main() {
  vec2 page = at * vec2(pageHalf * 2., pageTop) - vec2(pageHalf, 0);
  if (birds.z > 0.) {
    float side = sign(light.x), line = pixel / birds.z;
    for (float i = 0.; i < birds.w; i++) {
      // They fly in a loose slanting line behind the first.
      vec2 r = rand2(vec2(i, 3.) + floor(salt.xy)), r2 = rand2(vec2(i, 8.) + floor(salt.xy));
      float arm = mod(i, 2.) * 2. - 1., rank = ceil(i * .5);
      float size = birds.z * (.62 + .6 * r2.x) * (1. - .035 * i);
      vec2 c = birds.xy + vec2(-side * rank * (1.45 + .7 * r.x), arm * rank * .52 + (r.y - .5) * 1.3) * birds.z * 1.3;
      vec2 q = turn((r.x - .5) * .5) * (page - c) / size;
      lay(mix(skyTop.rgb, soilShade.rgb, .5) * .72, sat(.5 - birdAt(q, .30 + .75 * r2.y) / line * .8));
    }
  }
  if (weather.x > 0.) lay(mix(skyLow.rgb, vec3(1), .40), rainAt(page) * weather.x);
  if (weather.z > 0.) lay(mix(snowLight.rgb, vec3(1), .7), snowAt(page) * weather.z);
  color = sheet;
}
`
