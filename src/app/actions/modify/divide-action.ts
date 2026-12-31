import { RGBColor } from "../../../engine/color/rgb-color.ts";
import { Locale } from "../../../engine/core/locale/locale.ts";
import { LocaleKey } from "../../../engine/core/locale/locale-key.ts";
import { VertexPolyBoolean } from "../../../engine/geometry/boolean/vertex-poly-boolean.ts";
import { PathUtil } from "../../../engine/geometry/path-util.ts";
import { Vertex } from "../../../engine/geometry/vertex.ts";
import { VertexContainer } from "../../../engine/geometry/vertex-container.ts";
import { VertexInfo, type VertexHitResult } from "../../../engine/geometry/vertex-info.ts";
import type { VertexReader } from "../../../engine/geometry/vertex-source.ts";
import { GMath } from "../../../engine/math/math.ts";
import type { Rect } from "../../../engine/math/rect.ts";
import { CompoundPath } from "../../../engine/scene/compound-path.ts";
import { CompoundShape } from "../../../engine/scene/compound-shape.ts";
import { Element } from "../../../engine/scene/element.ts";
import { Group } from "../../../engine/scene/group.ts";
import { Node } from "../../../engine/scene/node.ts";
import type { ContainerNode } from "../../../engine/scene/node-container.ts";
import type { Path } from "../../../engine/scene/path.ts";
import { FillPaintLayer } from "../../../engine/style/fill-paint-layer.ts";
import type { PaintLayers } from "../../../engine/style/paint-layers.ts";
import { Text } from "../../../engine/text/text.ts";
import { blockChanges, releaseChanges } from "../../util/designer-util.ts";
import { Category } from "../category.ts";
import { richTooltipConfig, TOOLTIP_AREA } from "../deps.ts";
import { ElementAction } from "../element-action.ts";
import { activeDocument, gDesigner } from "../host.ts";
import { MergeMainAction } from "./merge-main-action.ts";

type Updatable = { beginUpdate(): void; endUpdate(): void };
type StyledNode = Node & { getPaintLayers(): PaintLayers };

/**
 * A single connected shape: one simple outer contour plus zero or more
 * non-overlapping simple hole contours strictly inside it. Storing holes
 * separately lets us pass only single-contour inputs to VertexPolyBoolean,
 * avoiding its non-intersecting hole bugs in SUB and AND
 */
interface SolidComponent {
  outer: VertexContainer;
  holes: VertexContainer[];
  bbox: Rect;
}

interface DividedRegion extends SolidComponent {
  styleSource: Node;
}

interface SubPathEntry {
  path: Path;
  vc: VertexContainer;
  bbox: Rect;
  parents: number[];
}

interface TraceState {
  sx: number;
  sy: number;
  lx: number;
  ly: number;
  hasStart: boolean;
}

interface HoleMergeState {
  hole: VertexContainer;
  box: Rect;
  remainingHoles: VertexContainer[];
  extraIslands: SolidComponent[];
}

interface DividePassState {
  regions: DividedRegion[];
  originals: SolidComponent[];
}

type VertexCommandHandler = (
  path: Path,
  vertex: Vertex,
  state: TraceState,
  points: [number, number][],
) => boolean;

const GEOMETRY_EPS = 0.000001;

