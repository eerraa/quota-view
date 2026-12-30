// 상세 응답. 권한 단계가 넘긴 활성 계정만 집계한다.
export function summarize(accounts) {
  const out = new Map();
  for (const a of accounts) {
    let p = out.get(a.provider);
    if (!p) out.set(a.provider, p = { id: a.provider, label: a.providerLabel, subscriptions: 0, apiKeys: 0, counts: {} });
    if (a.type === 'api_key') { p.apiKeys++; continue; }
    p.subscriptions++;
    p.counts[a.availability.status] = (p.counts[a.availability.status] ?? 0) + 1;
  }
  return [...out.values()];
}

export function toDetails({ accounts, disabled, activity, recentRoutes, now, name, source, thresholds }) {
  return {
    version: 1, metric: 'provider_subscription_quota', generatedAt: new Date(now).toISOString(),
    viewer: { name }, source, thresholds, providers: summarize(accounts), accounts,
    disabledSubscriptions: disabled,
    ...(activity ? { activity, recentRoutes } : {}),
  };
}
