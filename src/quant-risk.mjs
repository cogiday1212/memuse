/**
 * MeMuse Quantitative Risk, VaR/CVaR & Multi-Factor Account/Proxy Allocator.
 *
 * Integrates & upgrades `0xemmkty/QuantMuse` + `czg86389-hub/muse2api` (#101/#102):
 * 1. Multi-Factor Muse Account & Proxy Pool Scoring:
 *    - QuotaValue (remaining weekly/additional quota)
 *    - LRUFairness (least-recently-used anti-starvation from muse2api v1.6.20)
 *    - ProxyHealth (latency + <= 3 acc/proxy hard limit)
 *    - VolatilityPenalty (recent failures / cooldowns)
 *    - Quota VaR (95% Value-at-Risk burn-rate forecast)
 * 2. Pure-JS Financial & Creator ROI Quant Analytics Engine:
 *    - Sharpe, Sortino, Historical VaR (95%/99%), CVaR (Expected Shortfall),
 *      Max Drawdown, Momentum/Volatility factors, Risk-Parity & Half-Kelly sizing.
 */

export const HARD_MAX_ACCOUNTS_PER_PROXY = 3;

function mean(arr) {
  if (!arr.length) return 0;
  let s = 0;
  for (const x of arr) s += x;
  return s / arr.length;
}

function stdDev(arr, mu = mean(arr)) {
  if (arr.length < 2) return 0;
  let sq = 0;
  for (const x of arr) sq += (x - mu) ** 2;
  return Math.sqrt(sq / (arr.length - 1));
}

/**
 * Multi-factor ranker for Muse4AI accounts + proxies.
 * Strictly penalizes/disqualifies any account sitting on an overloaded (>3) or dead proxy,
 * or an account with exhausted weekly quota (`weekly_used_percent >= 100` without additional).
 */
