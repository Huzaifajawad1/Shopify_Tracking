const day = 86_400_000;
const pakistanOffset = 5 * 60 * 60_000;

function pakistanDate(date: Date) {
  return new Date(date.getTime() + pakistanOffset).toISOString().slice(0, 10);
}

export function pakistanReportPeriod(from: string | null, to: string | null, now = new Date()) {
  const end = to ?? pakistanDate(now);
  const start = from ?? pakistanDate(new Date(now.getTime() - 29 * day));
  const parse = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00+05:00`);
    return Number.isFinite(date.getTime()) && pakistanDate(date) === value ? date : null;
  };
  const earliest = parse(start);
  const latest = parse(end);

  if (!earliest || !latest || earliest > latest || latest.getTime() - earliest.getTime() > 365 * day) return null;
  return { from: start, to: end, date: { gte: earliest, lt: new Date(latest.getTime() + day) } };
}
