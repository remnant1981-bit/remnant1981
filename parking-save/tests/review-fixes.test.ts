// 실사용 검토(2026-11-16)에서 발견한 결함 회귀 테스트
import { describe, expect, it } from "vitest";
import { operatingAt, operatingForStay, type ScheduleRow } from "@/domain/operating";
import { cheaperShifts } from "@/domain/cheaper";
import { parsePeriod } from "@/lib/time";

const T = (s: string) => Date.parse(s);
const NIGHT: ScheduleRow[] = [
  { dayType: "WEEKDAY", openTime: "18:00", closeTime: "02:00", allDay: false, closed: false },
  { dayType: "SATURDAY", openTime: null, closeTime: null, allDay: false, closed: true },
  { dayType: "SUNDAY", openTime: null, closeTime: null, allDay: false, closed: true },
  { dayType: "HOLIDAY", openTime: null, closeTime: null, allDay: false, closed: true },
];
const H = new Set<string>();

describe("자정을 넘는 운영시간", () => {
  it("금 20:00~토 01:00은 금요일(평일) 야간 운영으로 OPERATING", () => {
    expect(operatingForStay(NIGHT, T("2026-11-20T20:00:00+09:00"), T("2026-11-21T01:00:00+09:00"), H)).toBe("OPERATING");
  });
  it("월 01:00은 일요일(휴무) 밤의 연장이 아니므로 OUTSIDE", () => {
    expect(operatingAt(NIGHT, T("2026-11-23T01:00:00+09:00"), H)).toBe("OUTSIDE");
  });
  it("화 01:00은 월요일 밤 운영의 꼬리 → OPERATING, 화 03:00은 OUTSIDE", () => {
    expect(operatingAt(NIGHT, T("2026-11-24T01:00:00+09:00"), H)).toBe("OPERATING");
    expect(operatingAt(NIGHT, T("2026-11-24T03:00:00+09:00"), H)).toBe("OUTSIDE");
  });
  it("금 23:00~토 03:00은 02시에 닫으므로 OUTSIDE", () => {
    expect(operatingForStay(NIGHT, T("2026-11-20T23:00:00+09:00"), T("2026-11-21T03:00:00+09:00"), H)).toBe("OUTSIDE");
  });
  it("매일 09–18 같은 일반 시설은 기존과 동일", () => {
    const D: ScheduleRow[] = [{ dayType: "EVERYDAY", openTime: "09:00", closeTime: "18:00", allDay: false, closed: false }];
    expect(operatingForStay(D, T("2026-11-20T16:00:00+09:00"), T("2026-11-20T18:00:00+09:00"), H)).toBe("OPERATING");
    expect(operatingAt(D, T("2026-11-20T01:00:00+09:00"), H)).toBe("OUTSIDE");
  });
});

describe("시간 옮기기 제안", () => {
  it("운영시간을 모르면 제안하지 않음", () => {
    const rules = [{ dayType: "EVERYDAY", kind: "BASE", baseMinutes: 60, baseFee: 2000, unitMinutes: 60, unitFee: 2000 }] as never;
    const r = cheaperShifts({ rules, schedules: [], holidays: H, startAt: new Date(T("2026-11-20T16:00:00+09:00")), endAt: new Date(T("2026-11-20T18:00:00+09:00")), now: new Date(T("2026-11-19T00:00:00+09:00")), baseFee: 99999 });
    expect(r).toEqual([]);
  });
});

describe("주차 기간 검증(상세·비교·API 공통)", () => {
  it("31일 초과·역순·형식 오류는 null", () => {
    expect(parsePeriod("0001-01-01T00:00:00Z", "9999-12-31T00:00:00Z")).toBeNull();
    expect(parsePeriod("2026-11-20T10:00:00+09:00", "2026-11-20T09:00:00+09:00")).toBeNull();
    expect(parsePeriod("x", "y")).toBeNull();
    expect(parsePeriod("2026-11-01T00:00:00+09:00", "2026-12-02T00:00:00+09:00")).not.toBeNull();
    expect(parsePeriod("2026-11-01T00:00:00+09:00", "2026-12-02T00:01:00+09:00")).toBeNull();
  });
});

