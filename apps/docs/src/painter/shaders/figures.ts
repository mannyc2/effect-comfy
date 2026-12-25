/**
 * What a picture is of: figures that stand in the land, each drawn flat on a
 * card that faces the viewer. A card is measured in its figure's height, from
 * the middle of its foot.
 */
import { air, common } from "./common.ts"

export const figureVertex = /* glsl */ `${common}
${air}
uniform vec4 stand;
uniform vec4 card;
out vec2 at;
flat out float line;
flat out float mist;
flat out vec3 airInk;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  at = mix(card.xy, card.zw, corner);
  float up = stand.y + at.y * stand.w;
  if (mirrored > .5) up = -up;
  vec2 page = vec2(focal * (stand.x + at.x * stand.w) / stand.z, horizon + focal * (up - eye) / stand.z);
  line = pixel * stand.z / (focal * stand.w);
  mist = hazeAt(stand.z, stand.y + stand.w * .5) * hazeShape.y * hazeShape.z;
  airInk = inHaze(vec3(0), 1e4, 0., vec2(focal * stand.x / stand.z, 0));
  float depth = depths.y / (depths.y - depths.x) * (1. - depths.x / stand.z);
  gl_Position = vec4(page.x / pageHalf, page.y / pageTop * 2. - 1., depth * 2. - 1., 1);
}
`

export const kit = /* glsl */ `${common}
uniform vec4 stand;
uniform vec4 manner;
uniform vec3 inks[8];
in vec2 at;
flat in float line;
flat in float mist;
flat in vec3 airInk;
out vec4 color;

#define paintLight inks[0]
#define paintShade inks[1]
#define wallLight inks[2]
#define wallShade inks[3]
#define darkLight inks[4]
#define darkShade inks[5]
#define lamp inks[6]
#define lit manner.w

vec4 sheet = vec4(0);
float grain = 0.;

/** Lays an ink where \`d\`, a distance, is below 0. */
void lay(float d, vec3 ink) {
  float a = sat(.5 - d / line);
  sheet = vec4(ink * a, a) + sheet * (1. - a);
}
void lay(float d, vec3 ink, float strength) {
  float a = sat(.5 - d / line) * strength;
  sheet = vec4(ink * a, a) + sheet * (1. - a);
}
/** Adds light. */
void shine(vec3 ink, float strength) {
  sheet.rgb = mix(sheet.rgb, ink * max(sheet.a, strength), strength);
  sheet.a = max(sheet.a, strength);
}
vec3 toned(vec3 light, vec3 shade, float tone) {
  vec3 mid = mix(shade, light, .5);
  return mix(mix(shade, mid, edge(.33, .10, tone, grain)), light, edge(.64, .10, tone, grain));
}

float box(vec2 p, vec2 c, vec2 r) {
  vec2 q = abs(p - c) - r;
  return length(max(q, 0.)) + min(max(q.x, q.y), 0.);
}
float rod(vec2 p, vec2 a, vec2 b, float r) {
  vec2 pa = p - a, ba = b - a;
  return length(pa - ba * sat(dot(pa, ba) / dot(ba, ba))) - r;
}
/** The side of the line from a to b that \`p\` is on: below 0 on its left. */
float beyond(vec2 p, vec2 a, vec2 b) {
  vec2 way = normalize(b - a);
  return dot(p - a, vec2(way.y, -way.x));
}
float tri(vec2 p, vec2 a, vec2 b, vec2 c) { return max(beyond(p, a, b), max(beyond(p, b, c), beyond(p, c, a))); }
float quad(vec2 p, vec2 a, vec2 b, vec2 c, vec2 d) {
  return max(max(beyond(p, a, b), beyond(p, b, c)), max(beyond(p, c, d), beyond(p, d, a)));
}

void deliver() {
  sheet.rgb = mix(sheet.rgb, airInk * sheet.a, mist);
  color = sheet;
}
`

