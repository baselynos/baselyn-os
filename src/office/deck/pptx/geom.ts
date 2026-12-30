// Shape geometry (ECMA-376 Part 1 §20.1.9, and the preset shape definitions that are part of the standard,
// presetShapeDefinitions.xml).
// A shape is guides (formulas over its width and height and its adjust values) and paths that use them. The same
// engine draws a file's own custom geometry (a:custGeom) and the presets below, which are written in the standard's
// own formula language, one per line. Everything is worked out in EMUs, then scaled to points for SVG. Pure.
import { at, elsOf, every, first, tokens, type X } from "./xml.ts";

export type GPath = { d: string; fill: "norm" | "none" | "lighten" | "lightenLess" | "darken" | "darkenLess"; stroke: boolean; start?: [number, number, number, number]; end?: [number, number, number, number] };
export type Geometry = { paths: GPath[]; text: { l: number; t: number; r: number; b: number }; known: boolean };

// ── The preset shapes. av: adjust defaults; gd: "name fmla" lines; path: commands (M L A Q C Z), several paths split by
// "|", each may start with [nofill] [nostroke] [w=… h=…] [lighten] [darken]; text: the text rectangle's l t r b. ──
type Def = { av?: Record<string, number>; gd?: string; path: string; text?: string };
const ELLIPSE_TEXT = "idx cos wd2 2700000; idy sin hd2 2700000; il +- hc 0 idx; ir +- hc idx 0; it +- vc 0 idy; ib +- vc idy 0";
const ARC_GUIDES = "stAng pin 0 adj1 21599999; enAng pin 0 adj2 21599999; sw11 +- enAng 0 stAng; sw12 +- sw11 21600000 0; swAng ?: sw11 sw11 sw12; wt1 sin wd2 stAng; ht1 cos hd2 stAng; dx1 cat2 wd2 ht1 wt1; dy1 sat2 hd2 ht1 wt1; x1 +- hc dx1 0; y1 +- vc dy1 0";
const WEDGE = "dxPos */ w adj1 100000; dyPos */ h adj2 100000; xPos +- hc dxPos 0; yPos +- vc dyPos 0; dx */ dxPos h 1; dy */ dyPos w 1; adx abs dx; ady abs dy; dq +- adx 0 ady; xg1 ?: dxPos 7 2; xg2 ?: dxPos 10 5; x1 */ w xg1 12; x2 */ w xg2 12; yg1 ?: dyPos 7 2; yg2 ?: dyPos 10 5; y1 */ h yg1 12; y2 */ h yg2 12; t1 ?: dxPos l xPos; xl ?: dq t1 l; t2 ?: dyPos x1 xPos; xt ?: dq x1 t2; t3 ?: dxPos xPos r; xr ?: dq t3 r; t4 ?: dyPos xPos x1; xb ?: dq x1 t4; t5 ?: dxPos y1 yPos; yl ?: dq t5 y1; t6 ?: dyPos t yPos; yt ?: dq t t6; t7 ?: dxPos yPos y1; yr ?: dq t7 y1; t8 ?: dyPos yPos b; yb ?: dq b t8";
const STAR5 = "swd2 */ wd2 hf 100000; shd2 */ hd2 vf 100000; svc */ vc vf 100000; dx1 cos swd2 1080000; dx2 cos swd2 18360000; dy1 sin shd2 1080000; dy2 sin shd2 18360000; x1 +- hc 0 dx1; x2 +- hc 0 dx2; x3 +- hc dx2 0; x4 +- hc dx1 0; y1 +- svc 0 dy1; y2 +- svc 0 dy2";

