/**
 * Projective (homography) / bilinear quad distortion.
 * Maps points from an axis-aligned reference `Rect`
 * into 4-corner quad `[tl, tr, br, bl]`
 */
import { Point } from "../math/point.ts";
import type { Rect } from "../math/rect.ts";
import { Transform } from "../math/transform.ts";
import { Gradient } from "../style/gradient.ts";
import type { PaintLayer } from "../style/paint-layer.ts";
import { CompoundPath } from "../scene/compound-path.ts";
import { CompoundShape } from "../scene/compound-shape.ts";
import { Element } from "../scene/element.ts";
import { Group } from "../scene/group.ts";
import { Image } from "../scene/image.ts";
import type { Node } from "../scene/node.ts";
import type { ContainerNode } from "../scene/node-container.ts";
import { Path } from "../scene/path.ts";
import { AnchorPoint, PathBase } from "../scene/path-base.ts";
import { PathsGraph } from "../scene/paths-graph/paths-graph.ts";
import type { Shape } from "../scene/shape.ts";
import { Text } from "../text/text.ts";
import { PathUtil } from "./path-util.ts";
import { VertexSource, type VertexReader } from "./vertex-source.ts";

export type DistortQuad = readonly [Point, Point, Point, Point];
export type DistortMode = "perspective" | "bilinear";

interface PatternDistortSnapshot {
  layerIndex: number;
  target: Transform;
}

export interface DistortMapper {
  readonly isAffine: boolean;
  readonly isProjective: boolean;
  mapXY(x: number, y: number): [number, number];
  mapWithWeight(x: number, y: number): [number, number, number];
}

interface PointRecord {
  x: number;
  y: number;
  hlx: number | null;
  hly: number | null;
  hrx: number | null;
  hry: number | null;
  tp: string;
}

interface SplitSegment {
  leftOut: [number, number];
  mid: PointRecord;
  rightIn: [number, number];
}

const EPS = 1e-10;
const WEIGHT_EPS = 1e-4;

function buildProjectiveMapper(
  fx: number,
  fy: number,
  fw: number,
  fh: number,
  quad: DistortQuad,
): DistortMapper | null {
  const [tl, tr, br, bl] = quad;
  const x00 = tl.getX();
  const y00 = tl.getY();
  const x10 = tr.getX();
  const y10 = tr.getY();
  const x11 = br.getX();
  const y11 = br.getY();
  const x01 = bl.getX();
  const y01 = bl.getY();

  const dx1 = x10 - x11;
  const dx2 = x01 - x11;
  const sx = x00 - x10 + x11 - x01;
  const dy1 = y10 - y11;
  const dy2 = y01 - y11;
  const sy = y00 - y10 + y11 - y01;
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) <= EPS) {
    return null;
  }

  const g = (sx * dy2 - sy * dx2) / det;
  const h = (dx1 * sy - dy1 * sx) / det;
  if (Math.min(1, 1 + g, 1 + h, 1 + g + h) <= WEIGHT_EPS) {
    return null;
  }

  const a = x10 - x00 + g * x10;
  const b = x01 - x00 + h * x01;
  const c = x00;
  const d = y10 - y00 + g * y10;
  const e = y01 - y00 + h * y01;
  const f = y00;
  const isAffine = Math.abs(g) < 1e-8 && Math.abs(h) < 1e-8;
  const toUV = (x: number, y: number): [number, number] => [
    Math.abs(fw) > EPS ? (x - fx) / fw : 0.5,
    Math.abs(fh) > EPS ? (y - fy) / fh : 0.5,
  ];

  return {
    isAffine,
    isProjective: true,
    mapXY(x: number, y: number): [number, number] {
      const [mx, my] = this.mapWithWeight(x, y);
      return [mx, my];
    },
    mapWithWeight(x: number, y: number): [number, number, number] {
      const [u, v] = toUV(x, y);
      const w = g * u + h * v + 1;
      const safeW = Math.abs(w) > WEIGHT_EPS ? w : WEIGHT_EPS;
      return [(a * u + b * v + c) / safeW, (d * u + e * v + f) / safeW, safeW];
    },
  };
}

/**
 * Maps rectangle `frame` to 4-corner `quad`. For valid convex quads:
 *
 * - when`mode === "bilinear"`.- direct bilinear interpolation
 * - when `mode === "perspective"` uses exact perspective mapping (falling back to
 * bilinear if edges cross or collapse)
 */
