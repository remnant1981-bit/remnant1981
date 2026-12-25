// 주차장 데이터가 한 건이라도 있는지(설치 직후·첫 수집 전 안내용). 한 번 준비되면 다시 묻지 않고, 비어 있으면 30초마다 다시 확인.
import type { Db } from "./db";

const G = globalThis as typeof globalThis & { __psDataReady?: { ready: boolean; at: number } };
export async function dataReady(db: Db, now = Date.now()): Promise<boolean> {
  const c = G.__psDataReady;
  if (c && (c.ready || now - c.at < 30_000)) return c.ready;
  const ready = !!(await db.get("SELECT 1 AS x FROM parking_lots WHERE data_status NOT LIKE 'EXCLUDED%' LIMIT 1"));
  G.__psDataReady = { ready, at: now };
  return ready;
}
export function resetDataReadyForTest() { delete G.__psDataReady; }