const PRESETS: Record<string, Def> = {
  rect: { path: "M l t L r t L r b L l b Z" },
  roundRect: { av: { adj: 16667 }, gd: "a pin 0 adj 50000; dx1 */ ss a 100000; x2 +- r 0 dx1; y2 +- b 0 dx1; il */ dx1 29289 100000; ir +- r 0 il; ib +- b 0 il",
    path: "M l dx1 A dx1 dx1 cd2 cd4 L x2 t A dx1 dx1 3cd4 cd4 L r y2 A dx1 dx1 0 cd4 L dx1 b A dx1 dx1 cd4 cd4 Z", text: "il il ir ib" },
  ellipse: { gd: ELLIPSE_TEXT, path: "M l vc A wd2 hd2 cd2 cd4 A wd2 hd2 3cd4 cd4 A wd2 hd2 0 cd4 A wd2 hd2 cd4 cd4 Z", text: "il it ir ib" },
  triangle: { av: { adj: 50000 }, gd: "a pin 0 adj 100000; x1 */ w a 200000; x2 */ w a 100000; x3 +- x1 wd2 0", path: "M l b L x2 t L r b Z", text: "x1 vc x3 b" },
  rtTriangle: { gd: "it */ h 7 12; ir */ w 7 12; ib */ h 11 12", path: "M l b L l t L r b Z", text: "wd12 it ir ib" },
  diamond: { gd: "ir */ w 3 4; ib */ h 3 4", path: "M l vc L hc t L r vc L hc b Z", text: "wd4 hd4 ir ib" },
  parallelogram: { av: { adj: 25000 }, gd: "maxAdj */ 100000 w ss; a pin 0 adj maxAdj; x2 */ ss a 100000; x5 +- r 0 x2; q1 */ 5 a maxAdj; q2 +/ 1 q1 12; il */ q2 w 1; it */ q2 h 1; ir +- r 0 il; ib +- b 0 it",
    path: "M l b L x2 t L r t L x5 b Z", text: "il it ir ib" },
  trapezoid: { av: { adj: 25000 }, gd: "maxAdj */ 50000 w ss; a pin 0 adj maxAdj; x2 */ ss a 100000; x3 +- r 0 x2; il */ wd3 a maxAdj; it */ hd3 a maxAdj; ir +- r 0 il",
    path: "M l b L x2 t L x3 t L r b Z", text: "il it ir b" },
  pentagon: { av: { hf: 105146, vf: 110557 }, gd: STAR5, path: "M x1 y1 L hc t L x4 y1 L x3 y2 L x2 y2 Z", text: "x2 y1 x3 y2" },
  hexagon: { av: { adj: 25000, vf: 115470 }, gd: "maxAdj */ 50000 w ss; a pin 0 adj maxAdj; shd2 */ hd2 vf 100000; x1 */ ss a 100000; x2 +- r 0 x1; dy1 sin shd2 3600000; y1 +- vc 0 dy1; y2 +- vc dy1 0",
    path: "M l vc L x1 y1 L x2 y1 L r vc L x2 y2 L x1 y2 Z", text: "x1 y1 x2 y2" },
  octagon: { av: { adj: 29289 }, gd: "a pin 0 adj 50000; x1 */ ss a 100000; x2 +- r 0 x1; y2 +- b 0 x1; il */ x1 1 2; ir +- r 0 il; ib +- b 0 il",
    path: "M l x1 L x1 t L x2 t L r x1 L r y2 L x2 b L x1 b L l y2 Z", text: "il il ir ib" },
  plus: { av: { adj: 25000 }, gd: "a pin 0 adj 50000; x1 */ ss a 100000; x2 +- r 0 x1; y2 +- b 0 x1; d +- w 0 h; il ?: d l x1; ir ?: d r x2; it ?: d x1 t; ib ?: d y2 b",
    path: "M l x1 L x1 x1 L x1 t L x2 t L x2 x1 L r x1 L r y2 L x2 y2 L x2 b L x1 b L x1 y2 L l y2 Z", text: "il it ir ib" },
  star5: { av: { adj: 19098, hf: 105146, vf: 110557 },
    gd: `a pin 0 adj 50000; ${STAR5}; iwd2 */ swd2 a 50000; ihd2 */ shd2 a 50000; sdx1 cos iwd2 20520000; sdx2 cos iwd2 3240000; sdy1 sin ihd2 3240000; sdy2 sin ihd2 20520000; sx1 +- hc 0 sdx1; sx2 +- hc 0 sdx2; sx3 +- hc sdx2 0; sx4 +- hc sdx1 0; sy1 +- svc 0 sdy1; sy2 +- svc 0 sdy2; sy3 +- svc ihd2 0`,
    path: "M x1 y1 L sx2 sy1 L hc t L sx3 sy1 L x4 y1 L sx4 sy2 L x3 y2 L hc sy3 L x2 y2 L sx1 sy2 Z", text: "sx1 sy1 sx4 sy3" },
  rightArrow: { av: { adj1: 50000, adj2: 50000 }, gd: "maxAdj2 */ 100000 w ss; a1 pin 0 adj1 100000; a2 pin 0 adj2 maxAdj2; dx1 */ ss a2 100000; x1 +- r 0 dx1; dy1 */ h a1 200000; y1 +- vc 0 dy1; y2 +- vc dy1 0; dx2 */ y1 dx1 hd2; x2 +- x1 dx2 0",
    path: "M l y1 L x1 y1 L x1 t L r vc L x1 b L x1 y2 L l y2 Z", text: "l y1 x2 y2" },
  leftArrow: { av: { adj1: 50000, adj2: 50000 }, gd: "maxAdj2 */ 100000 w ss; a1 pin 0 adj1 100000; a2 pin 0 adj2 maxAdj2; dx2 */ ss a2 100000; x2 +- l dx2 0; dy1 */ h a1 200000; y1 +- vc 0 dy1; y2 +- vc dy1 0; dx1 */ y1 dx2 hd2; x1 +- x2 0 dx1",
    path: "M l vc L x2 t L x2 y1 L r y1 L r y2 L x2 y2 L x2 b Z", text: "x1 y1 r y2" },
  upArrow: { av: { adj1: 50000, adj2: 50000 }, gd: "maxAdj2 */ 100000 h ss; a1 pin 0 adj1 100000; a2 pin 0 adj2 maxAdj2; dy2 */ ss a2 100000; y2 +- t dy2 0; dx1 */ w a1 200000; x1 +- hc 0 dx1; x2 +- hc dx1 0; dy1 */ x1 dy2 wd2; y1 +- y2 0 dy1",
    path: "M l y2 L hc t L r y2 L x2 y2 L x2 b L x1 b L x1 y2 Z", text: "x1 y1 x2 b" },
  downArrow: { av: { adj1: 50000, adj2: 50000 }, gd: "maxAdj2 */ 100000 h ss; a1 pin 0 adj1 100000; a2 pin 0 adj2 maxAdj2; dy1 */ ss a2 100000; y1 +- b 0 dy1; dx1 */ w a1 200000; x1 +- hc 0 dx1; x2 +- hc dx1 0; dy2 */ x1 dy1 wd2; y2 +- y1 dy2 0",
    path: "M l y1 L x1 y1 L x1 t L x2 t L x2 y1 L r y1 L hc b Z", text: "x1 t x2 y2" },
  leftRightArrow: { av: { adj1: 50000, adj2: 50000 }, gd: "maxAdj2 */ 50000 w ss; a1 pin 0 adj1 100000; a2 pin 0 adj2 maxAdj2; x2 */ ss a2 100000; x3 +- r 0 x2; dy */ h a1 200000; y1 +- vc 0 dy; y2 +- vc dy 0; dx1 */ y1 x2 hd2; x1 +- x2 0 dx1; x4 +- x3 dx1 0",
    path: "M l vc L x2 t L x2 y1 L x3 y1 L x3 t L r vc L x3 b L x3 y2 L x2 y2 L x2 b Z", text: "x1 y1 x4 y2" },
  upDownArrow: { av: { adj1: 50000, adj2: 50000 }, gd: "maxAdj2 */ 50000 h ss; a1 pin 0 adj1 100000; a2 pin 0 adj2 maxAdj2; y2 */ ss a2 100000; y3 +- b 0 y2; dx1 */ w a1 200000; x1 +- hc 0 dx1; x2 +- hc dx1 0; dy1 */ x1 y2 wd2; y1 +- y2 0 dy1; y4 +- y3 dy1 0",
    path: "M l y2 L hc t L r y2 L x2 y2 L x2 y3 L r y3 L hc b L l y3 L x1 y3 L x1 y2 Z", text: "x1 y1 x2 y4" },
  chevron: { av: { adj: 50000 }, gd: "maxAdj */ 100000 w ss; a pin 0 adj maxAdj; x1 */ ss a 100000; x2 +- r 0 x1; dx +- x2 0 x1; il ?: dx x1 l; ir ?: dx x2 r",
    path: "M l t L x2 t L r vc L x2 b L l b L x1 vc Z", text: "il t ir b" },
  homePlate: { av: { adj: 50000 }, gd: "maxAdj */ 100000 w ss; a pin 0 adj maxAdj; dx1 */ ss a 100000; x1 +- r 0 dx1; ir +/ x1 r 2", path: "M l t L x1 t L r vc L x1 b L l b Z", text: "l t ir b" },
  wedgeRectCallout: { av: { adj1: -20833, adj2: 62500 }, gd: WEDGE,
    path: "M l t L x1 t L xt yt L x2 t L r t L r y1 L xr yr L r y2 L r b L x2 b L xb yb L x1 b L l b L l y2 L xl yl L l y1 Z" },
  wedgeRoundRectCallout: { av: { adj1: -20833, adj2: 62500, adj3: 16667 }, gd: `${WEDGE}; u1 */ ss adj3 100000; u2 +- r 0 u1; v2 +- b 0 u1; il */ u1 29289 100000; ir +- r 0 il; ib +- b 0 il`,
    path: "M l u1 A u1 u1 cd2 cd4 L x1 t L xt yt L x2 t L u2 t A u1 u1 3cd4 cd4 L r y1 L xr yr L r y2 L r v2 A u1 u1 0 cd4 L x2 b L xb yb L x1 b L u1 b A u1 u1 cd4 cd4 L l y2 L xl yl L l y1 Z", text: "il il ir ib" },
  wedgeEllipseCallout: { av: { adj1: -20833, adj2: 62500 },
    gd: `dxPos */ w adj1 100000; dyPos */ h adj2 100000; xPos +- hc dxPos 0; yPos +- vc dyPos 0; sdx */ dxPos h 1; sdy */ dyPos w 1; pang at2 sdx sdy; stAng +- pang 660000 0; enAng +- pang 0 660000; dx1 cos wd2 stAng; dy1 sin hd2 stAng; x1 +- hc dx1 0; y1 +- vc dy1 0; dx2 cos wd2 enAng; dy2 sin hd2 enAng; stAng1 at2 dx1 dy1; enAng1 at2 dx2 dy2; swAng1 +- enAng1 0 stAng1; swAng2 +- swAng1 21600000 0; swAng ?: swAng1 swAng1 swAng2; ${ELLIPSE_TEXT}`,
    path: "M xPos yPos L x1 y1 A wd2 hd2 stAng1 swAng Z", text: "il it ir ib" },
  borderCallout1: { av: { adj1: 18750, adj2: -8333, adj3: 112500, adj4: -38333 }, gd: "y1 */ h adj1 100000; x1 */ w adj2 100000; y2 */ h adj3 100000; x2 */ w adj4 100000", path: "M l t L r t L r b L l b Z | [nofill] M x1 y1 L x2 y2" },
  callout1: { av: { adj1: 18750, adj2: -8333, adj3: 112500, adj4: -38333 }, gd: "y1 */ h adj1 100000; x1 */ w adj2 100000; y2 */ h adj3 100000; x2 */ w adj4 100000", path: "[nostroke] M l t L r t L r b L l b Z | [nofill] M x1 y1 L x2 y2" },
  line: { path: "[nofill] M l t L r b" },
  bentConnector2: { path: "[nofill] M l t L r t L r b" },
  bentConnector3: { av: { adj1: 50000 }, gd: "x1 */ w adj1 100000", path: "[nofill] M l t L x1 t L x1 b L r b" },
  bentConnector4: { av: { adj1: 50000, adj2: 50000 }, gd: "x1 */ w adj1 100000; y2 */ h adj2 100000", path: "[nofill] M l t L x1 t L x1 y2 L r y2 L r b" },
  bentConnector5: { av: { adj1: 50000, adj2: 50000, adj3: 50000 }, gd: "x1 */ w adj1 100000; x3 */ w adj3 100000; y2 */ h adj2 100000", path: "[nofill] M l t L x1 t L x1 y2 L x3 y2 L x3 b L r b" },
  curvedConnector2: { path: "[nofill] M l t C wd2 t r hd2 r b" },
  curvedConnector3: { av: { adj1: 50000 }, gd: "x2 */ w adj1 100000; x1 +/ l x2 2; x3 +/ r x2 2; y3 */ h 3 4", path: "[nofill] M l t C x1 t x2 hd4 x2 vc C x2 y3 x3 b r b" },
  flowChartTerminator: { gd: "il */ w 1018 21600; ir */ w 20582 21600; it */ h 3163 21600; ib */ h 18437 21600", path: "[w=21600 h=21600] M 3475 0 L 18125 0 A 3475 10800 3cd4 cd2 L 3475 21600 A 3475 10800 cd4 cd2 Z", text: "il it ir ib" },
  flowChartAlternateProcess: { gd: "x2 +- r 0 ssd6; y2 +- b 0 ssd6; il */ ssd6 29289 100000; ir +- r 0 il; ib +- b 0 il", path: "M l ssd6 A ssd6 ssd6 cd2 cd4 L x2 t A ssd6 ssd6 3cd4 cd4 L r y2 A ssd6 ssd6 0 cd4 L ssd6 b A ssd6 ssd6 cd4 cd4 Z", text: "il il ir ib" },
  flowChartDocument: { gd: "y2 */ h 17322 21600", path: "[w=21600 h=21600] M 0 0 L 21600 0 L 21600 17322 C 10800 17322 10800 23922 0 20172 Z", text: "l t r y2" },
  flowChartInputOutput: { gd: "x3 */ w 2 10; x4 */ w 8 10", path: "[w=5 h=5] M 0 5 L 1 0 L 5 0 L 4 5 Z", text: "x3 t x4 b" },
  flowChartPredefinedProcess: { gd: "x2 */ w 1 8; x7 */ w 7 8", path: "M l t L r t L r b L l b Z | [nofill w=8 h=8] M 1 0 L 1 8 M 7 0 L 7 8", text: "x2 t x7 b" },
  flowChartManualInput: { gd: "it */ h 1 5", path: "[w=5 h=5] M 0 1 L 5 0 L 5 5 L 0 5 Z", text: "l it r b" },
  snip1Rect: { av: { adj: 16667 }, gd: "a pin 0 adj 50000; dx1 */ ss a 100000; x1 +- r 0 dx1; it */ dx1 1 2; ir +/ x1 r 2", path: "M l t L x1 t L r dx1 L r b L l b Z", text: "l it ir b" },
  snip2SameRect: { av: { adj1: 16667, adj2: 0 }, gd: "a1 pin 0 adj1 50000; a2 pin 0 adj2 50000; tx1 */ ss a1 100000; tx2 +- r 0 tx1; bx1 */ ss a2 100000; bx2 +- r 0 bx1; by1 +- b 0 bx1; d +- tx1 0 bx1; dx ?: d tx1 bx1; il */ dx 1 2; ir +- r 0 il; it */ tx1 1 2; ib +/ by1 b 2",
    path: "M tx1 t L tx2 t L r tx1 L r by1 L bx2 b L bx1 b L l by1 L l tx1 Z", text: "il it ir ib" },
  round1Rect: { av: { adj: 16667 }, gd: "a pin 0 adj 50000; dx1 */ ss a 100000; x1 +- r 0 dx1; idx */ dx1 29289 100000; ir +- r 0 idx", path: "M l t L x1 t A dx1 dx1 3cd4 cd4 L r b L l b Z", text: "l t ir b" },
  round2SameRect: { av: { adj1: 16667, adj2: 0 }, gd: "a1 pin 0 adj1 50000; a2 pin 0 adj2 50000; tx1 */ ss a1 100000; tx2 +- r 0 tx1; bx1 */ ss a2 100000; bx2 +- r 0 bx1; by1 +- b 0 bx1; d +- tx1 0 bx1; dx ?: d tx1 bx1; il */ dx 29289 100000; ir +- r 0 il; ib +- b 0 il",
    path: "M tx1 t L tx2 t A tx1 tx1 3cd4 cd4 L r by1 A bx1 bx1 0 cd4 L bx1 b A bx1 bx1 cd4 cd4 L l tx1 A tx1 tx1 cd2 cd4 Z", text: "il il ir ib" },
  can: { av: { adj: 25000 }, gd: "maxAdj */ 50000 h ss; a pin 0 adj maxAdj; y1 */ ss a 200000; y2 +- y1 y1 0; y3 +- b 0 y1",
    path: "[nostroke] M l y1 A wd2 y1 cd2 -10800000 L r y3 A wd2 y1 0 cd2 Z | [lighten nostroke] M l y1 A wd2 y1 cd2 cd2 A wd2 y1 0 cd2 Z | [nofill] M r y1 A wd2 y1 0 cd2 A wd2 y1 cd2 cd2 L r y3 A wd2 y1 0 cd2 L l y1", text: "l y2 r y3" },
  cube: { av: { adj: 25000 }, gd: "a pin 0 adj 100000; y1 */ ss a 100000; y4 +- b 0 y1; x4 +- r 0 y1",
    path: "[nostroke] M l y1 L x4 y1 L x4 b L l b Z | [darken nostroke] M x4 y1 L r t L r y4 L x4 b Z | [lighten nostroke] M l y1 L y1 t L r t L x4 y1 Z | [nofill] M l y1 L y1 t L r t L r y4 L x4 b L l b Z M l y1 L x4 y1 L r t M x4 y1 L x4 b", text: "l y1 x4 b" },
  donut: { av: { adj: 25000 }, gd: `a pin 0 adj 50000; dr */ ss a 100000; iwd2 +- wd2 0 dr; ihd2 +- hd2 0 dr; ${ELLIPSE_TEXT}`,
    path: "M l vc A wd2 hd2 cd2 cd4 A wd2 hd2 3cd4 cd4 A wd2 hd2 0 cd4 A wd2 hd2 cd4 cd4 Z M dr vc A iwd2 ihd2 cd2 -5400000 A iwd2 ihd2 cd4 -5400000 A iwd2 ihd2 0 -5400000 A iwd2 ihd2 3cd4 -5400000 Z", text: "il it ir ib" },
  frame: { av: { adj1: 12500 }, gd: "a1 pin 0 adj1 50000; x1 */ ss a1 100000; x4 +- r 0 x1; y4 +- b 0 x1", path: "M l t L r t L r b L l b Z M x1 x1 L x1 y4 L x4 y4 L x4 x1 Z", text: "x1 x1 x4 y4" },
  arc: { av: { adj1: 16200000, adj2: 0 }, gd: ARC_GUIDES, path: "[nostroke] M x1 y1 A wd2 hd2 stAng swAng L hc vc Z | [nofill] M x1 y1 A wd2 hd2 stAng swAng" },
  pie: { av: { adj1: 0, adj2: 16200000 }, gd: ARC_GUIDES, path: "M x1 y1 A wd2 hd2 stAng swAng L hc vc Z" },
  chord: { av: { adj1: 2700000, adj2: 16200000 }, gd: ARC_GUIDES, path: "M x1 y1 A wd2 hd2 stAng swAng Z" },
  blockArc: { av: { adj1: 10800000, adj2: 0, adj3: 25000 },
    gd: "stAng pin 0 adj1 21599999; istAng pin 0 adj2 21599999; a3 pin 0 adj3 50000; sw11 +- istAng 0 stAng; sw12 +- sw11 21600000 0; swAng ?: sw11 sw11 sw12; iswAng +- 0 0 swAng; wt1 sin wd2 stAng; ht1 cos hd2 stAng; dx1 cat2 wd2 ht1 wt1; dy1 sat2 hd2 ht1 wt1; x1 +- hc dx1 0; y1 +- vc dy1 0; dr */ ss a3 100000; iwd2 +- wd2 0 dr; ihd2 +- hd2 0 dr; wt2 sin iwd2 istAng; ht2 cos ihd2 istAng; dx2 cat2 iwd2 ht2 wt2; dy2 sat2 ihd2 ht2 wt2; x2 +- hc dx2 0; y2 +- vc dy2 0",
    path: "M x1 y1 A wd2 hd2 stAng swAng L x2 y2 A iwd2 ihd2 istAng iswAng Z" },
  teardrop: { av: { adj: 100000 }, gd: `a pin 0 adj 200000; r2 sqrt 2; tw */ r2 wd2 1; th */ r2 hd2 1; sw */ tw a 100000; sh */ th a 100000; dx1 cos sw 2700000; dy1 sin sh 2700000; x1 +- hc dx1 0; y1 +- vc 0 dy1; x2 +/ hc x1 2; y2 +/ vc y1 2; ${ELLIPSE_TEXT}`,
    path: "M l vc A wd2 hd2 cd2 cd4 Q x2 t x1 y1 Q r y2 r vc A wd2 hd2 0 cd4 A wd2 hd2 cd4 cd4 Z", text: "il it ir ib" },
  heart: { gd: "dx1 */ w 49 48; dx2 */ w 10 48; x1 +- hc 0 dx1; x2 +- hc 0 dx2; x3 +- hc dx2 0; x4 +- hc dx1 0; y1 +- t 0 hd3; il */ w 1 6; ir */ w 5 6; ib */ h 2 3", path: "M hc hd4 C x3 y1 x4 hd4 hc b C x1 hd4 x2 y1 hc hd4 Z", text: "il hd4 ir ib" },
  lightningBolt: { path: "[w=21600 h=21600] M 8472 0 L 12860 6080 L 11050 6797 L 16577 12007 L 14767 12877 L 21600 21600 L 10012 14915 L 12222 13987 L 5022 9705 L 7602 8382 L 0 3890 Z" },
  foldedCorner: { av: { adj: 16667 }, gd: "a pin 0 adj 50000; dy2 */ ss a 100000; dy1 */ dy2 1 5; x1 +- r 0 dy2; x2 +- x1 dy1 0; y2 +- b 0 dy2; y1 +- y2 dy1 0",
    path: "[nostroke] M l t L r t L r y2 L x1 b L l b Z | [darkenLess nostroke] M x1 b L x2 y1 L r y2 Z | [nofill] M x1 b L x2 y1 L r y2 L x1 b L l b L l t L r t L r y2", text: "l t r y2" },
  plaque: { av: { adj: 16667 }, gd: "a pin 0 adj 50000; x1 */ ss a 100000; x2 +- r 0 x1; y2 +- b 0 x1; il */ x1 70711 100000; ir +- r 0 il; ib +- b 0 il",
    path: "M l x1 A x1 x1 cd4 -5400000 L x2 t A x1 x1 cd2 -5400000 L r y2 A x1 x1 3cd4 -5400000 L x1 b A x1 x1 0 -5400000 Z", text: "il il ir ib" },
  bevel: { av: { adj: 12500 }, gd: "a pin 0 adj 50000; x1 */ ss a 100000; x2 +- r 0 x1; y2 +- b 0 x1",
    path: "[nostroke] M x1 x1 L x2 x1 L x2 y2 L x1 y2 Z | [lightenLess nostroke] M l t L r t L x2 x1 L x1 x1 Z | [darkenLess nostroke] M l b L x1 y2 L x2 y2 L r b Z | [lighten nostroke] M l t L x1 x1 L x1 y2 L l b Z | [darken nostroke] M r t L r b L x2 y2 L x2 x1 Z | [nofill] M l t L r t L r b L l b Z M x1 x1 L x2 x1 L x2 y2 L x1 y2 Z M l t L x1 x1 M l b L x1 y2 M r t L x2 x1 M r b L x2 y2", text: "x1 x1 x2 y2" },
};
// shapes drawn with another preset's outline (close enough to place and select; named in the label)
const LIKE: Record<string, string> = {
  flowChartProcess: "rect", flowChartDecision: "diamond", flowChartConnector: "ellipse", straightConnector1: "line", flowChartOffpageConnector: "homePlate",
  stripedRightArrow: "rightArrow", notchedRightArrow: "rightArrow", rightArrowCallout: "rightArrow", leftArrowCallout: "leftArrow", upArrowCallout: "upArrow", downArrowCallout: "downArrow",
  cloud: "ellipse", cloudCallout: "wedgeEllipseCallout", ellipseRibbon: "rect", ribbon: "rect", ellipseRibbon2: "rect", ribbon2: "rect", smileyFace: "ellipse", sun: "ellipse", moon: "ellipse",
  noSmoking: "donut", flowChartMagneticDisk: "can", flowChartOnlineStorage: "rect", flowChartSort: "diamond", flowChartMerge: "triangle", flowChartExtract: "triangle",
  borderCallout2: "borderCallout1", borderCallout3: "borderCallout1", callout2: "callout1", callout3: "callout1", accentCallout1: "callout1", accentCallout2: "callout1", accentCallout3: "callout1",
  accentBorderCallout1: "borderCallout1", accentBorderCallout2: "borderCallout1", accentBorderCallout3: "borderCallout1", snipRoundRect: "snip1Rect", snip2DiagRect: "snip2SameRect", round2DiagRect: "round2SameRect",
  bentConnector1: "line", curvedConnector1: "line", curvedConnector4: "curvedConnector3", curvedConnector5: "curvedConnector3", decagon: "octagon", dodecagon: "octagon", heptagon: "hexagon",
  halfFrame: "frame", corner: "frame", diagStripe: "parallelogram", horizontalScroll: "rect", verticalScroll: "rect", wave: "rect", doubleWave: "rect", flowChartPunchedCard: "snip1Rect",
  flowChartPunchedTape: "rect", flowChartDelay: "round2SameRect", flowChartDisplay: "rect", flowChartManualOperation: "trapezoid", flowChartPreparation: "hexagon", flowChartMultidocument: "flowChartDocument",
  flowChartInternalStorage: "rect", flowChartCollate: "diamond", flowChartSummingJunction: "ellipse", flowChartOr: "ellipse", flowChartOfflineStorage: "triangle", flowChartMagneticTape: "ellipse", flowChartMagneticDrum: "can",
  quadArrow: "plus", leftRightUpArrow: "plus", bentArrow: "rightArrow", uturnArrow: "rightArrow", leftUpArrow: "upArrow", bentUpArrow: "upArrow", curvedRightArrow: "rightArrow", curvedLeftArrow: "leftArrow",
  curvedUpArrow: "upArrow", curvedDownArrow: "downArrow", circularArrow: "blockArc", leftCircularArrow: "blockArc", leftRightCircularArrow: "blockArc", mathPlus: "plus", mathMinus: "rect", mathMultiply: "plus",
  mathDivide: "plus", mathEqual: "rect", mathNotEqual: "rect", actionButtonBlank: "rect", gear6: "star5", gear9: "star5", funnel: "triangle", pieWedge: "pie", squareTabs: "rect", cornerTabs: "rect", plaqueTabs: "rect", chartPlus: "plus", chartStar: "star5", chartX: "plus",
};
const STAR_N: Record<string, [number, number, number?]> = { star4: [4, 12500], star6: [6, 28868, 115470], star7: [7, 34601, 102572], star8: [8, 38250], star10: [10, 42533, 105146], star12: [12, 37500], star16: [16, 37500], star24: [24, 37500], star32: [32, 37500], irregularSeal1: [8, 30000], irregularSeal2: [10, 30000] };
export const presetKnown = (p: string) => !!PRESETS[p] || !!LIKE[p] || !!STAR_N[p];
export const PRESET_NAMES = Object.keys(PRESETS);

