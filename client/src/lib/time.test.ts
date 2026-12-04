/**
 * The divider labels are date arithmetic, and date arithmetic is the kind of
 * thing that looks right and is wrong at 2am, on a Sunday, or in March.
 *
 * Every date here is built with the local-time constructor, so the tests mean
 * the same thing in every timezone. Weekday names are compared against what the
 * machine's own locale produces rather than hard-coded English, so the suite
 * does not quietly depend on the runner being set to en-US.
 */
import { describe, expect, it, vi } from "vitest";

import { ageOpacity, closesWhen, clockTime, dayWhen, fullTime, hitTime, isoTime, sessionLabel, setWhen, validTime } from "./time";

/** Local-time helper: `at(2026, 8, 15, 9, 14)` is 15 August 2026, 9:14am. */
function at(year: number, month: number, day: number, hour: number, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime();
}

function weekdayOf(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { weekday: "long" });
}

describe("sessionLabel", () => {
  const now = at(2026, 8, 20, 14, 0); // Thursday afternoon

  it("names the parts of today", () => {
    expect(sessionLabel(at(2026, 8, 20, 9, 14), now)).toBe("this morning");
    expect(sessionLabel(at(2026, 8, 20, 13, 0), now)).toBe("this afternoon");
    expect(sessionLabel(at(2026, 8, 20, 18, 30), now)).toBe("this evening");
    expect(sessionLabel(at(2026, 8, 20, 22, 5), now)).toBe("tonight");
  });

  it("names the parts of yesterday", () => {
    expect(sessionLabel(at(2026, 8, 19, 9, 14), now)).toBe("yesterday morning");
    expect(sessionLabel(at(2026, 8, 19, 15, 0), now)).toBe("yesterday afternoon");
    expect(sessionLabel(at(2026, 8, 19, 19, 0), now)).toBe("yesterday evening");
    expect(sessionLabel(at(2026, 8, 19, 23, 30), now)).toBe("last night");
  });

  it("uses the weekday inside the past week", () => {
    const saturday = at(2026, 8, 15, 9, 14);
    expect(sessionLabel(saturday, now)).toBe(`${weekdayOf(saturday)} morning`);
    const sunday = at(2026, 8, 16, 21, 30);
    expect(sessionLabel(sunday, now)).toBe(`${weekdayOf(sunday)} night`);
  });

  it("hangs the small hours on the evening before", () => {
    // 2am Wednesday is what anyone would call late Tuesday night.
    const wednesday2am = at(2026, 8, 19, 2, 30);
    const tuesday = at(2026, 8, 18, 12, 0);
    expect(sessionLabel(wednesday2am, now)).toBe(`late ${weekdayOf(tuesday)} night`);
  });

  it("says 'late last night' when the evening before was yesterday", () => {
    // 1am today, read at 2pm today: the night that just ended was last night.
    expect(sessionLabel(at(2026, 8, 20, 1, 0), now)).toBe("late last night");
    // And read at 3am, before the sun is up, it is still last night.
    expect(sessionLabel(at(2026, 8, 20, 1, 0), at(2026, 8, 20, 3, 0))).toBe("late last night");
  });

  it("adds a date once the weekday stops locating anything", () => {
    const monthAgo = at(2026, 7, 18, 9, 0);
    const label = sessionLabel(monthAgo, now);
    expect(label.startsWith(`${weekdayOf(monthAgo)} morning, `)).toBe(true);
  });

  it("adds the year when it is not this year", () => {
    const lastYear = at(2025, 11, 3, 9, 0);
    expect(sessionLabel(lastYear, now)).toContain("2025");
  });

  it("counts calendar days, not 24-hour blocks", () => {
    // 11:30pm yesterday to 12:30am today is an hour apart and two days apart.
    expect(sessionLabel(at(2026, 8, 19, 23, 30), at(2026, 8, 20, 0, 30))).toBe("last night");
  });

  it("names a message dated after today by its date, never as today or as days away (#512)", () => {
    // A server whose clock ran ahead: it was headed "this morning".
    const ahead = at(2026, 8, 21, 9, 0);
    const label = sessionLabel(ahead, now);
    expect(label.startsWith(`${weekdayOf(ahead)} morning, `)).toBe(true);
    expect(label).not.toContain("this");
    const nextYear = at(2027, 1, 2, 19, 0);
    expect(sessionLabel(nextYear, now)).toContain("2027");
    // The small hours after midnight are still tonight's, so a clock a few minutes behind changes nothing.
    expect(sessionLabel(at(2026, 8, 21, 0, 5), at(2026, 8, 20, 23, 58))).toBe(`late ${weekdayOf(now)} night`);
    // Later today is just today.
    expect(sessionLabel(at(2026, 8, 20, 18, 0), now)).toBe("this evening");
  });
});

