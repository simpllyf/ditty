import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DRUM_GROOVES,
  SWING_MAX,
  applySwing,
  fitGroove,
  TALAS,
  angaStarts,
  melodyRhythm,
  metricStrength,
} from "../src/theory/rhythm";
import { makeRng } from "../src/rng";

describe("metricStrength", () => {
  it("ranks downbeat > even-meter midpoint > on-beat > offbeat > finer", () => {
    expect(metricStrength(0, 4)).toBe(1);
    expect(metricStrength(2, 4)).toBe(0.8); // 4/4 midpoint
    expect(metricStrength(1, 4)).toBe(0.5);
    expect(metricStrength(0.5, 4)).toBe(0.3);
    expect(metricStrength(1.5, 4)).toBe(0.3); // offbeat away from beat 0 too
    expect(metricStrength(0.25, 4)).toBe(0.15);
  });

  it("places the even-meter midpoint accent by beatsPerBar/2, not a hardcoded beat", () => {
    expect(metricStrength(3, 6)).toBe(0.8); // 6/4 midpoint is beat 3
    expect(metricStrength(2, 6)).toBe(0.5); // beat 2 is just an on-beat
  });

  it("is meter-aware: 3/4 is strong-weak-weak (no midpoint accent)", () => {
    expect(metricStrength(0, 3)).toBe(1);
    expect(metricStrength(1, 3)).toBe(0.5); // not a midpoint → not strong
    expect(metricStrength(2, 3)).toBe(0.5);
  });
});