// ── The formula language ─────────────────────────────────
const RAD = Math.PI / 180 / 60000; // 60000ths of a degree → radians
function builtins(w: number, h: number): Record<string, number> {
  const ss = Math.min(w, h), ls = Math.max(w, h);
  return {
    w, h, l: 0, t: 0, r: w, b: h, hc: w / 2, vc: h / 2, ss, ls,
    wd2: w / 2, wd3: w / 3, wd4: w / 4, wd5: w / 5, wd6: w / 6, wd8: w / 8, wd10: w / 10, wd12: w / 12, wd32: w / 32,
    hd2: h / 2, hd3: h / 3, hd4: h / 4, hd5: h / 5, hd6: h / 6, hd8: h / 8, hd10: h / 10, hd12: h / 12, hd32: h / 32,
    ssd2: ss / 2, ssd4: ss / 4, ssd6: ss / 6, ssd8: ss / 8, ssd16: ss / 16, ssd32: ss / 32,
    cd2: 10800000, cd4: 5400000, cd8: 2700000, "3cd4": 16200000, "3cd8": 8100000, "5cd8": 13500000, "7cd8": 18900000,
  };
}
function evalFmla(f: string, v: Record<string, number>): number {
  const [op, ...args] = tokens(f); // (a formula is its operator and arguments, between XML white space)
  const a = args.map((x) => (x in v ? v[x] : Number(x) || 0));
  const [x = 0, y = 0, z = 0] = a;
  switch (op) {
    case "*/": return z === 0 ? 0 : (x * y) / z;
    case "+-": return x + y - z;
    case "+/": return z === 0 ? 0 : (x + y) / z;
    case "?:": return x > 0 ? y : z;
    case "abs": return Math.abs(x);
    case "at2": return Math.atan2(y, x) / RAD;
    case "cat2": return x * Math.cos(Math.atan2(z, y));
    case "sat2": return x * Math.sin(Math.atan2(z, y));
    case "cos": return x * Math.cos(y * RAD);
    case "sin": return x * Math.sin(y * RAD);
    case "tan": return x * Math.tan(y * RAD);
    case "max": return Math.max(x, y);
    case "min": return Math.min(x, y);
    case "mod": return Math.sqrt(x * x + y * y + z * z);
    case "pin": return y < x ? x : y > z ? z : y;
    case "sqrt": return Math.sqrt(Math.max(0, x));
    case "val": return x;
  }
  return 0;
}