const COMMAND_HANDLERS: Record<number, VertexCommandHandler> = {
  [Vertex.Command.Move]: (_path, vertex, state) => {
    state.sx = vertex.x;
    state.sy = vertex.y;
    state.lx = vertex.x;
    state.ly = vertex.y;
    state.hasStart = true;
    return true;
  },
  [Vertex.Command.Line]: (_path, vertex, state, points) => {
    if (state.hasStart) {
      if (vertex.x !== state.lx || vertex.y !== state.ly) {
        points.push([(state.lx + vertex.x) / 2, (state.ly + vertex.y) / 2]);
      }
    }
    state.lx = vertex.x;
    state.ly = vertex.y;
    return true;
  },
  [Vertex.Command.Curve]: (path, vertex, state, points) => {
    const ctrl = new Vertex();
    if (!path.readVertex(ctrl)) {
      return false;
    }
    if (state.hasStart) {
      points.push([
        GMath.getCurveAtT(state.lx, vertex.x, ctrl.x, 0.5),
        GMath.getCurveAtT(state.ly, vertex.y, ctrl.y, 0.5),
      ]);
    }
    state.lx = vertex.x;
    state.ly = vertex.y;
    return true;
  },
  [Vertex.Command.Curve2]: (path, vertex, state, points) => {
    const c1 = new Vertex();
    const c2 = new Vertex();
    if (!path.readVertex(c1)) {
      return false;
    }
    if (!path.readVertex(c2)) {
      return false;
    }
    if (state.hasStart) {
      points.push([
        GMath.getCubicCurveAtT(state.lx, vertex.x, c1.x, c2.x, 0.5),
        GMath.getCubicCurveAtT(state.ly, vertex.y, c1.y, c2.y, 0.5),
      ]);
    }
    state.lx = vertex.x;
    state.ly = vertex.y;
    return true;
  },
  [Vertex.Command.Close]: (_path, _vertex, state, points) => {
    if (state.hasStart) {
      if (state.sx !== state.lx || state.sy !== state.ly) {
        points.push([(state.lx + state.sx) / 2, (state.ly + state.sy) / 2]);
      }
    }
    state.lx = state.sx;
    state.ly = state.sy;
    return true;
  },
};

function createBoolean(): VertexPolyBoolean {
  return new VertexPolyBoolean(
    VertexPolyBoolean.PIP_CHECK_ODDEVEN,
    VertexPolyBoolean.AUTO_MAX_PASSTHROUGH,
    true,
    false,
  );
}

function isNonDegenerateBox(box: Rect | null): box is Rect {
  if (!box) {
    return false;
  }
  return box.getWidth() > GEOMETRY_EPS && box.getHeight() > GEOMETRY_EPS;
}

function hasVertices(source: VertexReader): boolean {
  if (!source.rewindVertices(0)) {
    return false;
  }
  return source.hasVertexForRead();
}

function toVertexContainer(sources: (VertexReader | null)[] | null): VertexContainer | null {
  if (!sources || !sources.length) {
    return null;
  }
  const valid = sources.filter((source): source is VertexReader => {
    if (!source) {
      return false;
    }
    return hasVertices(source);
  });
  if (!valid.length) {
    return null;
  }
  const merged =
    valid.length > 1 ? VertexContainer.mergeVertexSources(valid) : new VertexContainer(valid[0]);
  return hasVertices(merged) ? merged : null;
}

/** Collect interior test points (segment midpoints) along `path` */
function sampleInteriorTestPoints(path: Path): [number, number][] {
  const points: [number, number][] = [];
  if (!path.rewindVertices(0)) {
    return points;
  }
  const vertex = new Vertex();
  const state: TraceState = { sx: 0, sy: 0, lx: 0, ly: 0, hasStart: false };
  while (path.readVertex(vertex)) {
    const handler = COMMAND_HANDLERS[vertex.command];
    if (handler && !handler(path, vertex, state, points)) {
      break;
    }
  }
  return points;
}

function rectEncloses(outer: Rect, inner: Rect): boolean {
  if (outer.getX() > inner.getX() + GEOMETRY_EPS) {
    return false;
  }
  if (outer.getY() > inner.getY() + GEOMETRY_EPS) {
    return false;
  }
  if (outer.getX() + outer.getWidth() < inner.getX() + inner.getWidth() - GEOMETRY_EPS) {
    return false;
  }
  return outer.getY() + outer.getHeight() >= inner.getY() + inner.getHeight() - GEOMETRY_EPS;
}

function pathContainsPath(outer: VertexReader, inner: Path): boolean {
  const samples = sampleInteriorTestPoints(inner);
  return samples.some(([x, y]) => {
    const hit: VertexHitResult = {
      segment: null,
      x: null,
      y: null,
      slope: null,
      outline: null,
    };
    if (!VertexInfo.hitTest(x, y, outer, 0, true, hit)) {
      return false;
    }
    return hit.outline === false;
  });
}

function findDeepestEvenParent(
  parentIndices: readonly number[],
  entries: readonly SubPathEntry[],
): number {
  return parentIndices.reduce((best, candidate) => {
    const depth = (entries[candidate] as SubPathEntry).parents.length;
    if (depth % 2 !== 0) {
      return best;
    }
    if (best < 0) {
      return candidate;
    }
    const bestDepth = (entries[best] as SubPathEntry).parents.length;
    return depth > bestDepth ? candidate : best;
  }, -1);
}