import { getTimer } from "@/lib/parking-timer";
describe("기기 저장 타이머 손상", () => {
  const set = (v: unknown) => { (globalThis as { window?: unknown }).window = { localStorage: { getItem: () => JSON.stringify(v), setItem() {}, removeItem() {} } }; };
  const base = { lotId: 1, name: "a", startedAt: "2026-11-16T10:00:00+09:00", rules: [{ ruleType: "BASE", dayType: "EVERYDAY", amount: 1000, durationMinutes: 30 }], holidays: null };
  it("정상 값은 읽고, rules:[null]·holidays 형식 오류는 무시", () => {
    set(base); expect(getTimer()?.lotId).toBe(1);
    set({ ...base, rules: [null] }); expect(getTimer()).toBeNull();
    set({ ...base, holidays: { from: "a", to: "b" } }); expect(getTimer()).toBeNull();
    set({ ...base, startedAt: 5 }); expect(getTimer()).toBeNull();
    delete (globalThis as { window?: unknown }).window;
  });
});

import { stripUnit } from "@/server/place";
describe("목적지: 동 이름 보정", () => {
  it("끝의 동·읍·면·리·가를 뗌(두 글자 이상 남을 때만)", () => {
    expect(stripUnit("역삼동")).toBe("역삼");
    expect(stripUnit("역삼1동")).toBe("역삼");
    expect(stripUnit("종로3가")).toBe("종로");
    expect(stripUnit("조치원읍")).toBe("조치원");
    expect(stripUnit("이동")).toBe("이동");
    expect(stripUnit("세종대로")).toBe("세종대로");
  });
});

import { findLandmark } from "@/domain/landmarks";
describe("주요 장소 보조 목록", () => {
  it("역·공항·번화가 이름(별칭·공백 무시), 없는 이름은 null", () => {
    expect(findLandmark("강남역")).toMatchObject({ lat: 37.4979 });
    expect(findLandmark("홍대")?.label).toBe("홍대입구");
    expect(findLandmark(" 제주 공항 ")?.lat).toBeCloseTo(33.51, 1);
    expect(findLandmark("없는곳")).toBeNull();
    expect(findLandmark("")).toBeNull();
  });
});

import fs from "node:fs";
import { createSqliteDb, migrate } from "@/server/db";
import { resolveDestination } from "@/server/place";
describe("주요 장소는 같은 글자의 다른 지역보다 먼저", () => {
  it("명동 → 서울(대전 봉명동 아님), 지역명을 붙이면 이름 검색", async () => {
    const db = await createSqliteDb(":memory:"); await migrate(db);
    await db.run("INSERT INTO parking_lots(source_name, source_record_id, name, parking_type, ownership_type, road_address, latitude, longitude, collected_at, data_status, created_at, updated_at) VALUES ('T','1','봉명동 공영','OFF_STREET','PUBLIC','대전광역시 유성구 봉명동 1',36.36,127.34,'2026-12-01','ACTIVE','2026-12-01','2026-12-01')");
    expect((await resolveDestination(db, "명동"))?.lat).toBeCloseTo(37.56, 1);
    expect((await resolveDestination(db, "대전 봉명동"))?.lat).toBeCloseTo(36.36, 1);
  });
});
describe("데모 공휴일 달력", () => {
  it("날짜가 범위 안·중복 없음", () => {
    const h = JSON.parse(fs.readFileSync("scripts/demo/holidays.json", "utf8")) as { from: string; to: string; dates: string[] };
    expect(new Set(h.dates).size).toBe(h.dates.length);
    expect(h.dates.every((d) => d >= h.from && d <= h.to && !Number.isNaN(Date.parse(d)))).toBe(true);
  });
});