// An arc of an ellipse (radii rx, ry) that starts at (x0, y0) at visual angle st and sweeps sw (degrees, clockwise on
// screen), as cubic Béziers. DrawingML's angles are visual angles; the parametric angle is atan2(rx·sinθ, ry·cosθ).
function arcTo(x0: number, y0: number, rx: number, ry: number, st: number, sw: number, out: string[]): [number, number] {
  if (rx <= 0 || ry <= 0) return [x0, y0];
  const par = (deg: number) => { const t = deg * Math.PI / 180; return Math.atan2(rx * Math.sin(t), ry * Math.cos(t)); };
  const p1 = par(st), sign = sw < 0 ? -1 : 1, full = Math.floor(Math.abs(sw) / 360 + 1e-9), rem = Math.abs(sw) - full * 360;
  const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  let d = sign * full * 2 * Math.PI;
  if (rem > 1e-7) d += sign > 0 ? norm(par(st + rem) - p1) : -norm(p1 - par(st - rem));
  if (Math.abs(d) < 1e-9) return [x0, y0];
  const p2 = p1 + d;
  const cx = x0 - rx * Math.cos(p1), cy = y0 - ry * Math.sin(p1);
  const n = Math.max(1, Math.ceil(Math.abs(p2 - p1) / (Math.PI / 2) - 1e-9)), step = (p2 - p1) / n, k = (4 / 3) * Math.tan(step / 4);
  let a = p1, x = x0, y = y0;
  for (let i = 0; i < n; i++) {
    const b = a + step, ex = cx + rx * Math.cos(b), ey = cy + ry * Math.sin(b);
    out.push(`C${f(x - k * rx * Math.sin(a))} ${f(y + k * ry * Math.cos(a))} ${f(ex + k * rx * Math.sin(b))} ${f(ey - k * ry * Math.cos(b))} ${f(ex)} ${f(ey)}`);
    a = b; x = ex; y = ey;
  }
  return [x, y];
}
let SCALE = 1 / 12700;
const f = (n: number) => String(Math.round(n * SCALE * 100) / 100);

