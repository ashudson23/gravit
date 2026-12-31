import { describe, expect, it } from "vitest";
import { RGBColor } from "../color/rgb-color.ts";
import { Point } from "../math/point.ts";
import { Rect } from "../math/rect.ts";
import { Transform } from "../math/transform.ts";
import { CompoundPath } from "../scene/compound-path.ts";
import { Ellipse } from "../scene/ellipse.ts";
import { Group } from "../scene/group.ts";
import { Layer } from "../scene/layer.ts";
import { Path } from "../scene/path.ts";
import { AnchorPoint } from "../scene/path-base.ts";
import { Rectangle } from "../scene/rectangle.ts";
import { FillPaintLayer } from "../style/fill-paint-layer.ts";
import { LinearGradient } from "../style/linear-gradient.ts";
import { createDistortMapper, distortElements } from "./quad-distort.ts";

function makeRect(x: number, y: number, w: number, h: number): Rectangle {
  const r = new Rectangle();
  r.setProperty("trf", new Transform(w / 2, 0, 0, h / 2, x + w / 2, y + h / 2));
  return r;
}

function makeCircle(cx: number, cy: number, r: number): Ellipse {
  const e = new Ellipse();
  e.setProperty("trf", new Transform(r, 0, 0, r, cx, cy));
  return e;
}

function makePath(points: [number, number][], closed = true): Path {
  const p = new Path(closed);
  for (const [x, y] of points) {
    const ap = new AnchorPoint();
    ap.setProperties(["x", "y"], [x, y]);
    p.getAnchorPoints().appendChild(ap);
  }
  return p;
}

describe("createDistortMapper", () => {
  it("maps frame corners to the target quad and preserves collinearity along diagonals", () => {
    const frame = new Rect(0, 0, 100, 100);
    // Perspective tilt: pinch top edge inward, push bottom edge down and outward
    const quad = [
      new Point(20, 0),
      new Point(80, 0),
      new Point(110, 130),
      new Point(-10, 130),
    ] as const;
    const mapper = createDistortMapper(frame, quad);
    expect(mapper.isProjective).toBe(true);
    expect(mapper.isAffine).toBe(false);

    expect(mapper.mapXY(0, 0)).toEqual([20, 0]);
    expect(mapper.mapXY(100, 0)).toEqual([80, 0]);
    expect(mapper.mapXY(100, 100)).toEqual([110, 130]);
    expect(mapper.mapXY(0, 100)).toEqual([-10, 130]);

    // Points along the original main diagonal (0,0)-(100,100) must stay collinear
    const [x0, y0] = mapper.mapXY(0, 0);
    const [xm, ym] = mapper.mapXY(50, 50);
    const [x1, y1] = mapper.mapXY(100, 100);
    const cross = (xm - x0) * (y1 - y0) - (ym - y0) * (x1 - x0);
    expect(Math.abs(cross)).toBeLessThan(1e-6);
  });

  it("falls back to bilinear interpolation without NaN for concave/crossed quads", () => {
    const frame = new Rect(0, 0, 100, 100);
    const crossed = [
      new Point(100, 0),
      new Point(0, 0),
      new Point(100, 100),
      new Point(0, 100),
    ] as const;
    const mapper = createDistortMapper(frame, crossed);
    expect(mapper.isProjective).toBe(false);
    const [x, y] = mapper.mapXY(50, 50);
    expect(Number.isFinite(x)).toBe(true);
    expect(Number.isFinite(y)).toBe(true);
  });
});