export const lighthouse = /* glsl */ `${kit}
/** Where light comes from across a round thing: 1 on the lit edge, 0 on the far one. */
float round_(float n) { return sat(.58 - n * sign(light.x) * -.62 - .30 * n * n); }

void house(vec2 p) {
  float s = -sign(manner.y);
  p.x = (p.x - manner.y) * s;
  bool front = light.x * s > 0.;
  vec3 a = front ? wallLight : wallShade, b = front ? wallShade : mix(wallShade, wallLight, .55);
  lay(quad(p, vec2(-.10, 0), vec2(.02, 0), vec2(.02, .085), vec2(-.10, .085)), a);
  lay(tri(p, vec2(-.10, .084), vec2(.02, .084), vec2(-.04, .148)), a);
  lay(quad(p, vec2(.02, 0), vec2(.16, .004), vec2(.16, .083), vec2(.02, .085)), b);
  lay(quad(p, vec2(.028, .076), vec2(.170, .076), vec2(.115, .150), vec2(-.04, .154)), front ? paintShade : paintLight);
  lay(rod(p, vec2(-.112, .078), vec2(-.04, .152), .0045), darkLight);
  lay(box(p, vec2(.075, .150), vec2(.011, .022)), darkLight);
  vec3 pane = mix(darkShade, lamp, lit);
  lay(box(p, vec2(-.04, .046), vec2(.013, .020)), pane);
  lay(box(p, vec2(.062, .046), vec2(.012, .016)), pane);
  lay(box(p, vec2(.118, .046), vec2(.012, .016)), pane);
}

void main() {
  grain = speckle(gl_FragCoord.xy);
  vec2 p = at;
  if (manner.z < .5) house(p);

  float top = .735;
  float r = mix(.088, .054, pow(sat(p.y / top), .85)) + .020 * exp(-max(p.y, 0.) * 22.);
  float n = clamp(p.x / r, -1., 1.);
  float bow = sqrt(max(1. - n * n, 0.));
  float v = p.y - .014 * bow * p.y;
  float tone = round_(n);
  float stripe = manner.x < 1. ? step(.5, fract(v / top * 2.5 + .02)) : manner.x < 2. ? step(.30, v) * step(v, .56) : manner.x < 3. ? step(.5, fract(v / top * 1.5 + n * .22)) : 1.;
  vec3 wall = mix(toned(wallLight, wallShade, tone), toned(paintLight, paintShade, tone), stripe);
  lay(max(abs(p.x) - r, max(-p.y, p.y - top)), wall);
  // Slits up the tower, and a door.
  for (float i = 0.; i < 3.; i++) {
    vec2 c = vec2(-.012 * sign(light.x) * (1. - i * .3), .20 + i * .19);
    lay(box(p, c, vec2(.0075, .017)), mix(darkShade, lamp, lit));
    lay(box(p, c - vec2(0, .020), vec2(.011, .0025)), wallLight);
  }
  lay(max(box(p, vec2(.0, .035), vec2(.019, .035)), length(p - vec2(0, .045)) - .031), darkShade);

  // The gallery on its brackets, with a rail.
  float g = p.y - .010 * sqrt(max(1. - pow(p.x / .085, 2.), 0.));
  float flare = mix(.056, .084, smoothstep(.700, .742, g));
  lay(max(abs(p.x) - flare, max(.700 - g, g - .742)), toned(darkLight, darkShade, round_(p.x / .084)));
  lay(max(abs(p.x) - .088, abs(g - .748) - .007), toned(wallLight, wallShade, round_(p.x / .088)));

  // The lantern: glass between thin bars around the lamp, under a dome.
  float l = p.x / .046;
  vec3 glass = mix(mix(airInk, wallLight, .35), lamp, max(lit, .15));
  glass = mix(glass, vec3(1), lit * exp(-dot(p - vec2(0, .806), p - vec2(0, .806)) * 1500.));
  lay(max(abs(p.x) - .046, abs(p.y - .805) - .050), glass);
  for (float i = -2.; i < 3.; i++) lay(max(abs(p.x - .046 * sin(i * .72)) - .0022, abs(p.y - .805) - .050), darkShade);
  lay(max(abs(p.x) - .046, abs(p.y - .806) - .0018), darkShade);
  lay(max(abs(p.x) - .056, abs(p.y - .858) - .006), darkLight);
  float dome = .054 * sqrt(max(1. - pow((p.y - .862) / .070, 2.), 0.));
  lay(max(abs(p.x) - dome, .862 - p.y), toned(paintLight, paintShade, round_(p.x / max(dome, .001))));
  lay(length(p - vec2(0, .938)) - .010, darkLight);
  lay(rod(p, vec2(0, .938), vec2(0, .995), .0024), darkShade);
  // The rail stands in front of the lantern.
  float rail = max(abs(p.x) - .086, min(abs(p.y - .790) - .0018, abs(p.y - .772) - .0012));
  float posts = max(abs(p.x) - .086, max(abs(fract(p.x / .0215 + .5) - .5) * .0215 - .0014, abs(p.y - .772) - .019));
  lay(min(rail, posts), darkShade);
  deliver();
}
`