type Cmd = { op: string; args: string[] };
type PathSpec = { w?: number; h?: number; fill: GPath["fill"]; stroke: boolean; cmds: Cmd[] };
function parseDsl(path: string): PathSpec[] {
  return path.split("|").map((chunk) => {
    let s = chunk.trim(), fill: GPath["fill"] = "norm", stroke = true, w: number | undefined, h: number | undefined;
    const m = /^\[([^\]]*)\]/.exec(s);
    if (m) {
      for (const t of m[1].split(/\s+/)) {
        if (t === "nofill") fill = "none"; else if (t === "nostroke") stroke = false; else if (/^(lighten|lightenLess|darken|darkenLess)$/.test(t)) fill = t as GPath["fill"];
        else if (t.startsWith("w=")) w = Number(t.slice(2)); else if (t.startsWith("h=")) h = Number(t.slice(2));
      }
      s = s.slice(m[0].length);
    }
    const toks = s.trim().split(/\s+/), cmds: Cmd[] = [];
    const arity: Record<string, number> = { M: 2, L: 2, A: 4, Q: 4, C: 6, Z: 0 };
    for (let i = 0; i < toks.length;) { const op = toks[i++]; const n = arity[op] ?? 0; cmds.push({ op, args: toks.slice(i, i + n) }); i += n; }
    return { w, h, fill, stroke, cmds };
  });
}
// a:custGeom's pathLst → the same command list
function custPaths(pathLst: X | undefined): PathSpec[] {
  return every(pathLst, "a:path").map((p) => {
    const pt = (x: X | undefined) => [x?.attrs.x ?? "0", x?.attrs.y ?? "0"];
    const cmds: Cmd[] = elsOf(p).map((c) => {
      const pts = every(c, "a:pt");
      switch (c.tag) {
        case "a:moveTo": return { op: "M", args: pt(pts[0]) };
        case "a:lnTo": return { op: "L", args: pt(pts[0]) };
        case "a:arcTo": return { op: "A", args: [c.attrs.wR ?? "0", c.attrs.hR ?? "0", c.attrs.stAng ?? "0", c.attrs.swAng ?? "0"] };
        case "a:quadBezTo": return { op: "Q", args: [...pt(pts[0]), ...pt(pts[1])] };
        case "a:cubicBezTo": return { op: "C", args: [...pt(pts[0]), ...pt(pts[1]), ...pt(pts[2])] };
        case "a:close": return { op: "Z", args: [] };
      }
      return { op: "", args: [] };
    }).filter((c) => c.op);
    const fill = (p.attrs.fill ?? "norm") as GPath["fill"];
    return { w: p.attrs.w ? Number(p.attrs.w) : undefined, h: p.attrs.h ? Number(p.attrs.h) : undefined, fill, stroke: p.attrs.stroke !== "0" && p.attrs.stroke !== "false", cmds };
  });
}

