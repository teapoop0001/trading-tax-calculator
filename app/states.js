/* State income tax for every state + DC (California has its own full module, app/ca.js), tax years 2025-2026.
   Data: app/states_data.js (generated from the Tax Foundation tables plus later law changes; sources in
   reference/states/STATE_RULES.md). Resident, full-year returns.

   How a state is figured:
     starting point  federal AGI, or federal taxable income for states that build in the federal standard deduction
                     (CO, ID, IA, MT, ND, NM; SC for 2025)
     subtractions    U.S. Treasury interest (every state exempts it), each state's capital-gain rules, federal tax
                     deductions (AL, MO, OR)
     deduction       the state's standard deduction and personal / dependent exemptions (or exemption credits)
     tax             the state's brackets for the filing status; special taxes (MA short-term gains and surtax,
                     MD capital-gains surtax, MN investment-income surtax, VT minimum tax, CT benefit recapture,
                     HI and MT capital-gain rates); optional local income tax rate
   Trading income: futures keep the federal 60/40 split (states follow the federal character of the gain), prop-firm
   payouts are ordinary/business income in every state. Not modeled: itemized deductions on state returns (the
   standard deduction is used), most state credits (earned income, child, property, renter), part-year and
   nonresident returns, and state alternative minimum taxes. Each state's warning list says what applies. */
