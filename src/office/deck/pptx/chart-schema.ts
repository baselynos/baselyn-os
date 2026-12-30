// The chart part's content model, as ECMA-376 Part 1 §21.2.2 has it (the order of each element's children), shared by
// the edits (chart-edit.ts) and the check before a save (check.ts), which holds every chart part an edit wrote to it.
// Pure tables, nothing else: the check loads none of the editing code.
export const SPACE_ORDER = ["c:date1904", "c:lang", "c:roundedCorners", "mc:AlternateContent", "c:style", "c:clrMapOvr", "c:pivotSource", "c:protection", "c:chart", "c:spPr", "c:txPr", "c:externalData", "c:printSettings", "c:userShapes", "c:extLst"];
export const CHART_ORDER = ["c:title", "c:autoTitleDeleted", "c:pivotFmts", "c:view3D", "c:floor", "c:sideWall", "c:backWall", "c:plotArea", "c:legend", "c:plotVisOnly", "c:dispBlanksAs", "c:showDLblsOverMax", "c:extLst"];
export const TITLE_ORDER = ["c:tx", "c:layout", "c:overlay", "c:spPr", "c:txPr", "c:extLst"];
export const LEGEND_ORDER = ["c:legendPos", "c:legendEntry", "c:layout", "c:overlay", "c:spPr", "c:txPr", "c:extLst"];
const AX_HEAD = ["c:axId", "c:scaling", "c:delete", "c:axPos", "c:majorGridlines", "c:minorGridlines", "c:title", "c:numFmt", "c:majorTickMark", "c:minorTickMark", "c:tickLblPos", "c:spPr", "c:txPr", "c:crossAx", "c:crosses", "c:crossesAt"];
export const AX_ORDER: Record<string, string[]> = {
  "c:catAx": [...AX_HEAD, "c:auto", "c:lblAlgn", "c:lblOffset", "c:tickLblSkip", "c:tickMarkSkip", "c:noMultiLvlLbl", "c:extLst"],
  "c:valAx": [...AX_HEAD, "c:crossBetween", "c:majorUnit", "c:minorUnit", "c:dispUnits", "c:extLst"],
  "c:dateAx": [...AX_HEAD, "c:auto", "c:lblOffset", "c:baseTimeUnit", "c:majorUnit", "c:majorTimeUnit", "c:minorUnit", "c:minorTimeUnit", "c:extLst"],
  "c:serAx": [...AX_HEAD, "c:tickLblSkip", "c:tickMarkSkip", "c:extLst"],
};
export const AXES = Object.keys(AX_ORDER);
/** A series of each kind (CT_BarSer, CT_LineSer, CT_AreaSer, CT_PieSer, CT_ScatterSer, and the others a chart may hold). */
export const SER_ORDER: Record<string, string[]> = {
  bar: ["c:idx", "c:order", "c:tx", "c:spPr", "c:invertIfNegative", "c:pictureOptions", "c:dPt", "c:dLbls", "c:trendline", "c:errBars", "c:cat", "c:val", "c:shape", "c:extLst"],
  line: ["c:idx", "c:order", "c:tx", "c:spPr", "c:marker", "c:dPt", "c:dLbls", "c:trendline", "c:errBars", "c:cat", "c:val", "c:smooth", "c:extLst"],
  area: ["c:idx", "c:order", "c:tx", "c:spPr", "c:pictureOptions", "c:dPt", "c:dLbls", "c:trendline", "c:errBars", "c:cat", "c:val", "c:extLst"],
  pie: ["c:idx", "c:order", "c:tx", "c:spPr", "c:explosion", "c:dPt", "c:dLbls", "c:cat", "c:val", "c:extLst"],
  scatter: ["c:idx", "c:order", "c:tx", "c:spPr", "c:marker", "c:dPt", "c:dLbls", "c:trendline", "c:errBars", "c:xVal", "c:yVal", "c:smooth", "c:extLst"],
  radar: ["c:idx", "c:order", "c:tx", "c:spPr", "c:marker", "c:dPt", "c:dLbls", "c:cat", "c:val", "c:extLst"],
  bubble: ["c:idx", "c:order", "c:tx", "c:spPr", "c:invertIfNegative", "c:dPt", "c:dLbls", "c:trendline", "c:errBars", "c:xVal", "c:yVal", "c:bubbleSize", "c:bubble3D", "c:extLst"],
  surface: ["c:idx", "c:order", "c:tx", "c:spPr", "c:cat", "c:val", "c:extLst"],
};
/** The children a series and a group may hold more than one of. */
export const MANY = new Set(["c:ser", "c:dPt", "c:dLbl", "c:trendline", "c:errBars", "c:axId", "c:legendEntry", "c:serLines", "c:bandFmt", "c:custGeom"]);
export const GROUP_ORDER: Record<string, string[]> = {
  "c:barChart": ["c:barDir", "c:grouping", "c:varyColors", "c:ser", "c:dLbls", "c:gapWidth", "c:overlap", "c:serLines", "c:axId", "c:extLst"],
  "c:lineChart": ["c:grouping", "c:varyColors", "c:ser", "c:dLbls", "c:dropLines", "c:hiLowLines", "c:upDownBars", "c:marker", "c:smooth", "c:axId", "c:extLst"],
  "c:areaChart": ["c:grouping", "c:varyColors", "c:ser", "c:dLbls", "c:dropLines", "c:axId", "c:extLst"],
  "c:pieChart": ["c:varyColors", "c:ser", "c:dLbls", "c:firstSliceAng", "c:extLst"],
  "c:doughnutChart": ["c:varyColors", "c:ser", "c:dLbls", "c:firstSliceAng", "c:holeSize", "c:extLst"],
  "c:scatterChart": ["c:scatterStyle", "c:varyColors", "c:ser", "c:dLbls", "c:axId", "c:extLst"],
  // (the others a chart may hold: their series are read and kept; only data labels are set in them)
  "c:bar3DChart": ["c:barDir", "c:grouping", "c:varyColors", "c:ser", "c:dLbls", "c:gapWidth", "c:gapDepth", "c:shape", "c:axId", "c:extLst"],
  "c:line3DChart": ["c:grouping", "c:varyColors", "c:ser", "c:dLbls", "c:dropLines", "c:gapDepth", "c:axId", "c:extLst"],
  "c:area3DChart": ["c:grouping", "c:varyColors", "c:ser", "c:dLbls", "c:dropLines", "c:gapDepth", "c:axId", "c:extLst"],
  "c:pie3DChart": ["c:varyColors", "c:ser", "c:dLbls", "c:extLst"],
  "c:ofPieChart": ["c:ofPieType", "c:varyColors", "c:ser", "c:dLbls", "c:gapWidth", "c:splitType", "c:splitPos", "c:custSplit", "c:secondPieSize", "c:serLines", "c:extLst"],
  "c:radarChart": ["c:radarStyle", "c:varyColors", "c:ser", "c:dLbls", "c:axId", "c:extLst"],
  "c:bubbleChart": ["c:varyColors", "c:ser", "c:dLbls", "c:bubble3D", "c:bubbleScale", "c:showNegBubbles", "c:sizeRepresents", "c:axId", "c:extLst"],
  "c:stockChart": ["c:ser", "c:dLbls", "c:dropLines", "c:hiLowLines", "c:upDownBars", "c:axId", "c:extLst"],
  "c:surfaceChart": ["c:wireframe", "c:ser", "c:bandFmts", "c:axId", "c:extLst"],
  "c:surface3DChart": ["c:wireframe", "c:ser", "c:bandFmts", "c:axId", "c:extLst"],
};
/** Each group's series, exactly (for the check), and the nearest of the seven kinds edited here (FAMILY). */
export const SERIES_OF: Record<string, keyof typeof SER_ORDER> = {
  "c:barChart": "bar", "c:bar3DChart": "bar", "c:lineChart": "line", "c:line3DChart": "line", "c:stockChart": "line", "c:radarChart": "radar",
  "c:areaChart": "area", "c:area3DChart": "area", "c:surfaceChart": "surface", "c:surface3DChart": "surface",
  "c:pieChart": "pie", "c:pie3DChart": "pie", "c:ofPieChart": "pie", "c:doughnutChart": "pie", "c:scatterChart": "scatter", "c:bubbleChart": "bubble",
};
export const FAMILY: Record<string, "bar" | "line" | "area" | "pie" | "scatter"> = {
  "c:barChart": "bar", "c:bar3DChart": "bar", "c:lineChart": "line", "c:line3DChart": "line", "c:stockChart": "line", "c:radarChart": "line",
  "c:areaChart": "area", "c:area3DChart": "area", "c:surfaceChart": "area", "c:surface3DChart": "area",
  "c:pieChart": "pie", "c:pie3DChart": "pie", "c:ofPieChart": "pie", "c:doughnutChart": "pie", "c:scatterChart": "scatter", "c:bubbleChart": "scatter",
};
/** The groups that draw on axes (two, or three for the 3D ones with a series axis), and the ones that don't. */
export const NO_AXES = new Set(["c:pieChart", "c:pie3DChart", "c:ofPieChart", "c:doughnutChart"]);
export const PLOT_TAIL = ["c:dTable", "c:spPr", "c:extLst"];
export const DLBLS_FLAGS = ["c:showLegendKey", "c:showVal", "c:showCatName", "c:showSerName", "c:showPercent", "c:showBubbleSize"];
export const DLBLS_ORDER = ["c:dLbl", "c:delete", "c:numFmt", "c:spPr", "c:txPr", "c:dLblPos", ...DLBLS_FLAGS, "c:separator", "c:showLeaderLines", "c:leaderLines", "c:extLst"];
export const DLBL_ORDER = ["c:idx", "c:delete", "c:layout", "c:tx", "c:numFmt", "c:spPr", "c:txPr", "c:dLblPos", ...DLBLS_FLAGS, "c:separator", "c:extLst"];
export const MARKER_ORDER = ["c:symbol", "c:size", "c:spPr", "c:extLst"];
export const DPT_ORDER = ["c:idx", "c:invertIfNegative", "c:marker", "c:bubble3D", "c:explosion", "c:spPr", "c:pictureOptions", "c:extLst"];