export const sailboat = /* glsl */ `${kit}
float bent(vec2 p, vec2 a, vec2 b, float bow) {
  // The side of an arc from a to b that p is on.
  vec2 way = b - a;
  float t = sat(dot(p - a, way) / dot(way, way));
  return beyond(p, a, b) - bow * 4. * t * (1. - t);
}
void main() {
  grain = speckle(gl_FragCoord.xy);
  vec2 p = turn(manner.y) * at;
  float s = sign(light.x);
  p.x *= manner.x;
  float day = light.x * manner.x;

  lay(rod(p, vec2(.028, .06), vec2(.020, 1.), .0050), darkLight);
  lay(rod(p, vec2(.33, .085), vec2(.021, .93), .0012), darkShade);
  lay(rod(p, vec2(-.31, .08), vec2(.020, .985), .0010), darkShade);

  // The mainsail: its cloth fills, so the shade starts along a curve.
  vec2 a = vec2(.014, .145), b = vec2(-.315, .130), c = vec2(.012, .965);
  float main_ = max(max(bent(p, b, a, .010), bent(p, c, b, .040)), beyond(p, a, c));
  float across = (p.x - .014) / -.33 / max(1.02 - p.y, .05);
  float full = day < 0. ? 1. - across : across;
  float tone = .30 + .62 * smoothstep(.0, .85, full) - .10 * sin(p.y * 3.);
  lay(main_, toned(paintLight, paintShade, tone));
  float seam = abs(fract((p.y + p.x * .16) * 7.5) - .5) / 7.5;
  lay(max(main_, seam - .0010), paintShade, .55);
  // The jib overlaps it, before the mast.
  vec2 d = vec2(.322, .100), e = vec2(-.045, .150), f = vec2(.026, .880);
  float jib = max(max(bent(p, e, d, -.012), bent(p, d, f, .012)), bent(p, f, e, -.030));
  float along = (p.x + .04) / .36 + (p.y - .1) * .42;
  float fullJib = day < 0. ? 1. - along : along;
  lay(jib + .004, paintShade, .35);
  lay(jib, toned(wallLight, wallShade, .26 + .72 * smoothstep(.05, .8, fullJib)));
  float seam2 = abs(fract((p.y - p.x * .5) * 7.5) - .5) / 7.5;
  lay(max(jib, seam2 - .0010), wallShade, .55);
  lay(rod(p, vec2(.03, .128), vec2(-.33, .118), .0065), darkLight);

  // The hull, with its sheer line and a stripe.
  float sheer = .072 + .055 * pow(abs(p.x + .02) / .38, 2.) * (p.x > 0. ? 1.25 : .7);
  float keel = p.x > 0. ? mix(.245, .372, sat(p.y / .125)) : mix(-.30, -.352, sat(p.y / .1));
  float hull = max(max(p.y - sheer, -p.y - .03), p.x > 0. ? p.x - keel : keel - p.x);
  float hullTone = day < 0. ? .72 - p.x * .9 : .5 + p.x * .9;
  lay(hull, toned(darkLight, darkShade, hullTone - (p.y < .022 ? .5 : 0.)));
  lay(max(hull, abs(p.y - sheer + .010) - .0065), wallLight);
  lay(max(hull, abs(p.y - sheer + .026) - .0022), paintLight);
  lay(max(max(abs(p.x + .06) - .115, .068 - p.y), p.y - .115 + .03 * abs(p.x + .06)), toned(wallLight, wallShade, day < 0. ? .3 : .8));
  for (float i = 0.; i < 3.; i++) lay(length((p - vec2(-.13 + i * .055, .094)) * vec2(1., 1.5)) - .012, mix(darkShade, lamp, lit));
  // The pennant.
  float flap = 1. - .012 * sin(p.x * 60.);
  lay(tri(vec2(p.x, p.y * flap), vec2(.020, 1.), vec2(-.10, .965), vec2(.020, .945)), paintLight);
  // Where the water starts, a line of foam.
  float foam = abs(p.y + .004 + .004 * noise(vec2(p.x * 40., 1.))) - .006 * (1. - pow(abs(p.x) / .42, 4.));
  if (mirrored < .5) lay(max(foam, abs(p.x + .02) - .40), wallLight);
  deliver();
}
`