describe("clockTime", () => {
  it("uses the reader's locale for message timestamps", () => {
    const date = at(2026, 8, 20, 9, 14);
    expect(clockTime(date)).toBe(new Date(date).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }));
  });
});

describe("ageOpacity", () => {
  const now = at(2026, 8, 20, 14, 0);

  it("steps down 100 → 88 → 78 and stops", () => {
    expect(ageOpacity(now - 59 * 60 * 1000, now)).toBe(1);
    expect(ageOpacity(now - 2 * 60 * 60 * 1000, now)).toBe(0.88);
    expect(ageOpacity(now - 3 * 24 * 60 * 60 * 1000, now)).toBe(0.78);
    // The floor holds: a year old is no fainter than a week old.
    expect(ageOpacity(now - 365 * 24 * 60 * 60 * 1000, now)).toBe(0.78);
  });
});

describe("formatting a time", () => {
  // Building a date formatter is the slow part of formatting a date, and
  // every row formats its time on every render. Each is built once, the first
  // time it's used, and never per call (#170). `Date#toLocale*String` with
  // options builds one internally on every call, where a spy on the
  // constructor cannot see it, so those are watched too.
  it("reuses its formatters instead of building one per call", () => {
    const at = Date.UTC(2026, 8, 24, 21, 5);
    // The first use of each builds it; that is the one build allowed.
    clockTime(at);
    fullTime(at);
    hitTime(at);
    sessionLabel(at, at + 9 * 86_400_000);
    sessionLabel(at, at + 400 * 86_400_000);
    const spies = [
      vi.spyOn(Intl, "DateTimeFormat"),
      vi.spyOn(Date.prototype, "toLocaleString"),
      vi.spyOn(Date.prototype, "toLocaleDateString"),
      vi.spyOn(Date.prototype, "toLocaleTimeString"),
    ];
    for (let i = 0; i < 50; i += 1) {
      clockTime(at + i);
      fullTime(at + i);
      hitTime(at + i);
      sessionLabel(at + i, at + 9 * 86_400_000);
      sessionLabel(at + i, at + 400 * 86_400_000);
    }
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  // The first date formatter a page builds loads the engine's date and
  // time-zone data, 12-55 ms in WebKitGTK, and the list window never formats
  // a date. So loading this file builds none; each is built the first time
  // something asks for it (#535).
  it("builds no formatter until a time is formatted, then keeps it (#535)", async () => {
    // A bare spy on this built-in hands `new` an object with no `format`, so
    // this one builds the real thing.
    const Real = Intl.DateTimeFormat;
    const build = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (...args: ConstructorParameters<typeof Real>) {
      return new Real(...args);
    });
    try {
      vi.resetModules();
      const time = await import("./time");
      expect(build).not.toHaveBeenCalled();

      // Built on first use, in the machine's own locale and zone, and saying
      // exactly what a formatter built the old way says.
      const at = Date.UTC(2026, 8, 24, 21, 5);
      expect(time.clockTime(at)).toBe(new Real(undefined, { hour: "numeric", minute: "2-digit" }).format(at));
      expect(time.fullTime(at)).toBe(new Real(undefined, { dateStyle: "full", timeStyle: "short" }).format(at));
      expect(time.hitTime(at)).toBe(new Real(undefined, { dateStyle: "medium", timeStyle: "short" }).format(at));
      expect(build).toHaveBeenCalledTimes(3);
      build.mockClear();

      // And kept: the second use builds nothing.
      time.clockTime(at + 1);
      time.fullTime(at + 1);
      time.hitTime(at + 1);
      expect(build).not.toHaveBeenCalled();
    } finally {
      build.mockRestore();
    }
  });
});


describe("setWhen", () => {
  const now = at(2026, 10, 8, 22, 52); // Thursday night

  it("says the time today, and only the day further back", () => {
    expect(setWhen(at(2026, 10, 8, 0, 5), now)).toBe(`at ${clockTime(at(2026, 10, 8, 0, 5))}`);
    expect(setWhen(at(2026, 10, 7, 23, 59), now)).toBe("yesterday");
    expect(setWhen(at(2026, 10, 2, 9, 0), now)).toBe(`on ${weekdayOf(at(2026, 10, 2, 9, 0))}`);
  });

  it("gives a date past a week, and the year once it isn't this one", () => {
    const monthDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "long", day: "numeric" });
    const withYear = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
    expect(setWhen(at(2026, 10, 1, 12, 0), now)).toBe(`on ${monthDay(at(2026, 10, 1, 12, 0))}`);
    expect(setWhen(at(2025, 12, 31, 12, 0), now)).toBe(`on ${withYear(at(2025, 12, 31, 12, 0))}`);
  });
});