/**
 * Group nested outlines into separate solid pieces (outer edge plus its
 * direct holes) islands inside holes become their own pieces
 */
function decomposeToComponents(source: VertexReader): SolidComponent[] {
  const raw = PathUtil.createPathFromVertexSource(source, true) as Path[] | null;
  if (!raw || !raw.length) {
    return [];
  }

  const entries: SubPathEntry[] = raw.flatMap((path) => {
    const bbox = VertexInfo.calculateBounds(path, true);
    if (!isNonDegenerateBox(bbox)) {
      return [];
    }
    return [{ path, vc: new VertexContainer(path), bbox, parents: [] }];
  });
  if (!entries.length) {
    return [];
  }
  if (entries.length === 1) {
    const only = entries[0] as SubPathEntry;
    return [{ outer: only.vc, holes: [], bbox: only.bbox }];
  }

  entries.forEach((inner, i) => {
    entries.forEach((outer, j) => {
      if (i === j) {
        return;
      }
      if (!rectEncloses(outer.bbox, inner.bbox)) {
        return;
      }
      if (pathContainsPath(outer.path, inner.path)) {
        inner.parents.push(j);
      }
    });
  });

  const components = new Map<number, SolidComponent>();
  const claimedAsHole = new Set<number>();

  entries.forEach((entry, i) => {
    if (entry.parents.length % 2 === 0) {
      components.set(i, { outer: entry.vc, holes: [], bbox: entry.bbox });
    }
  });

  entries.forEach((entry, i) => {
    if (entry.parents.length % 2 === 0) {
      return;
    }
    const bestParent = findDeepestEvenParent(entry.parents, entries);
    if (bestParent >= 0) {
      claimedAsHole.add(i);
      (components.get(bestParent) as SolidComponent).holes.push(entry.vc);
      return;
    }
    components.set(i, { outer: entry.vc, holes: [], bbox: entry.bbox });
  });

  return entries.flatMap((_, i) => {
    if (claimedAsHole.has(i)) {
      return [];
    }
    const comp = components.get(i);
    return comp ? [comp] : [];
  });
}

/**
 * Combines or cuts two simple shapes (no holes) using union, intersection, or difference
 */
function runSimpleBoolean(
  source: VertexContainer,
  clip: VertexContainer,
  op: number,
): { initialized: boolean; hasIntersections: boolean; components: SolidComponent[] } {
  const boolean = createBoolean();
  if (!boolean.initializeSources(source, clip)) {
    return { initialized: false, hasIntersections: false, components: [] };
  }
  const hasIntersections = !!boolean.numIntersections();
  const merged = toVertexContainer(boolean.clipOp(op));
  if (!merged) {
    return { initialized: true, hasIntersections, components: [] };
  }
  return {
    initialized: true,
    hasIntersections,
    components: decomposeToComponents(merged),
  };
}

function stepHoleMerge(state: HoleMergeState, existing: VertexContainer): HoleMergeState {
  const existingBox = VertexInfo.calculateBounds(existing, true);
  if (!isNonDegenerateBox(existingBox)) {
    return state;
  }
  if (!state.box.intersectsRect(existingBox)) {
    return { ...state, remainingHoles: [...state.remainingHoles, existing] };
  }
  const overlap = runSimpleBoolean(state.hole, existing, VertexPolyBoolean.AND);
  if (overlap.initialized && !overlap.components.length) {
    return { ...state, remainingHoles: [...state.remainingHoles, existing] };
  }
  const union = runSimpleBoolean(state.hole, existing, VertexPolyBoolean.OR);
  if (!union.initialized || !union.components.length) {
    return { ...state, remainingHoles: [...state.remainingHoles, existing] };
  }
  // Two disjoint holes touching at one region can form a ring with an island
  const [first, ...rest] = union.components;
  if (!first || rest.length) {
    return { ...state, remainingHoles: [...state.remainingHoles, existing] };
  }
  const islands = first.holes.flatMap((islandHole) => {
    const islandBox = VertexInfo.calculateBounds(islandHole, true);
    if (!isNonDegenerateBox(islandBox)) {
      return [];
    }
    return [{ outer: islandHole, holes: [], bbox: islandBox }];
  });
  return {
    hole: first.outer,
    box: first.bbox,
    remainingHoles: state.remainingHoles,
    extraIslands: [...state.extraIslands, ...islands],
  };
}