export const cabin = /* glsl */ `${kit}
vec3 logs(vec3 light, vec3 shade, float v, float tone) {
  float course = fract(v / .036);
  return toned(light, shade, tone + .30 * (.5 - course) - .5 * smoothstep(.82, .95, course));
}
void pane(vec2 p, vec2 c, vec2 r, float lean) {
  vec2 q = p - c;
  q.y -= q.x * lean;
  vec3 glow = mix(lamp, vec3(1, .97, .86), sat(1. - length(q / r) * .8) * .7);
  vec3 dark = mix(darkShade, airInk, .4);
  lay(box(q, vec2(0), r + .013), wallShade * .8);
  lay(box(q, vec2(0), r), mix(dark, glow, lit));
  lay(min(abs(q.x), abs(q.y)) - .0035 + 1e3 * step(.0, box(q, vec2(0), r)), wallShade * .8);
}
void main() {
  grain = speckle(gl_FragCoord.xy);
  vec2 p = at;
  p.x *= manner.x;
  float day = light.x * manner.x;
  float frontTone = day < 0. ? .78 : .26, sideTone = day < 0. ? .24 : .74;
  // Smoke drifts from the chimney, wider and thinner as it goes.
  float rise = p.y - 1.02;
  if (rise > 0. && manner.z > 0.) {
    float drift = .30 + .16 * rise * rise + .05 * noise(vec2(rise * 3., 2.)) + rise * .22;
    float wide = .030 + .105 * rise;
    float puff = abs(p.x - drift) - wide * (1. + .5 * noise(vec2(p.x * 7., p.y * 7. - 3.)));
    float a = edge(.5, .5, sat(.5 - puff / (wide * 1.2)), grain) * (1. - smoothstep(.15, .95, rise)) * .75;
    sheet = vec4(mix(airInk, wallLight, .5) * a, a);
  }
  lay(box(p, vec2(.30, .86), vec2(.052, .17)), toned(darkLight, darkShade, day < 0. ? .72 - (p.x - .30) * 9. : .4 + (p.x - .30) * 9.));
  lay(box(p, vec2(.30, 1.02), vec2(.064, .018)), snowLight.w > 0. ? snowLight.rgb : darkShade);

  // The gable end, the long side, and the roof over both.
  vec2 a = vec2(-.46, 0), b = vec2(.06, -.012), c = vec2(.06, .40), d = vec2(-.46, .40), apex = vec2(-.20, .86);
  lay(quad(p, b, vec2(.70, .012), vec2(.70, .385), c), logs(wallLight, wallShade, p.y - .02 * p.x, sideTone));
  lay(quad(p, a, b, c, d), logs(wallLight, wallShade, p.y, frontTone));
  lay(tri(p, d, c, apex), logs(wallLight, wallShade, p.y, frontTone - .12));
  lay(max(quad(p, b, vec2(.70, .012), vec2(.70, .385), c), .305 - p.y), wallShade * .72, .8);
  pane(p, vec2(-.33, .205), vec2(.058, .068), 0.);
  pane(p, vec2(.255, .200), vec2(.062, .064), .02);
  pane(p, vec2(.510, .204), vec2(.055, .062), .02);
  pane(p, vec2(-.20, .545), vec2(.038, .044), 0.);
  lay(box(p, vec2(-.115, .150), vec2(.066, .152)), wallShade * .62);
  lay(box(p, vec2(-.115, .148), vec2(.054, .140)), toned(paintLight, paintShade, frontTone));
  lay(length(p - vec2(-.078, .140)) - .007, lamp);

  vec3 tiles = toned(paintLight, paintShade, (day < 0. ? .30 : .80) - .25 * step(.78, fract((p.y - p.x * .03) / .046)));
  float roof = quad(p, vec2(.115, .325), vec2(.790, .325), vec2(.42, .885), apex + vec2(-.005, .035));
  float snowy = snowLight.w;
  lay(roof, tiles);
  lay(rod(p, vec2(-.535, .335), apex + vec2(.0, .030), .021), darkShade);
  lay(rod(p, apex + vec2(.0, .030), vec2(.118, .325), .021), darkShade);
  if (snowy > 0.) {
    vec2 q = p - vec2(0, .034);
    float ragged = .020 * noise(vec2(p.x * 9., 4.)) + .012 * noise(vec2(p.x * 24., 7.));
    lay(quad(q, vec2(.120, .325 + ragged), vec2(.800, .325 + ragged), vec2(.42, .885), apex + vec2(-.005, .035)) - .012, toned(snowLight.rgb, snowShade.rgb, (day < 0. ? .46 : .86) + .12 * noise(p * 7.)));
    lay(rod(q, vec2(-.535, .335), apex + vec2(.0, .030), .020), toned(snowLight.rgb, snowShade.rgb, day < 0. ? .9 : .5));
    lay(rod(q, apex + vec2(.0, .030), vec2(.10, .355), .016), snowLight.rgb);
    float bank = p.y - .040 - .030 * noise(vec2(p.x * 5., 8.)) + .05 * smoothstep(.4, .9, abs(p.x - .1));
    lay(max(bank, abs(p.x - .12) - .72), toned(snowLight.rgb, snowShade.rgb, .62 - (p.x > .06 ? sideTone < .5 ? .3 : 0. : frontTone < .5 ? .3 : 0.)), 1.);
  }
  deliver();
}
`

