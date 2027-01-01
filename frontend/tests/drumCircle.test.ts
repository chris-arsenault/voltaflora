import { describe, expect, test } from "vitest";
import {
  applyEuclideanPattern,
  deletePolygonVertex,
  euclideanSteps,
  euclideanTicks,
  inferEuclidean,
  insertPolygonVertex,
  movePolygonVertex,
  rotatePolygonTicks,
  setBaseDivision,
  toggleTripletDivision,
} from "../src/sequencing/euclidean";
import {
  CIRCLE_CX,
  CIRCLE_CY,
  MAX_CIRCLE_PADS,
  midArcTick,
  pointToTick,
  polarPoint,
  radiusToVelocity,
  ringRadius,
  tickPoint,
  tickToAngle,
  visiblePadRange,
} from "../src/views/drumCircleGeom";
import {
  applyEuclideanAccents,
  applyEveryNthSoft,
  brushRadiusToVelocity,
  depthToGhostVel,
  velocityPinchRadius,
} from "../src/sequencing/euclideanDynamics";
import { drumMarkup, getDrumViewMode, resetDrums, setDrumViewMode } from "../src/views/drumEditor";
import { loadUiViewState, saveUiViewState } from "../src/storage/uiViewState";
import { shortPadBadge } from "../src/views/drumCircleOverlays";
import { bloom } from "./fixtures/presets";