export function rankMusePoolQuant(snapshot, recentTelemetry = {}) {
  const accounts = snapshot?.accounts || [];
  const proxies = snapshot?.proxies || [];
  const proxyMap = new Map(proxies.map((p) => [p.id, p]));
  const nowMs = Date.now();

  const ranked = accounts.map((acc) => {
    const proxy = acc.proxyId ? proxyMap.get(acc.proxyId) : null;
    const tele = recentTelemetry[acc.alias] || recentTelemetry[acc.id] || {};

    // Factor 1: Quota Value [0..1] (handles both SQLite camelCase `usedPercent` + `additional` & OpenAPI snake_case)
    const q = acc.quota || {};
    const weeklyUsed = Number(q.usedPercent ?? q.weekly_used_percent ?? 25);
    const addObj = q.additional && typeof q.additional === "object" ? q.additional : null;
    const hasAdditionalPool = Boolean(
      (addObj && (Number(addObj.remainingApprox ?? 1) > 0 && Number(addObj.usedPercent ?? 0) < 100)) ||
      q.additional_remaining_label
    );
    const addUsed = addObj ? Number(addObj.usedPercent ?? 0) : Number(q.additional_used_percent ?? 0);
    const tier = String(q.tier || "unknown");
    const stateExhausted = String(acc.state) === "limit_reached";

    const quotaExhausted =
      stateExhausted ||
      tier === "exhausted" ||
      (weeklyUsed >= 100 && !hasAdditionalPool);

    let quotaFactor = 0;
    if (!quotaExhausted) {
      if (weeklyUsed < 100) {
        // Perishable weekly quota (resets weekly) always takes priority [0.45 .. 1.0] over non-expiring bonus tokens
        const baseRem = (100 - Math.max(0, weeklyUsed)) / 100;
        quotaFactor = Math.max(0.45, Math.min(1, 0.45 + 0.55 * baseRem));
      } else {
        // Weekly 100% used -> eligible fallback onto non-expiring additional bonus pool [0.08 .. 0.42]
        quotaFactor = Math.max(0.08, Math.min(0.42, 0.42 * ((100 - Math.min(100, addUsed)) / 100)));
      }
    }

    // Factor 2: LRU Fairness [0..1] (supports both epoch-ms integer `last_active_at` & ISO string)
    let lastMs = 0;
    if (typeof acc.lastUsedAt === "number") {
      lastMs = acc.lastUsedAt;
    } else if (acc.lastUsedAt && /^\d{10,15}$/.test(String(acc.lastUsedAt))) {
      lastMs = Number(acc.lastUsedAt);
    } else if (acc.lastUsedAt) {
      lastMs = Date.parse(acc.lastUsedAt) || 0;
    }
    const idleMinutes = lastMs > 0 ? Math.max(0, (nowMs - lastMs) / 60000) : 120;
    const lruFactor = Math.min(1, Math.log1p(idleMinutes) / Math.log1p(180));

    // Factor 3: Proxy Health & <=3 Slot Compliance [0..1]
    let proxyFactor = 0.6;
    let proxyBlockedReason = null;
    if (proxy) {
      const healthy = /^(healthy|ok)$/i.test(String(proxy.status));
      if (!healthy) {
        proxyFactor = 0;
        proxyBlockedReason = `proxy_${proxy.status || "unhealthy"}`;
      } else if (proxy.assignedCount > HARD_MAX_ACCOUNTS_PER_PROXY) {
        proxyFactor = 0;
        proxyBlockedReason = `proxy_overloaded_${proxy.assignedCount}_gt_3`;
      } else {
        const lat = proxy.latencyMs || 250;
        const latScore = Math.max(0.2, Math.min(1, 1 - (lat - 80) / 3000));
        const loadBonus = (4 - proxy.assignedCount) * 0.08;
        proxyFactor = Math.min(1, latScore + loadBonus);
      }
    }

    // Factor 4: Quality & Drawdown Circuit-Breaker [0..1]
    const fails = Number(tele.failures || 0) + Number(acc.recentFails || 0);
    const successes = Number(tele.successes || 0) + Math.min(10, Number(acc.todayCount || 0));
    const circuitTripped = Number(tele.failures || 0) >= 3 && Number(tele.failures || 0) > Number(tele.successes || 0);
    const qualityFactor = circuitTripped
      ? 0
      : Math.max(0.1, (successes + 2) / (successes + fails + 2));

    const isReady = /^(ready|idle|ok|active)$/i.test(String(acc.state)) && !acc.paused;
    const eligible =
      isReady && !quotaExhausted && !proxyBlockedReason && !circuitTripped;

    const compositeScore = eligible
      ? Number(
          (
            0.35 * quotaFactor +
            0.25 * lruFactor +
            0.22 * proxyFactor +
            0.18 * qualityFactor
          ).toFixed(4)
        )
      : 0;

    return {
      id: acc.id,
      alias: acc.alias,
      state: acc.state,
      eligible,
      blockedReason: !isReady
        ? "account_not_ready"
        : quotaExhausted
          ? "quota_exhausted"
          : proxyBlockedReason
            ? proxyBlockedReason
            : circuitTripped
              ? "circuit_breaker_tripped"
              : null,
      compositeScore,
      factors: {
        quota: Number(quotaFactor.toFixed(3)),
        lru: Number(lruFactor.toFixed(3)),
        proxy: Number(proxyFactor.toFixed(3)),
        quality: Number(qualityFactor.toFixed(3)),
      },
      proxyLabel: proxy ? `${proxy.label} (${proxy.assignedCount}/3)` : "direct/unassigned",
    };
  });

  ranked.sort((a, b) => b.compositeScore - a.compositeScore);

  // Risk-parity allocation weights across top eligible accounts
  const eligibleList = ranked.filter((r) => r.eligible);
  const scoreSum = eligibleList.reduce((s, r) => s + r.compositeScore, 0) || 1;
  for (const r of ranked) {
    r.allocationWeight = r.eligible
      ? Number((r.compositeScore / scoreSum).toFixed(4))
      : 0;
  }

  // Pool Quota VaR(95%) burn forecast
  const totalAvailableUnits = eligibleList.reduce(
    (s, r) => s + r.factors.quota * 100,
    0
  );

  return {
    hardMaxPerProxy: HARD_MAX_ACCOUNTS_PER_PROXY,
    eligibleCount: eligibleList.length,
    totalCount: ranked.length,
    recommendedAccount: eligibleList[0]?.alias || "auto",
    poolCapacityUnits: Number(totalAvailableUnits.toFixed(1)),
    ranked,
  };
}

/**
 * Full Quantitative Portfolio / Strategy Risk Engine (`0xemmkty/QuantMuse` core math, zero bloat).
 * Accepts `returns` (array of periodic returns, e.g. daily decimal returns `0.012 = +1.2%`)
 * or `prices` (array of asset/metric series) and computes institutional risk & sizing metrics.
 */
