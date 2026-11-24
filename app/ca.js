/* California resident income tax (Form 540) for the Trading Tax Calculator, tax years 2025-2026.
   Starts from the federal AGI the federal engine figured, then follows Form 540 / Schedule CA (540) in order:
   Schedule CA adjustments -> CA AGI -> standard or itemized deduction (with the high-income limit) -> tax (Tax Table /
   rate schedule) -> exemption credits (with the AGI limit) -> renter's credit -> Behavioral Health Services Tax ->
   payments -> estimated-tax safe harbor (30% / 40% / 0% / 30% installments).
   California taxes capital gains (including the 60/40 futures split) as ordinary income and has no self-employment tax,
   no QBI deduction, and none of the 2025 federal tips/overtime/senior/car-loan deductions. */
(function (root) {
  const P = (typeof module !== "undefined" && module.exports) ? require("./ca_data.js") : root.CaParams;
  const { CA_DATA, CA_FIXED: F } = P;
  const num = (v) => { const n = typeof v === "string" ? parseFloat(v.replace(/[$,\s]/g, "")) : Number(v); return isFinite(n) ? n : 0; };
  const pos = (v) => Math.max(0, v);
  const fmt = (v) => { const n = Math.round(num(v)); return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US"); };

  function defaults() {
    return { withholding: 0, estimatedPaid: 0, priorOverpayment: 0, renter: false, usTreasuryInterest: 0,
             miscItemized: 0, otherCredits: 0, priorTax: "", priorAgi: "" };
  }

  /* Rate schedule as FTB prints it: base amount for each bracket (rounded to the cent, built up bracket by bracket) plus the
     rate on the amount over the bracket's start. This reproduces every "Enter on line 31" amount in the 2025 and 2026 schedules. */
  const r2 = (x) => Math.round(x * 100 + 1e-7) / 100;
  function bracketTax(ti, bounds) {
    let base = 0, lower = 0;
    for (let i = 0; i < F.rates.length; i++) {
      const upper = i < bounds.length ? bounds[i] : Infinity;
      if (ti <= upper) return base + F.rates[i] * (pos(ti) - lower);
      base = r2(base + F.rates[i] * (upper - lower));
      lower = upper;
    }
    return base;
  }

  /* 2025 California Tax Table (Form 540 booklet p.69-74): taxable income up to $100,000 in $100 rows ($1-$50, $51-$150, ...,
     $99,951-$100,000); tax is figured at the round hundred inside each row ($100, $200, ...; $25.50 and $99,975.50 for the
     two half rows) and rounded to the dollar. Verified against all 3,003 published entries. Above $100,000 the rate schedule
     applies and the result is rounded to the dollar (rate schedule instructions, step 4). Whole dollars throughout. */
  function taxCA(tiRaw, bounds) {
    const ti = Math.round(tiRaw);
    if (ti <= 0) return 0;
    if (ti > 100000) return Math.round(bracketTax(ti, bounds));
    let mid;
    if (ti <= 50) mid = 25.5;
    else if (ti >= 99951) mid = 99975.5;
    else mid = Math.floor((ti - 51) / 100) * 100 + 100;
    return Math.round(bracketTax(mid, bounds));
  }

  /* c: { inp (merged calculator input), year, status, fed: { agi, interest, seTreat, equipment, hsa, totalTax } } */
  function compute(c) {
    const { inp, year, status: st, fed } = c;
    const D = CA_DATA[year];
    if (!D) throw new Error("No California tax data for " + year);
    const C = Object.assign(defaults(), inp.ca || {});
    const lines = [], warnings = [];
    const S = "California (Form 540)";
    const L = (label, value, formula, cite) => { lines.push({ section: S, label, value, formula: formula || "", cite: cite || "" }); return value; };
    const mfs = st === "mfs", jointish = st === "mfj" || st === "qss", hoh = st === "hoh";
    const sched = jointish ? "mfj" : hoh ? "hoh" : "single";
    const thrKey = jointish ? "mfj" : hoh ? "hoh" : "single";
    const IT = inp.itemized;

    // ---------------- Schedule CA (540) Part I: federal AGI -> California AGI
    const fedAgi = fed.agi;
    L("Federal AGI", fedAgi, "from the federal return above", "Form 540 line 13");
    const treasury = Math.min(num(C.usTreasuryInterest), pos(fed.interest));
    if (num(C.usTreasuryInterest) > fed.interest) warnings.push("California: U.S. Treasury interest can't be more than the interest you entered; it was limited to your interest.");
    if (treasury) L("Subtract: U.S. Treasury / savings bond interest", -treasury, "taxed federally, exempt in California", "Schedule CA Part I line 2, column B");
    const hsa = num(fed.hsa);
    if (hsa) L("Add back: HSA deduction", hsa, "California does not recognize health savings accounts", "Schedule CA Part I line 13, column C");
    let sec179 = 0;
    if (fed.seTreat && num(fed.equipment) > F.sec179Limit) {
      const excess = num(fed.equipment) - F.sec179Limit;
      sec179 = excess * 0.8;          // CA allows $25,000 expensing; the rest is 5-year property (20% first-year depreciation, half-year convention)
      L("Add back: equipment over California's $25,000 expensing limit", sec179,
        `${fmt(excess)} over the limit, less 20% first-year depreciation on it (5-year property)`, "RTC §17255; FTB 3885A");
      warnings.push(`California: only $25,000 of equipment can be expensed in one year (vs. the federal §179 limit). The other ${fmt(excess)} is depreciated over 5 years on your California return; this year's add-back is ${fmt(sec179)}. Track the remaining California basis for next year.`);
    }
    const caAgi = fedAgi - treasury + hsa + sec179;
    L("California AGI", caAgi, "federal AGI - subtractions + additions", "Form 540 line 17");

    // ---------------- Deductions (Schedule CA Part II)
    const std = D.standardDeduction[jointish || hoh ? "mfj" : "single"];
    const medical = pos(num(IT.medical) - F.medicalFloor * fedAgi);
    const misc = pos(num(C.miscItemized) - F.miscFloor * fedAgi);
    const itemBefore = medical + num(IT.propertyTax) + num(IT.mortgageInterest) + num(IT.charityCash) + num(IT.other) + misc;
    const thr = D.agiThreshold[thrKey];
    let itemLimit = 0;
    if (fedAgi > thr) {
      const subject = itemBefore - medical;          // worksheet line 2 removes medical, investment interest, casualty, gambling losses
      if (subject > 0) itemLimit = Math.min(F.itemizedPhaseout.maxShare * subject, F.itemizedPhaseout.rate * (fedAgi - thr));
    }
    const itemized = itemBefore - itemLimit;
    const useItem = itemized > std;
    const deduction = useItem ? itemized : std;
    if (useItem) {
      if (medical) L("Medical (over 7.5% of federal AGI)", -medical, "", "Schedule CA Part II line 4");
      if (num(IT.propertyTax)) L("Property tax", -num(IT.propertyTax), "no SALT cap in California; state income tax is not deductible", "Schedule CA Part II line 5");
      if (num(IT.mortgageInterest)) L("Mortgage interest", -num(IT.mortgageInterest), "", "Schedule CA Part II line 8");
      if (num(IT.charityCash)) L("Charity", -num(IT.charityCash), "no 0.5% floor in California", "Schedule CA Part II line 11");
      if (num(IT.other)) L("Other itemized", -num(IT.other), "", "Schedule CA Part II line 16");
      if (misc) L("Job, tax-prep & investment expenses (over 2% of AGI)", -misc, `${fmt(C.miscItemized)} - 2% of federal AGI`, "Schedule CA Part II lines 19-25");
      if (itemLimit) L("High-income limit on itemized deductions", itemLimit, `lesser of 6% of AGI over ${fmt(thr)} or 80% of deductions`, "RTC §17077; Itemized Deductions Worksheet");
      L("California itemized deductions", -deduction, `vs standard ${fmt(std)}`, "Form 540 line 18");
    } else {
      L("California standard deduction", -deduction, itemized > 0 ? `itemizing would give ${fmt(itemized)}` : "", "Form 540 line 18");
    }
    if (D.thresholdsEstimated && fedAgi > thr * 0.97) warnings.push("California: FTB hasn't published the 2026 high-income thresholds for the exemption credits and itemized deductions yet (due late December 2026). The calculator uses the 2025 amounts raised by California's published 3.4% inflation rate.");

    const ti = pos(Math.round(caAgi - deduction));
    L("California taxable income", ti, "California AGI - deduction, whole dollars", "Form 540 line 19");

    // ---------------- Tax
    const bounds = D.brackets[sched];
    const tax = taxCA(ti, bounds);
    L("Tax", tax, ti <= 100000 ? "California Tax Table" : `rate schedule ${sched === "single" ? "X" : sched === "mfj" ? "Y" : "Z"}; gains and futures taxed as ordinary income`, "RTC §17041; Form 540 line 31");

    // ---------------- Exemption credits (line 32) with the AGI limitation worksheet
    const personalN = jointish ? 2 : 1;
    const blindN = (inp.blindSelf ? 1 : 0) + (jointish && inp.blindSpouse ? 1 : 0);
    const seniorN = (inp.age65Self ? 1 : 0) + (jointish && inp.age65Spouse ? 1 : 0);
    const depN = Math.floor(num(inp.kidsUnder17)) + Math.floor(num(inp.otherDependents));
    const persN = personalN + blindN + seniorN;
    const persAmt = persN * D.exemption.personal, depAmt = depN * D.exemption.dependent;
    let e = 0;
    const agiW = Math.round(fedAgi);
    if (agiW > thr) e = Math.ceil((agiW - thr) / (mfs ? F.exemptionPhaseout.perMfs : F.exemptionPhaseout.per)) * F.exemptionPhaseout.reduction;
    const exemptions = pos(persAmt - e * persN) + pos(depAmt - e * depN);
    L("Exemption credits", -Math.min(exemptions, tax),
      `${persN} personal/blind/senior x $${D.exemption.personal}${depN ? ` + ${depN} dependent(s) x $${D.exemption.dependent}` : ""}${e ? `, each reduced $${e} for AGI over ${fmt(thr)}` : ""}`,
      "RTC §17054, §17054.1; Form 540 line 32");
    let net = pos(tax - exemptions);

    // ---------------- Credits
    const renterOk = !!C.renter && caAgi <= D.renter.agiLimit[jointish || hoh ? "joint" : "single"];
    const renter = renterOk ? Math.min(D.renter.credit[jointish || hoh ? "joint" : "single"], net) : 0;
    if (C.renter && !renterOk) warnings.push(`California renter's credit: your California AGI is over the ${fmt(D.renter.agiLimit[jointish || hoh ? "joint" : "single"])} limit, so it doesn't apply.`);
    if (renter) L("Nonrefundable renter's credit", -renter, "rented your main home in California for at least half the year", "RTC §17053.5; Form 540 line 46");
    net -= renter;
    const other = Math.min(num(C.otherCredits), net);
    if (other) L("Other California credits", -other, "", "Form 540 lines 43-45");
    net -= other;

    // ---------------- Other taxes
    const bhst = F.bhst.rate * pos(ti - F.bhst.threshold);
    if (bhst) L("Behavioral Health Services Tax (1% over $1,000,000)", bhst, "", "RTC §17043; Form 540 line 62");
    const totalTax = net + bhst;
    L("Total California tax", totalTax, "", "Form 540 line 64");

    // ---------------- Payments
    const withholding = num(C.withholding);
    const est = num(C.estimatedPaid) + num(C.priorOverpayment);
    const paid = withholding + est;
    if (withholding) L("California tax withheld (W-2 box 17)", withholding, "", "Form 540 line 71");
    if (est) L("California estimated payments", est, "", "Form 540 line 72");
    const balance = totalTax - paid;
    L(balance >= 0 ? "California amount you owe" : "California refund", Math.abs(balance), "total tax - payments", balance >= 0 ? "Form 540 line 100" : "Form 540 line 99");

    // ---------------- Estimated tax (FTB 5805 / 540-ES)
    const priorTax = C.priorTax === "" || C.priorTax == null ? null : num(C.priorTax);
    const priorAgi = C.priorAgi === "" || C.priorAgi == null ? null : num(C.priorAgi);
    const SH = F.safeHarbor;
    const currentOnly = caAgi >= (mfs ? SH.currentOnlyAgi.mfs : SH.currentOnlyAgi.other);
    const priorHigh = priorAgi != null && priorAgi > (mfs ? SH.highIncomeAgi.mfs : SH.highIncomeAgi.other);
    const reqCur = SH.currentYearPct * totalTax;
    const reqPrior = priorTax != null && !currentOnly ? (priorHigh ? SH.highIncomePct : SH.priorYearPct) * priorTax : Infinity;
    const required = Math.min(reqCur, reqPrior);
    let penalty = { likely: false, shortfall: 0, rough: 0 };
    if (totalTax - withholding >= (mfs ? SH.minimumOwed.mfs : SH.minimumOwed.other) && paid < required) {
      const shortfall = required - paid;
      penalty = { likely: true, shortfall, rough: shortfall * num(inp.penaltyRate) * 0.5 };
      warnings.push(`California: you may owe an underpayment penalty. You paid ${fmt(paid)} but the safe-harbor amount is ${fmt(required)}. California's installments are 30% (April), 40% (June), 0% (September) and 30% (January). Rough penalty: ${fmt(penalty.rough)} (form FTB 5805 figures it exactly).`);
    }
    const thisHigh = caAgi > (mfs ? SH.highIncomeAgi.mfs : SH.highIncomeAgi.other);
    const nextSafe = (currentOnly ? SH.currentYearPct : thisHigh ? SH.highIncomePct : SH.priorYearPct) * totalTax;
    const nextDue = pos(nextSafe - withholding);
    const nextInstallments = F.installments.map((p) => p * nextDue);
    if (currentOnly) warnings.push("California: with California AGI of $1,000,000 or more ($500,000 married filing separately), next year's estimated payments must be based on next year's tax, not this year's. The quarterly amounts shown use 90% of this year's tax as a stand-in.");

    if (caAgi > 0 && caAgi < 33000) warnings.push("California: at your income you may qualify for the California Earned Income Tax Credit (and Young Child Tax Credit with a child under 6). These refundable credits aren't calculated here; check ftb.ca.gov/caleitc.");

    return {
      lines, warnings,
      summary: { caAgi, deduction, itemized: useItem, taxableIncome: ti, tax, exemptions: Math.min(exemptions, tax), renter, bhst,
                 totalTax, withholding, payments: paid, balance, penalty, nextSafeHarbor: nextSafe, nextInstallments,
                 highIncomeSafeHarbor: thisHigh, currentOnly, effectiveRate: caAgi > 0 ? totalTax / caAgi : 0 },
    };
  }

  const api = { compute, defaults, taxCA, bracketTax };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.CaliforniaTax = api;
})(typeof window !== "undefined" ? window : globalThis);
