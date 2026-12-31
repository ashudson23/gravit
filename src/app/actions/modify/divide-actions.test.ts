import "../window.testing.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RGBColor } from "../../../engine/color/rgb-color.ts";
import { Locale } from "../../../engine/core/locale/locale.ts";
import { Transform } from "../../../engine/math/transform.ts";
import { CompoundPath } from "../../../engine/scene/compound-path.ts";
import { Ellipse } from "../../../engine/scene/ellipse.ts";
import { Group } from "../../../engine/scene/group.ts";
import type { Node } from "../../../engine/scene/node.ts";
import { Path } from "../../../engine/scene/path.ts";
import { FillPaintLayer } from "../../../engine/style/fill-paint-layer.ts";
import "../../../editor/element-editors/compound-shape-editor.ts";
import "../../../editor/element-editors/compound-path-editor.ts";
import "../../../editor/element-editors/ellipse-editor.ts";
import "../../../editor/element-editors/group-editor.ts";
import { setLateModules } from "../../shell/late.ts";
import { layersOf, rect, setupDesigner, type Fixture } from "../actions.testing.ts";
import { setActionDesigner } from "../host.ts";
import { DivideAction } from "./divide-action.ts";

let fixture: Fixture;

function select(nodes: Node[]): void {
  fixture.editor.insertElements(nodes, true);
  fixture.editor.updateSelection(false, nodes);
}

beforeEach(() => {
  fixture = setupDesigner();
});

afterEach(() => {
  setLateModules({});
  setActionDesigner(null);
  vi.restoreAllMocks();
});

function circle(name: string, cx: number, cy: number, r: number, color?: RGBColor): Ellipse {
  const e = new Ellipse();
  e.setProperty("trf", new Transform(r, 0, 0, r, cx, cy));
  e.setProperty("name", name);
  if (color) {
    layersOf(e as unknown as Parameters<typeof layersOf>[0]).appendChild(new FillPaintLayer(color));
  }
  return e;
}

function boxOf(node: Node): number[] {
  const b = (node as Path).getGeometryBBox();
  if (!b) return [];
  return [b.getX(), b.getY(), b.getWidth(), b.getHeight()].map((v) => Math.round(v * 100) / 100);
}