describe("melodyRhythm", () => {
  it("stays ordered and inside the bar, downbeat always sounding (any seed/meter)", async () => {
    await fc.assert(
      fc.property(
        fc.integer(),
        fc.integer({ min: 3, max: 6 }),
        fc.boolean(),
        (seed, beatsPerBar, phraseEnd) => {
          const onsets = melodyRhythm(makeRng(seed), beatsPerBar, { phraseEnd });
          // The bar is anchored: the downbeat always sounds, on a strong position.
          expect(onsets[0]!.startBeat).toBe(0);
          expect(onsets[0]!.strong).toBe(true);
          for (const o of onsets) {
            expect(o.durationBeats).toBeGreaterThan(0);
            expect(o.strong).toBe(metricStrength(o.startBeat, beatsPerBar) >= 0.8);
          }
          // Onsets no longer tile the bar (gaps ARE the rests), but they must stay
          // ordered, never overlap, and never spill past the bar line.
          for (let i = 1; i < onsets.length; i++) {
            const prevEnd = onsets[i - 1]!.startBeat + onsets[i - 1]!.durationBeats;
            expect(onsets[i]!.startBeat).toBeGreaterThanOrEqual(prevEnd - 1e-9);
          }
          const last = onsets[onsets.length - 1]!;
          expect(last.startBeat + last.durationBeats).toBeLessThanOrEqual(beatsPerBar + 1e-9);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("breathes: leaves real rests and sustains notes across beats", () => {
    let rests = 0;
    let sustained = 0;
    for (let seed = 0; seed < 200; seed++) {
      const onsets = melodyRhythm(makeRng(seed), 4);
      for (let i = 1; i < onsets.length; i++) {
        const gap =
          onsets[i]!.startBeat - (onsets[i - 1]!.startBeat + onsets[i - 1]!.durationBeats);
        if (gap > 1e-9) rests++;
      }
      const last = onsets[onsets.length - 1]!;
      if (last.startBeat + last.durationBeats < 4 - 1e-9) rests++; // trailing breath
      sustained += onsets.filter((o) => o.durationBeats > 1).length;
    }
    expect(rests).toBeGreaterThan(0); // a line that never rests reads as machine-made
    expect(sustained).toBeGreaterThan(0); // ...and one that never holds cannot sing
  });

  it("a phrase-ending bar lands, holds, then breathes out", () => {
    for (let seed = 0; seed < 60; seed++) {
      const onsets = melodyRhythm(makeRng(seed), 4, { phraseEnd: true });
      const last = onsets[onsets.length - 1]!;
      // It always leaves silence before the bar line — that is the breath.
      expect(last.startBeat + last.durationBeats).toBeLessThan(4);
      // ...and the note it leaves ringing is held beyond a single beat.
      expect(last.durationBeats).toBeGreaterThan(1);
    }
  });

  it("is deterministic for a seed", () => {
    expect(melodyRhythm(makeRng(7), 4)).toEqual(melodyRhythm(makeRng(7), 4));
  });

  it("density biases note count (sparse < dense, on average)", () => {
    const avg = (density: number) => {
      let total = 0;
      const runs = 400;
      for (let seed = 0; seed < runs; seed++) {
        total += melodyRhythm(makeRng(seed), 4, { density }).length;
      }
      return total / runs;
    };
    expect(avg(0.1)).toBeLessThan(avg(0.9));
  });

  it("rejects a bad beatsPerBar", () => {
    expect(() => melodyRhythm(makeRng(1), 0)).toThrow(RangeError);
    expect(() => melodyRhythm(makeRng(1), 2.5)).toThrow(RangeError);
  });
});

describe("DRUM_GROOVES & fitGroove", () => {
  it.each(Object.entries(DRUM_GROOVES))(
    "%s has grid-aligned hits within its own meter",
    (_, groove) => {
      for (const lane of [groove.kick, groove.snare, groove.hat]) {
        for (const pos of lane) {
          expect(pos).toBeGreaterThanOrEqual(0);
          expect(pos).toBeLessThan(groove.beatsPerBar); // hits stay inside the groove's bar
          expect((pos * 4) % 1).toBe(0); // multiple of a sixteenth
        }
      }
    },
  );

  it("waltz is 3/4 and sixEight is 6/8", () => {
    expect(DRUM_GROOVES.waltz.beatsPerBar).toBe(3);
    expect(DRUM_GROOVES.sixEight.beatsPerBar).toBe(6);
    expect(DRUM_GROOVES.straight.beatsPerBar).toBe(4); // unchanged grooves stay 4/4
  });

  it("'none' is a silent 4/4 groove", () => {
    expect(DRUM_GROOVES.none).toEqual({ beatsPerBar: 4, kick: [], snare: [], hat: [] });
  });

  it("fitGroove keeps a subset and drops hits at/after the meter", () => {
    const fit = fitGroove(DRUM_GROOVES.straight, 3);
    expect(fit.beatsPerBar).toBe(3); // re-tagged to the clipped meter
    for (const lane of [fit.kick, fit.snare, fit.hat]) {
      for (const pos of lane) expect(pos).toBeLessThan(3);
    }
    expect(fit.snare).not.toContain(3); // the beat-3 backbeat is dropped in 3/4
    // wider meter keeps every 4/4 hit (max position 3.5 < 6); only the meter tag changes
    expect(fitGroove(DRUM_GROOVES.straight, 6)).toEqual({
      ...DRUM_GROOVES.straight,
      beatsPerBar: 6,
    });
  });
});

describe("applySwing", () => {
  it("is identity at amount 0 and leaves on-beats / sixteenths untouched", () => {
    expect(applySwing(0.5, 0)).toBe(0.5);
    expect(applySwing(1, 0.5)).toBe(1); // on-beat
    expect(applySwing(0.25, 0.5)).toBe(0.25); // sixteenth, not an offbeat eighth
    expect(applySwing(0.75, 0.5)).toBe(0.75);
  });

  it("delays every offbeat eighth, monotonic in amount and never crossing x.75", () => {
    expect(applySwing(0.5, 1)).toBeCloseTo(0.5 + SWING_MAX, 10);
    expect(applySwing(1.5, 1)).toBeCloseTo(1.5 + SWING_MAX, 10); // not just beat-0's offbeat
    expect(applySwing(2, 1)).toBe(2); // higher on-beat untouched
    expect(applySwing(0.5, 1)).toBeLessThan(0.75);
    expect(applySwing(0.5, 0.8)).toBeGreaterThan(applySwing(0.5, 0.4));
    expect(SWING_MAX).toBeLessThan(0.25);
  });

  it("clamps the amount so out-of-range input can't reorder onsets", () => {
    expect(applySwing(0.5, 2)).toBe(applySwing(0.5, 1)); // capped at SWING_MAX
    expect(applySwing(0.5, -1)).toBe(0.5); // negative → identity
  });
});

describe("talas", () => {
  it("each tala's cycle is its meter, opening on the sam", () => {
    const angas: Record<string, number[]> = {
      adi: [4, 2, 2], // laghu + drutam + drutam
      rupaka: [2, 4], // drutam + laghu
      misraChapu: [3, 2, 2],
    };
    for (const name of TALAS) {
      const tala = DRUM_GROOVES[name];
      const groups = angas[name]!;
      // The cycle length IS the sum of its angas, and that is the meter.
      expect(tala.beatsPerBar).toBe(groups.reduce((a, b) => a + b, 0));
      // A deep stroke marks the sam and only the sam.
      expect([...tala.kick]).toEqual([0]);
      // The sharper strokes fall exactly where the following angas begin.
      const starts: number[] = [];
      let at = 0;
      for (const g of groups.slice(0, -1)) {
        at += g;
        starts.push(at);
      }
      expect([...tala.snare]).toEqual(starts);
      // The count runs underneath, one to a beat, all inside the cycle.
      expect(tala.hat.length).toBe(tala.beatsPerBar);
      for (const h of tala.hat) expect(h).toBeLessThan(tala.beatsPerBar);
    }
  });

  it("talas are odd/long cycles the Western grooves don't cover", () => {
    for (const name of TALAS) {
      expect(DRUM_GROOVES[name].beatsPerBar).toBeGreaterThan(4);
    }
  });
});

describe("anga accents", () => {
  it("a tala's accents are its anga boundaries, not the even-meter midpoint", () => {
    expect(angaStarts("adi")).toEqual([0, 4, 6]); // 4+2+2
    expect(angaStarts("rupaka")).toEqual([0, 2]); // 2+4 — NOT the midpoint (3)
    expect(angaStarts("misraChapu")).toEqual([0, 3, 5]); // 3+2+2 — a 7-beat cycle has no midpoint
    for (const t of TALAS) {
      // Every accent lies inside the cycle, and the sam leads.
      expect(angaStarts(t)[0]).toBe(0);
      for (const a of angaStarts(t)) expect(a).toBeLessThan(DRUM_GROOVES[t].beatsPerBar);
    }
  });

  it("the drums and the melody lean on the SAME beats", () => {
    // The kit marks the cycle and the line lands on it; if these drifted apart the
    // melody would resolve where nothing is struck.
    for (const t of TALAS) {
      const struck = [...DRUM_GROOVES[t].kick, ...DRUM_GROOVES[t].snare].sort((a, b) => a - b);
      expect(struck).toEqual(angaStarts(t));
    }
  });

  it("metricStrength honours explicit accents, and is unchanged without them", () => {
    // Misra Chapu: 3 and 5 are stresses; 2 and 4 are not.
    const chapu = angaStarts("misraChapu");
    expect(metricStrength(0, 7, chapu)).toBe(1);
    expect(metricStrength(3, 7, chapu)).toBe(0.8);
    expect(metricStrength(5, 7, chapu)).toBe(0.8);
    expect(metricStrength(4, 7, chapu)).toBe(0.5);
    // Without accents a 7-beat cycle has NO strong beat but the downbeat — the gap this closes.
    expect(metricStrength(3, 7)).toBe(0.5);
    expect(metricStrength(5, 7)).toBe(0.5);
    // The even-meter default is untouched.
    expect(metricStrength(2, 4)).toBe(0.8);
    expect(metricStrength(1.5, 4)).toBe(0.3);
  });

  it("melodyRhythm marks strong onsets on the anga starts", () => {
    const accents = angaStarts("misraChapu");
    const strongStarts = new Set<number>();
    for (let seed = 0; seed < 30; seed++) {
      for (const o of melodyRhythm(makeRng(seed), 7, { density: 0.9, accents })) {
        if (o.strong) strongStarts.add(o.startBeat);
      }
    }
    for (const b of strongStarts) expect(accents).toContain(b); // nothing else is ever "strong"
    // The inner angas really do get landed on — the even-meter default stresses none of them.
    expect([...strongStarts].some((b) => b !== 0)).toBe(true);
  });
});
