'use client';

import { LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { errorText } from '@/ui/copilot/common';
import { InlineError } from '@/ui/feedback';

interface Limits {
  dailyModelCalls: number | null;
  monthlyModelCalls: number | null;
  dailyTokens: number | null;
  monthlyTokens: number | null;
}
interface Usage {
  day: { calls: number; tokens: number };
  month: { calls: number; tokens: number };
  externalAgent?: { dayCalls: number; monthCalls: number };
}
interface View {
  limits: Limits;
  usage: Usage;
}

const fmt = (n: number) => n.toLocaleString('en-GB');

function Meter({
  label,
  used,
  cap,
  unit,
}: {
  label: string;
  used: number;
  cap: number | null;
  unit: string;
}) {
  const pct = cap === null ? 0 : cap === 0 ? 100 : Math.min(100, Math.round((used / cap) * 100));
  const over = cap !== null && used >= cap;
  return (
    <div className="border-t hairline py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="font-semibold">{label}</p>
        <p className="numeral text-sm">
          {fmt(used)} {unit} used · {cap === null ? 'no cap' : `cap ${fmt(cap)}`}
        </p>
      </div>
      {cap !== null && (
        <div
          className="mt-2 h-2 w-full bg-line"
          role="progressbar"
          aria-label={`${label} usage`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          aria-valuetext={`${pct}% of the cap used${over ? ', cap reached' : ''}`}
        >
          <div className={`h-full ${over ? 'bg-danger' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
        </div>
      )}
      {over && (
        <p className="mt-1 text-sm text-danger">
          Cap reached: new model calls are refused until the window resets.
        </p>
      )}
    </div>
  );
}

const FIELDS: Array<{ key: keyof Limits; label: string }> = [
  { key: 'dailyModelCalls', label: 'Model calls per day' },
  { key: 'monthlyModelCalls', label: 'Model calls per month' },
  { key: 'dailyTokens', label: 'Tokens per day' },
  { key: 'monthlyTokens', label: 'Tokens per month' },
];

export function BudgetManager({ initial, canManage }: { initial: View; canManage: boolean }) {
  const [view, setView] = useState(initial);
  const [values, setValues] = useState<Record<keyof Limits, string>>({
    dailyModelCalls: initial.limits.dailyModelCalls?.toString() ?? '',
    monthlyModelCalls: initial.limits.monthlyModelCalls?.toString() ?? '',
    dailyTokens: initial.limits.dailyTokens?.toString() ?? '',
    monthlyTokens: initial.limits.monthlyTokens?.toString() ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const body: Record<string, number | null> = {};
      for (const f of FIELDS) {
        const raw = values[f.key].trim();
        if (raw === '') {
          body[f.key] = null;
          continue;
        }
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0) {
          setError(`${f.label}: enter a whole number of 0 or more, or leave it empty for no cap.`);
          return;
        }
        body[f.key] = n;
      }
      const next = await api<View>('/budget', { method: 'PUT', body });
      setView(next);
      setSaved(true);
    } catch (e) {
      setError(errorText(e, 'The budget could not be saved.'));
    } finally {
      setBusy(false);
    }
  }

  const { limits, usage } = view;
  return (
    <div className="mt-8 grid gap-10 lg:grid-cols-2">
      <section aria-labelledby="bud-usage">
        <h2 id="bud-usage" className="text-[22px] font-semibold">
          Current usage
        </h2>
        <p className="mt-1 text-sm text-muted">Read from the model usage trail of this workspace.</p>
        <div className="mt-3">
          <Meter label="Today, calls" used={usage.day.calls} cap={limits.dailyModelCalls} unit="calls" />
          <Meter
            label="This month, calls"
            used={usage.month.calls}
            cap={limits.monthlyModelCalls}
            unit="calls"
          />
          <Meter label="Today, tokens" used={usage.day.tokens} cap={limits.dailyTokens} unit="tokens" />
          <Meter
            label="This month, tokens"
            used={usage.month.tokens}
            cap={limits.monthlyTokens}
            unit="tokens"
          />
        </div>
        {usage.externalAgent && (usage.externalAgent.dayCalls > 0 || usage.externalAgent.monthCalls > 0) && (
          <p className="mt-3 text-sm text-muted">
            External agent (not charged to these caps): {fmt(usage.externalAgent.dayCalls)} model tasks today,{' '}
            {fmt(usage.externalAgent.monthCalls)} this month.
          </p>
        )}
      </section>

      <section aria-labelledby="bud-caps">
        <h2 id="bud-caps" className="text-[22px] font-semibold">
          Caps
        </h2>
        <p className="mt-1 text-sm text-muted">
          Leave a field empty for no cap. 0 blocks all calls in that window.
        </p>
        <form
          className="mt-3 grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {FIELDS.map((f) => (
            <div key={f.key}>
              <label className="label" htmlFor={`bud-${f.key}`}>
                {f.label}
              </label>
              <input
                id={`bud-${f.key}`}
                className="field numeral"
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={values[f.key]}
                disabled={!canManage || busy}
                placeholder="No cap"
                onChange={(e) => {
                  setSaved(false);
                  setValues((v) => ({ ...v, [f.key]: e.target.value }));
                }}
              />
            </div>
          ))}
          {error && <InlineError>{error}</InlineError>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className="btn btn-primary" disabled={!canManage || busy}>
              {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Save caps
            </button>
            <p role="status" className="text-sm text-muted">
              {saved ? 'Caps saved.' : ''}
            </p>
          </div>
        </form>
      </section>
    </div>
  );
}