describe("Euclidean rhythm generation & inference", () => {
  test("produces canonical Bjorklund patterns", () => {
    expect(euclideanSteps(0, 16)).toEqual([]);
    expect(euclideanSteps(4, 16)).toEqual([0, 4, 8, 12]);
    expect(euclideanSteps(3, 8)).toEqual([0, 3, 6]);
    expect(euclideanSteps(5, 8)).toEqual([0, 2, 3, 5, 6]);
    expect(euclideanSteps(7, 12)).toEqual([0, 2, 3, 5, 7, 8, 10]);
    expect(euclideanSteps(8, 8)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  test("rotates Euclidean patterns cleanly across positive and negative offsets", () => {
    expect(euclideanTicks(2, 96, 6, 4)).toEqual([24, 72]);
    expect(euclideanSteps(3, 8, -1)).toEqual([2, 5, 7]);
    expect(euclideanTicks(4, 96, 8, 0)).toEqual([0, 24, 48, 72]);
  });

  test("infers exact Euclidean parameters and detects custom polygonal grooves", () => {
    const backbeat = inferEuclidean([24, 72], 96, 6);
    expect(backbeat).toEqual({ pulses: 2, steps: 16, rotation: 4, exact: true });

    // Irregular 12-node Purdie Shuffle snare pentagon (1/8T = 8 ticks per step).
    const purdieSnare = inferEuclidean([16, 40, 48, 56, 80], 96, 8);
    expect(purdieSnare.steps).toBe(12);
    expect(purdieSnare.pulses).toBe(5);
    expect(purdieSnare.exact).toBe(false);
  });
});

describe("Polygonal editing operations", () => {
  test("moves a vertex with all expression locks and prevents silent merges", () => {
    const lane = {
      hits: [0, 24, 48, 72],
      steps: {
        24: { vel: 0.72, flam: 2, repeat: 4, roll: "build", shift: -18, every: "2:4" },
      },
    };
    const moved = movePolygonVertex(lane, 24, 30, 96);
    expect(moved.moved).toBe(true);
    expect(moved.lane.hits).toEqual([0, 30, 48, 72]);
    expect(moved.lane.steps?.[30]).toEqual(lane.steps[24]);
    expect(moved.lane.steps?.[24]).toBeUndefined();

    // Moving onto an occupied tick is ignored rather than destroying a hit.
    const blocked = movePolygonVertex(moved.lane, 30, 48, 96);
    expect(blocked.moved).toBe(false);
    expect(blocked.lane.hits).toEqual([0, 30, 48, 72]);
  });

  test("inserts, deletes, rotates, and applies Euclidean patterns while keeping locks", () => {
    const inserted = insertPolygonVertex({ hits: [0, 48], steps: {} }, 24);
    expect(inserted.hits).toEqual([0, 24, 48]);

    const rotated = rotatePolygonTicks(
      { hits: [0, 48], steps: { 48: { vel: 0.5, flam: 1 } } },
      6,
      96
    );
    expect(rotated.hits).toEqual([6, 54]);
    expect(rotated.steps?.[54]).toEqual({ vel: 0.5, flam: 1 });

    const deleted = deletePolygonVertex(rotated, 54);
    expect(deleted.hits).toEqual([6]);
    expect(deleted.steps?.[54]).toBeUndefined();

    const reEuclid = applyEuclideanPattern(
      { hits: [0, 24, 48, 72], steps: { 0: { vel: 1 }, 48: { flam: 2 } } },
      2,
      96,
      6,
      0
    );
    expect(reEuclid.hits).toEqual([0, 48]);
    expect(reEuclid.steps?.[48]).toEqual({ flam: 2 });
  });

  test("toggles 8th/16th and triplet subdivisions cleanly", () => {
    expect(toggleTripletDivision("1/8")).toBe("1/8T");
    expect(toggleTripletDivision("1/8T")).toBe("1/8");
    expect(toggleTripletDivision("1/16")).toBe("1/16T");
    expect(setBaseDivision("1/16T", "1/8")).toBe("1/8T");
    expect(setBaseDivision("1/8", "1/16")).toBe("1/16");
  });
});

describe("Concentric circular geometry", () => {
  test("spaces up to 8 concentric rings monotonically and maps polar ticks round-trip", () => {
    const radii = Array.from({ length: MAX_CIRCLE_PADS }, (_, i) => ringRadius(i, MAX_CIRCLE_PADS));
    for (let i = 1; i < radii.length; i++) {
      expect(radii[i]).toBeGreaterThan(radii[i - 1]);
    }
    // 12 o'clock is tick 0; 3 o'clock is tick 24 in a 96-tick bar.
    const pTop = tickPoint(0, 96, 150);
    expect(pTop.x).toBeCloseTo(CIRCLE_CX, 3);
    expect(pTop.y).toBeCloseTo(CIRCLE_CY - 150, 3);
    expect(pointToTick(pTop.x, pTop.y, 96, 6)).toBe(0);

    const pRight = polarPoint(150, tickToAngle(24, 96));
    expect(pointToTick(pRight.x, pRight.y, 96, 6)).toBe(24);

    // 12-node triplet ring round-trip.
    const pTrip = tickPoint(40, 96, 180);
    expect(pointToTick(pTrip.x, pTrip.y, 96, 8)).toBe(40);
    expect(midArcTick(0, 48, 96, 6)).toBe(24);
    expect(radiusToVelocity(200, 180)).toBeGreaterThan(0.8);
    expect(visiblePadRange(12, 9)).toEqual([8, 12]);
  });
});

describe("Drum editor Grid / Circle toggle markup", () => {
  test("switches losslessly between Grid and Concentric Circle modes with sculpting handles", () => {
    const song = bloom();
    song.drums[0].division = "1/16";
    song.drums[1].division = "1/8T";
    const padData = (i: number) => {
      if (i === 0) {
        return {
          hits: [0, 24, 48, 72],
          steps: {
            0: { vel: 1, flam: 2, repeat: 4, roll: "build", every: "2:4" },
            24: { vel: 40 / 127 },
          },
        };
      }
      if (i === 1) return { hits: [16, 40, 48, 56, 80], steps: {} };
      return { hits: [], steps: {} };
    };
    song.drumPatterns = {
      bank: { 1: song.drums.map((_, i) => padData(i)) },
      order: Array(song.bars).fill(1),
    };

    resetDrums();
    expect(getDrumViewMode()).toBe("grid");
    const gridHtml = drumMarkup(song, 0);
    expect(gridHtml).toContain('data-dm="view:circle"');
    expect(gridHtml).toContain("dmViewport");

    setDrumViewMode("circle");
    expect(getDrumViewMode()).toBe("circle");
    const circleHtml = drumMarkup(song, 0);
    expect(circleHtml).toContain("dmCircleLayout");
    expect(circleHtml).toContain("dcSvg");
    expect(circleHtml).toContain("dcPolyFill");
    expect(circleHtml).toContain("dcEdgeHit");
    expect(circleHtml).toContain("dcMid");
    expect(circleHtml).toContain('data-ceuc="0"');
    expect(circleHtml).toContain('data-ctrip="1"');
    expect(circleHtml).toContain("dcFlamBead");
    expect(circleHtml).toContain("dcBurst");
    expect(circleHtml).toContain("dcPinchTether");
    expect(circleHtml).toContain('data-cpoly="0"');
    expect(circleHtml).toContain("dcPolyFill interactive");
    expect(circleHtml).toContain("dcRingBadge selected");
    expect(circleHtml).toContain("dcRingHit");
    expect(circleHtml).not.toContain("dcDynBar");
    expect(shortPadBadge("Kick")).toBe("K");
    expect(shortPadBadge("Snare")).toBe("Sn");
    expect(shortPadBadge("Closed hat")).toBe("CH");
    expect(shortPadBadge("Open hat")).toBe("OH");
    expect(circleHtml).toContain("dcHaloGrip vel");
    expect(circleHtml).toContain("dcHaloGrip ratchet");
    expect(circleHtml).toContain("dcHaloGrip flam");
    expect(circleHtml).toContain("dcHaloGrip every");
    expect(circleHtml).toContain("dcHaloGrip nudge");
    // Shared expression lane & status bar remain mounted underneath.
    expect(circleHtml).toContain("dmExpression");
    expect(circleHtml).toContain("dmMarks");

    resetDrums();
  });
});

describe("Euclidean-space velocity sculpting", () => {
  test("applies Every-Nth soft alternation and inversion across active hits", () => {
    const lane = { hits: [0, 12, 24, 36, 48, 60], steps: {} };
    const alt = applyEveryNthSoft(lane, 96, 2, 0, 124, 42, false);
    expect(Math.round(Number(alt.steps?.[0].vel) * 127)).toBe(124);
    expect(Math.round(Number(alt.steps?.[12].vel) * 127)).toBe(42);
    expect(Math.round(Number(alt.steps?.[24].vel) * 127)).toBe(124);

    const inv = applyEveryNthSoft(lane, 96, 2, 0, 124, 42, true);
    expect(Math.round(Number(inv.steps?.[0].vel) * 127)).toBe(42);
    expect(Math.round(Number(inv.steps?.[12].vel) * 127)).toBe(124);
  });

  test("distributes Euclidean accents across hits with ghost notes on remaining hits", () => {
    const snare = { hits: [16, 40, 48, 56, 80], steps: {} };
    const res = applyEuclideanAccents(snare, 96, 2, 0, 124, 40);
    expect(res.accentedTicks).toHaveLength(2);
    for (const t of res.accentedTicks) {
      expect(Math.round(Number(res.lane.steps?.[t].vel) * 127)).toBe(124);
    }
    const ghosts = snare.hits.filter((t) => !res.accentedTicks.includes(t));
    expect(ghosts).toHaveLength(3);
    for (const t of ghosts) {
      expect(Math.round(Number(res.lane.steps?.[t].vel) * 127)).toBe(40);
    }
  });

  test("maps radial contrast depth smoothly from flat at center to deep ghosts at outer edge", () => {
    expect(depthToGhostVel(0, 124, 24)).toBe(124);
    expect(depthToGhostVel(0.5, 124, 24)).toBe(74);
    expect(depthToGhostVel(1, 124, 24)).toBe(24);
  });

  test("pinches ghost-note vertices inward and maps edge brush radius cleanly", () => {
    const rLoud = velocityPinchRadius(180, 127, 20);
    const rGhost = velocityPinchRadius(180, 40, 20);
    expect(rLoud).toBeGreaterThan(180);
    expect(rGhost).toBeLessThan(172);
    expect(Math.round(brushRadiusToVelocity(52, 52, 248) * 127)).toBe(16);
    expect(Math.round(brushRadiusToVelocity(248, 52, 248) * 127)).toBe(127);
  });
});

describe("Local UI view persistence", () => {
  test("persists and restores Studio UI view state safely via localStorage", () => {
    const store = new Map<string, string>();
    const prev = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    });
    try {
      saveUiViewState({
        tab: "Composer",
        folded: ["sends", "mix"],
        deskPage: "Drums",
        drumView: "circle",
      });
      expect(loadUiViewState()).toEqual({
        tab: "Composer",
        folded: ["sends", "mix"],
        deskPage: "Drums",
        drumView: "circle",
      });
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: prev });
    }
  });
});
