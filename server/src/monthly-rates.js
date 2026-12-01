export const defaultMonthlyRates = {
  on_river_summer_rate: 1100, on_river_winter_rate: 700,
  off_river_summer_rate: 900, off_river_winter_rate: 600
};

export const pacificDate = (date = new Date()) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(date);

export function monthlySeason(date = pacificDate()) {
  const month = Number(date.slice(5, 7));
  return month >= 5 && month < 11 ? 'summer' : 'winter';
}

export function monthlyElectricity(usage, date = pacificDate()) {
  const electricSeason = monthlySeason(date);
  const electricAllowance = electricSeason === 'summer' ? 75 : 0;
  const electricRate = 0.17;
  const electricCharge = usage == null ? 0
    : Math.round(Math.max(Number(usage) * electricRate - electricAllowance, 0) * 100) / 100;
  return { electricSeason, electricAllowance, electricRate, electricCharge };
}

const rate = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);

export function monthlyRateForDate(reservation, stays = [], rates = defaultMonthlyRates, date = pacificDate()) {
  const ordered = [...stays].sort((a, b) => String(a.arrival_date).localeCompare(String(b.arrival_date)));
  const site = ordered.find(stay => stay.arrival_date <= date && stay.leave_date > date)
    || ordered.find(stay => stay.arrival_date > date) || ordered.at(-1);
  // Cabin agreements need their own seasonal rates, rather than an RV-site default.
  const category = !site || String(site.site_number).toLowerCase() === 'cabin' ? null
    : ['prime_river', 'normal_river'].includes(site.river_category) ? 'on_river' : 'off_river';
  const base = { ...defaultMonthlyRates, ...rates };
  const summerRate = rate(reservation.monthly_summer_rate) ?? rate(reservation.monthly_rent_price)
    ?? (category ? rate(base[`${category}_summer_rate`]) : null);
  const baseWinter = category ? rate(base[`${category}_winter_rate`]) : null;
  const agreedRent = rate(reservation.monthly_rent_price);
  const winterRate = rate(reservation.monthly_winter_rate)
    ?? (baseWinter == null ? agreedRent : Math.min(agreedRent ?? baseWinter, baseWinter));
  const season = monthlySeason(date);
  return { rent: season === 'winter' ? winterRate : summerRate, season, summerRate, winterRate };
}