/**
 * Adds `newHole` (already known to be inside `comp.outer`) to `comp.holes`.
 * If the holes now ringoff an untouched solid shape, returns it as a
 * separate `SolidComponent`
 */
function mergeHoleIntoComponent(comp: SolidComponent, newHole: VertexContainer): SolidComponent[] {
  const newHoleBox = VertexInfo.calculateBounds(newHole, true);
  if (!isNonDegenerateBox(newHoleBox)) {
    return [comp];
  }
  const initialState: HoleMergeState = {
    hole: newHole,
    box: newHoleBox,
    remainingHoles: [],
    extraIslands: [],
  };
  const merged = comp.holes.reduce(stepHoleMerge, initialState);
  return [
    { outer: comp.outer, holes: [...merged.remainingHoles, merged.hole], bbox: comp.bbox },
    ...merged.extraIslands,
  ];
}

function subtractHoles(
  pieces: SolidComponent[],
  holes: readonly VertexContainer[],
): SolidComponent[] {
  return holes.reduce((current, hole) => {
    if (!current.length) {
      return current;
    }
    const holeBox = VertexInfo.calculateBounds(hole, true);
    if (!isNonDegenerateBox(holeBox)) {
      return current;
    }
    return current.flatMap((piece) => {
      return subtractSimpleFromComponent(piece, hole, holeBox);
    });
  }, pieces);
}

/** Cuts a single simple shape (`cut`) out of `comp` (outer shape minus holes) */
function subtractSimpleFromComponent(
  comp: SolidComponent,
  cut: VertexContainer,
  cutBox: Rect,
): SolidComponent[] {
  if (!comp.bbox.intersectsRect(cutBox)) {
    return [comp];
  }
  const outerSub = runSimpleBoolean(comp.outer, cut, VertexPolyBoolean.SUB);
  if (!outerSub.initialized) {
    return [comp];
  }
  if (!outerSub.components.length) {
    return [];
  }
  if (!comp.holes.length) {
    return outerSub.components;
  }
  // No boundary crossings on `outer` it's either disjoint
  // or `cut` is strictly inside `comp.outer`
  if (!outerSub.hasIntersections) {
    const first = outerSub.components[0] as SolidComponent;
    if (outerSub.components.length === 1 && first.holes.length === 1) {
      return mergeHoleIntoComponent(comp, first.holes[0] as VertexContainer);
    }
    return [comp];
  }
  return subtractHoles(outerSub.components, comp.holes);
}

/** Keeps only the part of `comp` (outer shape minus holes) inside `mask` */
function intersectSimpleWithComponent(
  comp: SolidComponent,
  mask: VertexContainer,
  maskBox: Rect,
): SolidComponent[] {
  if (!comp.bbox.intersectsRect(maskBox)) {
    return [];
  }
  const outerAnd = runSimpleBoolean(comp.outer, mask, VertexPolyBoolean.AND);
  if (!outerAnd.initialized || !outerAnd.components.length) {
    return [];
  }
  return subtractHoles(outerAnd.components, comp.holes);
}

/** Subtracts `cutComp` (which may have holes) from `comp` */
function subtractComponent(comp: SolidComponent, cutComp: SolidComponent): SolidComponent[] {
  if (!comp.bbox.intersectsRect(cutComp.bbox)) {
    return [comp];
  }
  const outside = subtractSimpleFromComponent(comp, cutComp.outer, cutComp.bbox);
  if (!cutComp.holes.length) {
    return outside;
  }
  const insideHoles = cutComp.holes.flatMap((hole) => {
    const holeBox = VertexInfo.calculateBounds(hole, true);
    if (!isNonDegenerateBox(holeBox)) {
      return [];
    }
    return intersectSimpleWithComponent(comp, hole, holeBox);
  });
  return outside.concat(insideHoles);
}