export function createDistortMapper(
  frame: Rect,
  quad: DistortQuad,
  mode: DistortMode = "perspective",
): DistortMapper {
  const fx = frame.getX();
  const fy = frame.getY();
  const fw = frame.getWidth();
  const fh = frame.getHeight();
  const projective = mode === "perspective" ? buildProjectiveMapper(fx, fy, fw, fh, quad) : null;
  if (projective) {
    return projective;
  }

  const [tl, tr, br, bl] = quad;
  const x00 = tl.getX();
  const y00 = tl.getY();
  const x10 = tr.getX();
  const y10 = tr.getY();
  const x11 = br.getX();
  const y11 = br.getY();
  const x01 = bl.getX();
  const y01 = bl.getY();
  const toUV = (x: number, y: number): [number, number] => [
    Math.abs(fw) > EPS ? (x - fx) / fw : 0.5,
    Math.abs(fh) > EPS ? (y - fy) / fh : 0.5,
  ];

  // Bilinear fallback when the target quad is concave, bow-tie, or collinear
  return {
    isAffine: false,
    isProjective: false,
    mapXY(x: number, y: number): [number, number] {
      const [u, v] = toUV(x, y);
      const u1 = 1 - u;
      const v1 = 1 - v;
      return [
        u1 * v1 * x00 + u * v1 * x10 + u * v * x11 + u1 * v * x01,
        u1 * v1 * y00 + u * v1 * y10 + u * v * y11 + u1 * v * y01,
      ];
    },
    mapWithWeight(x: number, y: number): [number, number, number] {
      const [mx, my] = this.mapXY(x, y);
      return [mx, my, 1];
    },
  };
}

function collectListChildren<T extends Node>(container: { getFirstChild(): Node | null }): T[] {
  const step = (node: Node | null, acc: T[]): T[] => {
    if (!node) {
      return acc;
    }
    acc.push(node as T);
    return step(node.getNext(), acc);
  };
  return step(container.getFirstChild(), []);
}

function clearListChildren(container: {
  getFirstChild(): Node | null;
  removeChild(child: Node): unknown;
}): void {
  const first = container.getFirstChild();
  if (!first) {
    return;
  }
  container.removeChild(first);
  clearListChildren(container);
}

function hasStyledCorners(path: Path): boolean {
  return collectListChildren<AnchorPoint>(path.getAnchorPoints()).some((point) => {
    const tp = point.getProperty("tp") as string;
    if (!PathBase.isCornerType(tp)) {
      return false;
    }
    const cl = (point.getProperty("cl") as number | null) || 0;
    const cr = (point.getProperty("cr") as number | null) || 0;
    return cl > 0 || cr > 0;
  });
}

function mapCoordPair(
  x: number | null,
  y: number | null,
  trf: Transform | null,
): [number | null, number | null] {
  if (null === x || null === y) {
    return [x, y];
  }
  if (!trf || trf.isIdentity()) {
    return [x, y];
  }
  const mapped = trf.mapPoint(new Point(x, y));
  return [mapped.getX(), mapped.getY()];
}

function readPointRecord(point: AnchorPoint, trf: Transform | null): PointRecord {
  const rawX = point.getProperty("x") as number;
  const rawY = point.getProperty("y") as number;
  const [x, y] = mapCoordPair(rawX, rawY, trf);
  const [hlx, hly] = mapCoordPair(
    point.getProperty("hlx") as number | null,
    point.getProperty("hly") as number | null,
    trf,
  );
  const [hrx, hry] = mapCoordPair(
    point.getProperty("hrx") as number | null,
    point.getProperty("hry") as number | null,
    trf,
  );
  return {
    x: x ?? rawX,
    y: y ?? rawY,
    hlx,
    hly,
    hrx,
    hry,
    tp: point.getProperty("tp") as string,
  };
}