function build(specs: PathSpec[], v: Record<string, number>, w: number, h: number): GPath[] {
  return specs.map((sp) => {
    const sx = sp.w ? w / sp.w : 1, sy = sp.h ? h / sp.h : 1;
    const num = (s: string) => (s in v ? v[s] : Number(s) || 0);
    const X = (s: string) => num(s) * sx, Y = (s: string) => num(s) * sy;
    const out: string[] = [];
    let x = 0, y = 0, sx0 = 0, sy0 = 0, start: GPath["start"], prev: [number, number] = [0, 0];
    const pts: [number, number][] = [];
    for (const c of sp.cmds) {
      if (c.op === "M") { x = X(c.args[0]); y = Y(c.args[1]); sx0 = x; sy0 = y; out.push(`M${f(x)} ${f(y)}`); pts.push([x, y]); }
      else if (c.op === "L") { prev = [x, y]; x = X(c.args[0]); y = Y(c.args[1]); out.push(`L${f(x)} ${f(y)}`); pts.push([x, y]); }
      else if (c.op === "A") { prev = [x, y]; [x, y] = arcTo(x, y, num(c.args[0]) * sx, num(c.args[1]) * sy, num(c.args[2]) / 60000, num(c.args[3]) / 60000, out); pts.push([x, y]); }
      else if (c.op === "Q") { prev = [X(c.args[0]), Y(c.args[1])]; x = X(c.args[2]); y = Y(c.args[3]); out.push(`Q${f(prev[0])} ${f(prev[1])} ${f(x)} ${f(y)}`); pts.push(prev, [x, y]); }
      else if (c.op === "C") { prev = [X(c.args[2]), Y(c.args[3])]; x = X(c.args[4]); y = Y(c.args[5]); out.push(`C${f(X(c.args[0]))} ${f(Y(c.args[1]))} ${f(prev[0])} ${f(prev[1])} ${f(x)} ${f(y)}`); pts.push([X(c.args[0]), Y(c.args[1])], prev, [x, y]); }
      else if (c.op === "Z") { out.push("Z"); x = sx0; y = sy0; }
    }
    // the first and last segment's direction, for arrowheads (points, in pt)
    if (pts.length >= 2) { const [a, b] = [pts[0], pts.find((p) => p[0] !== pts[0][0] || p[1] !== pts[0][1]) ?? pts[1]]; start = [a[0] * SCALE, a[1] * SCALE, b[0] * SCALE, b[1] * SCALE]; }
    const last = pts[pts.length - 1], before = [...pts].reverse().find((p) => p[0] !== last?.[0] || p[1] !== last?.[1]) ?? prev;
    const end: GPath["end"] = last ? [last[0] * SCALE, last[1] * SCALE, before[0] * SCALE, before[1] * SCALE] : undefined;
    return { d: out.join(""), fill: sp.fill, stroke: sp.stroke, start, end };
  });
}