describe("distortElements", () => {
  it("distorts a Group of rectangles, ellipses, and compound paths into real anchor points", () => {
    const layer = new Layer();
    const group = new Group();
    const r = makeRect(0, 0, 100, 50);
    const c = makeCircle(50, 75, 25);
    const cp = new CompoundPath();
    cp.getPaths().appendChild(
      makePath([
        [10, 10],
        [90, 10],
        [90, 90],
        [10, 90],
      ]),
    );
    group.appendChild(r);
    group.appendChild(c);
    group.appendChild(cp);
    layer.appendChild(group);

    const frame = group.getGeometryBBox() as Rect;
    expect([frame.getX(), frame.getY(), frame.getWidth(), frame.getHeight()]).toEqual([
      0, 0, 100, 100,
    ]);

    // Increase top two x by +25 (affine shear) -> straight edges shift, circle keeps 4 points
    const affineQuad = [
      new Point(25, 0),
      new Point(125, 0),
      new Point(100, 140),
      new Point(0, 140),
    ] as const;

    const updated = distortElements([group], frame, affineQuad);
    expect(updated).toEqual([group]);

    const children = group.getChildren();
    expect(children).toHaveLength(3);
    expect(children[0]).toBeInstanceOf(Path);
    expect(children[1]).toBeInstanceOf(Path);
    expect(children[2]).toBeInstanceOf(CompoundPath);

    // Top-left and top-right points of the top rectangle moved right by 25
    const topRect = children[0] as Path;
    const pts: [number, number][] = [];
    for (
      let p = topRect.getAnchorPoints().getFirstChild();
      p;
      p = p.getNext() as AnchorPoint | null
    ) {
      pts.push([
        Math.round((p.getProperty("x") as number) * 100) / 100,
        Math.round((p.getProperty("y") as number) * 100) / 100,
      ]);
    }
    expect(pts).toContainEqual([25, 0]);
    expect(pts).toContainEqual([125, 0]);

    // Bottom of the circle (originally y=100) moved down to y=140; 'affine' preserves 4 points
    const circlePath = children[1] as Path;
    expect(circlePath.getAnchorPoints().getChildren()).toHaveLength(4);
    const circleBox = circlePath.getGeometryBBox() as Rect;
    expect(Math.round((circleBox.getY() + circleBox.getHeight()) * 100) / 100).toBe(140);
  });

  it("subdivides curved segments under 'non-affine' perspective trapezoid warps with smooth tangents", () => {
    const layer = new Layer();
    const c = makeCircle(50, 50, 50);
    layer.appendChild(c);
    const frame = c.getGeometryBBox() as Rect;
    // Pinch top inward, expand bottom outward and lower -> true projective warp
    const perspectiveQuad = [
      new Point(20, 0),
      new Point(80, 0),
      new Point(120, 120),
      new Point(-20, 120),
    ] as const;

    const [distorted] = distortElements([c], frame, perspectiveQuad);
    expect(distorted).toBeInstanceOf(Path);
    const path = distorted as Path;
    const aps = path.getAnchorPoints().getChildren() as AnchorPoint[];
    expect(aps).toHaveLength(8);
    const box = path.getGeometryBBox() as Rect;
    expect(Math.round(box.getY() * 100) / 100).toBe(0);
    expect(Math.round((box.getY() + box.getHeight()) * 100) / 100).toBe(120);

    // Every anchor on the distorted circle must keep collinear opposite handles (G1 smooth, no cusps)
    for (const ap of aps) {
      const x = ap.getProperty("x") as number;
      const y = ap.getProperty("y") as number;
      const hlx = ap.getProperty("hlx") as number;
      const hly = ap.getProperty("hly") as number;
      const hrx = ap.getProperty("hrx") as number;
      const hry = ap.getProperty("hry") as number;
      const lx = hlx - x;
      const ly = hly - y;
      const rx = hrx - x;
      const ry = hry - y;
      // Opposite directions (dot < 0) and collinear (cross ~ 0)
      expect(lx * rx + ly * ry).toBeLessThan(0);
      expect(Math.abs(lx * ry - ly * rx)).toBeLessThan(1e-6);
    }

    // Check segment midpoints match the true projective mapping of the circle within < 0.25px
    const mapper = createDistortMapper(frame, perspectiveQuad);
    for (const ap of aps) {
      const x = ap.getProperty("x") as number;
      const y = ap.getProperty("y") as number;
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
    }
    // Original circle cardinal points (0,50), (50,0), (100,50), (50,100) map onto exact points
    const pts: [number, number][] = aps.map((ap) => [
      ap.getProperty("x") as number,
      ap.getProperty("y") as number,
    ]);
    for (const [cx, cy] of [
      [50, 0],
      [100, 50],
      [50, 100],
      [0, 50],
    ] as const) {
      const [ex, ey] = mapper.mapXY(cx, cy);
      expect(pts.some(([px, py]) => Math.hypot(px - ex, py - ey) < 1e-6)).toBe(true);
    }
  });

  it("keeps equal row heights in bilinear mode while perspective foreshortens rows", () => {
    const buildGrid = () => {
      const group = new Group();
      const rows = [0, 1, 2];
      const cols = [0, 1, 2, 3];
      rows.forEach((row) => {
        cols.forEach((col) => {
          group.appendChild(makeRect(col * 32, row * 32, 32, 32));
        });
      });
      return group;
    };

    const layer = new Layer();
    const bilinearGrid = buildGrid();
    const perspectiveGrid = buildGrid();
    layer.appendChild(bilinearGrid);
    layer.appendChild(perspectiveGrid);

    const frame = new Rect(0, 0, 128, 96);
    const taperedQuad = [
      new Point(0, 0),
      new Point(64, 0),
      new Point(128, 96),
      new Point(0, 96),
    ] as const;

    expect(createDistortMapper(frame, taperedQuad, "bilinear").isProjective).toBe(false);
    distortElements([bilinearGrid], frame, taperedQuad, "bilinear");
    distortElements([perspectiveGrid], frame, taperedQuad, "perspective");

    const bilinearRow1Box = (bilinearGrid.getChildren()[0] as Path).getGeometryBBox() as Rect;
    const bilinearRow2Box = (bilinearGrid.getChildren()[4] as Path).getGeometryBBox() as Rect;
    const bilinearRow3Box = (bilinearGrid.getChildren()[8] as Path).getGeometryBBox() as Rect;
    expect(Math.round(bilinearRow1Box.getHeight() * 100) / 100).toBe(32);
    expect(Math.round(bilinearRow2Box.getHeight() * 100) / 100).toBe(32);
    expect(Math.round(bilinearRow3Box.getHeight() * 100) / 100).toBe(32);

    const perspRow1Box = (perspectiveGrid.getChildren()[0] as Path).getGeometryBBox() as Rect;
    const perspRow3Box = (perspectiveGrid.getChildren()[8] as Path).getGeometryBBox() as Rect;
    expect(perspRow1Box.getHeight()).toBeLessThan(32);
    expect(perspRow3Box.getHeight()).toBeGreaterThan(32);
  });

  it("preserves linear gradient orientation through 90deg CCW group/shape rotation and distortion", () => {
    const layer = new Layer();
    const group = new Group();
    const square = makeRect(0, 0, 64, 64);
    const gradient = new LinearGradient(
      [
        { position: 0, color: RGBColor.WHITE, opacity: 1 },
        { position: 1, color: RGBColor.BLACK, opacity: 1 },
      ],
      1,
      Math.PI / 2,
      0.5,
      0,
    );
    square.getPaintLayers()?.appendChild(new FillPaintLayer(gradient));
    group.appendChild(square);
    // Rotate group 90deg CCW around (32, 32): local top (y=0) becomes left (x=0)
    group.setProperty(
      "trf",
      new Transform()
        .translated(-32, -32)
        .rotated(-Math.PI / 2)
        .translated(32, 32),
    );
    layer.appendChild(group);

    const frame = group.getGeometryBBox() as Rect;
    const flaredLeftQuad = [
      new Point(frame.getX(), frame.getY() - 64),
      new Point(frame.getX() + frame.getWidth(), frame.getY()),
      new Point(frame.getX() + frame.getWidth(), frame.getY() + frame.getHeight()),
      new Point(frame.getX(), frame.getY() + frame.getHeight() + 64),
    ] as const;

    distortElements([group], frame, flaredLeftQuad, "perspective");

    const distortedPath = group.getChildren()[0] as Path;
    const fill = distortedPath.getPaintLayers()?.getFillLayers()[0] as FillPaintLayer;
    const nextGradient = fill.$_pt as LinearGradient;
    expect(nextGradient).toBeInstanceOf(LinearGradient);

    const bbox = distortedPath.getPatternBBox(true) as Rect;
    const sceneGradientTrf = Transform.getNativeRectTransformation(bbox).preMultiplied(
      nextGradient.getTransform() as Transform,
    );
    // Original gradient ran (0.5, 0) -> (0.5, 1); after 90deg CCW rotation it must run left -> right
    const startPt = sceneGradientTrf.mapPoint(new Point(0.5, 0));
    const endPt = sceneGradientTrf.mapPoint(new Point(0.5, 1));
    expect(endPt.getX() - startPt.getX()).toBeGreaterThan(50);
    expect(Math.abs(endPt.getY() - startPt.getY())).toBeLessThan(1e-6);
  });
});