function splitCurveSegment(cur: PointRecord, nxt: PointRecord): SplitSegment | null {
  const hasOut = null !== cur.hrx && null !== cur.hry;
  const hasIn = null !== nxt.hlx && null !== nxt.hly;
  if (!hasOut && !hasIn) {
    return null;
  }

  const p0x = cur.x;
  const p0y = cur.y;
  const c1x = hasOut ? (cur.hrx as number) : p0x;
  const c1y = hasOut ? (cur.hry as number) : p0y;
  const p1x = nxt.x;
  const p1y = nxt.y;
  const c2x = hasIn ? (nxt.hlx as number) : p1x;
  const c2y = hasIn ? (nxt.hly as number) : p1y;

  const m01x = (p0x + c1x) / 2;
  const m01y = (p0y + c1y) / 2;
  const m12x = (c1x + c2x) / 2;
  const m12y = (c1y + c2y) / 2;
  const m23x = (c2x + p1x) / 2;
  const m23y = (c2y + p1y) / 2;
  const m012x = (m01x + m12x) / 2;
  const m012y = (m01y + m12y) / 2;
  const m123x = (m12x + m23x) / 2;
  const m123y = (m12y + m23y) / 2;
  const midX = (m012x + m123x) / 2;
  const midY = (m012y + m123y) / 2;

  return {
    leftOut: [m01x, m01y],
    mid: {
      x: midX,
      y: midY,
      hlx: m012x,
      hly: m012y,
      hrx: m123x,
      hry: m123y,
      tp: AnchorPoint.Type.Asymmetric,
    },
    rightIn: [m23x, m23y],
  };
}

/**
 * Splits curves at `t = 0.5` so perspective warps bend smoothly instead of
 * relying on single-span handle mapping
 */
function subdivideCurvedSegments(records: PointRecord[], closed: boolean): PointRecord[] {
  if (records.length < 2) {
    return records;
  }
  const count = records.length;
  const segCount = closed ? count : count - 1;
  const splits = records.map((cur, i) => {
    if (i >= segCount) {
      return null;
    }
    const nxt = records[(i + 1) % count] as PointRecord;
    return splitCurveSegment(cur, nxt);
  });

  return records.flatMap((cur, i) => {
    const prevSplit =
      i > 0 ? (splits[i - 1] ?? null) : closed ? (splits[segCount - 1] ?? null) : null;
    const curSplit = splits[i] ?? null;
    const updated: PointRecord = {
      ...cur,
      hlx: prevSplit ? prevSplit.rightIn[0] : cur.hlx,
      hly: prevSplit ? prevSplit.rightIn[1] : cur.hly,
      hrx: curSplit ? curSplit.leftOut[0] : cur.hrx,
      hry: curSplit ? curSplit.leftOut[1] : cur.hry,
    };
    return curSplit ? [updated, curSplit.mid] : [updated];
  });
}

function mapHandle(
  hxRaw: number | null,
  hyRaw: number | null,
  nx: number,
  ny: number,
  w0: number,
  mapper: DistortMapper,
): [number | null, number | null] {
  if (null === hxRaw || null === hyRaw) {
    return [null, null];
  }
  const [hx, hy, wh] = mapper.mapWithWeight(hxRaw, hyRaw);
  const scale = wh / w0;
  return [nx + scale * (hx - nx), ny + scale * (hy - ny)];
}

function combineTransforms(
  localTrf: Transform | null | undefined,
  parentTrf: Transform | null | undefined,
): Transform | null {
  if (!localTrf) {
    return parentTrf ?? null;
  }
  if (!parentTrf) {
    return localTrf;
  }
  return localTrf.multiplied(parentTrf);
}

function sampleDistortedBoxTransform(
  oldBBox: Rect,
  worldTrf: Transform | null,
  mapper: DistortMapper,
): Transform | null {
  if (oldBBox.isEmpty()) {
    return null;
  }
  const nOld = Transform.getNativeRectTransformation(oldBBox);
  const sOld = worldTrf ? nOld.multiplied(worldTrf) : nOld;
  const mapUnit = (u: number, v: number): [number, number] => {
    const pt = sOld.mapPoint(new Point(u, v));
    return mapper.mapXY(pt.getX(), pt.getY());
  };
  const [cx, cy] = mapUnit(0.5, 0.5);
  const [lx, ly] = mapUnit(0, 0.5);
  const [rx, ry] = mapUnit(1, 0.5);
  const [tx, ty] = mapUnit(0.5, 0);
  const [bx, by] = mapUnit(0.5, 1);
  const ux = rx - lx;
  const uy = ry - ly;
  const vx = bx - tx;
  const vy = by - ty;
  return new Transform(ux, uy, vx, vy, cx - 0.5 * ux - 0.5 * vx, cy - 0.5 * uy - 0.5 * vy);
}

