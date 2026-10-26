// ROI calculators (one per audience). Pure math exported for tests; DOM wiring below.
// Inputs are clamped: counts/money ≥ 0, percentages 0–100, so odd typing never yields NaN or negative "savings".
const pos = (n) => (Number.isFinite(+n) && +n > 0 ? +n : 0);
const pct = (n) => Math.min(100, pos(n));

export function cartAbandonment({ sessions, atcRate, checkoutRate, aov, improvement = 10 }) {
  sessions = pos(sessions); atcRate = pct(atcRate); checkoutRate = pct(checkoutRate); aov = pos(aov); improvement = pct(improvement);
  const carts = sessions * (atcRate / 100);
  const orders = carts * (checkoutRate / 100);
  const abandoned = carts - orders;
  const lost = abandoned * aov;
  const recovered = abandoned * (improvement / 100) * aov;
  return { carts: Math.round(carts), orders: Math.round(orders), abandoned: Math.round(abandoned), monthlyLost: Math.round(lost), monthlyRecovered: Math.round(recovered), yearlyRecovered: Math.round(recovered * 12) };
}

export function saasChurn({ customers, arpa, churnPct, reduceBy = 1 }) {
  customers = pos(customers); arpa = pos(arpa); churnPct = pct(churnPct); reduceBy = pct(reduceBy);
  const lostCustomersYear = customers * (1 - Math.pow(1 - churnPct / 100, 12));
  const ltv = churnPct > 0 ? arpa / (churnPct / 100) : Infinity;
  const newChurn = Math.max(0, churnPct - reduceBy); // can't "reduce" below zero, and never above today's churn
  const savedCustomers = lostCustomersYear - customers * (1 - Math.pow(1 - newChurn / 100, 12));
  return { lostCustomersYear: Math.round(lostCustomersYear), lostMrrYear: Math.round(lostCustomersYear * arpa), ltv: Math.round(ltv), newLtv: newChurn > 0 ? Math.round(arpa / (newChurn / 100)) : Infinity, savedArrYear: Math.round(savedCustomers * arpa * 12) };
}

export function pipelineVelocity({ opps, winRate, dealSize, cycleDays, liftPct = 10 }) {
  opps = pos(opps); winRate = pct(winRate); dealSize = pos(dealSize); cycleDays = pos(cycleDays); liftPct = Math.min(1000, pos(liftPct));
  const v = (o, w, d, c) => (o * (w / 100) * d) / Math.max(1, c);
  const base = v(opps, winRate, dealSize, cycleDays);
  const lifted = v(opps * (1 + liftPct / 100), winRate, dealSize, cycleDays);
  return { perDay: Math.round(base), perMonth: Math.round(base * 30), liftedPerMonth: Math.round(lifted * 30), gainPerMonth: Math.round((lifted - base) * 30) };
}

const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 0 }) : "∞");

if (typeof document !== "undefined") {
  const bind = (id, fn, render) => {
    const f = document.getElementById(id);
    if (!f) return;
    const out = document.getElementById("result");
    const go = () => {
      const vals = Object.fromEntries([...f.querySelectorAll("input")].map((i) => [i.name, parseFloat(i.value) || 0]));
      if (out) out.innerHTML = render(fn(vals));
    };
    f.addEventListener("input", go); f.addEventListener("submit", (e) => { e.preventDefault(); go(); }); go();
  };
  bind("calc-cart", cartAbandonment, (r) => `<div class="result"><div class="big bad">$${fmt(r.monthlyLost)}/mo</div><p>left in ${fmt(r.abandoned)} abandoned carts. Recovering just the improvement you set = <b>$${fmt(r.monthlyRecovered)}/mo</b> ($${fmt(r.yearlyRecovered)}/yr).</p></div>`);
  bind("calc-churn", saasChurn, (r) => `<div class="result"><div class="big bad">$${fmt(r.lostMrrYear)} MRR</div><p>walks out over 12 months (${fmt(r.lostCustomersYear)} customers). LTV today $${fmt(r.ltv)} → $${fmt(r.newLtv)} with lower churn, saving <b>$${fmt(r.savedArrYear)} ARR</b>.</p></div>`);
  bind("calc-velocity", pipelineVelocity, (r) => `<div class="result"><div class="big good">$${fmt(r.perMonth)}/mo</div><p>pipeline velocity ($${fmt(r.perDay)}/day). Converting more demo requests into opportunities by the lift you set adds <b>$${fmt(r.gainPerMonth)}/mo</b>.</p></div>`);
}