describe("Divide", () => {
  it("is visible in Modify menu, enabled for 2+ shapes, and exposes icon and tooltip config", () => {
    const divide = fixture.register(new DivideAction());
    expect(divide.getId()).toBe("modify.divide");
    expect(Locale.get(divide.getTitle())).toBe("Divide Selection");
    expect(divide.isVisible()).toBe(true);
    expect(divide.getIcon()).toBe("gravit-icon-divide");
    expect(divide.getTooltipConfig("TOOLBAR")).toBeTruthy();

    const a = rect("A", 0);
    const b = rect("B", 5);
    select([a, b]);
    fixture.editor.updateSelection(false, [a]);
    expect(divide.isEnabled()).toBe(false);
    fixture.editor.updateSelection(false, [a, b]);
    expect(divide.isEnabled()).toBe(true);
  });

  it("divides 2 partially overlapping circles into 3 shapes with merge-style fills", () => {
    const divide = fixture.register(new DivideAction());
    const red = new RGBColor([255, 0, 0]);
    const blue = new RGBColor([0, 0, 255]);
    const c1 = circle("C1", 50, 50, 50, red);
    const c2 = circle("C2", 100, 50, 50, blue);
    select([c1, c2]);

    divide.execute();

    const selection = fixture.editor.getSelection() as Node[];
    expect(selection).toHaveLength(3);
    expect(selection.every((n) => n instanceof Path)).toBe(true);
    expect(c1.getParent()).toBeNull();
    expect(c2.getParent()).toBeNull();
    expect(fixture.editor.getUndoStateName()).toBe("Divide Selection");

    // Left crescent & center lens inherit C1's style; right crescent inherits C2's
    const fills = selection.map((n) =>
      (
        layersOf(n as unknown as Parameters<typeof layersOf>[0])
          .getFillLayers(true)[0]
          ?.getProperty("_pt") as RGBColor | undefined
      )?.toScreenCSS(),
    );
    expect(fills).toEqual(["#FF0000", "#FF0000", "#0000FF"]);

    // Verify bounding boxes are in scene coordinates (not double-transformed)
    const boxes = selection.map(boxOf).sort((a, b) => (a[0] as number) - (b[0] as number));
    expect(boxes).toEqual([
      [0, 0, 75, 100],
      [50, 6.7, 50, 86.6],
      [75, 0, 75, 100],
    ]);
  });

  it("divides 3 overlapping circles (Venn diagram) into 7 shapes", () => {
    const divide = fixture.register(new DivideAction());
    const c1 = circle("C1", 50, 50, 50, new RGBColor([255, 0, 0]));
    const c2 = circle("C2", 100, 50, 50, new RGBColor([0, 255, 0]));
    const c3 = circle("C3", 75, 95, 50, new RGBColor([0, 0, 255]));
    select([c1, c2, c3]);

    divide.execute();

    const selection = fixture.editor.getSelection() as Node[];
    expect(selection).toHaveLength(7);
    expect(selection.every((n) => n instanceof Path)).toBe(true);
    expect(c1.getParent()).toBeNull();
    expect(c2.getParent()).toBeNull();
    expect(c3.getParent()).toBeNull();
  });

  it("divides a chain of 3 circles (A-B-C without A-C overlap) into 5 shapes", () => {
    const divide = fixture.register(new DivideAction());
    const c1 = circle("C1", 50, 50, 50);
    const c2 = circle("C2", 120, 50, 50);
    const c3 = circle("C3", 190, 50, 50);
    select([c1, c2, c3]);

    divide.execute();

    const selection = fixture.editor.getSelection() as Node[];
    expect(selection).toHaveLength(5);
    expect(selection.every((n) => n instanceof Path)).toBe(true);
  });

  it("handles tangent circles without creating zero-area slivers", () => {
    const divide = fixture.register(new DivideAction());
    const c1 = circle("C1", 50, 50, 50);
    const c2 = circle("C2", 150, 50, 50);
    select([c1, c2]);

    divide.execute();

    const selection = fixture.editor.getSelection() as Node[];
    expect(selection).toHaveLength(2);
    expect(selection.every((n) => n instanceof Path)).toBe(true);
  });

  it("divides 2 overlapping rectangles into 3 shapes with expected bounds", () => {
    const divide = fixture.register(new DivideAction());
    const a = rect("A", 0, 0, 100, 100);
    const b = rect("B", 50, 50, 100, 100);
    select([a, b]);

    divide.execute();

    const selection = fixture.editor.getSelection() as Node[];
    expect(selection).toHaveLength(3);
    const boxes = selection.map(boxOf).sort((p, q) => (p[0] as number) - (q[0] as number));
    expect(boxes).toEqual([
      [0, 0, 100, 100],
      [50, 50, 50, 50],
      [50, 50, 100, 100],
    ]);
  });

  it("keeps holes as CompoundPath for concentric circles", () => {
    const divide = fixture.register(new DivideAction());
    const outer = circle("Outer", 100, 100, 60);
    const inner = circle("Inner", 100, 100, 20);
    select([outer, inner]);

    divide.execute();

    const selection = fixture.editor.getSelection() as Node[];
    expect(selection).toHaveLength(2);
    expect(selection.filter((n) => n instanceof CompoundPath)).toHaveLength(1);
    expect(selection.filter((n) => n instanceof Path)).toHaveLength(1);
  });

  it("divides ring + shrunk inner circle + overlapping rectangle cleanly", () => {
    const divide = fixture.register(new DivideAction());
    const outer = circle("Outer", 100, 100, 80);
    const inner = circle("Inner", 100, 100, 40);
    select([outer, inner]);
    divide.execute();

    const firstPass = fixture.editor.getSelection() as Node[];
    const ring = firstPass.find((n) => n instanceof CompoundPath) as CompoundPath;
    const disk = firstPass.find((n) => n instanceof Path) as Path;
    expect(ring).toBeDefined();
    expect(disk).toBeDefined();

    // Shrink the inner circle slightly (e.g. scale 0.75 around (100, 100)) so there's a gap
    disk.transform(new Transform().translated(-100, -100).scaled(0.75, 0.75).translated(100, 100));
    const bar = rect("Bar", 85, 0, 30, 200);
    fixture.editor.insertElements([bar], true);
    fixture.editor.updateSelection(false, [ring, disk, bar]);

    divide.execute();

    const result = fixture.editor.getSelection() as Node[];
    // Expected divide output (11 simple, non-overlapping shapes, same silhouette):
    // - Ring: 2 outer crescents + 2 bar-overlap slices (4)
    // - Disk: 2 outer caps + 1 bar-overlap slice (3)
    // - Bar outside ring/disk: 2 tips + 2 gaps (4)
    expect(result).toHaveLength(11);
    expect(result.every((n) => n instanceof Path)).toBe(true);
    const boxes = result
      .map(boxOf)
      .sort((a, b) => (a[0] as number) - (b[0] as number) || (a[1] as number) - (b[1] as number));
    expect(boxes).toEqual([
      [20, 21.41, 65, 157.19],
      [70, 74.02, 15, 51.96],
      [85, 0, 30, 21.41],
      [85, 20, 30, 42.91],
      [85, 60, 30, 14.02],
      [85, 70, 30, 60],
      [85, 125.98, 30, 14.02],
      [85, 137.09, 30, 42.91],
      [85, 178.59, 30, 21.41],
      [115, 21.41, 65, 157.19],
      [115, 74.02, 15, 51.96],
    ]);
  });

  it("preserves a ring hole without leaking it when overlapped only on one edge", () => {
    const divide = fixture.register(new DivideAction());
    const outer = circle("Outer", 100, 100, 80);
    const inner = circle("Inner", 100, 100, 40);
    select([outer, inner]);
    divide.execute();

    const ring = (fixture.editor.getSelection() as Node[]).find(
      (n) => n instanceof CompoundPath,
    ) as CompoundPath;
    const edgeRect = rect("Edge", 0, 80, 40, 40);
    fixture.editor.insertElements([edgeRect], true);
    fixture.editor.updateSelection(false, [ring, edgeRect]);

    divide.execute();

    const result = fixture.editor.getSelection() as Node[];
    expect(result).toHaveLength(3);
    expect(result.filter((n) => n instanceof CompoundPath)).toHaveLength(1);
    expect(result.filter((n) => n instanceof Path)).toHaveLength(2);
  });

  it("splits disconnected cut islands into separate shapes", () => {
    const divide = fixture.register(new DivideAction());
    const c = circle("Circle", 50, 50, 40);
    const bar = rect("Bar", 0, 40, 100, 20);
    select([c, bar]);

    divide.execute();

    const selection = fixture.editor.getSelection() as Node[];
    // Top cap, bottom cap, middle overlap, left bar end, right bar end = 5 shapes
    expect(selection).toHaveLength(5);
    expect(selection.every((n) => n instanceof Path)).toBe(true);
  });

  it("handles disjoint shapes and cleans up emptied groups", () => {
    const divide = fixture.register(new DivideAction());
    const a = rect("A", 0, 0, 20, 20);
    const b = rect("B", 100, 100, 20, 20);
    const group = new Group();
    group.appendChild(a);
    group.appendChild(b);
    select([group]);

    divide.execute();

    const selection = fixture.editor.getSelection() as Node[];
    expect(selection).toHaveLength(2);
    expect(group.getParent()).toBeNull();
  });
});