export const balloon = /* glsl */ `${kit}
/** Half the width of the envelope at a height. */
float girth(float v) {
  float u = (v - .625) / .375;
  if (u > 0.) return .345 * sqrt(max(1. - u * u, 0.));
  float t = sat(-u / 1.13);
  return mix(.345 * sqrt(max(1. - t * t * .92, 0.)), .345 - .285 * t, smoothstep(.1, .9, t));
}
void main() {
  grain = speckle(gl_FragCoord.xy);
  vec2 p = at;
  float r = girth(p.y);
  // Ropes and basket hang below.
  for (float i = -1.; i < 2.; i++) lay(rod(p, vec2(i * .034, .075), vec2(i * .052, .215), .0014), darkShade);
  lay(max(abs(p.x) - .040 + .10 * (.09 - p.y) * step(p.y, .09), abs(p.y - .046) - .038), toned(darkLight, darkShade, .5 - p.x * -sign(light.x) * -9. - .25 * step(.5, fract(p.y * 90.))));
  lay(max(abs(p.x) - .045, abs(p.y - .084) - .006), darkLight);
  lay(length((p - vec2(0, .150)) * vec2(1.6, 1.)) - .020, lamp, .35 + .65 * lit);

  float body = max(abs(p.x) - r, max(.195 - p.y, p.y - 1.));
  float n = clamp(p.x / max(r, .001), -1., 1.);
  float turn_ = asin(n) + manner.y;
  float gores = 14.;
  float gore = turn_ / 3.1416 * gores;
  float arch = p.y - .035 * sqrt(max(1. - n * n, 0.)) * (p.y - .4);
  float which = mod(floor(gore), 2.);
  float band = floor((arch - .2) * 11.);
  float swap = manner.x < 1. ? which : manner.x < 2. ? step(.5, fract((arch - .16) * 3.1)) : manner.x < 3. ? step(.5, fract((arch * 4.6 + abs(fract(gore * .5) - .5) * 1.1))) : mod(which + band, 2.);
  if (p.y > .905 || p.y < .275) swap = 0.;
  // A round thing, a little flattened where each gore is sewn to the next.
  float puff = (fract(gore) - .5) * .5;
  float high = (p.y - .625) / .375;
  vec3 normal = normalize(vec3(n + puff * .35, high * .85, sqrt(max(1. - n * n, 0.)) + .12));
  float tone = .40 + .62 * dot(normal, normalize(vec3(light.x, light.y * .9, .42)));
  vec3 cloth = mix(toned(paintLight, paintShade, tone), toned(wallLight, wallShade, tone), swap);
  float inside = lit * exp(-pow(length((p - vec2(0, .24)) * vec2(1.4, 1.)) / .42, 2.));
  cloth = mix(cloth, mix(cloth, lamp, .75) * 1.06, inside);
  lay(body, cloth);
  lay(max(body, (abs(fract(gore) - .5) * -1. + .5) * r * cos(asin(n)) * .22 - .0011), mix(paintShade, wallShade, swap), .5);
  lay(max(abs(p.x) - .070, abs(p.y - .206) - .013), paintShade);
  deliver();
}
`
