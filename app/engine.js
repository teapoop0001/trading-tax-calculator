/* Trading Tax Calculator - calculation engine (federal individual income tax, tax years 2025-2026).
   Pure functions: compute(input) -> result. No UI code here, so the same engine is used by the app and the tests.
   Follows the IRS forms in order: Schedule C -> Schedule SE -> Form 6781/Schedule D -> AGI -> deductions
   (standard/itemized, Schedule 1-A) -> QBI (Form 8995/8995-A) -> taxable income -> tax (Tax Table / Qualified
   Dividends and Capital Gain Tax Worksheet) -> credits -> Form 8959 / Form 8960 -> payments -> safe harbor. */
(function (root) {
  const P = (typeof module !== "undefined" && module.exports) ? require("./tax_data.js") : root.TaxParams;
  const { TAX_DATA, FIXED, PRIOR_YEARS } = P;

  const num = (v) => { const n = typeof v === "string" ? parseFloat(v.replace(/[$,\s]/g, "")) : Number(v); return isFinite(n) ? n : 0; };
  const pos = (v) => Math.max(0, v);
  const sum = (a) => a.reduce((s, x) => s + num(x), 0);

  function defaults() {
    return {
      year: 2026, status: "single",
      age65Self: false, age65Spouse: false, blindSelf: false, blindSpouse: false,
      kidsUnder17: 0, otherDependents: 0,
      prop: { treatment: "se", sstb: true, homeOfficeSqFt: 0,
              firms: [{ name: "", payouts: 0 }],
              log: [],              // payout log: [{ date: "YYYY-MM-DD", firm, amount, note }]
              expenseLog: [],       // expense log: [{ date, category (a prop.expenses key), vendor, amount, note }]
              expenses: { evaluations: 0, resets: 0, platformData: 0, software: 0, equipment: 0, internetPhone: 0, education: 0, other: 0 } },
      otherSE: { income: 0, expenses: 0, sstb: false },
      trading: { futures1256: 0, shortTerm: 0, longTerm: 0, stCarryover: 0, ltCarryover: 0,
                 tts: false, ttsExpenses: 0, mtm475: false, securitiesMtmNet: 0,
                 imports: [],
                 // §1256 loss carryback election (IRC §1212(c)); years[0] = 3 years before the tax year, years[2] = last year
                 carryback: { elect: false, years: [0, 1, 2].map(() => ({ net1256: "", schD16: "", schD15: "", taxableIncome: "", qualifiedDividends: "" })) } },      // 1099-B imports: [{ id, name, fileName, year, account, include, summary }] (app/ledger.js)
      income: { wages: 0, ssWages: "", medicareWages: "", withholding: 0, interest: 0, ordinaryDividends: 0,
                qualifiedDividends: 0, otherIncome: 0, tips: 0, overtime: 0, carLoanInterest: 0 },
      ageGroup: "",             // "" under 50, "50" = 50-59 or 64+, "6063" = 60-63 (retirement catch-up contributions)
      adjustments: { seHealthInsurance: 0, retirement: 0, w2Deferrals: 0, ira: 0, coveredByPlan: false, spouseCovered: false, hsa: 0, studentLoanInterest: 0, other: 0 },
      itemized: { mode: "auto", stateLocalIncomeTax: 0, propertyTax: 0, mortgageInterest: 0, charityCash: 0,
                  medical: 0, other: 0 },
      credits: { other: 0 },
      payments: { estimatedPaid: 0, priorOverpayment: 0, otherWithholding: 0 },
      prior: { totalTax: "", agi: "" },
      qbiLossCarryforward: 0,
      stateCode: "ca",          // "ca" = full California return (app/ca.js); any other two-letter code = that state (app/states.js); "other" = rough rate; "none"
      st: { withholding: 0, estimatedPaid: 0, usTreasuryInterest: 0, localRate: 0, otherCredits: 0 },   // any state other than California
      ca: { withholding: 0, estimatedPaid: 0, priorOverpayment: 0, renter: false, usTreasuryInterest: 0, miscItemized: 0,
            otherCredits: 0, priorTax: "", priorAgi: "" },
      stateRate: 0,
      penaltyRate: 0.07,
    };
  }

  function merge(base, over) {
    if (over == null || typeof over !== "object" || Array.isArray(over)) return over === undefined ? base : over;
    const out = Array.isArray(base) ? base.slice() : { ...base };
    for (const k of Object.keys(over)) out[k] = (base && typeof base[k] === "object" && !Array.isArray(base[k])) ? merge(base[k], over[k]) : over[k];
    return out;
  }

  // ---------------------------------------------------------------- tax on ordinary income
  function bracketTax(ti, bounds) {
    let tax = 0, lower = 0;
    for (let i = 0; i < FIXED.rates.length; i++) {
      const upper = i < bounds.length ? bounds[i] : Infinity;
      if (ti > lower) tax += (Math.min(ti, upper) - lower) * FIXED.rates[i];
      lower = upper;
    }
    return tax;
  }

  /* IRS Tax Table for taxable income under $100,000: tax figured on the midpoint of each band, rounded to whole dollars
     (bands: 0-5, 5-15, 15-25, then $25 wide to $3,000, then $50 wide). At $100,000+ the Tax Computation Worksheet
     gives the exact bracket formula. Source: Form 1040 instructions, Tax Table. */
  function taxOrdinary(ti, bounds) {
    if (ti <= 0) return 0;
    if (ti >= 100000) return bracketTax(ti, bounds);
    let mid;
    if (ti < 5) return 0;
    else if (ti < 15) mid = 10;
    else if (ti < 25) mid = 20;
    else if (ti < 3000) mid = Math.floor((ti - 25) / 25) * 25 + 25 + 12.5;
    else mid = Math.floor(ti / 50) * 50 + 25;
    return Math.round(bracketTax(mid, bounds));
  }

  // Qualified Dividends and Capital Gain Tax Worksheet (Form 1040 instructions), lines 1-25
  function qdcgTax(ti, qualDiv, netCapGain, bounds, cg) {
    const L1 = ti, L2 = qualDiv, L3 = netCapGain, L4 = L2 + L3, L5 = pos(L1 - L4);
    const L6 = cg[0], L7 = Math.min(L1, L6), L8 = Math.min(L5, L7), L9 = L7 - L8;
    const L10 = Math.min(L1, L4), L11 = L9, L12 = L10 - L11;
    const L13 = cg[1], L14 = Math.min(L1, L13), L15 = L5 + L9, L16 = pos(L14 - L15), L17 = Math.min(L12, L16);
    const L18 = L17 * 0.15, L19 = L9 + L17, L20 = L10 - L19, L21 = L20 * 0.20;
    const L22 = taxOrdinary(L5, bounds), L23 = L18 + L21 + L22, L24 = taxOrdinary(L1, bounds), L25 = Math.min(L23, L24);
    return { tax: L25, at0: L9, at15: L17, at20: L20, ordinaryPortion: L5 };
  }

  // ---------------------------------------------------------------- main
  /* compute(): one pass, plus a second pass when a §1256 loss is carried back. The carryback amount depends on the
     loss year's capital-loss carryover figured as if nothing were carried back (Form 6781 box D), so the first pass
     supplies it and the second pass enters the amount actually absorbed on Form 6781 line 6. */
  function compute(raw) {
    const base = computeCore(raw, null);
    const cbIn = base.input.trading.carryback || {};
    const elig = base.summary.carrybackEligible;
    if (!(elig > 0)) return base;
    if (!cbIn.elect) {
      base.warnings.push(`You have a net futures (§1256) loss of ${fmt(elig)} beyond the $${(base.input.status === "mfs" ? 1500 : 3000).toLocaleString()} you can deduct this year. You can elect to carry it back 3 years against futures gains from those years and get a refund (Form 6781 box D, then Form 1045 or 1040-X). Tick "carry my futures loss back" to see the estimate.`);
      return base;
    }
    const plan = planCarryback(elig, cbIn.years || [], base.year, base.input.status);
    if (!(plan.absorbed > 0)) {
      base.summary.carryback = plan;
      base.warnings.push("The futures loss carryback is on, but the earlier years you entered show no net futures gain (Form 6781) and Schedule D gain to absorb it, so nothing was carried back.");
      return base;
    }
    const r = computeCore(raw, plan);
    r.summary.carryback = plan;
    return r;
  }

  // IRC §1212(c)(2)-(3), (5); Form 6781 box D instructions: earliest year first, each year limited to the smaller of that
  // year's net §1256 gain and its Schedule D line 16 gain. Refund estimate = that year's income tax before - after.
  function planCarryback(eligible, years, lossYear, status) {
    const tbl = status === "qss" ? "mfj" : status;
    let remaining = eligible, absorbed = 0, refund = 0;
    const out = [0, 1, 2].map((i) => {
      const y = lossYear - 3 + i, row = years[i] || {};
      const net1256 = num(row.net1256), d16 = num(row.schD16), d15 = num(row.schD15);
      const limit = pos(Math.min(net1256, d16));
      const a = Math.min(remaining, limit);
      remaining -= a; absorbed += a;
      let est = null;
      const D = PRIOR_YEARS[y] || TAX_DATA[y];
      if (a > 0 && D && row.taxableIncome !== "" && row.taxableIncome != null) {
        const ti = num(row.taxableIncome), qd = num(row.qualifiedDividends);
        const taxFor = (t, ncg) => (qd > 0 || ncg > 0) ? qdcgTax(t, qd, ncg, D.brackets[tbl], D.capGains[tbl]).tax : taxOrdinary(t, D.brackets[tbl]);
        const ncg0 = d15 > 0 && d16 > 0 ? Math.min(d15, d16) : 0;
        const lt1 = d15 - FIXED.sec1256.longTerm * a, d16b = d16 - a;
        const ncg1 = lt1 > 0 && d16b > 0 ? Math.min(lt1, d16b) : 0;
        const before = taxFor(ti, ncg0), after = taxFor(pos(ti - a), ncg1);
        est = pos(before - after);
        refund += est;
      }
      return { year: y, limit, absorbed: a, refund: est };
    });
    return { eligible, absorbed, unused: eligible - absorbed, years: out, refund };
  }

  function computeCore(raw, cb) {
    const saved = merge(defaults(), raw || {});
    // payout log, expense log and 1099-B imports (app/ledger.js) are folded into the totals below; `saved` is returned untouched
    const LG = (typeof module !== "undefined" && module.exports) ? require("./ledger.js") : root.Ledger;
    const led = LG ? LG.apply(saved) : { input: saved, lines: [], warnings: [], info: null };
    const inp = led.input;
    const year = Number(inp.year);
    const D = TAX_DATA[year];
    if (!D) throw new Error("No tax data for " + year);
    const st = inp.status;
    const tbl = st === "qss" ? "mfj" : st;               // qualifying surviving spouse uses joint tables
    const joint = st === "mfj";
    const mfs = st === "mfs";
    const marriedForAged = st === "mfj" || st === "mfs" || st === "qss";
    const bounds = D.brackets[tbl];
    const lines = led.lines.slice(), warnings = led.warnings.slice();
    const L = (section, label, value, formula, cite) => { lines.push({ section, label, value, formula: formula || "", cite: cite || "" }); return value; };
    const I = inp.income, T = inp.trading, A = inp.adjustments, IT = inp.itemized, PR = inp.prop;

    // ---------------- 1. Prop firm (Schedule C)
    const firms = (PR.firms || []).filter((f) => num(f.payouts) !== 0 || (f.name || "").trim());
    const grossProp = sum(firms.map((f) => f.payouts));
    const ex = PR.expenses || {};
    const expenseItems = [["Evaluation / challenge fees", ex.evaluations], ["Resets & activation fees", ex.resets],
      ["Platform & market data fees", ex.platformData], ["Software, indicators, journals", ex.software],
      ["Computer & equipment (expensed)", ex.equipment], ["Internet & phone (business share)", ex.internetPhone],
      ["Education, courses, coaching", ex.education], ["Other business expenses", ex.other]];
    const propExpenses = sum(expenseItems.map((e) => e[1]));
    const seTreat = PR.treatment !== "other";
    let homeOffice = 0, propNet = 0;
    L("Prop firm (Schedule C)", "Payouts received", grossProp, firms.map((f) => `${f.name || "firm"}: $${num(f.payouts).toLocaleString()}`).join("; "), "IRC §61(a)");
    if (seTreat) {
      expenseItems.forEach(([k, v]) => { if (num(v)) L("Prop firm (Schedule C)", k, -num(v), "", "IRC §162(a)"); });
      const tentative = grossProp - propExpenses;
      homeOffice = Math.min(Math.min(num(PR.homeOfficeSqFt), FIXED.homeOfficeSimplified.maxSqFt) * FIXED.homeOfficeSimplified.rate, pos(tentative));
      if (homeOffice) L("Prop firm (Schedule C)", "Home office (simplified method)", -homeOffice,
        `min(${num(PR.homeOfficeSqFt)} sq ft, 300) x $5, limited to profit before it`, "IRC §280A(c); Rev. Proc. 2013-13");
      propNet = tentative - homeOffice;
      L("Prop firm (Schedule C)", "Net profit (or loss) from prop trading", propNet, "payouts - expenses", "Schedule C line 31");
      if (propNet < 0) warnings.push("Your prop-firm expenses exceed payouts, creating a business loss. That loss can offset other income, but if the activity has rarely made a profit the IRS can treat it as a hobby (IRC §183), which disallows the loss. Keep records showing you trade to make a profit.");
      if (grossProp === 0 && propExpenses > 0) warnings.push("Expenses with no payouts yet: if you have never received a payout, a CPA may treat these as start-up costs (IRC §195) rather than current deductions.");
    } else {
      if (propExpenses > 0) warnings.push("With payouts reported as 'other income' (not a business), the expenses you entered are NOT deductible. Treating prop trading as a business (Schedule C) usually lets you deduct them, but adds self-employment tax.");
      L("Prop firm (Schedule C)", "Reported as other income (Schedule 1, line 8z)", grossProp, "no business expenses, no self-employment tax", "IRC §61");
    }

    // ---------------- 2. Other self-employment
    const otherSENet = num(inp.otherSE.income) - num(inp.otherSE.expenses);
    if (num(inp.otherSE.income) || num(inp.otherSE.expenses)) L("Other self-employment", "Net profit from other 1099 work", otherSENet, "income - expenses", "Schedule C");

    // ---------------- 3. Trader tax status / mark-to-market
    const tts = !!T.tts;
    const mtm = tts && !!T.mtm475;
    if (T.mtm475 && !tts) warnings.push("The §475(f) mark-to-market election requires qualifying as a trader (trader tax status). It was ignored because 'trader tax status' is not checked.");
    if (!tts && num(T.ttsExpenses)) warnings.push("Expenses for trading your own account are only deductible if you qualify for trader tax status; as an investor they are not deductible (IRC §67(g)). They were ignored.");
    const ttsSchedC = tts ? -num(T.ttsExpenses) : 0;
    const mtmOrdinary = mtm ? num(T.securitiesMtmNet) : 0;
    if (tts && num(T.ttsExpenses)) L("Own-account trading business", "Trading business expenses (trader tax status)", ttsSchedC, "deductible on Schedule C; not subject to SE tax", "IRC §162; IRS Topic 429");
    if (mtm) L("Own-account trading business", "Securities trading net (mark-to-market, ordinary)", mtmOrdinary, "ordinary gain/loss on Form 4797; no $3,000 loss limit, no wash sales", "IRC §475(f)(1)");

    // ---------------- 4. Self-employment tax (Schedule SE)
    const seIncome = (seTreat ? propNet : 0) + otherSENet;
    let nese = seIncome > 0 ? seIncome * FIXED.seRate.netEarningsFactor : 0;
    if (nese < FIXED.seRate.minimum) nese = 0;
    const wages = num(I.wages);
    const ssWages = I.ssWages === "" || I.ssWages == null ? wages : num(I.ssWages);
    const medWages = I.medicareWages === "" || I.medicareWages == null ? wages : num(I.medicareWages);
    const ssRoom = pos(D.ssWageBase - ssWages);
    const ssTax = FIXED.seRate.ss * Math.min(nese, ssRoom);
    const medTax = FIXED.seRate.medicare * nese;
    const seTax = ssTax + medTax;
    const halfSE = seTax / 2;
    // rate on the next dollar of profit (15.3% below the SS wage base, 2.9% above it) and share of profit actually paid
    const seRateNow = nese > 0 ? (nese < ssRoom ? FIXED.seRate.ss : 0) + FIXED.seRate.medicare : 0;
    const seRateEff = seIncome > 0 ? seTax / seIncome : 0;
    if (seIncome) {
      L("Self-employment tax (Schedule SE)", "Net earnings from self-employment", nese, `${fmt(seIncome)} x 92.35% (zero if under $400)`, "IRC §1402(a)(12), §6017");
      L("Self-employment tax (Schedule SE)", "Social Security part (12.4%)", ssTax, `12.4% x min(net earnings, $${D.ssWageBase.toLocaleString()} wage base - W-2 SS wages ${fmt(ssWages)})`, "IRC §1401(a)");
      L("Self-employment tax (Schedule SE)", "Medicare part (2.9%)", medTax, "2.9% x net earnings", "IRC §1401(b)(1)");
      L("Self-employment tax (Schedule SE)", "Self-employment tax", seTax, seTax ? `rate ${(seRateNow * 100).toFixed(1)}% on net earnings now; ${(seRateEff * 100).toFixed(1)}% of your ${fmt(seIncome)} profit overall` : "", "Schedule SE line 12");
    }

    // ---------------- 5. Capital gains (Form 6781 / Schedule D)
    const fBefore = num(T.futures1256);
    const cbAmt = cb ? cb.absorbed : 0;                  // Form 6781 line 6: loss carried back (removed from this year)
    const f = fBefore + cbAmt;
    const f40 = f * FIXED.sec1256.shortTerm, f60 = f * FIXED.sec1256.longTerm;
    const stNet = num(T.shortTerm) + f40 - num(T.stCarryover);
    const ltNet = num(T.longTerm) + f60 - num(T.ltCarryover);
    const capTotal = stNet + ltNet;
    const capLimit = mfs ? FIXED.capLossLimit.mfs : FIXED.capLossLimit.other;
    const capOnReturn = capTotal >= 0 ? capTotal : -Math.min(-capTotal, capLimit);
    const netCapGain = ltNet > 0 && capTotal > 0 ? Math.min(ltNet, capTotal) : 0;
    if (cbAmt) {
      L("Trading gains (Form 6781 / Schedule D)", "Futures & other §1256 contracts before carryback", fBefore, "1099-B box 11 aggregate profit or loss", "IRC §1256(a)");
      L("Trading gains (Form 6781 / Schedule D)", "Loss carried back to earlier years", cbAmt,
        cb.years.filter((x) => x.absorbed).map((x) => `${x.year}: ${fmt(x.absorbed)}`).join("; ") + " (Form 6781 box D)", "IRC §1212(c); Form 6781 line 6");
    }
    if (f || cbAmt) {
      L("Trading gains (Form 6781 / Schedule D)", "Futures & other §1256 contracts (net)", f, cbAmt ? "after the carryback" : "1099-B box 11 aggregate profit or loss", "IRC §1256(a)");
      L("Trading gains (Form 6781 / Schedule D)", "  - 40% treated as short-term", f40, "regardless of holding period", "IRC §1256(a)(3)(A)");
      L("Trading gains (Form 6781 / Schedule D)", "  - 60% treated as long-term", f60, "taxed at 0/15/20% capital-gain rates", "IRC §1256(a)(3)(B)");
    }
    if (num(T.shortTerm) || num(T.longTerm) || num(T.stCarryover) || num(T.ltCarryover) || f) {
      L("Trading gains (Form 6781 / Schedule D)", "Net short-term gain (loss)", stNet, "stocks/options/crypto short-term + 40% of futures - ST carryover", "Schedule D line 7");
      L("Trading gains (Form 6781 / Schedule D)", "Net long-term gain (loss)", ltNet, "long-term + 60% of futures - LT carryover", "Schedule D line 15");
      L("Trading gains (Form 6781 / Schedule D)", "Capital gain (loss) on your return", capOnReturn,
        capTotal < 0 ? `net loss ${fmt(capTotal)} limited to $${capLimit.toLocaleString()}; the rest carries forward` : "net gain", "IRC §1211(b), §1212(b)");
    }
    if (mtm && (num(T.shortTerm) || num(T.longTerm))) warnings.push("With the §475 election, gains on securities in your trading account are ordinary (enter them in 'securities trading net'). Only keep investment-account trades or futures in the capital-gain boxes.");

    // ---------------- 6. Income and AGI
    const interest = num(I.interest), ordDiv = num(I.ordinaryDividends);
    let qualDiv = Math.min(num(I.qualifiedDividends), ordDiv);
    const otherIncome = num(I.otherIncome) + (seTreat ? 0 : grossProp);
    const totalIncome = wages + interest + ordDiv + (seTreat ? propNet : 0) + otherSENet + ttsSchedC + mtmOrdinary + capOnReturn + otherIncome;
    L("Income & AGI", "W-2 wages", wages, "", "Form 1040 line 1a");
    if (interest || ordDiv) L("Income & AGI", "Interest + dividends", interest + ordDiv, "", "Form 1040 lines 2b, 3b");
    if (num(I.otherIncome)) L("Income & AGI", "Other income", num(I.otherIncome), "", "Schedule 1 line 8");
    L("Income & AGI", "Total income", totalIncome, "wages + interest + dividends + business profit (loss) + capital gain (loss) + other", "Form 1040 line 9");
    // ---- SEP-IRA / solo 401(k) limits (IRS Pub 560 rate worksheet: 25% plan = 20% of net profit minus half SE tax)
    const RL = D.retirement;
    const ageGroup = inp.ageGroup === "6063" ? "6063" : (inp.ageGroup === "50" || inp.age65Self) ? "50" : "";
    const catchUp = ageGroup === "6063" ? RL.catchUp6063 : ageGroup === "50" ? RL.catchUp50 : 0;
    const planBase = pos(seIncome - halfSE);
    const employerMax = Math.min(FIXED.retirementEmployerRate * planBase, FIXED.retirementPlanRate * RL.compCap);
    const sepMax = Math.min(employerMax, RL.total415c);
    const electiveMax = Math.min(pos(RL.deferral + catchUp - num(A.w2Deferrals)), planBase);
    const soloMax = Math.min(electiveMax + employerMax, RL.total415c + catchUp, planBase);
    const retirementIn = num(A.retirement);
    const retirement = Math.min(retirementIn, soloMax);
    if (retirementIn > soloMax) warnings.push(`Your SEP / solo 401(k) contribution (${fmt(retirementIn)}) is more than the most you can deduct this year (${fmt(soloMax)} with a solo 401(k), ${fmt(sepMax)} with a SEP-IRA), based on your business profit after half of SE tax. Only ${fmt(retirement)} was deducted; excess contributions have to be taken back out to avoid a 6% penalty each year.`);
    else if (retirementIn > sepMax) warnings.push(`A SEP-IRA can only take ${fmt(sepMax)} this year; the ${fmt(retirementIn)} you entered needs a solo 401(k), which allows employee deferrals on top.`);
    const seHealthLimit = pos(seIncome - halfSE - retirement);
    const seHealth = Math.min(num(A.seHealthInsurance), seHealthLimit);
    if (num(A.seHealthInsurance) > seHealthLimit) warnings.push(`Self-employed health insurance is limited to your business profit after half of SE tax and retirement contributions (${fmt(seHealthLimit)}).`);
    // ---- Traditional IRA deduction (IRC §219; Pub 590-A worksheet 1-2). MAGI = AGI before the IRA and student loan deductions.
    const IR = D.ira;
    const preIraAdj = halfSE + seHealth + retirement + num(A.hsa) + num(A.other);
    const iraMagi = totalIncome - preIraAdj;
    const comp = pos(wages + pos(seIncome - halfSE - retirement));   // taxable compensation (§219(b)(1)(B), (f)(1))
    const selfCovered = !!A.coveredByPlan || retirement > 0;         // a SEP / solo 401(k) makes you an active participant (§219(g)(5))
    const spouseCovered = (joint || mfs) && !!A.spouseCovered;
    const phaseLimit = (lim, range) => {
      if (!range || iraMagi <= range[0]) return lim;
      if (iraMagi >= range[1]) return 0;
      const x = Math.ceil(lim * (range[1] - iraMagi) / (range[1] - range[0]) / 10) * 10;   // round up to the next $10
      return Math.min(lim, Math.max(x, 200));                                             // at least $200 until fully phased out
    };
    const rangeFor = (covered, otherCovered) => covered ? (mfs ? IR.covered.mfs : (joint || st === "qss") ? IR.covered.mfj : IR.covered.single)
      : otherCovered ? (mfs ? IR.covered.mfs : joint ? IR.spouseCovered : null) : null;
    const selfLimit = IR.limit + (ageGroup ? IR.catchUp50 : 0);
    const selfMax = phaseLimit(selfLimit, rangeFor(selfCovered, spouseCovered));
    const spouseLimit = joint ? IR.limit + (inp.age65Spouse ? IR.catchUp50 : 0) : 0;
    const spouseMax = joint ? phaseLimit(spouseLimit, rangeFor(spouseCovered, selfCovered)) : 0;
    const iraIn = num(A.ira);
    const iraSelf = Math.min(iraIn, selfLimit), iraSpouse = Math.min(pos(iraIn - iraSelf), spouseLimit);
    const ira = Math.min(Math.min(iraSelf, selfMax) + Math.min(iraSpouse, spouseMax), comp);
    if (iraIn > selfLimit + spouseLimit) warnings.push(`Traditional IRA contributions are limited to ${fmt(selfLimit)} per person${joint ? " (enter both spouses' total)" : ""}; you entered ${fmt(iraIn)}.`);
    if (ira < Math.min(iraIn, selfLimit + spouseLimit)) warnings.push(`Only ${fmt(ira)} of your ${fmt(iraIn)} traditional IRA contribution is deductible` +
      (ira >= comp && comp < iraIn ? ": it can't be more than your earned income." : `: you${selfCovered ? (retirement > 0 && !A.coveredByPlan ? " have a SEP / solo 401(k), which counts as a workplace plan," : " are covered by a workplace retirement plan,") : "r spouse is covered by a workplace plan,"} so the deduction phases out at your income (${fmt(iraMagi)}).`) +
      " The rest can stay in the IRA as a nondeductible contribution (Form 8606) or go to a Roth IRA if you qualify.");
    // ---- Student loan interest (IRC §221): $2,500 max, phased out over the MAGI range; not allowed married filing separately
    const slIn = Math.min(num(A.studentLoanInterest), FIXED.studentLoanCap);
    const slRange = joint ? D.studentLoanPhase.mfj : D.studentLoanPhase.other;
    const slMagi = iraMagi - ira;
    const studentLoan = mfs ? 0 : slIn * pos(1 - pos(slMagi - slRange[0]) / (slRange[1] - slRange[0]));
    if (mfs && slIn) warnings.push("Student loan interest can't be deducted when married filing separately (IRC §221(e)(2)).");
    else if (studentLoan < slIn) warnings.push(`Student loan interest deduction reduced to ${fmt(studentLoan)}: it phases out between ${fmt(slRange[0])} and ${fmt(slRange[1])} of income.`);
    const adjustments = preIraAdj + ira + studentLoan;
    if (halfSE) L("Income & AGI", "Deductible half of self-employment tax", -halfSE, "50% of SE tax", "IRC §164(f)");
    if (seHealth) L("Income & AGI", "Self-employed health insurance", -seHealth, "", "IRC §162(l)");
    if (retirement) L("Income & AGI", "SEP / solo 401(k) contributions", -retirement, `most you can deduct: ${fmt(soloMax)} solo 401(k) / ${fmt(sepMax)} SEP-IRA`, "IRC §404(a)(8), §402(g), §415(c)");
    if (ira) L("Income & AGI", "Traditional IRA deduction", -ira, ira < iraIn ? `${fmt(iraIn)} contributed; deductible part after the limits` : "", "IRC §219");
    if (num(A.hsa)) L("Income & AGI", "HSA deduction", -num(A.hsa), "", "IRC §223");
    if (studentLoan) L("Income & AGI", "Student loan interest", -studentLoan, studentLoan < slIn ? `max $2,500, reduced for income over ${fmt(slRange[0])}` : "max $2,500", "IRC §221");
    if (num(A.other)) L("Income & AGI", "Other adjustments", -num(A.other), "", "Schedule 1 Part II");
    const agi = totalIncome - adjustments;
    const magi = agi;
    L("Income & AGI", "Adjusted gross income (AGI)", agi, "total income - adjustments", "Form 1040 line 11");

    // ---------------- 7. Deductions
    let std = D.standardDeduction[tbl];
    const agedCount = (inp.age65Self ? 1 : 0) + (inp.blindSelf ? 1 : 0) + (joint ? (inp.age65Spouse ? 1 : 0) + (inp.blindSpouse ? 1 : 0) : 0);
    std += agedCount * (marriedForAged ? D.agedBlind.married : D.agedBlind.unmarried);
    let charityNI = 0;
    if (D.charityNonItemizer) charityNI = Math.min(num(IT.charityCash), joint ? D.charityNonItemizer.joint : D.charityNonItemizer.other);
    const stdTotal = std + charityNI;

    // itemized
    const saltPaid = num(IT.stateLocalIncomeTax) + num(IT.propertyTax);
    const thr = D.salt.phaseThreshold * (mfs ? 0.5 : 1);
    let saltLimit = Math.max(D.salt.floor, D.salt.cap - FIXED.saltPhaseRate * pos(magi - thr));
    if (mfs) saltLimit /= 2;
    const salt = Math.min(saltPaid, saltLimit);
    const medical = pos(num(IT.medical) - FIXED.medicalFloor * agi);
    const charityItem = pos(num(IT.charityCash) - D.charityFloorPct * pos(agi));
    const itemBefore68 = salt + medical + num(IT.mortgageInterest) + charityItem + num(IT.other);

    // Schedule 1-A (2025-2028): tips, overtime, car loan interest, seniors. Married couples must file jointly for tips/overtime/seniors.
    const sch1aOk = year >= 2025 && year <= 2028;
    const jointPh = joint ? FIXED.tipsOvertimePhaseout.joint : FIXED.tipsOvertimePhaseout.other;
    const stepsDown = Math.floor(pos(magi - jointPh) / 1000);
    const tips = sch1aOk && !mfs ? pos(Math.min(num(I.tips), D.tipsCap) - stepsDown * FIXED.tipsOvertimePhaseout.per1000) : 0;
    const otCap = joint ? D.overtimeCap.joint : D.overtimeCap.other;
    const overtime = sch1aOk && !mfs ? pos(Math.min(num(I.overtime), otCap) - stepsDown * FIXED.tipsOvertimePhaseout.per1000) : 0;
    const carTh = joint ? FIXED.carLoanPhaseout.joint : FIXED.carLoanPhaseout.other;
    const car = sch1aOk ? pos(Math.min(num(I.carLoanInterest), D.carLoanCap) - Math.ceil(pos(magi - carTh) / 1000) * FIXED.carLoanPhaseout.per1000) : 0;
    const seniorEach = pos(D.seniorDeduction - FIXED.seniorPhaseout.rate * pos(magi - (joint ? FIXED.seniorPhaseout.joint : FIXED.seniorPhaseout.other)));
    const seniorCount = mfs ? 0 : (inp.age65Self ? 1 : 0) + (joint && inp.age65Spouse ? 1 : 0);
    const senior = sch1aOk ? seniorEach * seniorCount : 0;
    if (mfs && (num(I.tips) || num(I.overtime) || inp.age65Self)) warnings.push("Married filing separately can't claim the tips, overtime or senior deductions; you must file jointly (Schedule 1-A).");
    const sch1a = tips + overtime + car + senior;

    // ---------------- 8. QBI (before choosing; uses deduction chosen without §68 first)
    const itemizeChoice = IT.mode === "itemize" ? true : IT.mode === "standard" ? false : itemBefore68 > stdTotal;
    let deduction = itemizeChoice ? itemBefore68 : stdTotal;
    const tiBeforeQBI = agi - deduction - sch1a;
    const qbi = computeQBI({ D, st, joint, mfs, tiBeforeQBI, inp, seTreat, propNet, otherSENet, ttsSchedC, mtmOrdinary, tts,
                             seIncome, halfSE, seHealth, retirement, netCapGain, qualDiv, year, warnings });

    // §68 (2026+): itemized deductions reduced by 2/37 of the lesser of itemized deductions or taxable income above the 37% bracket
    let limit68 = 0;
    if (itemizeChoice && D.itemizedLimit237) {
      const tiNo68 = agi - itemBefore68 - sch1a - qbi.deduction;
      const over = pos(tiNo68 + itemBefore68 - bounds[bounds.length - 1]);
      limit68 = (2 / 37) * Math.min(itemBefore68, over);
      if (limit68 > 0) warnings.push("The 2026 limit on itemized deductions for the 37% bracket (IRC §68) is applied using your QBI deduction as figured before the limit; final IRS forms may order this slightly differently.");
    }
    let itemized = itemBefore68 - limit68;
    let useItemized = itemizeChoice;
    if (IT.mode === "auto" && itemized < stdTotal) useItemized = false;
    deduction = useItemized ? itemized : stdTotal;
    if (useItemized) {
      if (salt) L("Deductions", "State & local taxes (SALT, capped)", -salt, `paid ${fmt(saltPaid)}; cap ${fmt(saltLimit)}`, "IRC §164(b)(6)-(7)");
      if (medical) L("Deductions", "Medical (over 7.5% of AGI)", -medical, "", "IRC §213");
      if (num(IT.mortgageInterest)) L("Deductions", "Mortgage interest", -num(IT.mortgageInterest), "", "IRC §163(h)");
      if (charityItem) L("Deductions", "Charity", -charityItem, D.charityFloorPct ? "cash gifts minus 0.5% of AGI" : "", "IRC §170");
      if (num(IT.other)) L("Deductions", "Other itemized", -num(IT.other), "", "Schedule A");
      if (limit68) L("Deductions", "37%-bracket limit on itemized deductions", limit68, "2/37 of the lesser of itemized deductions or income above the 37% bracket", "IRC §68");
      L("Deductions", "Itemized deductions", -deduction, `vs standard ${fmt(stdTotal)}`, "Schedule A");
    } else {
      L("Deductions", "Standard deduction", -std, agedCount ? `includes ${agedCount} age-65/blind addition(s)` : "", "IRC §63(c)");
      if (charityNI) L("Deductions", "Charity (non-itemizer, cash)", -charityNI, joint ? "up to $2,000 joint" : "up to $1,000", "IRC §170(p)");
    }
    if (tips) L("Deductions", "Qualified tips deduction", -tips, "", "IRC §224; Schedule 1-A");
    if (overtime) L("Deductions", "Qualified overtime deduction", -overtime, "", "IRC §225; Schedule 1-A");
    if (car) L("Deductions", "Car loan interest deduction", -car, "", "IRC §163(h)(4); Schedule 1-A");
    if (senior) L("Deductions", "Senior deduction (age 65+)", -senior, `$6,000 each, reduced 6% of MAGI over ${joint ? "$150,000" : "$75,000"}`, "IRC §151(d)(5)(C)");

    // recompute QBI if the deduction changed (e.g. §68 flipped to standard)
    const tiBeforeQBI2 = agi - deduction - sch1a;
    const qbi2 = tiBeforeQBI2 === tiBeforeQBI ? qbi : computeQBI({ D, st, joint, mfs, tiBeforeQBI: tiBeforeQBI2, inp, seTreat, propNet,
      otherSENet, ttsSchedC, mtmOrdinary, tts, seIncome, halfSE, seHealth, retirement, netCapGain, qualDiv, year, warnings: [] });
    qbi2.lines.forEach((x) => L("QBI deduction (Form 8995)", x[0], x[1], x[2], x[3]));
    if (qbi2.deduction) L("Deductions", "Qualified business income (QBI) deduction", -qbi2.deduction, "see QBI section", "IRC §199A");

    const taxableIncome = pos(agi - deduction - sch1a - qbi2.deduction);
    L("Deductions", "Taxable income", taxableIncome, "AGI - deductions (not below zero)", "Form 1040 line 15");

    // ---------------- 9. Regular tax
    const cgRates = qualDiv > 0 || netCapGain > 0;
    let regTax, cgDetail = null;
    if (cgRates) { cgDetail = qdcgTax(taxableIncome, qualDiv, netCapGain, bounds, D.capGains[tbl]); regTax = cgDetail.tax; }
    else regTax = taxOrdinary(taxableIncome, bounds);
    // tax bracket = rate on the next dollar of ordinary income (from the ordinary part of taxable income)
    const ordTI = cgRates ? cgDetail.ordinaryPortion : taxableIncome;
    let bi = 0; while (bi < bounds.length && ordTI > bounds[bi]) bi++;
    const taxBracket = taxableIncome > 0 ? FIXED.rates[bi] : 0;
    L("Tax", "Income tax", regTax, cgRates
      ? `ordinary ${fmt(cgDetail.ordinaryPortion)} at bracket rates; capital gains/qualified dividends: ${fmt(cgDetail.at0)} at 0%, ${fmt(cgDetail.at15)} at 15%, ${fmt(cgDetail.at20)} at 20%`
      : (taxableIncome < 100000 ? "IRS Tax Table" : "tax rate schedule"), cgRates ? "IRC §1(h); QD&CG Tax Worksheet" : "IRC §1(j)");

    // ---------------- 9b. Alternative minimum tax (Form 6251)
    const amt = computeAMT({ D, st, mfs, agi, deduction, qbiDed: qbi2.deduction, useItemized, salt, regTax, cgRates, qualDiv, netCapGain,
                             ordinaryPortion: cgRates ? cgDetail.ordinaryPortion : taxableIncome, capGains: D.capGains[tbl] });
    if (amt.amti > amt.exemption || amt.amt) {
      L("Alternative minimum tax (Form 6251)", "Alternative minimum taxable income", amt.amti,
        `AGI - ${useItemized ? "itemized deductions except taxes" : "nothing for the standard deduction"} - QBI deduction (no Schedule 1-A deductions)`, "IRC §55(b)(2), §56(b)(1); Form 6251 line 4");
      L("Alternative minimum tax (Form 6251)", "Exemption", -amt.exemption, amt.exemptionCut ? `reduced ${fmt(amt.exemptionCut)} for AMTI over ${fmt(amt.phaseStart)}` : "", "IRC §55(d); Form 6251 line 5");
      L("Alternative minimum tax (Form 6251)", "Tentative minimum tax", amt.tmt, cgRates ? "26% / 28%, capital gains at 0/15/20% (Part III)" : "26% / 28%", "IRC §55(b)(1); Form 6251 line 9");
      L("Alternative minimum tax (Form 6251)", "AMT (tentative minimum tax over regular tax)", amt.amt, `regular tax ${fmt(regTax)}`, "Form 6251 line 11; Schedule 2 line 2");
    }
    if (amt.amt) warnings.push(`Alternative minimum tax applies: ${fmt(amt.amt)}. It usually comes from a very large capital gain or big deductions that the AMT doesn't allow (state and property taxes, the standard deduction, the tips/overtime/senior/car-loan deductions). It can be credited back in later years only for timing items, which don't apply here.`);
    const taxBeforeCredits = regTax + amt.amt;

    // ---------------- 10. Credits
    const kids = Math.floor(num(inp.kidsUnder17)), others = Math.floor(num(inp.otherDependents));
    const ctcGross = kids * D.ctc.perChild + others * D.ctc.otherDependent;
    const ctcRed = Math.ceil(pos(magi - (joint ? FIXED.ctcPhaseout.joint : FIXED.ctcPhaseout.other)) / 1000) * FIXED.ctcPhaseout.per1000;
    const ctcAfter = pos(ctcGross - ctcRed);
    const ctcUsed = Math.min(ctcAfter, taxBeforeCredits);
    const earned = wages + pos(seIncome - halfSE);
    const actc = kids > 0 ? Math.min(ctcAfter - ctcUsed, kids * D.ctc.refundable, FIXED.actcRate * pos(earned - FIXED.actcEarnedFloor), kids * D.ctc.perChild) : 0;
    const otherCr = Math.min(num(inp.credits.other), pos(taxBeforeCredits - ctcUsed));
    if (ctcGross) L("Credits", "Child tax credit / credit for other dependents", -ctcUsed, ctcRed ? `reduced ${fmt(ctcRed)} for income over the phase-out` : "", "IRC §24");
    if (actc) L("Credits", "Refundable additional child tax credit", -actc, "15% of earned income over $2,500, up to $1,700 per child", "IRC §24(d)");
    if (otherCr) L("Credits", "Other credits", -otherCr, "", "");
    if (kids >= 3) warnings.push("With 3 or more children the refundable child credit can be larger under an alternative formula; this calculator uses the basic one.");
    const incomeTaxAfter = pos(taxBeforeCredits - ctcUsed - otherCr);

    // ---------------- 11. Other taxes
    const amThr = st === "mfj" ? FIXED.addlMedicare.threshold.mfj : mfs ? FIXED.addlMedicare.threshold.mfs : FIXED.addlMedicare.threshold.other;
    const amWages = FIXED.addlMedicare.rate * pos(medWages - amThr);
    const amSE = FIXED.addlMedicare.rate * pos(nese - pos(amThr - medWages));
    const addlMed = amWages + amSE;
    if (addlMed) L("Other taxes", "Additional Medicare tax (0.9%)", addlMed, `0.9% of wages + SE earnings over ${fmt(amThr)}`, "IRC §1401(b)(2), §3101(b)(2); Form 8959");
    if (amWages) warnings.push("Your employer withholds 0.9% Additional Medicare tax on wages over $200,000; that withholding (W-2 box 6 excess) counts as a payment. Add it under 'other withholding'.");
    const niiThr = (st === "mfj" || st === "qss") ? FIXED.niit.threshold.mfj : mfs ? FIXED.niit.threshold.mfs : FIXED.niit.threshold.other;
    const nii = pos(interest + ordDiv + capOnReturn + mtmOrdinary + ttsSchedC);
    const niit = FIXED.niit.rate * Math.min(nii, pos(magi - niiThr));
    if (niit) L("Other taxes", "Net investment income tax (3.8%)", niit, `3.8% x lesser of investment income ${fmt(nii)} or MAGI over ${fmt(niiThr)}`, "IRC §1411; Form 8960");
    if (seTax) L("Other taxes", "Self-employment tax", seTax, "from Schedule SE", "IRC §1401");

    const totalTax = incomeTaxAfter + seTax + addlMed + niit;
    L("Total", "Total federal tax", totalTax, "income tax after credits + SE tax + Medicare surtax + NIIT", "Form 1040 line 24");

    // ---------------- 12. Payments
    const PAY = inp.payments;
    const withholding = num(I.withholding) + num(PAY.otherWithholding);
    const paid = withholding + num(PAY.estimatedPaid) + num(PAY.priorOverpayment);
    const payments = paid + actc;
    L("Payments", "Withholding", withholding, "W-2 box 2 + other", "Form 1040 line 25");
    if (num(PAY.estimatedPaid) || num(PAY.priorOverpayment)) L("Payments", "Estimated payments made", num(PAY.estimatedPaid) + num(PAY.priorOverpayment), "", "Form 1040 line 26");
    const balance = totalTax - payments;
    L("Total", balance >= 0 ? "Amount you owe" : "Refund", Math.abs(balance), "total tax - payments", balance >= 0 ? "Form 1040 line 37" : "Form 1040 line 34");

    // ---------------- 13. Estimated-tax penalty check (current year) and next year's safe harbor
    const taxFor6654 = totalTax - actc;
    const priorTax = inp.prior.totalTax === "" || inp.prior.totalTax == null ? null : num(inp.prior.totalTax);
    const priorAgi = inp.prior.agi === "" || inp.prior.agi == null ? null : num(inp.prior.agi);
    const highInc = priorAgi != null && priorAgi > (mfs ? FIXED.safeHarbor.highIncomeAgi.mfs : FIXED.safeHarbor.highIncomeAgi.other);
    const reqCurrent = FIXED.safeHarbor.currentYearPct * taxFor6654;
    const reqPrior = priorTax != null ? (highInc ? FIXED.safeHarbor.highIncomePct : FIXED.safeHarbor.priorYearPct) * priorTax : Infinity;
    const required = Math.min(reqCurrent, reqPrior);
    let penalty = { likely: false, shortfall: 0, rough: 0 };
    if (taxFor6654 - withholding >= FIXED.safeHarbor.minimumOwed && paid < required) {
      const shortfall = required - paid;
      penalty = { likely: true, shortfall, rough: shortfall * num(inp.penaltyRate) * 0.5 };
      warnings.push(`You may owe an underpayment penalty: you paid ${fmt(paid)} during the year but the safe-harbor amount is ${fmt(required)}. Rough penalty: ${fmt(penalty.rough)} (depends on when payments were made; Form 2210 figures it exactly).`);
    }
    const thisAgiHigh = agi > (mfs ? FIXED.safeHarbor.highIncomeAgi.mfs : FIXED.safeHarbor.highIncomeAgi.other);
    const nextSafe = (thisAgiHigh ? FIXED.safeHarbor.highIncomePct : FIXED.safeHarbor.priorYearPct) * taxFor6654;
    const nextQuarterly = pos(nextSafe - withholding) / 4;

    // Net §1256 contracts loss eligible for the 3-year carryback (IRC §1212(c)(4); Form 6781 box D): the smaller of the
    // §1256 loss beyond §1256 gains + $3,000 ($1,500 MFS) and the capital loss carryover figured with nothing carried back
    const carryover = capitalLossCarryover({ capTotal, stNet, ltNet, capOnReturn, agi, deduction, sch1a, qbi: qbi2.deduction });
    const carrybackEligible = cb ? cb.eligible : Math.min(pos(-fBefore - capLimit), carryover.st + carryover.lt);

    // ---------------- 14. State
    let ca = null;
    if (inp.stateCode === "ca") {
      const CAX = (typeof module !== "undefined" && module.exports) ? require("./ca.js") : root.CaliforniaTax;
      if (!CAX) throw new Error("California module (app/ca.js) not loaded");
      ca = CAX.compute({ inp, year, status: st, fed: { agi, interest, seTreat, equipment: num(ex.equipment), hsa: num(A.hsa) } });
      ca.lines.forEach((l) => lines.push(l));
      ca.warnings.forEach((w) => warnings.push(w));
    }
    let sx = null;                                   // every other state (app/states.js)
    if (!ca && inp.stateCode && !["other", "none", "ca"].includes(inp.stateCode)) {
      const STX = (typeof module !== "undefined" && module.exports) ? require("./states.js") : root.StateTax;
      if (!STX) throw new Error("State module (app/states.js) not loaded");
      sx = STX.compute({ inp, year, status: st, fed: { agi, taxableIncome, deduction, itemized: useItemized, wages: num(I.wages), interest, ordDiv, qualDiv,
        otherIncome: num(I.otherIncome), propNet: seTreat ? propNet : grossProp, stNet, ltNet, capOnReturn, netCapGain, incomeTax: incomeTaxAfter } });
      sx.lines.forEach((l) => lines.push(l));
      sx.warnings.forEach((w) => warnings.push(w));
    }
    const stateTax = ca ? ca.summary.totalTax : sx ? sx.summary.totalTax : inp.stateCode === "other" ? num(inp.stateRate) * pos(agi) : 0;
    const stateBalance = ca ? ca.summary.balance : sx ? sx.summary.balance : stateTax;

    return {
      input: saved, year, lines, warnings, records: led.info,
      summary: {
        grossProp, propExpenses: propExpenses + homeOffice, propNet: seTreat ? propNet : grossProp, seIncome, nese, seTax, seRateNow, seRateEff, taxBracket,
        requiredThisYear: required, paidThisYear: paid, withholdingTotal: withholding,
        retirementMax: { solo: soloMax, sep: sepMax, entered: retirementIn, deducted: retirement }, iraDeducted: ira,
        stNet, ltNet, capTotal, capOnReturn, netCapGain, agi, deduction, itemized: useItemized, sch1a, qbiDeduction: qbi2.deduction,
        qbiCarryforward: qbi2.carryforward, taxableIncome, regTax, ctcUsed, actc, incomeTaxAfter, addlMed, niit, totalTax,
        withholding, payments, balance, penalty, nextSafeHarbor: nextSafe, nextQuarterly, highIncomeSafeHarbor: thisAgiHigh,
        carryover, carrybackEligible, amt: amt.amt, amti: amt.amti, carryback: null,
        effectiveRate: agi > 0 ? totalTax / agi : 0,
        stateTaxRough: inp.stateCode === "other" ? num(inp.stateRate) * pos(agi) : 0,
        ca: ca && ca.summary, state: sx && sx.summary, stateTax, stateBalance,
        combinedTax: totalTax + stateTax, combinedBalance: balance + stateBalance,
      },
    };
  }

  /* Alternative minimum tax, Form 6251 (2025) lines 1-11 and Part III (lines 12-40). Covers the items that apply to
     this calculator: the deduction add-backs (line 1a/1b: Schedule 1-A deductions aren't allowed; line 2a: taxes if
     itemizing, otherwise the standard deduction), the MFS add-on to line 4, the exemption phase-out, 26%/28% rates and
     capital gains at 0/15/20%. No ISOs, depreciation, private-activity bonds, NOLs or AMT foreign tax credit. */
  function computeAMT(c) {
    const A = c.D.amt, R = FIXED.amtRates;
    const key = c.st === "mfj" || c.st === "qss" ? "mfj" : c.st === "mfs" ? "mfs" : "single";
    const line1b = c.agi - (c.deduction + c.qbiDed);
    const line2a = c.useItemized ? c.salt : c.deduction;
    let amti = line1b + line2a;
    const ex0 = A.exemption[key], start = A.phaseoutStart[key], end = A.phaseoutEnd[key];
    const rate = ex0 / (end - start);                       // 25% (2025) / 50% (2026), from the complete phase-out amounts
    if (c.mfs && amti > end) amti += Math.min(ex0, rate * (amti - end));     // Form 6251 line 4 instructions
    const exemptionCut = Math.min(ex0, rate * pos(amti - start));
    const exemption = ex0 - exemptionCut;
    const line6 = pos(amti - exemption);
    const bp = c.mfs ? A.rate28Over.mfs : A.rate28Over.other;
    const t2628 = (x) => (x <= bp ? R.low * x : R.high * x - (R.high - R.low) * bp);
    let tmt = 0;
    if (line6 > 0) {
      if (c.cgRates) {
        const L12 = line6, L13 = c.qualDiv + c.netCapGain, L15 = L13, L16 = Math.min(L12, L15), L17 = L12 - L16, L18 = t2628(L17);
        const L19 = c.capGains[0], L20 = pos(c.ordinaryPortion), L21 = pos(L19 - L20), L22 = Math.min(L12, L13), L23 = Math.min(L21, L22);
        const L24 = L22 - L23, L25 = c.capGains[1], L28 = L21 + L20, L29 = pos(L25 - L28), L30 = Math.min(L24, L29), L31 = 0.15 * L30;
        const L32 = L23 + L30, L33 = L32 === L12 ? 0 : L22 - L32, L34 = 0.20 * L33;
        const L38 = L18 + L31 + L34, L39 = t2628(L12);
        tmt = Math.min(L38, L39);
      } else tmt = t2628(line6);
    }
    return { amti, exemption, exemptionCut, phaseStart: start, line6, tmt, amt: pos(tmt - c.regTax) };
  }

  // QBI deduction: Form 8995 (at/below threshold) / Form 8995-A (above). No W-2 wages or property assumed.
  function computeQBI(c) {
    const { D, st, joint, mfs, tiBeforeQBI, inp, seTreat, propNet, otherSENet, ttsSchedC, mtmOrdinary, tts, seIncome, halfSE, seHealth, retirement, netCapGain, qualDiv, year } = c;
    const out = { deduction: 0, carryforward: 0, lines: [] };
    const biz = [];
    const sePos = (seTreat ? pos(propNet) : 0) + pos(otherSENet);
    const share = (x) => (sePos > 0 ? pos(x) / sePos : 0);
    const seAdj = halfSE + seHealth + retirement;   // allocable to self-employment businesses (Form 8995 instructions)
    if (seTreat && propNet) biz.push({ name: "Prop trading", qbi: propNet - seAdj * share(propNet), sstb: inp.prop.sstb !== false });
    if (otherSENet) biz.push({ name: "Other self-employment", qbi: otherSENet - seAdj * share(otherSENet), sstb: !!inp.otherSE.sstb });
    if (tts && (mtmOrdinary || ttsSchedC)) biz.push({ name: "Own-account trading business", qbi: mtmOrdinary + ttsSchedC, sstb: true });
    const carry = num(inp.qbiLossCarryforward);
    if (!biz.length && !carry) return out;
    const key = joint ? "mfj" : mfs ? "mfs" : "other";
    const T = D.qbi.threshold[key], R = D.qbi.range[key];
    const ti = tiBeforeQBI;
    const total = biz.reduce((s, b) => s + b.qbi, 0) - carry;
    out.lines.push(["Qualified business income (all businesses)", total, biz.map((b) => `${b.name} ${fmt(b.qbi)}`).join("; ") + (carry ? `; prior-year QBI loss -${fmt(carry)}` : "") + " (after half SE tax, SE health insurance and retirement contributions)", "IRC §199A(c)"]);
    if (total <= 0) {
      out.carryforward = -total;
      out.lines.push(["QBI deduction", 0, "net QBI is zero or negative; the loss carries to next year", "IRC §199A(c)(2)"]);
      return out;
    }
    const posSum = biz.filter((b) => b.qbi > 0).reduce((s, b) => s + b.qbi, 0);
    const negSum = biz.filter((b) => b.qbi < 0).reduce((s, b) => s + b.qbi, 0) - carry;
    const p = ti <= T ? 0 : Math.min(1, (ti - T) / R);
    let comp = 0, activeQbi = 0;
    for (const b of biz.filter((x) => x.qbi > 0)) {
      const adj = b.qbi + negSum * (b.qbi / posSum);
      let q = adj;
      if (b.sstb && ti > T) q = adj * pos(1 - p);           // SSTB applicable percentage (trading is an SSTB: §199A(d)(2)(B))
      const c20 = 0.2 * q;
      const allowed = ti <= T ? c20 : c20 * (1 - p);         // no W-2 wages/UBIA: wage limit is zero, phased in over the range
      comp += allowed;
      if (q > 0) activeQbi += adj;
    }
    const incomeLimit = 0.2 * pos(ti - (netCapGain + qualDiv));
    let ded = Math.min(comp, incomeLimit);
    out.lines.push(["20% of QBI (after income-based phase-outs)", comp, ti <= T ? `taxable income ${fmt(ti)} is at or below the ${fmt(T)} threshold: full 20%`
      : `taxable income ${fmt(ti)} is ${Math.round(p * 100)}% through the ${fmt(T)}-${fmt(T + R)} phase-in range: specified-service (trading) income and the no-wages limit reduce it`, "IRC §199A(b)(2)-(3), (d)(3)"]);
    out.lines.push(["Limit: 20% of taxable income less capital gains", incomeLimit, `20% x (${fmt(ti)} - ${fmt(netCapGain + qualDiv)})`, "IRC §199A(a)(1)(B)"]);
    if (D.qbi.minDeduction && activeQbi >= D.qbi.minQbiForMin && ded < D.qbi.minDeduction) {
      ded = D.qbi.minDeduction;
      out.lines.push(["Minimum QBI deduction", ded, `active QBI of at least $${D.qbi.minQbiForMin.toLocaleString()}`, "IRC §199A(i)"]);
    }
    out.deduction = pos(ded);
    out.lines.push(["QBI deduction", out.deduction, "", "Form 8995 line 15"]);
    if (ti > T && biz.some((b) => b.sstb)) c.warnings.push("Your income is above the QBI threshold. Trading is a 'specified service' under IRC §199A(d)(2)(B), so the 20% deduction on prop/trading income shrinks and disappears at the top of the range. Whether prop-firm payouts are 'trading' for this purpose is unsettled; ask a CPA.");
    return out;
  }

  // Capital Loss Carryover Worksheet (Pub 550, Worksheet 4-1): carryover from this year to next
  function capitalLossCarryover(s) {
    if (s.capTotal >= 0) return { st: 0, lt: 0 };
    const line1 = s.agi - s.deduction - s.sch1a - s.qbi;     // taxable income as if it could be negative
    const line2 = -s.capOnReturn;
    const line3 = pos(line1 + line2), line4 = Math.min(line2, line3);
    let st = 0, lt = 0;
    const line5 = s.stNet < 0 ? -s.stNet : 0, line6 = pos(s.ltNet);
    if (s.stNet < 0) st = pos(line5 - (line4 + line6));
    if (s.ltNet < 0) { const line9 = -s.ltNet, line10 = pos(s.stNet), line11 = pos(line4 - line5); lt = pos(line9 - (line10 + line11)); }
    return { st, lt };
  }

  // Marginal set-aside: extra federal and state tax on the next $1,000 of prop payouts / futures gains
  function marginal(raw, kind, delta) {
    delta = delta || 1000;
    const base = compute(raw);
    const inp = JSON.parse(JSON.stringify(base.input));
    if (kind === "futures") inp.trading.futures1256 = num(inp.trading.futures1256) + delta;
    else { inp.prop.firms = (inp.prop.firms || []).concat([{ name: "+", payouts: delta }]); }
    const bumped = compute(inp);
    const federal = (bumped.summary.totalTax - base.summary.totalTax) / delta;
    const state = (bumped.summary.stateTax - base.summary.stateTax) / delta;
    return { federal, state, total: federal + state };
  }

  /* Estimated-tax due dates for payments toward `year`: Apr 15, Jun 15, Sep 15, Jan 15 of the next year, moved to the next
     business day for weekends and legal holidays (IRC §7503): DC Emancipation Day (Apr 16, observed) affects April;
     Martin Luther King Jr. Day (3rd Monday of January) can affect January. */
  function dueDates(year, opts) {
    const dc = !(opts && opts.dc === false);     // California's due dates don't move for DC Emancipation Day
    const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    const holidays = (y) => {
      const h = [];
      if (dc) { const em = new Date(y, 3, 16); if (em.getDay() === 6) em.setDate(15); else if (em.getDay() === 0) em.setDate(17); h.push(em); }
      const jan = new Date(y, 0, 1); let mondays = 0; for (let d = 1; d <= 31; d++) { jan.setDate(d); if (jan.getDay() === 1 && ++mondays === 3) { h.push(new Date(y, 0, d)); break; } }
      return h;
    };
    const next = (d) => { for (;;) { const w = d.getDay(); if (w !== 0 && w !== 6 && !holidays(d.getFullYear()).some((h) => same(h, d))) return d; d.setDate(d.getDate() + 1); } };
    return [new Date(year, 3, 15), new Date(year, 5, 15), new Date(year, 8, 15), new Date(year + 1, 0, 15)].map(next);
  }

  function fmt(v) { const n = Math.round(num(v)); return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US"); }

  const api = { compute, defaults, marginal, dueDates, bracketTax, taxOrdinary, qdcgTax, fmt, num };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.TaxEngine = api;
})(typeof window !== "undefined" ? window : globalThis);