(function (root) {
  const P = (typeof module !== "undefined" && module.exports) ? require("./states_data.js") : root.StatesParams;
  const SD = P.STATES_DATA;
  const num = (v) => { const n = typeof v === "string" ? parseFloat(v.replace(/[$,\s]/g, "")) : Number(v); return isFinite(n) ? n : 0; };
  const pos = (v) => Math.max(0, v);
  const fmt = (v) => { const n = Math.round(num(v)); return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US"); };
  const pctS = (r) => (Math.round(r * 10000) / 100) + "%";

  function brackets(ti, b) {                       // b = [[lower bound, rate], ...]
    let tax = 0;
    for (let i = 0; i < b.length; i++) {
      const lo = b[i][0], hi = i + 1 < b.length ? b[i + 1][0] : Infinity;
      if (ti > lo) tax += (Math.min(ti, hi) - lo) * b[i][1];
    }
    return tax;
  }
  function topRate(ti, b) { let r = 0; b.forEach((x) => { if (ti > x[0]) r = x[1]; }); return r; }

  function defaults() { return { withholding: 0, estimatedPaid: 0, usTreasuryInterest: 0, localRate: 0, otherCredits: 0 }; }

  // ---------------------------------------------------------------- state-specific rules
  // Each returns adjustments to the generic calculation. g = the running figures; see compute().
  const RULES = {
    al: { // federal income tax is deductible; standard deduction and dependent exemption phase down with AGI (TF notes b, c, uu)
      fedTaxDeduction: 1,
      std(g) { const a = g.agi; if (g.joint) return a <= 25999 ? 8500 : Math.max(5000, 8500 - 175 * Math.ceil((a - 25999) / 500));
               return a <= 25499 ? 3000 : Math.max(2500, 3000 - 25 * Math.ceil((a - 25499) / 500)); },
      dependent(g) { return g.agi <= 50000 ? 1000 : g.agi <= 100000 ? 500 : 300; } },
    ar: { capGainExclusion: 0.5, note: "Arkansas excludes 50% of net capital gains (Ark. Code §26-51-815). A separate low-income tax table applies at net income of $92,300 or less (not modeled; it can only lower the tax)." },
    az: { ltExclusion: 0.25, note: "Arizona subtracts 25% of net long-term capital gains on assets bought after 2011 (A.R.S. §43-1022). Dependent credits are $100 per child under 17 ($25 for older dependents)." },
    ct: { ct: 1, note: "Connecticut phases out its personal exemption, then the 2% bracket, then 'recaptures' the lower brackets so high earners pay the top rate on all income (Conn. Gen. Stat. §12-700). Connecticut's personal tax credits (1-75% for lower incomes) aren't modeled." },
    ga: {},
    hi: { capRate: 0.0725, note: "Hawaii taxes net capital gains at no more than 7.25% (HRS §235-51(f))." },
    il: { exemptCut: { single: 250000, joint: 500000 } },
    ky: { stdNotDoubled: 1 },
    ma: { ma: 1, note: "Massachusetts taxes short-term capital gains at 8.5% and everything else at 5%, plus a 4% surtax on income over the yearly threshold (M.G.L. c.62 §4; Part A / Part C)." },
    md: { mdSurtax: 1, note: "Maryland also has county income taxes of 2.25%-3.30% of Maryland taxable income. Enter your county's rate under Local income tax to include it." },
    mn: { mnStdReduce: 1, niitSurtax: { rate: 0.01, over: 1000000 }, note: "Minnesota's standard deduction is reduced at high incomes, and a 1% surtax applies to net investment income over $1 million (Minn. Stat. §290.033)." },
    mo: { capGainExclusion: 1, fedTaxDeduction: "mo", note: "Missouri doesn't tax capital gains reported on the federal return, from 2025 on (RSMo §143.121; HB 594) - that includes futures gains. Prop-firm payouts are still taxed." },
    mt: { mtCap: 1, note: "Montana taxes net long-term capital gains at 3.0% / 4.1% instead of its ordinary rates." },
    nd: { ltExclusion: 0.4, note: "North Dakota excludes 40% of net long-term capital gains (N.D.C.C. §57-38-01.33)." },
    nj: { nj: 1, note: "New Jersey taxes income in categories: a net loss in one (for example trading losses) can't reduce another (like prop-firm payouts), and capital losses don't carry forward." },
    nm: { flatCapDeduction: 2500, note: "New Mexico lets you deduct $2,500 of net capital gains (the 40% option is only for selling a business, NMSA §7-2-34 as amended by HB 252 of 2024)." },
    ny: { note: "New York City and Yonkers residents also owe local income tax (NYC 3.078%-3.876%); enter it under Local income tax. New York's 'benefit recapture' for incomes over $107,650 isn't modeled, so the tax shown can be a little low at high incomes." },
    oh: { oh: 1, note: "Ohio lets you deduct the first $250,000 of business income ($125,000 married filing separately) and taxes the rest of it at a flat 3% (ORC §5747.01(A)(28), §5747.02(A)(4)). Prop-firm payouts filed on Schedule C count as business income. Many Ohio cities and school districts add their own income tax; enter it under Local income tax." },
    ok: {},
    or: { fedTaxDeduction: "or", creditCut: { single: 100000, joint: 200000 }, note: "Oregon lets you subtract part of the federal income tax you paid (limited, and phased out above $125,000 of AGI; $250,000 joint); the calculator uses the published limit." },
    pa: { pa: 1, note: "Pennsylvania taxes eight classes of income separately at 3.07%: a loss in one class (like trading losses) can't offset another (like prop-firm payouts). There's no standard deduction or exemption. Most Pennsylvania municipalities also levy an earned income tax (often 1%-3.8%); enter it under Local income tax." },
    ri: { riPhaseout: { from: 261000, to: 290800 } },
    sc: { ltExclusion: 0.44, note: "South Carolina deducts 44% of net long-term capital gains (S.C. Code §12-6-1150)." },
    ut: { ut: 1, note: "Utah taxes income at a flat rate, then gives a credit of 6% of the federal standard deduction plus dependent exemptions, phased out above a base amount." },
    vt: { flatCapDeduction: 5000, vtMin: 1, note: "Vermont excludes up to $5,000 of net capital gains (the 40% option needs assets held more than 3 years). With federal AGI over $150,000, Vermont tax is at least 3% of AGI." },
    wi: { ltExclusion: 0.3, wiStd: 1, note: "Wisconsin excludes 30% of net long-term capital gains (Wis. Stat. §71.05(6)(b)9) and phases out its standard deduction as income rises." },
    me: { meStd: 1 },
    nh: { note: "New Hampshire repealed its tax on interest and dividends starting in 2025, so it has no income tax on individuals." },
    tn: {}, tx: {}, fl: {}, nv: {}, sd: {}, wy: {}, ak: {},
    wa: { note: "Washington has no income tax, but taxes long-term capital gains over the yearly standard deduction at 7%, plus 2.9% on taxable gains over $1 million (RCW 82.87). Whether the 60% long-term part of futures gains counts isn't settled by Washington guidance; it's included here to be safe." },
  };

  // ---------------------------------------------------------------- the calculation
  /* c: { inp, year, status, fed: { agi, taxableIncome, deduction, itemized, wages, interest, ordDiv, qualDiv, otherIncome,
           propNet, stNet, ltNet, capOnReturn, netCapGain, incomeTax, dependents } } */
  function compute(c) {
    const { inp, year, status: st, fed } = c;
    const code = inp.stateCode, S = SD[code];
    if (!S) throw new Error("No state data for " + code);
    const Y = S.years[String(year)] || S.years["2026"];
    const R = RULES[code] || {};
    const T = Object.assign(defaults(), inp.st || {});
    const lines = [], warnings = [];
    const SEC = S.name + " (state return)";
    const L = (label, value, formula, cite) => { lines.push({ section: SEC, label, value, formula: formula || "", cite: cite || "" }); return value; };
    const joint = st === "mfj" || st === "qss", hoh = st === "hoh", mfs = st === "mfs";
    const sched = joint || (hoh && code === "nj") ? "mfj" : "single";
    const persons = joint ? 2 : 1, deps = Math.floor(num(inp.kidsUnder17)) + Math.floor(num(inp.otherDependents));
    const g = { agi: fed.agi, joint };
    const paidOut = (totalTax) => {
      const local = pos(num(T.localRate)) * g.localBase;
      if (local) L("Local income tax (your rate)", local, `${pctS(num(T.localRate))} of ${fmt(g.localBase)}`, "city / county / school district");
      const total = totalTax + local;
      L("Total " + S.name + " tax", total, "", "");
      const w = num(T.withholding), e = num(T.estimatedPaid);
      if (w) L("State tax withheld (W-2 box 17)", w, "", "");
      if (e) L("State estimated payments", e, "", "");
      const bal = total - w - e;
      L(bal >= 0 ? S.name + " amount you owe" : S.name + " refund", Math.abs(bal), "total tax - payments", "");
      if (R.note) warnings.push(S.name + ": " + R.note);
      return { lines, warnings, summary: { totalTax: total, balance: bal, payments: w + e, local, taxableIncome: g.ti || 0, effectiveRate: fed.agi > 0 ? total / fed.agi : 0, name: S.name } };
    };
    g.localBase = 0;

    // ---------------- no income tax
    if (Y.type === "none") {
      L(S.name + " has no individual income tax", 0, "", "");
      return paidOut(0);
    }
    // ---------------- Washington: capital gains excise only
    if (Y.type === "wa") {
      const lt = pos(fed.ltNet);
      L("Long-term capital gains (federal)", lt, "includes the 60% long-term part of futures", "RCW 82.87.040");
      const taxable = pos(lt - Y.capStd);
      L("Less standard deduction", -Math.min(lt, Y.capStd), fmt(Y.capStd) + (String(year) === "2026" ? " (2025 amount; 2026 not yet published)" : ""), "RCW 82.87.060");
      const tax = 0.07 * taxable + 0.029 * pos(taxable - 1000000);
      L("Capital gains tax", tax, "7%, plus 2.9% on taxable gains over $1,000,000", "RCW 82.87.040; SB 5813 (2025)");
      g.ti = taxable;
      return paidOut(tax);
    }

    // ---------------- starting point
    let base;
    if (Y.start === "fti") {
      base = L("Federal taxable income", fed.taxableIncome, "this state starts after the federal standard / itemized deduction", "");
    } else if (R.pa || R.nj) {
      base = null;        // class-based states below
    } else {
      base = L("Federal AGI", fed.agi, "starting point", "");
    }
    // class-based income (PA, NJ): losses don't cross classes
    if (R.pa || R.nj) {
      const gains = pos(fed.stNet + fed.ltNet), business = pos(fed.propNet);
      const parts = [["Wages", fed.wages], ["Interest", fed.interest], ["Dividends", fed.ordDiv], ["Net business profit (prop payouts)", business], ["Net gains (trading)", gains], ["Other income", pos(fed.otherIncome)]];
      base = 0;
      parts.forEach((p) => { if (p[1]) { L(p[0], p[1], p[0].indexOf("Net") === 0 ? "a loss in this class counts as $0" : "", R.pa ? "PA-40 classes" : "NJ-1040 categories"); base += p[1]; } });
      if (fed.stNet + fed.ltNet < 0) warnings.push(S.name + ": your trading loss can't reduce your other income on the " + S.name + " return.");
    }
    const tsy = Math.min(pos(num(T.usTreasuryInterest)), pos(fed.interest));
    if (tsy) { L("Subtract: U.S. Treasury interest", -tsy, "exempt from state tax", "31 U.S.C. §3124"); base -= tsy; }

    // ---------------- capital-gain rules
    const lt = pos(fed.ltNet), cap = pos(fed.capOnReturn);
    if (R.capGainExclusion) {
      const x = R.capGainExclusion * cap;
      if (x) { L(`Subtract: ${R.capGainExclusion === 1 ? "all" : pctS(R.capGainExclusion)} of net capital gains`, -x, "", code === "mo" ? "RSMo §143.121" : "Ark. Code §26-51-815"); base -= x; }
    }
    if (R.ltExclusion) {
      const x = R.ltExclusion * Math.min(lt, cap);
      if (x) { L(`Subtract: ${pctS(R.ltExclusion)} of net long-term capital gains`, -x, "futures count 60% long-term", ""); base -= x; }
    }
    if (R.flatCapDeduction) {
      const x = Math.min(R.flatCapDeduction, cap);
      if (x) { L(`Subtract: capital gains deduction (up to ${fmt(R.flatCapDeduction)})`, -x, "", ""); base -= x; }
    }
    // ---------------- federal income tax deduction (AL full; MO and OR limited)
    if (R.fedTaxDeduction) {
      let x = pos(fed.incomeTax);
      if (R.fedTaxDeduction === "mo") {
        const a = fed.agi, pctAllowed = a <= 25000 ? 0.35 : a <= 50000 ? 0.25 : a <= 100000 ? 0.15 : a <= 125000 ? 0.05 : 0;
        x = Math.min(x * pctAllowed, joint ? 10000 : 5000);
      } else if (R.fedTaxDeduction === "or") {
        const lim = String(year) === "2025" ? 8500 : 8750, a = fed.agi, start = joint ? 250000 : 125000, end = joint ? 290000 : 145000;
        x = a >= end ? 0 : Math.min(x, a <= start ? lim : lim * (end - a) / (end - start));
      }
      if (x) { L("Subtract: federal income tax", -x, R.fedTaxDeduction === 1 ? "Alabama allows the federal income tax you paid" : "limited by income", code === "al" ? "Ala. Code §40-18-15" : code === "mo" ? "RSMo §143.171" : "ORS 316.680"); base -= x; }
    }

    // ---------------- standard deduction and exemptions
    let ded = 0;
    if (Y.std && !R.pa && !R.nj) {
      let std = R.std ? R.std(g) : Y.std[sched] != null ? Y.std[sched] : Y.std.single;
      if (R.stdNotDoubled && joint) std = Y.std.single;
      if (R.mnStdReduce) {
        const t1 = mfs ? 122200 : 244400, t2 = mfs ? 168900 : 337800, a = fed.agi;
        const red = Math.min(0.03 * pos(Math.min(a, t2) - t1) + 0.10 * pos(a - t2), 0.8 * std);
        std -= red;
      }
      if (R.wiStd) {                                   // Wisconsin: sliding scale, zero by $136,453 single / $159,690 joint (2026)
        const lo = joint ? 29039 : 20119, hi = joint ? 159690 : 136453, a = fed.agi;
        std = a <= lo ? std : a >= hi ? 0 : std * (hi - a) / (hi - lo);
      }
      if (R.meStd) {                                   // Maine: standard deduction phases out over $100,000 single / $200,050 joint
        const lo = joint ? 200050 : 100000, span = joint ? 150000 : 75000, a = fed.agi;
        std = a <= lo ? std : Math.max(0, std * (1 - (a - lo) / span));
      }
      if (R.riPhaseout) { const a = fed.agi, f = a <= R.riPhaseout.from ? 1 : a >= R.riPhaseout.to ? 0 : (R.riPhaseout.to - a) / (R.riPhaseout.to - R.riPhaseout.from); std *= f; g.riF = f; }
      ded += std;
      L(S.name + " standard deduction", -std, fed.itemized ? "you itemize federally; itemizing on the state return isn't modeled" : "", "");
    }
    if (Y.type === "sc2026") {                         // South Carolina Income Adjusted Deduction, Act 110 (2026)
      const amt = joint ? 30000 : hoh ? 22500 : 15000, over = joint ? 80000 : hoh ? 60000 : 40000, den = joint ? 110000 : hoh ? 82500 : 55000;
      const f = Math.min(1, pos(fed.agi - over) / den), sciad = amt * (1 - f);
      ded += sciad;
      L("South Carolina Income Adjusted Deduction (SCIAD)", -sciad, `${fmt(amt)}${f > 0 ? `, reduced ${Math.round(f * 100)}% for federal AGI over ${fmt(over)}` : ""}`, "S.C. Code §12-6-1140(15); Act 110 of 2026");
    }
    let exCredit = 0;
    if (Y.exempt && !R.ut) {
      let pers = joint ? Y.exempt.mfj : Y.exempt.single, dep = (R.dependent ? R.dependent(g) : Y.exempt.dependent) * deps;
      if (R.exemptCut && fed.agi > (joint ? R.exemptCut.joint : R.exemptCut.single)) { pers = 0; dep = 0; }
      if (R.oh) { const a = fed.agi, per = a <= 40000 ? 2400 : a <= 80000 ? 2150 : a < 500000 ? 1900 : 0; pers = per * persons; dep = per * deps; }
      if (code === "md") { const a = fed.agi, lo = joint ? 150000 : 100000, hi = joint ? 200000 : 150000, f = a <= lo ? 1 : a >= hi ? 0 : 0.5; pers *= f; dep *= f; }
      if (R.creditCut && fed.agi > (joint ? R.creditCut.joint : R.creditCut.single)) { pers = 0; }
      if (code === "ct") { const lo = joint ? 48000 : 30000; pers = pos(pers - 1000 * Math.ceil(pos(fed.agi - lo) / 1000)); }
      if (g.riF != null) { pers *= g.riF; dep *= g.riF; }
      if (code === "az") { dep = 0; exCredit += 100 * Math.floor(num(inp.kidsUnder17)) + 25 * Math.floor(num(inp.otherDependents)); }
      if (Y.exempt.credit) { exCredit += pers + dep; }
      else if (pers + dep) { ded += pers + dep; L("Personal & dependent exemptions", -(pers + dep), `${persons} personal${deps ? ` + ${deps} dependent` : ""}`, ""); }
    }
    let ti = pos(Math.round(base - ded));
    g.ti = ti; g.localBase = ti;
    L(S.name + " taxable income", ti, "", "");

    // ---------------- tax
    const B = Y[sched] || Y.single;
    let tax;
    if (R.ma) {                                        // Part A short-term gains 8.5%, the rest 5%, 4% surtax over the threshold
      const stg = pos(fed.stNet + Math.min(0, fed.ltNet)), partA = Math.min(stg, ti);
      const surThr = String(year) === "2025" ? 1083150 : 1107750;
      tax = 0.085 * partA + 0.05 * (ti - partA) + 0.04 * pos(ti - surThr);
      L("Tax", tax, `8.5% on ${fmt(partA)} of short-term gains, 5% on the rest${ti > surThr ? `, + 4% over ${fmt(surThr)}` : ""}`, "M.G.L. c.62 §4; §4 surtax (Art. XLIV)");
    } else if (R.mtCap) {                              // Montana: long-term gains at 3.0% / 4.1%
      const ltg = Math.min(pos(Math.min(lt, cap)), ti), ord = ti - ltg, brk = B.length > 1 ? B[1][0] : Infinity;
      tax = brackets(ord, B) + 0.03 * pos(Math.min(ti, brk) - ord) + 0.041 * pos(ti - Math.max(ord, brk));
      L("Tax", tax, `ordinary income at ${S.name} rates; ${fmt(ltg)} of long-term gains at 3.0% / 4.1%`, "MCA §15-30-2103");
    } else {
      tax = brackets(ti, B);
      if (R.capRate) {                                 // Hawaii: capital gains taxed at no more than 7.25%
        const cg = Math.min(pos(Math.min(lt, cap)), ti);
        const alt = brackets(ti - cg, B) + R.capRate * cg;
        if (alt < tax) tax = alt;
      }
      if (R.ct) {                                      // Connecticut: 2% bracket phase-out and benefit recapture (TF note p)
        const a = fed.agi;
        if (joint) {
          const lost = Math.min(20000, 2000 * Math.ceil(pos(a - 100500) / 5000));
          tax += 0.025 * lost;
          tax += Math.min(500, 50 * Math.ceil(pos(a - 210000) / 10000)) + Math.min(5400, 180 * Math.ceil(pos(Math.min(a, 1000000) - 400000) / 10000)) + Math.min(900, 100 * Math.ceil(pos(a - 1000000) / 10000));
        } else {
          const lost = Math.min(10000, 1000 * Math.ceil(pos(a - 56500) / 5000));
          tax += 0.025 * lost;
          tax += Math.min(250, 25 * Math.ceil(pos(a - 105000) / 5000)) + Math.min(2700, 90 * Math.ceil(pos(Math.min(a, 500000) - 200000) / 5000)) + Math.min(450, 50 * Math.ceil(pos(a - 500000) / 5000));
        }
      }
      if (Y.type === "sc2026") tax = ti < 30000 ? 0.0199 * ti : 0.0521 * ti - 966;
      L("Tax", tax, Y.type === "flat" ? `${pctS(B[0][1])} flat` : `${S.name} brackets (${joint ? "joint" : sched === "mfj" ? "head of household uses the joint table" : "single"}); top rate reached ${pctS(topRate(ti, B))}`, "");
    }
    if (R.oh && fed.propNet > 0) {                     // Ohio business income deduction: first $250,000 deducted, rest at a flat 3%
      const bi = pos(fed.propNet), bid = Math.min(bi, mfs ? 125000 : 250000), rest = bi - bid;
      const without = brackets(pos(ti - bi), B), saved = tax - without;
      const ohTax = without + 0.03 * Math.min(rest, ti);
      if (ohTax < tax) { L("Ohio business income deduction", -(tax - ohTax), `first ${fmt(bid)} of business income deducted${rest ? `, ${fmt(rest)} at 3%` : ""}`, "ORC §5747.01(A)(28)"); tax = ohTax; }
      void saved;
    }
    if (R.ut) {                                        // Utah taxpayer tax credit: 6% of (federal std/itemized + dependents), phased out
      const fstd = fed.deduction, depEx = (Y.exempt ? Y.exempt.dependent : 0) * deps;
      const base6 = 0.06 * (fstd + depEx);
      const thr = String(year) === "2025" ? (joint ? 36426 : 18213) : (joint ? 37372 : 18686);
      const cr = pos(base6 - 0.013 * pos(fed.agi - thr));
      if (cr) { L("Utah taxpayer tax credit", -Math.min(cr, tax), "6% of the federal deduction + dependents, less 1.3% of income over " + fmt(thr), "Utah Code §59-10-1018"); tax = pos(tax - cr); }
      if (String(year) === "2026") warnings.push("Utah: the 2026 credit phase-out base is estimated from 2025 plus inflation; Utah publishes it with the 2026 forms.");
    }
    if (exCredit) { const x = Math.min(exCredit, tax); L("Exemption / dependent credits", -x, "", ""); tax -= x; }
    if (R.mdSurtax && fed.agi > 350000 && cap > 0) { const x = 0.02 * cap; L("Maryland capital gains surtax (2%)", x, "federal AGI over $350,000", "Md. Tax-Gen. §10-105(a)(3) (2025)"); tax += x; }
    if (R.niitSurtax) { const nii = pos(cap + fed.interest + fed.ordDiv); const x = R.niitSurtax.rate * pos(nii - R.niitSurtax.over); if (x) { L("Investment income surtax (1% over $1 million)", x, "", "Minn. Stat. §290.033"); tax += x; } }
    if (R.vtMin && fed.agi > 150000) { const m = 0.03 * fed.agi; if (m > tax) { L("Vermont minimum tax (3% of federal AGI)", m - tax, "AGI over $150,000", "32 V.S.A. §5822(a)(6)"); tax = m; } }
    const oc = Math.min(pos(num(T.otherCredits)), pos(tax));
    if (oc) { L("Other state credits", -oc, "", ""); tax -= oc; }
    if (hoh && code !== "nj") warnings.push(`${S.name}: head of household uses the single brackets here; many states give head of household wider brackets, so the real tax can be a little lower.`);
    if (mfs) warnings.push(`${S.name}: married filing separately uses the single brackets here; check your state's separate-return table.`);
    if (fed.itemized && Y.std) warnings.push(`${S.name}: you itemize on your federal return. Some states let you itemize too; this estimate uses the state standard deduction.`);
    if (String(year) === "2026" && /(^|,)(ar|ca|ct|id|ma|me|nd|ok|vt|ut)(,|$)/.test("," + code + ",")) warnings.push(`${S.name}: some 2026 inflation adjustments weren't published when these tables were made, so the 2025 amounts are used where needed.`);
    return paidOut(pos(tax));
  }

  const NAMES = Object.keys(SD).map((k) => [k, SD[k].name]).concat([["ca", "California"]]).sort((a, b) => a[1].localeCompare(b[1]));
  const api = { compute, defaults, brackets, NAMES, DATA: SD };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.StateTax = api;
})(typeof window !== "undefined" ? window : globalThis);
