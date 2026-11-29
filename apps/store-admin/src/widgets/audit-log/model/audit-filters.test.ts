import { dict } from "@/shared/config";
import { shiftDay } from "@/shared/lib";
import { dayGroup, periodLabel, presetOf } from "./audit-filters";

const d = dict.auditLog;

describe("audit filters — period and day groups", () => {
  it("names a range like the artboard", () => {
    expect(periodLabel("2026-09-23", "2026-09-25")).toBe("23.09 – 25.09.2026");
    expect(periodLabel("2026-09-23", "")).toBe(d.periodSince("23.09.2026"));
  });

  it("recognises its presets", () => {
    const today = "2026-09-25";
    expect(presetOf(shiftDay(today, -6), today, today)).toBe("7d");
    expect(presetOf("2026-09-01", today, today)).toBe("custom");
    expect(presetOf("", "", today)).toBe("");
  });

  it("heads today, yesterday and older days", () => {
    const now = new Date("2026-09-25T12:00:00.000Z").getTime();
    expect(dayGroup("2026-09-25T08:00:00.000Z", now).label).toBe(
      d.dayToday("25.09.2026"),
    );
    expect(dayGroup("2026-09-24T08:00:00.000Z", now).label).toBe(
      d.dayYesterday("24.09.2026"),
    );
    expect(dayGroup("2026-09-23T08:00:00.000Z", now).label).toBe("23.09.2026");
  });
});