/** Keeps only the part of `comp` inside `maskComp` (respect `maskComp`'s holes) */
function intersectComponents(comp: SolidComponent, maskComp: SolidComponent): SolidComponent[] {
  if (!comp.bbox.intersectsRect(maskComp.bbox)) {
    return [];
  }
  const matched = intersectSimpleWithComponent(comp, maskComp.outer, maskComp.bbox);
  if (!matched.length || !maskComp.holes.length) {
    return matched;
  }
  return subtractHoles(matched, maskComp.holes);
}

function splitRegionByComponents(
  region: DividedRegion,
  components: readonly SolidComponent[],
): DividedRegion[] {
  const split = components.reduce<{ outside: SolidComponent[]; overlap: SolidComponent[] }>(
    (state, cutComp) => {
      if (!state.outside.length) {
        return state;
      }
      const nextOverlap = state.outside.flatMap((piece) => {
        return intersectComponents(piece, cutComp);
      });
      const nextOutside = state.outside.flatMap((piece) => {
        return subtractComponent(piece, cutComp);
      });
      return {
        outside: nextOutside,
        overlap: [...state.overlap, ...nextOverlap],
      };
    },
    { outside: [region], overlap: [] },
  );
  return [...split.outside, ...split.overlap].map((piece) => {
    return { ...piece, styleSource: region.styleSource };
  });
}

function subtractComponentsList(
  pieces: SolidComponent[],
  cuts: readonly SolidComponent[],
): SolidComponent[] {
  return cuts.reduce((remainders, cut) => {
    if (!remainders.length) {
      return remainders;
    }
    return remainders.flatMap((piece) => {
      return subtractComponent(piece, cut);
    });
  }, pieces);
}

function buildSceneShape(comp: SolidComponent): Path | CompoundPath | null {
  const outer = PathUtil.createPathFromVertexSource(comp.outer) as Path | null;
  if (!outer) {
    return null;
  }
  if (!comp.holes.length) {
    return outer;
  }
  const compound = new CompoundPath();
  compound.getPaths().appendChild(outer);
  comp.holes.forEach((holeVc) => {
    const hole = PathUtil.createPathFromVertexSource(holeVc) as Path | null;
    if (hole) {
      compound.getPaths().appendChild(hole);
    }
  });
  return compound.getPaths().getChildren().length > 1 ? compound : outer;
}

function copyStyleToShape(target: Node, styleSource: Node): void {
  Element.prototype.assignFrom.call(target, styleSource);
  if (!(styleSource instanceof Text)) {
    return;
  }
  const textLayers = (styleSource as unknown as StyledNode).getPaintLayers();
  const fc = styleSource.getProperty("_fc");
  if (textLayers.getFillLayers(true).length || !fc) {
    return;
  }
  const targetLayers = (target as unknown as StyledNode).getPaintLayers();
  targetLayers.clearFillLayers();
  const color = typeof fc === "string" ? RGBColor.fromCSSColor(fc) : fc;
  targetLayers.appendChild(
    new FillPaintLayer(color as ConstructorParameters<typeof FillPaintLayer>[0]),
  );
}

function isGroupOrCompound(node: ContainerNode): boolean {
  return node instanceof Group || node instanceof CompoundShape;
}

function findInsertionTarget(
  parent: ContainerNode | null,
  reference: Node | null,
  probe: Node,
): { parent: ContainerNode; reference: Node | null } | null {
  if (!parent) {
    return null;
  }
  if (probe.validateInsertion(parent)) {
    return { parent, reference };
  }
  return findInsertionTarget(parent.getParent(), parent.getNext(), probe);
}

function collectAffectedParents(ancestor: ContainerNode | null, parents: Set<ContainerNode>): void {
  if (!ancestor) {
    return;
  }
  parents.add(ancestor);
  if (!isGroupOrCompound(ancestor)) {
    return;
  }
  collectAffectedParents(ancestor.getParent(), parents);
}

function pruneEmptyParent(container: ContainerNode | null): void {
  if (!container) {
    return;
  }
  if (!isGroupOrCompound(container)) {
    return;
  }
  if (container.getFirstChild()) {
    return;
  }
  const grandParent = container.getParent();
  if (!grandParent) {
    return;
  }
  grandParent.removeChild(container);
  pruneEmptyParent(grandParent);
}

/**
 * Slices overlapping shapes into separate, non-overlapping pieces
 * (Modify > Divide Selection)
 */
