export const MIN_BALANCE_USD = 10;

export interface BalanceCalcInput {
  balance: number;
  workingSharePct: number; // % of total balance allocated to active trading (rest is reserve)
  maxTrades: number;       // number of slots to split working capital across
  riskPct: number;         // risk % per trade of total balance
  stopLossPct: number;
  takeProfitPct: number;
}

export interface BalanceAllocationResult {
  workingCapital: number;
  reserveCapital: number;
  slotBudget: number;
  riskUsdt: number;
  positionNotionalUsdt: number;
  effectiveEntryUsdt: number; // capped by slotBudget so allocation stays disciplined
  coinAmount: number;
  potentialProfitUsdt: number;
  rrRatio: number;
  reservePct: number;
  entryPctOfTotal: number;
}

export function calculateBalanceAllocation(
  input: BalanceCalcInput,
  price: number
): BalanceAllocationResult {
  const balance = Math.max(0, input.balance);
  const workingSharePct = Math.min(100, Math.max(10, input.workingSharePct));
  const maxTrades = Math.max(1, Math.min(10, Math.round(input.maxTrades)));
  const riskPct = Math.max(0.1, Math.min(25, input.riskPct));
  const slPct = Math.max(0.2, Math.min(50, input.stopLossPct));
  const tpPct = Math.max(0.2, Math.min(100, input.takeProfitPct));

  const workingCapital = balance * (workingSharePct / 100);
  const reserveCapital = Math.max(0, balance - workingCapital);
  const slotBudget = workingCapital / maxTrades;

  const riskUsdt = balance * (riskPct / 100);
  const positionNotionalUsdt = riskUsdt / (slPct / 100);
  const effectiveEntryUsdt = Math.min(slotBudget, positionNotionalUsdt);

  const rrRatio = tpPct / slPct;
  const actualRiskUsdt = effectiveEntryUsdt * (slPct / 100);
  const potentialProfitUsdt = effectiveEntryUsdt * (tpPct / 100);
  const coinAmount = price > 0 ? effectiveEntryUsdt / price : 0;

  return {
    workingCapital,
    reserveCapital,
    slotBudget,
    riskUsdt: actualRiskUsdt,
    positionNotionalUsdt,
    effectiveEntryUsdt,
    coinAmount,
    potentialProfitUsdt,
    rrRatio,
    reservePct: 100 - workingSharePct,
    entryPctOfTotal: balance > 0 ? (effectiveEntryUsdt / balance) * 100 : 0,
  };
}