function capturePatternSnapshots(
  shape: Shape,
  parentTrf: Transform | null,
  mapper: DistortMapper,
): PatternDistortSnapshot[] {
  const paintLayers = shape.getPaintLayers();
  const oldBBox = shape.getPatternBBox(true);
  if (!paintLayers || !oldBBox) {
    return [];
  }
  const worldTrf = combineTransforms(shape.getTransform(), parentTrf);
  const sTarget = sampleDistortedBoxTransform(oldBBox, worldTrf, mapper);
  if (!sTarget) {
    return [];
  }
  const layers = collectListChildren<PaintLayer>(paintLayers);
  return layers.reduce<PatternDistortSnapshot[]>((acc, layer, layerIndex) => {
    const pattern = layer.$_pt;
    if (!(pattern instanceof Gradient)) {
      return acc;
    }
    const gOld = pattern.getTransform();
    const target = gOld ? gOld.multiplied(sTarget) : sTarget;
    acc.push({ layerIndex, target });
    return acc;
  }, []);
}

function applyPatternSnapshots(shape: Shape, snapshots: readonly PatternDistortSnapshot[]): void {
  if (!snapshots.length) {
    return;
  }
  const paintLayers = shape.getPaintLayers();
  const newBBox = shape.getPatternBBox(true);
  if (!paintLayers || !newBBox || newBBox.isEmpty()) {
    return;
  }
  const nNewInv = Transform.getNativeRectTransformation(newBBox).inverted();
  if (!nNewInv) {
    return;
  }
  const layers = collectListChildren<PaintLayer>(paintLayers);
  snapshots.forEach(({ layerIndex, target }) => {
    const layer = layers[layerIndex];
    if (!layer || !(layer.$_pt instanceof Gradient)) {
      return;
    }
    const nextGradient = layer.$_pt.clone();
    nextGradient.setTransform(target.multiplied(nNewInv));
    layer.setProperty("_pt", nextGradient);
  });
}

/** Warps a `Path`'s anchor points and handles in scene coordinates */
export function distortPathInPlace(
  path: Path,
  mapper: DistortMapper,
  parentTrf: Transform | null = null,
): void {
  const trf = combineTransforms(path.getTransform(), parentTrf);
  const pointsContainer = path.getAnchorPoints();
  const raw = collectListChildren<AnchorPoint>(pointsContainer).map((p) => {
    return readPointRecord(p, trf);
  });
  if (!raw.length) {
    return;
  }

  const closed = !!path.getProperty("closed");
  const records = mapper.isAffine ? raw : subdivideCurvedSegments(raw, closed);

  path.beginUpdate();
  try {
    path.setProperty("trf", null);
    clearListChildren(pointsContainer);
    records.forEach((rec) => {
      const [nx, ny, w0] = mapper.mapWithWeight(rec.x, rec.y);
      const [nhlx, nhly] = mapHandle(rec.hlx, rec.hly, nx, ny, w0, mapper);
      const [nhrx, nhry] = mapHandle(rec.hrx, rec.hry, nx, ny, w0, mapper);
      const ap = new AnchorPoint();
      const hasHandles = null !== nhlx || null !== nhrx;
      const tp = hasHandles ? AnchorPoint.Type.Asymmetric : rec.tp;
      ap.setProperties(
        ["tp", "x", "y", "hlx", "hly", "hrx", "hry", "ah", "cl", "cr"],
        [tp, nx, ny, nhlx, nhly, nhrx, nhry, false, 0, 0],
      );
      pointsContainer.appendChild(ap);
    });
  } finally {
    path.endUpdate();
  }
}

function replaceWithBakedPath(node: Node): Path | CompoundPath | null {
  const parent = node.getParent() as ContainerNode | null;
  if (!parent) {
    return null;
  }
  const next = node.getNext();
  const baked = PathUtil.createPathFromVertexSource(node as unknown as VertexReader) as
    Path | CompoundPath | null;
  if (!baked) {
    return null;
  }

  const shape = node as unknown as Shape;
  const prevTrf = shape.$trf;
  shape.$trf = null;
  Element.prototype.assignFrom.call(baked, shape);
  shape.$trf = prevTrf;

  parent.insertChild(baked, next);
  parent.removeChild(node);
  return baked;
}