describe("dayWhen (#990)", () => {
  const now = at(2026, 10, 8, 22, 52); // Thursday night

  it("says the time today, yesterday, the weekday this week, then the date", () => {
    const monthDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "long", day: "numeric" });
    const withYear = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
    expect(dayWhen(at(2026, 10, 8, 0, 5), now)).toBe(clockTime(at(2026, 10, 8, 0, 5)));
    expect(dayWhen(at(2026, 10, 7, 23, 59), now)).toBe("yesterday");
    expect(dayWhen(at(2026, 10, 2, 9, 0), now)).toBe(weekdayOf(at(2026, 10, 2, 9, 0)));
    expect(dayWhen(at(2026, 10, 1, 12, 0), now)).toBe(monthDay(at(2026, 10, 1, 12, 0)));
    expect(dayWhen(at(2025, 12, 31, 12, 0), now)).toBe(withYear(at(2025, 12, 31, 12, 0)));
  });
});

describe("closesWhen (#474)", () => {
  const now = at(2026, 10, 8, 22, 52); // Thursday night

  it("says the time today and tomorrow, and only the day further on", () => {
    expect(closesWhen(at(2026, 10, 8, 23, 30), now)).toBe(`at ${clockTime(at(2026, 10, 8, 23, 30))}`);
    expect(closesWhen(at(2026, 10, 9, 8, 0), now)).toBe(`tomorrow at ${clockTime(at(2026, 10, 9, 8, 0))}`);
    expect(closesWhen(at(2026, 10, 14, 9, 0), now)).toBe(`on ${weekdayOf(at(2026, 10, 14, 9, 0))}`);
  });

  it("gives a date a week or more on, and the year once it isn't this one", () => {
    const monthDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "long", day: "numeric" });
    const withYear = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
    expect(closesWhen(at(2026, 10, 15, 22, 52), now)).toBe(`on ${monthDay(at(2026, 10, 15, 22, 52))}`);
    expect(closesWhen(at(2027, 1, 2, 12, 0), now)).toBe(`on ${withYear(at(2027, 1, 2, 12, 0))}`);
  });
});

describe("a time no date can hold (#509)", () => {
  // Every time drawn comes from a server. One past what a `Date` can hold
  // (8.64e15 ms either side of 1970), or not a number at all, made the
  // formatters throw, and the throw blanked the whole list window. Such a
  // time draws as no time instead.
  const now = at(2026, 10, 8, 22, 52);
  const broken = [9e15, -9e15, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

  it("is told apart from one that can be drawn", () => {
    for (const time of broken) expect(validTime(time)).toBe(false);
    for (const time of [0, now, 8.64e15, -8.64e15]) expect(validTime(time)).toBe(true);
  });

  it("draws as no time in every formatter, rather than throwing", () => {
    for (const time of broken) {
      expect(clockTime(time)).toBe("");
      expect(fullTime(time)).toBe("");
      expect(hitTime(time)).toBe("");
      expect(sessionLabel(time, now)).toBe("");
      expect(setWhen(time, now)).toBe("");
      expect(closesWhen(time, now)).toBe("");
      expect(isoTime(time)).toBeUndefined();
    }
  });

  it("still draws the furthest times a date can hold", () => {
    expect(isoTime(0)).toBe("1970-01-01T00:00:00.000Z");
    expect(isoTime(8.64e15)).toBe("+275760-09-13T00:00:00.000Z");
    expect(clockTime(8.64e15)).not.toBe("");
    // The small hours hang on the day before, which the very first moment a
    // date can hold doesn't have: no label, rather than a throw.
    expect(() => sessionLabel(-8.64e15, now)).not.toThrow();
  });
});
