import { describe, expect, it } from 'bun:test';
import {
  budgetMatchesScope,
  evaluateBudgetStatus,
  periodStart,
} from '#modules/agents/budgets/service';

describe('periodStart', () => {
  it('computes start of UTC day for daily budgets', () => {
    const now = new Date('2026-05-14T17:42:33.123Z');
    expect(periodStart('daily', now).toISOString()).toBe('2026-05-14T00:00:00.000Z');
  });

  it('computes Monday 00:00 UTC for weekly budgets (mid-week)', () => {
    // 2026-05-14 is a Thursday
    const now = new Date('2026-05-14T17:42:33.123Z');
    expect(periodStart('weekly', now).toISOString()).toBe('2026-05-11T00:00:00.000Z');
  });

  it('rolls Sunday UTC back to the Monday of the same ISO week', () => {
    // 2026-05-17 is a Sunday
    const now = new Date('2026-05-17T23:59:59.000Z');
    expect(periodStart('weekly', now).toISOString()).toBe('2026-05-11T00:00:00.000Z');
  });

  it('keeps Monday UTC at the same day', () => {
    // 2026-05-11 is a Monday
    const now = new Date('2026-05-11T08:15:00.000Z');
    expect(periodStart('weekly', now).toISOString()).toBe('2026-05-11T00:00:00.000Z');
  });

  it('computes start of UTC month for monthly budgets', () => {
    const now = new Date('2026-05-29T12:00:00.000Z');
    expect(periodStart('monthly', now).toISOString()).toBe('2026-05-01T00:00:00.000Z');
  });
});

describe('evaluateBudgetStatus', () => {
  it('returns ok when spend is below warning threshold', () => {
    const result = evaluateBudgetStatus({
      spendUsdMicros: 2_500_000, // $2.50
      spendTokens: 100_000,
      limitUsdMicros: 10_000_000, // $10.00
      limitTokens: 1_000_000,
      warnThresholdPct: 80,
      hardStop: true,
    });
    expect(result.status).toBe('ok');
    expect(result.percentUsed).toBe(25);
    expect(result.usdPercentUsed).toBe(25);
    expect(result.tokenPercentUsed).toBe(10);
    expect(result.blocked).toBe(false);
  });

  it('returns warning at exact warning threshold without blocking', () => {
    const result = evaluateBudgetStatus({
      spendUsdMicros: 8_000_000,
      spendTokens: 0,
      limitUsdMicros: 10_000_000,
      limitTokens: null,
      warnThresholdPct: 80,
      hardStop: true,
    });
    expect(result.status).toBe('warning');
    expect(result.percentUsed).toBe(80);
    expect(result.tokenPercentUsed).toBeNull();
    expect(result.blocked).toBe(false);
  });

  it('marks exceeded and blocks when hardStop is enabled and USD cap is reached', () => {
    const result = evaluateBudgetStatus({
      spendUsdMicros: 10_000_000,
      spendTokens: 50_000,
      limitUsdMicros: 10_000_000,
      limitTokens: 1_000_000,
      warnThresholdPct: 80,
      hardStop: true,
    });
    expect(result.status).toBe('exceeded');
    expect(result.percentUsed).toBe(100);
    expect(result.blocked).toBe(true);
  });

  it('marks exceeded on token limit even when USD spend is low', () => {
    const result = evaluateBudgetStatus({
      spendUsdMicros: 1_000_000,
      spendTokens: 1_250_000,
      limitUsdMicros: 10_000_000,
      limitTokens: 1_000_000,
      warnThresholdPct: 80,
      hardStop: true,
    });
    expect(result.status).toBe('exceeded');
    expect(result.percentUsed).toBe(125);
    expect(result.usdPercentUsed).toBe(10);
    expect(result.tokenPercentUsed).toBe(125);
    expect(result.blocked).toBe(true);
  });

  it('does not block when hardStop is disabled even if exceeded', () => {
    const result = evaluateBudgetStatus({
      spendUsdMicros: 15_000_000,
      spendTokens: 0,
      limitUsdMicros: 10_000_000,
      limitTokens: null,
      warnThresholdPct: 80,
      hardStop: false,
    });
    expect(result.status).toBe('exceeded');
    expect(result.percentUsed).toBe(150);
    expect(result.blocked).toBe(false);
  });

  it('handles zero USD limit gracefully', () => {
    expect(
      evaluateBudgetStatus({
        spendUsdMicros: 0,
        spendTokens: 0,
        limitUsdMicros: 0,
        limitTokens: null,
        warnThresholdPct: 80,
        hardStop: true,
      }),
    ).toMatchObject({ status: 'ok', percentUsed: 0, blocked: false });

    expect(
      evaluateBudgetStatus({
        spendUsdMicros: 1,
        spendTokens: 0,
        limitUsdMicros: 0,
        limitTokens: null,
        warnThresholdPct: 80,
        hardStop: true,
      }),
    ).toMatchObject({ status: 'exceeded', percentUsed: 100, blocked: true });
  });
});

describe('budgetMatchesScope', () => {
  it('matches workspace-wide budgets for any project and agent', () => {
    const budget = { projectId: null, agentId: null };
    expect(budgetMatchesScope(budget, 1, 2)).toBe(true);
    expect(budgetMatchesScope(budget, null, null)).toBe(true);
  });

  it('scopes project budgets to the matching project only', () => {
    const budget = { projectId: 10, agentId: null };
    expect(budgetMatchesScope(budget, 10, 1)).toBe(true);
    expect(budgetMatchesScope(budget, 11, 1)).toBe(false);
    expect(budgetMatchesScope(budget, null, 1)).toBe(false);
  });

  it('scopes agent budgets to the matching agent only', () => {
    const budget = { projectId: null, agentId: 7 };
    expect(budgetMatchesScope(budget, 10, 7)).toBe(true);
    expect(budgetMatchesScope(budget, 10, 8)).toBe(false);
    expect(budgetMatchesScope(budget, 10, null)).toBe(false);
  });

  it('requires both project and agent to match when both are set', () => {
    const budget = { projectId: 10, agentId: 7 };
    expect(budgetMatchesScope(budget, 10, 7)).toBe(true);
    expect(budgetMatchesScope(budget, 10, 8)).toBe(false);
    expect(budgetMatchesScope(budget, 11, 7)).toBe(false);
  });
});