function distortBakedNode(
  node: Node,
  mapper: DistortMapper,
  parentTrf: Transform | null,
): Node | Node[] {
  const snapshots = capturePatternSnapshots(node as Shape, parentTrf, mapper);
  const baked = replaceWithBakedPath(node);
  if (!baked) {
    return node;
  }
  distortGeometryOnly(baked, mapper, parentTrf);
  applyPatternSnapshots(baked as Shape, snapshots);
  return baked;
}

function distortTextNode(
  node: Text,
  mapper: DistortMapper,
  parentTrf: Transform | null,
): Node | Node[] {
  const parent = node.getParent() as ContainerNode | null;
  const next = node.getNext();
  const shapes = node.getTextShapes() as Node[] | null;
  if (!parent || !shapes || !shapes.length) {
    return distortBakedNode(node, mapper, parentTrf);
  }
  parent.removeChild(node);
  return shapes
    .slice()
    .reverse()
    .flatMap((shape) => {
      parent.insertChild(shape, next);
      const distorted = distortNodeRecursive(shape, mapper, parentTrf);
      return Array.isArray(distorted) ? distorted : [distorted];
    });
}

function distortGeometryOnly(
  node: Path | CompoundPath,
  mapper: DistortMapper,
  parentTrf: Transform | null,
): void {
  if (node instanceof CompoundPath) {
    const subPaths = collectListChildren<Path>(node.getPaths());
    const combinedTrf = combineTransforms(node.getTransform(), parentTrf);
    node.beginUpdate();
    try {
      node.setProperty("trf", null);
      subPaths.forEach((sub) => {
        distortPathInPlace(sub, mapper, combinedTrf);
      });
    } finally {
      node.endUpdate();
    }
    return;
  }
  distortPathInPlace(node, mapper, parentTrf);
}

function distortNodeRecursive(
  node: Node,
  mapper: DistortMapper,
  parentTrf: Transform | null,
): Node | Node[] {
  if (node instanceof Image || node instanceof PathsGraph) {
    return node;
  }

  if (node instanceof Group) {
    const nextParentTrf = combineTransforms(node.getTransform(), parentTrf);
    const children = node.getChildren().slice();
    node.beginUpdate();
    try {
      node.setProperty("trf", null);
      node.setProperty("frm", null);
      children.forEach((child) => {
        distortNodeRecursive(child, mapper, nextParentTrf);
      });
    } finally {
      node.endUpdate();
    }
    return node;
  }

  if (node instanceof CompoundPath) {
    const subPaths = collectListChildren<Path>(node.getPaths());
    if (subPaths.some(hasStyledCorners)) {
      return distortBakedNode(node, mapper, parentTrf);
    }
    const snapshots = capturePatternSnapshots(node, parentTrf, mapper);
    distortGeometryOnly(node, mapper, parentTrf);
    applyPatternSnapshots(node, snapshots);
    return node;
  }

  if (node instanceof Path) {
    if (hasStyledCorners(node)) {
      return distortBakedNode(node, mapper, parentTrf);
    }
    const snapshots = capturePatternSnapshots(node, parentTrf, mapper);
    distortGeometryOnly(node, mapper, parentTrf);
    applyPatternSnapshots(node, snapshots);
    return node;
  }

  if (node instanceof Text) {
    return distortTextNode(node, mapper, parentTrf);
  }

  if (node instanceof CompoundShape || node.hasMixin(VertexSource)) {
    return distortBakedNode(node, mapper, parentTrf);
  }

  return node;
}

/**
 * Distorts `elements` from `frame` to `quad` (`[tl, tr, br, bl]`). Convert
 * non-path vector primitives into paths and warp all anchor points in place and groups
 *
 * @returns updated top-level selection node
 */
export function distortElements(
  elements: readonly Node[],
  frame: Rect,
  quad: DistortQuad,
  mode: DistortMode = "perspective",
): Node[] {
  const mapper = createDistortMapper(frame, quad, mode);
  return elements.flatMap((element) => {
    const result = distortNodeRecursive(element, mapper, null);
    return Array.isArray(result) ? result : [result];
  });
}