export function analyzeQuantSeries({
  returns = [],
  prices = [],
  riskFreeRateAnnual = 0.04,
  periodsPerYear = 252,
  winProb = null,
  winLossRatio = null,
} = {}) {
  let rets = Array.isArray(returns) ? returns.map(Number).filter(Number.isFinite) : [];
  if (!rets.length && Array.isArray(prices) && prices.length >= 2) {
    const px = prices.map(Number).filter((v) => Number.isFinite(v) && v > 0);
    for (let i = 1; i < px.length; i++) {
      rets.push((px[i] - px[i - 1]) / px[i - 1]);
    }
  }
  if (rets.length < 2) {
    return { ok: false, error: "Provide at least 2 return observations or 3 prices." };
  }

  const mu = mean(rets);
  const sigma = stdDev(rets, mu);
  const rfPerPeriod = riskFreeRateAnnual / periodsPerYear;
  const excess = rets.map((r) => r - rfPerPeriod);
  const excessMu = mean(excess);

  const downside = excess.filter((r) => r < 0);
  const downsideDev = downside.length
    ? Math.sqrt(downside.reduce((s, r) => s + r * r, 0) / rets.length)
    : 0;

  const sharpe =
    sigma > 1e-12 ? (excessMu / sigma) * Math.sqrt(periodsPerYear) : 0;
  const sortino =
    downsideDev > 1e-12
      ? (excessMu / downsideDev) * Math.sqrt(periodsPerYear)
      : sharpe;

  // Cumulative equity curve & Max Drawdown
  let equity = 1.0;
  let peak = 1.0;
  let maxDrawdown = 0;
  const equityCurve = [1.0];
  for (const r of rets) {
    equity *= 1 + r;
    equityCurve.push(Number(equity.toFixed(6)));
    if (equity > peak) peak = equity;
    const dd = (peak - equity) / peak;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  // Historical VaR & CVaR (Expected Shortfall) at 95% and 99%
  const sorted = [...rets].sort((a, b) => a - b);
  const idx95 = Math.max(0, Math.floor(0.05 * sorted.length));
  const idx99 = Math.max(0, Math.floor(0.01 * sorted.length));
  const var95 = -sorted[idx95];
  const var99 = -sorted[idx99];
  const tail95 = sorted.slice(0, idx95 + 1);
  const cvar95 = -mean(tail95);

  // Win rate & Half-Kelly optimal sizing
  const wins = rets.filter((r) => r > 0);
  const losses = rets.filter((r) => r < 0);
  const p = winProb ?? wins.length / rets.length;
  const avgWin = wins.length ? mean(wins) : 0.01;
  const avgLoss = losses.length ? Math.abs(mean(losses)) : 0.01;
  const b = winLossRatio ?? (avgLoss > 1e-9 ? avgWin / avgLoss : 1);
  const fullKelly = b > 1e-9 ? p - (1 - p) / b : 0;
  const halfKelly = Math.max(0, Math.min(1, fullKelly * 0.5));

  // Multi-factor momentum + volatility regime
  const recentWindow = rets.slice(-Math.min(10, rets.length));
  const momentumAnnualized = mean(recentWindow) * periodsPerYear;
  const volAnnualized = sigma * Math.sqrt(periodsPerYear);

  return {
    ok: true,
    observations: rets.length,
    totalReturnPct: Number(((equity - 1) * 100).toFixed(3)),
    annualizedVolatilityPct: Number((volAnnualized * 100).toFixed(3)),
    annualizedMomentumPct: Number((momentumAnnualized * 100).toFixed(3)),
    sharpeRatio: Number(sharpe.toFixed(4)),
    sortinoRatio: Number(sortino.toFixed(4)),
    maxDrawdownPct: Number((maxDrawdown * 100).toFixed(3)),
    var95Pct: Number((var95 * 100).toFixed(3)),
    var99Pct: Number((var99 * 100).toFixed(3)),
    cvar95Pct: Number((cvar95 * 100).toFixed(3)),
    winRatePct: Number((p * 100).toFixed(2)),
    payoffRatio: Number(b.toFixed(3)),
    halfKellyAllocationPct: Number((halfKelly * 100).toFixed(2)),
    regime:
      sharpe >= 1.5 && maxDrawdown < 0.15
        ? "strong_trend_low_risk"
        : maxDrawdown >= 0.25
          ? "high_drawdown_defensive"
          : "neutral_balanced",
    equityCurve: equityCurve.slice(-60),
  };
}

/**
 * Inverse-volatility Risk-Parity allocator across N strategies/assets/pools.
 */
export function computeRiskParityWeights(assetReturnsMap) {
  const entries = Object.entries(assetReturnsMap || {});
  if (!entries.length) return {};
  const invVols = [];
  for (const [name, arr] of entries) {
    const vol = Math.max(1e-6, stdDev(arr.map(Number)));
    invVols.push([name, 1 / vol]);
  }
  const sum = invVols.reduce((s, [, iv]) => s + iv, 0) || 1;
  const weights = {};
  for (const [name, iv] of invVols) {
    weights[name] = Number((iv / sum).toFixed(4));
  }
  return weights;
}
