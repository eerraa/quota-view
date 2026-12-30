// 2단계: 디스크, 장부 쓰기, 시스템 시계에 접근하지 않고 수집본과 최근 사용 기록을 계정별 행으로 합친다.

/**
 * ECPA 기록의 정확한 시각을 쓴다. CPA의 10분 단위 기록이 그보다 확실히 나중이면 ECPA가 기록을 받지 못한 것이므로 CPA 쪽을 쓴다.
 * CPA 값은 구간의 끝이라 실제 요청보다 최대 10분 늦다.
 */
function lastUse(exact, bucket) {
  const e = Date.parse(exact), b = Date.parse(bucket);
  return e && !(b - e > 11 * 60_000) ? { usedAt: exact, usedExact: true } : { usedAt: bucket };
}

export function accountRows({ cpa, activity }) {
  if (!cpa) return [];
  const used = activity?.accounts;
  return [
    ...cpa.accounts.map(({ note, noteIssue, usedAt, ...a }) => ({ ...a, type: 'subscription', windows: a.disabled ? [] : a.windows, ...lastUse(used?.[a.digest], usedAt) })),
    // 비활성화한 API 연결도 번호와 메모를 잃지 않게 넣는다. 조회 화면에는 나가지 않고 관리 화면에만 나온다.
    ...cpa.apiKeys.map(({ digest, kind, disabled }) => ({ type: 'api_key', digest, kind, disabled, windows: [], ...lastUse(used?.[digest]) })),
  ];
}
