import type { Lang } from "@/i18n";

/** 설치 직후처럼 주차장 데이터가 아직 없을 때: '조건에 맞는 곳이 없다'로 오해하지 않게 따로 안내 */
export function DataNotReady({ lang = "ko" }: { lang?: Lang }) {
  return (
    <p role="status" className="mb-4 rounded border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900">
      {lang === "en"
        ? <><strong>Parking data is being prepared.</strong> Search will work once the first data collection finishes. Please try again shortly.</>
        : <><strong>주차장 데이터를 준비하고 있습니다.</strong> 첫 데이터 수집이 끝나면 검색할 수 있습니다. 잠시 뒤 다시 시도해 주세요.</>}
    </p>
  );
}