function starGeometry(n: number, adj: number, hf: number | undefined, w: number, h: number): Geometry {
  const rx = (w / 2) * ((hf ?? 100000) / 100000), ry = h / 2, cx = w / 2, cy = h / 2, ir = adj / 50000;
  const pts: string[] = [];
  for (let i = 0; i < n * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / n, k = i % 2 ? ir : 1;
    pts.push(`${i ? "L" : "M"}${f(cx + rx * k * Math.cos(a))} ${f(cy + ry * k * Math.sin(a))}`);
  }
  const t = ir * 0.7;
  return { paths: [{ d: pts.join("") + "Z", fill: "norm", stroke: true }], text: { l: (cx - rx * t) * SCALE, t: (cy - ry * t) * SCALE, r: (cx + rx * t) * SCALE, b: (cy + ry * t) * SCALE }, known: true };
}

/** A shape's paths and text rectangle. `geom` is its a:prstGeom or a:custGeom (or nothing: a rectangle); w, h in EMU.
 *  The result is in points. */
export function geometry(geom: X | undefined, w: number, h: number): Geometry {
  SCALE = 1 / 12700;
  const v = builtins(w, h);
  const avs = (list: X | undefined) => { for (const g of every(list, "a:gd")) v[g.attrs.name] = evalFmla(g.attrs.fmla ?? "val 0", v); };
  let specs: PathSpec[], text: string | undefined, known = true;
  if (geom?.tag === "a:custGeom") {
    avs(first(geom, "a:avLst"));
    avs(first(geom, "a:gdLst"));
    specs = custPaths(first(geom, "a:pathLst"));
    const rect = first(geom, "a:rect");
    if (rect) { const g = (k: string) => { const s = rect.attrs[k] ?? "0"; return s in v ? v[s] : Number(s) || 0; }; return { paths: build(specs, v, w, h), text: { l: g("l") * SCALE, t: g("t") * SCALE, r: g("r") * SCALE, b: g("b") * SCALE }, known }; }
  } else {
    let name = geom?.attrs.prst ?? "rect";
    const star = STAR_N[name];
    if (star) { const adj = every(at(geom, "a:avLst"), "a:gd").find((g) => g.attrs.name === "adj")?.attrs.fmla; return starGeometry(star[0], adj ? Number(adj.replace(/^val\s+/, "")) : star[1], star[2], w, h); }
    if (!PRESETS[name]) { known = !!LIKE[name]; name = LIKE[name] ?? "rect"; }
    const def = PRESETS[name];
    Object.assign(v, def.av ?? {});
    avs(first(geom, "a:avLst")); // the file's own adjust values win
    for (const line of (def.gd ?? "").split(";").map((s) => s.trim()).filter(Boolean)) { const sp = line.indexOf(" "); v[line.slice(0, sp)] = evalFmla(line.slice(sp + 1), v); }
    specs = parseDsl(def.path);
    text = def.text;
  }
  const [l, t, r, b] = (text ?? "l t r b").split(" ").map((s) => (s in v ? v[s] : Number(s) || 0) * SCALE);
  return { paths: build(specs, v, w, h), text: { l, t, r, b }, known };
}