export class DivideAction extends ElementAction {
  static ID = "modify.divide";
  static TITLE = new LocaleKey("GDivideAction", "title");
  static TOOLTIP_CONFIG: Record<string, unknown> | null = null;

  constructor() {
    super();
    DivideAction.TOOLTIP_CONFIG = {
      [TOOLTIP_AREA.TOOLBAR]: richTooltipConfig({
        title: Locale.get(new LocaleKey("GDivideAction", "tooltip-title")),
        description: Locale.get(new LocaleKey("GDivideAction", "tooltip-description")),
        learnMore: "",
      }),
    };
  }

  override getId(): string {
    return DivideAction.ID;
  }

  override getTitle(): LocaleKey {
    return DivideAction.TITLE;
  }

  override getIcon(): string | null {
    return "gravit-icon-divide";
  }

  override getCategory(): Category {
    return Category.CATEGORY_MODIFY;
  }

  override getGroup(): string {
    return "structure-group";
  }

  override isEnabled(): boolean {
    if (!super.isEnabled()) {
      return false;
    }
    const designerDocument = gDesigner().getActiveDocument();
    const editor = designerDocument && designerDocument.getEditor();
    const selection = editor && (editor.getIndividualSelection() as Node[] | null);
    if (!selection || !selection.length) {
      return false;
    }
    const items = selection.flatMap((node) => MergeMainAction.getValidItems(node));
    return items.length > 1;
  }

  override execute(): void {
    const editor = activeDocument().getEditor();
    if (!editor) {
      return;
    }
    const nodes = Node.order(
      (editor.getIndividualSelection() as unknown as Node[]).slice(),
    ) as Node[];
    if (!nodes || !nodes.length) {
      return;
    }
    const items = nodes.flatMap((node) => MergeMainAction.getValidItems(node));
    if (items.length < 2) {
      return;
    }

    const { regions } = items.reduce<DividePassState>(
      (state, item) => {
        const components = decomposeToComponents(item as unknown as VertexReader);
        if (!components.length) {
          return state;
        }
        const parent = item.getParent();
        const styleSource = parent instanceof CompoundShape ? parent : item;
        const splitExisting = state.regions.flatMap((region) => {
          return splitRegionByComponents(region, components);
        });
        const newPieces = subtractComponentsList(components, state.originals).map((piece) => {
          return { ...piece, styleSource };
        });
        return {
          regions: [...splitExisting, ...newPieces],
          originals: [...state.originals, ...components],
        };
      },
      { regions: [], originals: [] },
    );

    const built = regions.flatMap((region) => {
      const shape = buildSceneShape(region);
      if (!shape) {
        return [];
      }
      return [
        {
          shape,
          styleSource: region.styleSource,
        },
      ];
    });
    if (!built.length) {
      return;
    }

    const last = nodes[nodes.length - 1] as Node;
    const probe = (built[0] as { shape: Path | CompoundPath }).shape as Node;
    const target = findInsertionTarget(last.getParent(), last.getNext(), probe);
    if (!target) {
      return;
    }

    const parents = new Set<ContainerNode>([target.parent]);
    items.forEach((item) => {
      collectAffectedParents(item.getParent(), parents);
    });

    editor.beginTransaction();
    try {
      const created: Node[] = [];
      const blocked = [...parents] as unknown as Updatable[];
      try {
        blockChanges(editor, blocked, null, null);
        built.forEach(({ shape, styleSource }) => {
          copyStyleToShape(shape, styleSource);
          target.parent.insertChild(shape, target.reference);
          created.push(shape);
        });
        items.forEach((item) => {
          const parentOfItem = item.getParent() as ContainerNode | null;
          if (!parentOfItem) {
            return;
          }
          parentOfItem.removeChild(item);
          pruneEmptyParent(parentOfItem);
        });
      } finally {
        releaseChanges(editor, blocked, null);
        if (created.length) {
          editor.updateSelection(false, created);
        }
      }
    } finally {
      editor.commitTransaction(Locale.get(this.getTitle()) as string);
    }
  }

  override getTooltipConfig(area?: string): unknown {
    if (!area || !DivideAction.TOOLTIP_CONFIG) {
      return null;
    }
    return DivideAction.TOOLTIP_CONFIG[area] || null;
  }

  override toString(): string {
    return "[Object GDivideAction]";
  }
}
