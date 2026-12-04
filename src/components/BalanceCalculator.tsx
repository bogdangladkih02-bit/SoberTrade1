import React from 'react';
import type { BalanceAllocationResult, BalanceCalcInput } from '../types/calculator';

interface BalanceCalculatorProps {
  symbol: string;
  price: number;
  input: BalanceCalcInput;
  allocation: BalanceAllocationResult;
  onChange: (next: BalanceCalcInput) => void;
}

const BALANCE_PRESETS = [500, 1000, 5000, 10000];

export const BalanceCalculator: React.FC<BalanceCalculatorProps> = ({
  symbol,
  price,
  input,
  allocation,
  onChange,
}) => {
  const baseAsset = symbol.split('/')[0] ?? 'BTC';

  const entryPct = Math.min(100, allocation.entryPctOfTotal);
  const remainingWorkingPct = Math.max(
    0,
    input.workingSharePct - entryPct
  );
  const reservePct = Math.max(0, 100 - input.workingSharePct);

  return (
    <div className="space-y-5">
      {/* Inputs */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100 font-display">
              Трейдинг-калькулятор и распределение баланса
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Трезвый расчёт объёма сделки, резерва и лимита убытка для {symbol}
            </p>
          </div>
        </div>

        {/* Deposit + Quick Presets */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="calc-balance" className="text-xs text-slate-300 font-medium">
              Общий баланс (USDT)
            </label>
            <div className="flex items-center gap-1.5">
              {BALANCE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onChange({ ...input, balance: preset })}
                  className={`px-2.5 py-1 text-xs font-mono rounded border transition-colors ${
                    input.balance === preset
                      ? 'bg-teal-500/15 border-teal-400/70 text-teal-200'
                      : 'bg-[#0B0F17] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
          <input
            id="calc-balance"
            type="number"
            min="10"
            step="50"
            value={input.balance}
            onChange={(e) =>
              onChange({ ...input, balance: Math.max(0, Number(e.target.value) || 0) })
            }
            className="w-full px-3.5 py-2.5 text-base font-mono tabular-nums bg-[#0B0F17] border border-slate-700 rounded-xl text-slate-100 focus:outline-none focus:border-teal-400"
          />
        </div>

        {/* Working Share vs Reserve */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300 font-medium">
              Распределение: Рабочий капитал / Резерв
            </span>
            <span className="font-mono tabular-nums text-teal-300">
              {input.workingSharePct}% в работу · {reservePct}% резерв
            </span>
          </div>
          <input
            type="range"
            min="20"
            max="100"
            step="5"
            value={input.workingSharePct}
            onChange={(e) =>
              onChange({ ...input, workingSharePct: Number(e.target.value) })
            }
            className="w-full accent-teal-400 cursor-pointer"
          />
          <div className="flex flex-wrap gap-2">
            {[
              { label: 'Консервативный (40%)', pct: 40 },
              { label: 'Сбалансированный (60%)', pct: 60 },
              { label: 'Активный (80%)', pct: 80 },
            ].map((mode) => (
              <button
                key={mode.pct}
                type="button"
                onClick={() => onChange({ ...input, workingSharePct: mode.pct })}
                className={`px-3 py-1.5 text-xs rounded-lg border transition-colors ${
                  input.workingSharePct === mode.pct
                    ? 'bg-teal-500/15 border-teal-400/70 text-teal-200'
                    : 'bg-[#0B0F17] border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        {/* Risk, Slots, SL, TP */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
          <div>
            <label htmlFor="calc-slots" className="block text-xs text-slate-400 mb-1">
              Слотов (сделок)
            </label>
            <input
              id="calc-slots"
              type="number"
              min="1"
              max="10"
              value={input.maxTrades}
              onChange={(e) =>
                onChange({
                  ...input,
                  maxTrades: Math.min(10, Math.max(1, Number(e.target.value) || 1)),
                })
              }
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-teal-400"
            />
          </div>
          <div>
            <label htmlFor="calc-risk" className="block text-xs text-slate-400 mb-1">
              Риск на сделку (%)
            </label>
            <input
              id="calc-risk"
              type="number"
              min="0.2"
              max="20"
              step="0.5"
              value={input.riskPct}
              onChange={(e) =>
                onChange({
                  ...input,
                  riskPct: Math.min(20, Math.max(0.2, Number(e.target.value) || 1)),
                })
              }
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-teal-400"
            />
          </div>
          <div>
            <label htmlFor="calc-sl" className="block text-xs text-slate-400 mb-1">
              Стоп-лосс (%)
            </label>
            <input
              id="calc-sl"
              type="number"
              min="0.5"
              max="25"
              step="0.5"
              value={input.stopLossPct}
              onChange={(e) =>
                onChange({
                  ...input,
                  stopLossPct: Math.min(25, Math.max(0.5, Number(e.target.value) || 2)),
                })
              }
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-teal-400"
            />
          </div>
          <div>
            <label htmlFor="calc-tp" className="block text-xs text-slate-400 mb-1">
              Тейк-профит (%)
            </label>
            <input
              id="calc-tp"
              type="number"
              min="0.5"
              max="50"
              step="0.5"
              value={input.takeProfitPct}
              onChange={(e) =>
                onChange({
                  ...input,
                  takeProfitPct: Math.min(50, Math.max(0.5, Number(e.target.value) || 4)),
                })
              }
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-teal-400"
            />
          </div>
        </div>
      </section>

      {/* Allocation Breakdown Output */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-5 space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100 font-display">
            Итоговое распределение баланса
          </h3>
          <span className="text-xs font-mono tabular-nums text-teal-300">
            R:R 1 : {allocation.rrRatio.toFixed(2)}
          </span>
        </div>

        {/* Visual Horizontal Allocation Bar */}
        <div className="space-y-2">
          <div className="h-3 w-full rounded-full bg-slate-800 overflow-hidden flex">
            <div
              className="bg-emerald-400 h-full transition-all"
              style={{ width: `${entryPct}%` }}
              title="Текущая сделка"
            />
            <div
              className="bg-teal-600/70 h-full transition-all"
              style={{ width: `${remainingWorkingPct}%` }}
              title="Остальные рабочие слоты"
            />
            <div
              className="bg-slate-600 h-full transition-all"
              style={{ width: `${reservePct}%` }}
              title="Страховой резерв"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
            <span>
              <span className="text-emerald-400 font-medium">Вход:</span>{' '}
              <span className="font-mono tabular-nums text-slate-200">
                {allocation.effectiveEntryUsdt.toFixed(2)} USDT
              </span>
            </span>
            <span>
              <span className="text-teal-300 font-medium">Рабочий капитал:</span>{' '}
              <span className="font-mono tabular-nums text-slate-200">
                {allocation.workingCapital.toFixed(2)} USDT
              </span>
            </span>
            <span>
              <span className="text-slate-300 font-medium">Резерв:</span>{' '}
              <span className="font-mono tabular-nums text-slate-200">
                {allocation.reserveCapital.toFixed(2)} USDT
              </span>
            </span>
          </div>
        </div>

        {/* Key Numbers Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-3 border-t border-slate-800/80">
          <div>
            <div className="text-xs text-slate-400">Сумма в сделку</div>
            <div className="text-base font-mono tabular-nums font-bold text-emerald-400 mt-0.5">
              {allocation.effectiveEntryUsdt.toFixed(2)} USDT
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-0.5">
              {price > 0 ? `${allocation.coinAmount.toFixed(5)} ${baseAsset}` : '—'}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-400">Лимит 1 слота</div>
            <div className="text-base font-mono tabular-nums font-semibold text-slate-100 mt-0.5">
              {allocation.slotBudget.toFixed(2)} USDT
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              1 из {input.maxTrades} слотов
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-400">Риск (SL {input.stopLossPct}%)</div>
            <div className="text-base font-mono tabular-nums font-semibold text-red-400 mt-0.5">
              -{allocation.riskUsdt.toFixed(2)} USDT
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">Макс. просадка</div>
          </div>

          <div>
            <div className="text-xs text-slate-400">Прибыль (TP {input.takeProfitPct}%)</div>
            <div className="text-base font-mono tabular-nums font-semibold text-emerald-400 mt-0.5">
              +{allocation.potentialProfitUsdt.toFixed(2)} USDT
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">При достижении цели</div>
          </div>
        </div>
      </section>
    </div>
  );
};
