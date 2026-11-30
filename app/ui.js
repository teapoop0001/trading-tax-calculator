/* Trading Tax Calculator - screen: builds the input form from a schema, recalculates on every change,
   shows the result panel and the line-by-line worksheet. Inputs are saved in this browser automatically and can be
   saved/loaded as a file. */
(function () {
  function isStateCode(c) { return !!c && !["ca", "other", "none"].includes(c); }
  function noTax(c) { const D = window.StatesParams && window.StatesParams.STATES_DATA[c]; return !!D && Object.values(D.years).every((y) => y.type === "none"); }
  const LOCAL_HINT = { md: "Maryland counties: 2.25%-3.30% (Baltimore City 3.20%, Montgomery 3.20%, Prince George's 3.20%).", ny: "New York City residents: about 3.9% at the top (3.078%-3.876%); Yonkers adds 16.75% of state tax.",
    oh: "Ohio cities often charge 1%-2.5% (Columbus 2.5%, Cleveland 2.5%, Cincinnati 1.8%).", pa: "Pennsylvania earned income tax is usually 1%-2% (Philadelphia 3.74% for residents in 2025).",
    in: "Indiana counties: about 0.5%-3.4%.", mi: "Michigan cities: Detroit 2.4%, others usually 1%.", ky: "Kentucky cities/counties often 1%-2.5% on earnings.",
    mo: "Kansas City and St. Louis: 1% on earnings.", al: "Some Alabama cities tax wages (Birmingham 1%).", ia: "Some Iowa school districts add a surtax on state tax.",
    or: "Portland-area residents may owe Metro and Multnomah County taxes on high incomes.", de: "Wilmington: 1.25% on earnings." };
  const E = TaxEngine;
  const STORE = "tradingTaxCalc.v1";

  const CARDS = [
    { id: "you", title: "You", help: "Your state, tax year and filing status.", fields: [
      { p: "stateCode", label: "Your state (where you lived this year)", type: "select", rebuild: true, help: "Pick it first: the state section, worksheet and totals switch to your state's rules and numbers.", options: () => [["ca", "California (full Form 540)"]].concat((window.StateTax ? window.StateTax.NAMES : []).filter((x) => x[0] !== "ca").map((x) => [x[0], x[1]])).concat([["other", "Other / rough rate"], ["none", "Skip state tax"]]) },
      { p: "year", label: "Tax year", type: "select", rebuild: true, options: [["2026", "2026 (file in 2027)"], ["2025", "2025 (file in 2026)"]] },
      { p: "status", label: "Filing status", type: "select", rebuild: true, options: [["single", "Single"], ["mfj", "Married filing jointly"],
        ["mfs", "Married filing separately"], ["hoh", "Head of household"], ["qss", "Qualifying surviving spouse"]] },
      { p: "age65Self", label: "You are 65 or older", type: "check" },
      { p: "age65Spouse", label: "Spouse is 65 or older (joint)", type: "check" },
      { p: "blindSelf", label: "You are blind", type: "check" },
      { p: "blindSpouse", label: "Spouse is blind (joint)", type: "check" },
      { p: "ageGroup", label: "Your age at year end", type: "select", options: [["", "Under 50"], ["50", "50-59 or 64+"], ["6063", "60-63"]],
        help: "Sets the extra 'catch-up' amount you can put into a solo 401(k) / IRA ($8,000 at 50+, $11,250 at 60-63 for 2026). 65+ is picked up automatically." },
      { p: "kidsUnder17", label: "Children under 17", type: "int", help: "For the child tax credit ($2,200 each)." },
      { p: "otherDependents", label: "Other dependents", type: "int", help: "$500 credit each." },
    ]},
    { id: "prop", title: "Prop firm payouts", help: "Log each payout as it hits your bank (date, firm, amount) - your records are what you report, 1099 or not. Only payouts dated in the tax year count.", extra: "payouts", fields: [
      { p: "prop.treatment", label: "How to report payouts", type: "select", options: [["se", "As a business (Schedule C) - usual"], ["other", "As other income (no business)"]],
        help: "Most prop firms treat you as an independent contractor: payouts are business income, expenses are deductible, and self-employment tax applies. 'Other income' skips SE tax but makes expenses non-deductible. Ask a CPA which fits your firm's contract." },
      { p: "prop.sstb", label: "Count prop trading as 'trading' for the QBI deduction", type: "check",
        help: "The law lists trading as a specified service. It only matters above ~$200k taxable income ($403k joint), where the 20% deduction phases out." },
    ]},
    { id: "propexp", title: "Prop trading expenses", help: "Business costs of earning the payouts. Log each charge with its receipt date, or type yearly totals in the boxes - both are added together.", extra: "expenses", fields: [
      { p: "prop.expenses.evaluations", label: "Evaluation / challenge fees", type: "money" },
      { p: "prop.expenses.resets", label: "Resets & activation fees", type: "money" },
      { p: "prop.expenses.platformData", label: "Platform & market data fees", type: "money" },
      { p: "prop.expenses.software", label: "Software, indicators, journals", type: "money" },
      { p: "prop.expenses.equipment", label: "Computer & equipment", type: "money", help: "Bought for trading this year (expensed under §179). Only the business-use share." },
      { p: "prop.expenses.internetPhone", label: "Internet & phone (business share)", type: "money" },
      { p: "prop.expenses.education", label: "Education, courses, coaching", type: "money" },
      { p: "prop.expenses.other", label: "Other business expenses", type: "money" },
      { p: "prop.homeOfficeSqFt", label: "Home office (square feet)", type: "int", help: "Space used regularly and only for trading. Simplified method: $5 per sq ft, up to 300 sq ft." },
    ]},
    { id: "trading", title: "Your own trading accounts", help: "Your personal brokerage accounts (not the prop firm's money). Import your broker's 1099-B CSV, or type the totals. Typed amounts are added to imports.", extra: "imports", fields: [
      { p: "trading.futures1256", label: "Futures / §1256 net profit (loss)", type: "signed", help: "1099-B box 11 (aggregate profit or loss on regulated futures). Taxed 60% long-term / 40% short-term." },
      { p: "trading.shortTerm", label: "Short-term gain (loss): stocks, options, crypto", type: "signed", help: "Held 1 year or less. Use the amount after wash-sale adjustments shown on your 1099-B." },
      { p: "trading.longTerm", label: "Long-term gain (loss)", type: "signed", help: "Held more than 1 year." },
      { p: "trading.stCarryover", label: "Short-term loss carried over from last year", type: "money" },
      { p: "trading.ltCarryover", label: "Long-term loss carried over from last year", type: "money" },
      { p: "trading.tts", label: "I qualify for trader tax status", type: "check", rebuild: true, help: "Trading is your business: substantial, frequent, regular (typically 4+ days a week, hundreds of trades a year, short holding periods). Lets you deduct own-account trading expenses." },
      { p: "trading.ttsExpenses", label: "Own-account trading expenses", type: "money", help: "Only with trader tax status." },
      { p: "trading.mtm475", label: "I made the §475(f) mark-to-market election", type: "check", rebuild: true, help: "Must be elected by the April 15 deadline of the year it applies to. Securities gains/losses become ordinary: no $3,000 loss limit, no wash sales." },
      { p: "trading.securitiesMtmNet", label: "Securities trading net (mark-to-market)", type: "signed", help: "Only with the §475 election." },
    ]},
    { id: "carryback", title: "Futures loss carryback (optional)", help: "A net futures (§1256) loss bigger than the $3,000 you can deduct can be carried back 3 years against futures gains you paid tax on then, for a refund. Enter each earlier year from that year's return.", fields: [
      { p: "trading.carryback.elect", label: "Carry my futures loss back 3 years (Form 6781 box D)", type: "check", rebuild: true,
        help: "The loss goes to the earliest year first. Each year can absorb only up to its net futures gain and its overall capital gain. Whatever isn't absorbed stays with this year (carried forward as usual). Claim the refund on Form 1045 (within a year) or Form 1040-X." },
      ...[0, 1, 2].flatMap((i) => {
        const yr = (s) => Number(s.year) - 3 + i;
        const on = (s) => !!(s.trading.carryback && s.trading.carryback.elect);
        return [
          { p: `trading.carryback.years.${i}.net1256`, label: (s) => `${yr(s)}: net futures gain (Form 6781 line 7)`, type: "signed", blank: true, ph: "0", show: on },
          { p: `trading.carryback.years.${i}.schD16`, label: (s) => `${yr(s)}: Schedule D line 16 (net capital gain)`, type: "signed", blank: true, ph: "0", show: on },
          { p: `trading.carryback.years.${i}.schD15`, label: (s) => `${yr(s)}: Schedule D line 15 (net long-term)`, type: "signed", blank: true, ph: "0", show: on },
          { p: `trading.carryback.years.${i}.taxableIncome`, label: (s) => `${yr(s)}: taxable income (Form 1040 line 15)`, type: "money", blank: true, ph: "for the refund estimate", show: on },
          { p: `trading.carryback.years.${i}.qualifiedDividends`, label: (s) => `${yr(s)}: qualified dividends (line 3a)`, type: "money", blank: true, ph: "0", show: on },
        ];
      }),
    ]},
    { id: "income", title: "Job & other income", fields: [
      { p: "income.wages", label: "W-2 wages (box 1)", type: "money" },
      { p: "income.withholding", label: "Federal tax withheld (W-2 box 2)", type: "money" },
      { p: "income.ssWages", label: "Social Security wages (box 3) - if different", type: "money", blank: true },
      { p: "income.medicareWages", label: "Medicare wages (box 5) - if different", type: "money", blank: true },
      { p: "income.interest", label: "Interest", type: "money" },
      { p: "income.ordinaryDividends", label: "Ordinary dividends (1099-DIV box 1a)", type: "money" },
      { p: "income.qualifiedDividends", label: "Qualified dividends (box 1b)", type: "money" },
      { p: "otherSE.income", label: "Other 1099 / gig income", type: "money" },
      { p: "otherSE.expenses", label: "Expenses for that work", type: "money" },
      { p: "income.otherIncome", label: "Other income", type: "money" },
      { p: "income.tips", label: "Qualified tips (job)", type: "money", help: "New deduction 2025-2028, up to $25,000." },
      { p: "income.overtime", label: "Qualified overtime premium", type: "money", help: "The 'half' of time-and-a-half. Deduction up to $12,500 ($25,000 joint), 2025-2028." },
    ]},
    { id: "adj", title: "Adjustments", help: "Taken before AGI.", fields: [
      { p: "adjustments.seHealthInsurance", label: "Self-employed health insurance", type: "money" },
      { p: "adjustments.retirement", label: "SEP-IRA / solo 401(k) contributions", type: "money", help: "Can cut tax a lot for prop traders. The results panel shows the most you can put in; anything over that isn't deducted. You can open and fund a SEP-IRA up to the tax-filing deadline (with extensions)." },
      { p: "adjustments.w2Deferrals", label: "401(k) deferrals at a W-2 job", type: "money", help: "Your own paycheck contributions to an employer 401(k)/403(b) (W-2 box 12, codes D/E). They share the yearly employee limit with a solo 401(k)." },
      { p: "adjustments.ira", label: "Traditional IRA contributions", type: "money", help: "The deductible part is figured for you: it phases out at higher incomes if you (or your spouse) are in a workplace plan, and a SEP / solo 401(k) counts as one." },
      { p: "adjustments.coveredByPlan", label: "I'm in a retirement plan at work (W-2 box 13 checked)", type: "check" },
      { p: "adjustments.spouseCovered", label: "My spouse is in a retirement plan at work", type: "check", show: (s) => s.status === "mfj" || s.status === "mfs" },
      { p: "adjustments.hsa", label: "HSA contributions", type: "money" },
      { p: "adjustments.studentLoanInterest", label: "Student loan interest", type: "money", help: "Up to $2,500 (Form 1098-E). Phases out at higher incomes; not allowed married filing separately." },
      { p: "adjustments.other", label: "Other adjustments", type: "money" },
    ]},
    { id: "ded", title: "Deductions", help: "The calculator picks the larger of the standard deduction or itemizing.", fields: [
      { p: "itemized.mode", label: "Deduction", type: "select", options: [["auto", "Pick the larger (recommended)"], ["standard", "Standard deduction"], ["itemize", "Itemize"]] },
      { p: "itemized.stateLocalIncomeTax", label: "State & local income tax paid", type: "money", help: "Includes state estimated payments made this year." },
      { p: "itemized.propertyTax", label: "Property tax", type: "money" },
      { p: "itemized.mortgageInterest", label: "Mortgage interest (1098)", type: "money" },
      { p: "itemized.charityCash", label: "Charity (cash)", type: "money", help: "From 2026, non-itemizers can deduct up to $1,000 ($2,000 joint)." },
      { p: "itemized.medical", label: "Medical expenses", type: "money", help: "Only the part over 7.5% of AGI counts." },
      { p: "itemized.other", label: "Other itemized deductions", type: "money" },
      { p: "income.carLoanInterest", label: "Car loan interest (new US-assembled car, 2025+)", type: "money", help: "Up to $10,000; phases out above $100,000 ($200,000 joint)." },
    ]},
    { id: "pay", title: "Payments, credits & last year", fields: [
      { p: "payments.estimatedPaid", label: "Federal estimated payments made", type: "money" },
      { p: "payments.priorOverpayment", label: "Last year's refund applied to this year", type: "money" },
      { p: "payments.otherWithholding", label: "Other federal withholding", type: "money", help: "e.g. 1099 backup withholding, extra Medicare withheld." },
      { p: "credits.other", label: "Other credits", type: "money" },
      { p: "prior.totalTax", label: "Last year's total tax (Form 1040 line 24)", type: "money", blank: true, help: "Used for the underpayment-penalty safe harbor." },
      { p: "prior.agi", label: "Last year's AGI", type: "money", blank: true },
      { p: "qbiLossCarryforward", label: "QBI loss carried from last year", type: "money" },
    ]},
    { id: "state", title: (s) => { const n = s.stateCode === "ca" ? "California" : window.StateTax && (window.StateTax.NAMES.find((x) => x[0] === s.stateCode) || [])[1]; return n ? n + " taxes" : "State taxes"; }, help: "Your state is picked at the top (under You). California runs its full Form 540; every other state uses its own brackets, deductions, exemptions and capital-gain rules for the tax year (sources in reference/states). Futures keep the federal 60/40 split; prop-firm payouts are taxed as income in every state with an income tax.", fields: [
      { p: "st.withholding", label: "State tax withheld (W-2 box 17)", type: "money", show: (s) => isStateCode(s.stateCode) && !noTax(s.stateCode) },
      { p: "st.estimatedPaid", label: "State estimated payments made", type: "money", show: (s) => isStateCode(s.stateCode) && !noTax(s.stateCode),
        help: "Payments for this tax year. Also add them to 'State & local income tax paid' under Deductions for the federal return." },
      { p: "st.usTreasuryInterest", label: "U.S. Treasury interest (included in Interest above)", type: "money", show: (s) => isStateCode(s.stateCode) && !noTax(s.stateCode) && s.stateCode !== "wa",
        help: "T-bills, notes, bonds and savings bonds: taxed federally, exempt from every state's income tax. Your 1099-INT box 3." },
      { p: "st.localRate", label: "Local income tax rate (city / county / school district)", type: "pct", show: (s) => isStateCode(s.stateCode) && !noTax(s.stateCode) && s.stateCode !== "wa",
        help: (s) => (LOCAL_HINT[s.stateCode] || "Leave at 0% if your city or county has no income tax.") + " Applied to state taxable income." },
      { p: "st.otherCredits", label: "Other state credits", type: "money", show: (s) => isStateCode(s.stateCode) && !noTax(s.stateCode) },
      { p: "ca.withholding", label: "CA tax withheld (W-2 box 17)", type: "money", show: (s) => s.stateCode === "ca" },
      { p: "ca.estimatedPaid", label: "CA estimated payments made (540-ES)", type: "money", show: (s) => s.stateCode === "ca",
        help: "Payments for this tax year. Also add CA payments made during the year to 'State & local income tax paid' under Deductions for the federal return." },
      { p: "ca.priorOverpayment", label: "Last year's CA refund applied", type: "money", show: (s) => s.stateCode === "ca" },
      { p: "ca.renter", label: "I rented my main home in California for at least half the year", type: "check", show: (s) => s.stateCode === "ca",
        help: "Renter's credit: $60 ($120 joint / head of household) if your California AGI is under the limit (2026: $55,830 / $111,660)." },
      { p: "ca.usTreasuryInterest", label: "U.S. Treasury interest (included in Interest above)", type: "money", show: (s) => s.stateCode === "ca",
        help: "T-bills, notes, bonds and savings bonds: taxed federally, exempt in California. Your 1099-INT box 3." },
      { p: "ca.miscItemized", label: "Tax-prep fees, investment & job expenses", type: "money", show: (s) => s.stateCode === "ca",
        help: "California still allows these over 2% of AGI if you itemize (e.g. a CPA's fee, investment newsletters, unreimbursed job costs)." },
      { p: "ca.otherCredits", label: "Other California credits", type: "money", show: (s) => s.stateCode === "ca" },
      { p: "ca.priorTax", label: "Last year's CA total tax (Form 540 line 64)", type: "money", blank: true, show: (s) => s.stateCode === "ca", help: "For California's underpayment-penalty safe harbor." },
      { p: "ca.priorAgi", label: "Last year's CA AGI (Form 540 line 17)", type: "money", blank: true, show: (s) => s.stateCode === "ca" },
      { p: "stateRate", label: "Your state income tax rate (rough)", type: "pct", show: (s) => s.stateCode === "other", help: "Applied to federal AGI for a rough estimate and the set-aside %. Pick your state above for the real calculation." },
    ]},
  ];

  let state = upgrade(load()) || E.defaults();
  // files/browser data saved before California was added: default to California and fill in the new fields
  function upgrade(x) {
    if (!x) return x;
    if (x.stateCode == null) x.stateCode = "ca";
    x.ca = Object.assign(E.defaults().ca, x.ca || {});
    x.adjustments = Object.assign(E.defaults().adjustments, x.adjustments || {});
    if (x.ageGroup == null) x.ageGroup = "";
    x.prop = x.prop || {}; x.trading = x.trading || {};
    if (!Array.isArray(x.prop.log)) x.prop.log = [];
    if (!Array.isArray(x.prop.expenseLog)) x.prop.expenseLog = [];
    if (!Array.isArray(x.trading.imports)) x.trading.imports = [];
    const blankRow = E.defaults().trading.carryback.years[0], had = x.trading.carryback || {};
    x.trading.carryback = { elect: !!had.elect, years: [0, 1, 2].map((i) => Object.assign({}, blankRow, (had.years || [])[i] || {})) };
    return x;
  }
  const $ = (s, el) => (el || document).querySelector(s);
  const get = (o, p) => p.split(".").reduce((x, k) => (x == null ? x : x[k]), o);
  const set = (o, p, v) => { const ks = p.split("."); let x = o; ks.slice(0, -1).forEach((k) => { x[k] = x[k] || {}; x = x[k]; }); x[ks[ks.length - 1]] = v; };
  const money = (v, cents) => { const n = Number(v) || 0; return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }); };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function load() { try { const s = localStorage.getItem(STORE); return s ? JSON.parse(s) : null; } catch (e) { return null; } }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* private window etc. */ } }

  function fieldHTML(f) {
    if (f.show && !f.show(state)) return "";
    const label = typeof f.label === "function" ? f.label(state) : f.label;
    const v = get(state, f.p);
    const id = "f_" + f.p.replace(/\./g, "_");
    const helpT = typeof f.help === "function" ? f.help(state) : f.help;
    const help = helpT ? `<small>${esc(helpT)}</small>` : "";
    if (f.type === "check") return `<label class="chk"><input type="checkbox" id="${id}" data-p="${f.p}" ${v ? "checked" : ""}> <span>${esc(label)}</span>${help}</label>`;
    if (f.type === "select") return `<label class="fld"><span>${esc(label)}</span><select id="${id}" data-p="${f.p}">${(typeof f.options === "function" ? f.options(state) : f.options).map(([k, t]) =>
      `<option value="${k}" ${String(v) === k ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>${help}</label>`;
    const shown = f.type === "pct" ? (v ? +(v * 100).toFixed(3) : "") : (v === "" || v == null || (v === 0 && !f.blank) ? (v === 0 ? "" : "") : v);
    const ph = f.ph || (f.type === "pct" ? "e.g. 5" : f.blank ? "same as box 1" : "0");
    return `<label class="fld"><span>${esc(label)}</span><span class="inwrap ${f.type}"><input id="${id}" data-p="${f.p}" data-t="${f.type}"
      inputmode="decimal" placeholder="${ph}" value="${esc(shown)}"></span>${help}</label>`;
  }

  function firmsHTML() {
    const firms = state.prop.firms && state.prop.firms.length ? state.prop.firms : [{ name: "", payouts: 0 }];
    return `<div class="firms">${firms.map((fm, i) => `<div class="firm"><input class="fname" data-i="${i}" placeholder="Firm name (e.g. Topstep)" value="${esc(fm.name || "")}">
      <span class="inwrap money"><input class="fpay" data-i="${i}" inputmode="decimal" placeholder="Payouts" value="${fm.payouts ? esc(fm.payouts) : ""}"></span>
      <button type="button" class="ghost del" data-i="${i}" title="Remove" aria-label="Remove firm">×</button></div>`).join("")}
      <button type="button" class="ghost add">+ Add another firm</button></div>`;
  }

  // ---------------- payout log / expense log / 1099-B imports (calculations in app/ledger.js)
  const LG = Ledger;
  const CAT_LABEL = Object.fromEntries(LG.EXPENSE_CATEGORIES);
  const PERIODS = ["Jan-Mar", "Apr-May", "Jun-Aug", "Sep-Dec"];
  let pending = [];          // 1099-B files waiting for review: [{ fileName, text, treat, columns, name }]
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const byDate = (a, b) => String(a.date || "9999").localeCompare(String(b.date || "9999"));

  function logRowsHTML(kind) {
    const rows = kind === "payout" ? state.prop.log : state.prop.expenseLog;
    if (!rows.length) return `<p class="meta empty">No ${kind === "payout" ? "payouts" : "expenses"} logged yet.</p>`;
    const firms = [...new Set(state.prop.log.map((r) => (r.firm || "").trim()).filter(Boolean))];
    const head = kind === "payout" ? "<th>Date</th><th>Firm</th><th>Amount</th><th>Note</th><th class='sa'>Set aside</th><th></th>"
      : "<th>Date</th><th>Category</th><th>Vendor</th><th>Amount</th><th>Note</th><th></th>";
    const cell = (i, k, v, cls, extra) => `<td class="${cls || ""}"><input class="lg" data-kind="${kind}" data-i="${i}" data-k="${k}" value="${esc(v == null ? "" : v)}" ${extra || ""}></td>`;
    return `<div class="logwrap"><table class="log"><thead><tr>${head}</tr></thead><tbody>${rows.map((r, i) => `<tr data-kind="${kind}" data-i="${i}">
      ${cell(i, "date", r.date, "d", `type="date"`)}
      ${kind === "payout" ? cell(i, "firm", r.firm, "", `list="firmlist" placeholder="Firm"`)
        : `<td><select class="lg" data-kind="${kind}" data-i="${i}" data-k="category">${LG.EXPENSE_CATEGORIES.map(([k, t]) => `<option value="${k}" ${r.category === k ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></td>
           ${cell(i, "vendor", r.vendor, "", `placeholder="Vendor"`)}`}
      ${cell(i, "amount", r.amount ? Number(r.amount).toLocaleString("en-US", { maximumFractionDigits: 2 }) : "", "amt", `inputmode="decimal" placeholder="0"`)}
      ${cell(i, "note", r.note, "", `placeholder="Note"`)}
      ${kind === "payout" ? `<td class="sa" data-sa="${i}"></td>` : ""}
      <td><button type="button" class="ghost del" data-act="logdel" data-kind="${kind}" data-i="${i}" aria-label="Remove">×</button></td></tr>`).join("")}</tbody></table></div>
      <datalist id="firmlist">${firms.map((f) => `<option value="${esc(f)}">`).join("")}</datalist>`;
  }
  function logToolbar(kind) {
    return `<div class="logbar"><button type="button" data-act="logadd" data-kind="${kind}">+ Add ${kind === "payout" ? "payout" : "expense"}</button>
      <label class="filebtn">Import CSV<input type="file" accept=".csv,.txt,text/csv" data-act="logimport" data-kind="${kind}"></label>
      <button type="button" class="ghost" data-act="logexport" data-kind="${kind}">Export CSV</button>
      <span class="logsum" id="logsum_${kind}"></span></div>`;
  }
  const typedFirms = () => (state.prop.firms || []).some((f) => Number(f.payouts) || (f.name || "").trim());
  const EXTRAS = {
    payouts: () => `${logToolbar("payout")}${logRowsHTML("payout")}
      <details class="totals" ${typedFirms() || !state.prop.log.length ? "open" : ""}><summary>Or type yearly totals per firm</summary>${firmsHTML()}</details>`,
    expenses: () => `<details class="totals" ${state.prop.expenseLog.length ? "open" : ""}><summary>Expense log (${state.prop.expenseLog.length})</summary>
      ${logToolbar("expense")}${logRowsHTML("expense")}</details>`,
    imports: importsHTML,
  };

  function importsHTML() {
    const im = state.trading.imports;
    const mtm = state.trading.tts && state.trading.mtm475;
    const list = im.length ? `<table class="imps"><thead><tr><th>Use</th><th>File</th><th>Year</th><th>Sales</th><th>Short-term</th><th>Long-term</th><th>§1256</th>${mtm ? "<th>Account</th>" : ""}<th></th></tr></thead><tbody>
      ${im.map((x, i) => { const s = x.summary || {}; const other = Number(x.year) !== Number(state.year); return `<tr class="${other || x.include === false ? "dim" : ""}">
        <td><input type="checkbox" data-act="impinc" data-i="${i}" ${x.include !== false ? "checked" : ""} aria-label="Include"></td>
        <td>${esc(x.name || x.fileName)}${other ? ` <small>(${x.year} - not this tax year)</small>` : ""}</td><td>${x.year}</td><td>${(s.rows || 0).toLocaleString()}</td>
        <td>${money((s.st || {}).gain)}</td><td>${money((s.lt || {}).gain)}</td><td>${money((s.f1256 || {}).gain)}</td>
        ${mtm ? `<td><select data-act="impacct" data-i="${i}"><option value="trading" ${x.account !== "investment" ? "selected" : ""}>Trading (§475)</option><option value="investment" ${x.account === "investment" ? "selected" : ""}>Investment</option></select></td>` : ""}
        <td><button type="button" class="ghost del" data-act="impdel" data-i="${i}" aria-label="Remove import">×</button></td></tr>`; }).join("")}</tbody></table>` : "";
    return `<div class="imports"><div class="logbar"><label class="filebtn primary">Import 1099-B (CSV)<input type="file" multiple accept=".csv,.txt,text/csv" data-act="bfile"></label>
      <button type="button" class="ghost" data-act="bpaste">Paste CSV text</button>
      <span class="logsum">From your broker's tax center: "Download 1099-B / realized gain-loss as CSV".</span></div>
      <div id="bpastebox" hidden><textarea id="bpastetext" rows="5" placeholder="Paste the CSV rows here, including the heading row"></textarea>
        <button type="button" data-act="bpastego">Read pasted text</button></div>
      ${pending.length ? previewHTML() : ""}${list}</div>`;
  }

  function previewHTML() {
    const p = pending[0];
    const res = LG.parse1099B(p.text, { year: state.year, treat: p.treat, columns: p.columns, headerRow: p.headerRow });
    p.result = res;
    const s = res.summary, cols = res.columns;
    const opts = (field) => `<select data-act="bmap" data-f="${field}"><option value="">(none)</option>${res.header.map((h, j) =>
      `<option value="${j}" ${cols[field] === j ? "selected" : ""}>${esc(h || "column " + (j + 1))}</option>`).join("")}</select>`;
    const tr = (label, t) => `<tr><td>${label}</td><td>${t.count}</td><td>${money(t.proceeds, true)}</td><td>${money(t.cost, true)}</td><td>${money(t.wash, true)}</td><td><b>${money(t.gain, true)}</b></td></tr>`;
    const boxes = Object.keys(s.boxes).sort();
    return `<div class="preview"><h4>Review import: ${esc(p.fileName)}${pending.length > 1 ? ` <small>(${pending.length - 1} more waiting)</small>` : ""}</h4>
      <div class="grid">
        <label class="fld"><span>Name</span><input data-act="bname" value="${esc(p.name)}"></label>
        <label class="fld"><span>This file has</span><select data-act="btreat">
          <option value="auto" ${p.treat === "auto" ? "selected" : ""}>Detect from the file (stocks, options, crypto, futures)</option>
          <option value="1256" ${p.treat === "1256" ? "selected" : ""}>Only futures / §1256 contracts (60/40)</option>
          <option value="securities" ${p.treat === "securities" ? "selected" : ""}>Only stocks, options, ETFs, crypto</option></select></label>
      </div>
      <details><summary>Columns found (change if a column was matched wrong)</summary><div class="grid map">${Object.entries(LG.B_LABELS).map(([f, l]) =>
        `<label class="fld"><span>${esc(l)}</span>${opts(f)}</label>`).join("")}</div></details>
      <table class="sum"><thead><tr><th></th><th>Sales</th><th>Proceeds</th><th>Cost</th><th>Wash sale</th><th>Gain (loss)</th></tr></thead><tbody>
        ${tr("Short-term", s.st)}${tr("Long-term", s.lt)}${tr("Futures §1256", s.f1256)}
        ${boxes.some((b) => b.length === 1) ? boxes.map((b) => tr(`&nbsp;&nbsp;Form 8949 box ${esc(b)}`, s.boxes[b])).join("") : ""}</tbody></table>
      ${res.issues.length ? `<ul class="warns">${res.issues.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
      ${res.rows.length ? `<details><summary>First ${Math.min(10, res.rows.length)} of ${res.rows.length.toLocaleString()} sales</summary><table class="rows"><thead><tr><th>Description</th><th>Acquired</th><th>Sold</th><th>Proceeds</th><th>Cost</th><th>Wash</th><th>Gain</th><th>Term</th></tr></thead><tbody>
        ${res.rows.slice(0, 10).map((r) => `<tr><td>${esc(r.desc)}</td><td>${esc(r.acquired)}</td><td>${esc(r.sold)}</td><td>${money(r.proceeds, true)}</td><td>${money(r.cost, true)}</td><td>${money(r.wash, true)}</td><td>${money(r.gain, true)}</td>
          <td>${r.term === "1256" ? "§1256" : r.term === "L" ? "Long" : "Short"}${r.termSource === "assumed" ? "?" : ""}</td></tr>`).join("")}</tbody></table></details>` : ""}
      <div class="logbar"><button type="button" class="primary" data-act="bok" ${res.rows.length ? "" : "disabled"}>Add to my ${state.year} return</button>
        <button type="button" class="ghost" data-act="bcancel">Skip this file</button></div>
      <p class="meta">Check the totals against the summary page of your 1099-B. Sales dated outside ${state.year} are left out.</p></div>`;
  }

  // Native app wrappers (Android app: window.AndroidBridge; Windows app: window.pywebview.api) save files and print
  // through the device's own dialogs; in a normal browser the usual download / print is used.
  const native = () => window.AndroidBridge || (window.pywebview && window.pywebview.api) || null;
  function download(name, text, type) {
    const nb = native();
    if (nb && nb.save_file) { nb.save_file(name, String(text)); return; }
    const blob = new Blob([text], { type: type || "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function onRecordInput(el) {
    const kind = el.dataset.kind, i = +el.dataset.i, k = el.dataset.k;
    const rows = kind === "payout" ? state.prop.log : state.prop.expenseLog;
    if (!rows[i]) return;
    if (k === "amount") { const v = LG.parseMoney(el.value); rows[i].amount = v == null ? 0 : Math.abs(v); }
    else rows[i][k] = el.value;
    schedule();
  }

  function onRecordChange(el) {
    const act = el.dataset.act;
    if (act === "logimport" || act === "bfile") {
      const files = [...el.files]; el.value = "";
      Promise.all(files.map((f) => f.text().then((text) => ({ f, text })))).then((all) => {
        if (act === "logimport") {
          const kind = el.dataset.kind, rows = kind === "payout" ? state.prop.log : state.prop.expenseLog;
          all.forEach(({ text }) => {
            const res = LG.parseLog(text, kind);
            const key = (r) => [r.date, Number(r.amount).toFixed(2), (kind === "payout" ? r.firm : r.vendor || "").trim().toLowerCase()].join("|");
            const have = new Set(rows.map(key));
            const fresh = res.rows.filter((r) => !have.has(key(r)));
            fresh.forEach((r) => rows.push(r));
            rows.sort(byDate);
            const dup = res.rows.length - fresh.length;
            alert(`Added ${fresh.length} ${kind === "payout" ? "payout" : "expense"}(s).` + (dup ? ` ${dup} already in your log were skipped.` : "") + (res.issues.length ? "\n\n" + res.issues.slice(0, 8).join("\n") : ""));
          });
        } else {
          all.forEach(({ f, text }) => pending.push({ fileName: f.name, name: f.name.replace(/\.[^.]+$/, ""), text, treat: "auto" }));
        }
        save(); buildForm(); render();
        if (act === "bfile") { const pv = $(".preview"); if (pv) pv.scrollIntoView({ block: "nearest" }); }
      });
      return true;
    }
    if (act === "btreat") { pending[0].treat = el.value; buildForm(); return true; }
    if (act === "bmap") {
      const p = pending[0]; p.columns = Object.assign({}, p.result.columns); p.headerRow = p.result.headerRow;
      if (el.value === "") delete p.columns[el.dataset.f]; else p.columns[el.dataset.f] = +el.value;
      buildForm(); return true;
    }
    if (act === "bname") { pending[0].name = el.value; return true; }
    if (act === "impinc") { state.trading.imports[+el.dataset.i].include = el.checked; schedule(); buildForm(); return true; }
    if (act === "impacct") { state.trading.imports[+el.dataset.i].account = el.value; schedule(); return true; }
    return false;
  }

  function onRecordClick(el) {
    const act = el.dataset.act; if (!act) return false;
    const kind = el.dataset.kind;
    if (act === "logadd") {
      const rows = kind === "payout" ? state.prop.log : state.prop.expenseLog;
      const last = rows[rows.length - 1];
      const d = String(state.year) === today().slice(0, 4) ? today() : `${state.year}-12-31`;
      rows.push(kind === "payout" ? { date: d, firm: last ? last.firm : "", amount: 0, note: "" } : { date: d, category: last ? last.category : "evaluations", vendor: "", amount: 0, note: "" });
      buildForm(); schedule();
      const inputs = document.querySelectorAll(`tr[data-kind="${kind}"][data-i="${rows.length - 1}"] input.lg[data-k="amount"]`);
      // jump into the new amount box only with a mouse; on phones that pops the keyboard and zooms before you're ready
      if (inputs[0] && window.matchMedia && window.matchMedia("(pointer: fine)").matches) inputs[0].focus();
    } else if (act === "logdel") {
      (kind === "payout" ? state.prop.log : state.prop.expenseLog).splice(+el.dataset.i, 1); buildForm(); schedule();
    } else if (act === "logexport") {
      const rows = (kind === "payout" ? state.prop.log : state.prop.expenseLog).slice().sort(byDate);
      download(`${kind === "payout" ? "payouts" : "expenses"}-${state.year}.csv`, LG.logCSV(rows, kind));
    } else if (act === "bpaste") { const b = $("#bpastebox"); b.hidden = !b.hidden; if (!b.hidden) $("#bpastetext").focus(); }
    else if (act === "bpastego") {
      const t = $("#bpastetext").value; if (!t.trim()) return true;
      pending.push({ fileName: "pasted text", name: "Pasted 1099-B", text: t, treat: "auto" }); buildForm();
    } else if (act === "bok") {
      const p = pending.shift(), res = p.result;
      state.trading.imports.push({ id: Date.now(), name: p.name || p.fileName, fileName: p.fileName, year: Number(state.year), account: "trading", include: true,
        treat: p.treat, importedAt: new Date().toISOString(), summary: res.summary, columns: res.columns, issues: res.issues });
      save(); buildForm(); render();
    } else if (act === "bcancel") { pending.shift(); buildForm(); }
    else if (act === "impdel") {
      const x = state.trading.imports[+el.dataset.i];
      if (confirm(`Remove the import "${x.name || x.fileName}"?`)) { state.trading.imports.splice(+el.dataset.i, 1); save(); buildForm(); render(); }
    } else return false;
    return true;
  }

  // Totals under each log, set-aside per payout, and rows dated in another year (called from render)
  function renderRecords(r, mPayout) {
    const info = r.records; if (!info) return;
    const year = r.year;
    const pay = info.payouts, ex = info.expenses;
    const ps = $("#logsum_payout");
    if (ps) ps.innerHTML = state.prop.log.length ? `<b>${money(pay.total)}</b> in ${year} from ${pay.rows.length} payout${pay.rows.length === 1 ? "" : "s"}`
      + (pay.total ? ` · ${PERIODS.map((n, i) => `${n} ${money(pay.byPeriod[i])}`).join(" · ")}` : "") + (pay.otherYear ? ` · <span class="o">${pay.otherYear} dated in another year</span>` : "") : "";
    const es = $("#logsum_expense");
    if (es) es.innerHTML = state.prop.expenseLog.length ? `<b>${money(ex.total)}</b> in ${year}` + (ex.otherYear ? ` · <span class="o">${ex.otherYear} dated in another year</span>` : "") : "";
    document.querySelectorAll("table.log tr[data-i]").forEach((tr) => {
      const rows = tr.dataset.kind === "payout" ? state.prop.log : state.prop.expenseLog;
      const x = rows[+tr.dataset.i]; if (!x) return;
      tr.classList.toggle("dim", !!x.date && Number(String(x.date).slice(0, 4)) !== year);
    });
    document.querySelectorAll("td[data-sa]").forEach((td) => {
      const x = state.prop.log[+td.dataset.sa];
      td.textContent = x && Number(x.amount) && !(x.date && Number(String(x.date).slice(0, 4)) !== year) ? money(Number(x.amount) * mPayout.total) : "";
    });
  }

  function buildForm() {
    $("#cards").innerHTML = CARDS.map((c) => `<section class="card" id="c_${c.id}"><h2>${esc(typeof c.title === "function" ? c.title(state) : c.title)}</h2>${c.help ? `<p class="sub">${esc(c.help)}</p>` : ""}
      ${c.extra ? EXTRAS[c.extra]() : ""}<div class="grid">${c.fields.map(fieldHTML).join("")}</div></section>`).join("");
  }

  function parseVal(t, raw) {
    if (t === "pct") { const n = parseFloat(String(raw).replace(/[%\s,]/g, "")); return isFinite(n) ? n / 100 : 0; }
    const s = String(raw).trim();
    if (s === "") return "";
    const neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/[$\s]/g, ""));
    const n = parseFloat(s.replace(/[()$,\s-]/g, ""));
    if (!isFinite(n)) return "";
    return (t === "money" || t === "int") ? Math.abs(n) : (neg ? -n : n);
  }

  function onInput(e) {
    const el = e.target;
    if (el.classList.contains("lg")) { onRecordInput(el); return; }
    if (el.dataset.act) { if (e.type === "change" || el.dataset.act === "bname") onRecordChange(el); return; }
    if (el.classList.contains("fname") || el.classList.contains("fpay")) {
      const i = +el.dataset.i; state.prop.firms = state.prop.firms && state.prop.firms.length ? state.prop.firms : [{ name: "", payouts: 0 }];
      if (el.classList.contains("fname")) state.prop.firms[i].name = el.value; else { const v = parseVal("money", el.value); state.prop.firms[i].payouts = v === "" ? 0 : v; }
    } else if (el.dataset.p) {
      const f = CARDS.flatMap((c) => c.fields).find((x) => x.p === el.dataset.p);
      let v;
      if (f.type === "check") v = el.checked;
      else if (f.type === "select") v = f.p === "year" ? Number(el.value) : el.value;
      else { v = parseVal(f.type, el.value); if (v === "" && !f.blank) v = 0; }
      set(state, f.p, v);
      if (f.rebuild) { buildForm(); const el2 = document.getElementById(el.id); if (el2) el2.focus(); }
    } else return;
    schedule();
  }

  let timer;
  function schedule() { clearTimeout(timer); timer = setTimeout(() => { save(); render(); }, 120); }

  function render() {
    let r;
    try { r = E.compute(state); } catch (err) { $("#result").innerHTML = `<p class="warn">Could not calculate: ${esc(err.message)}</p>`; return; }
    const s = r.summary, ca = s.ca || s.state;       // California or any other state (app/states.js)
    const empty = !s.agi && !s.totalTax && !s.payments && !s.grossProp;
    const mPayout = E.marginal(state, "payout"), mFut = E.marginal(state, "futures");
    const fmtD = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const dates = E.dueDates(r.year + 1).map(fmtD);
    const caDates = E.dueDates(r.year + 1, { dc: false }).map(fmtD);
    const stName = s.ca ? "California" : s.state ? s.state.name : "state";
    const pct = (x) => Math.round(x * 100) + "%";
    const oweLine = (label, bal) => `<dt>${label}</dt><dd class="${bal >= 0 ? "o" : "r"}">${bal >= 0 ? "owe " + money(bal) : "refund " + money(-bal)}</dd>`;
    const hasState = !!ca || !!s.stateTaxRough;
    const combined = ca ? s.combinedBalance : s.balance;
    $("#result").innerHTML = `
      ${empty ? `<div class="big"><span>Your estimate</span><b>$0</b><p class="meta">Enter your payouts, trading results and other income on the left, or <a href="#" id="demo2">try an example</a>.</p></div>`
        : `<div class="big ${combined >= 0 ? "owe" : "refund"}"><span>${combined >= 0 ? "Estimated amount you owe" : "Estimated refund"}${ca ? " (federal + " + stName + ")" : ""}</span><b>${money(Math.abs(combined))}</b></div>`}
      <dl class="kv">
        ${ca ? oweLine("Federal", s.balance) + oweLine(stName, ca.balance) : ""}
        <dt>Total federal tax</dt><dd>${money(s.totalTax)}</dd>
        <dt>&nbsp;&nbsp;Income tax${s.taxableIncome > 0 ? ` <small>(${Math.round(s.taxBracket * 100)}% bracket; ${(s.incomeTaxAfter / s.taxableIncome * 100).toFixed(1)}% of taxable income)</small>` : ""}</dt><dd>${money(s.incomeTaxAfter)}</dd>
        <dt>&nbsp;&nbsp;Self-employment tax${s.seTax ? ` <small>(${(s.seRateNow * 100).toFixed(1)}% rate; ${(s.seRateEff * 100).toFixed(1)}% of profit)</small>` : ""}</dt><dd>${money(s.seTax)}</dd>
        ${s.amt ? `<dt>&nbsp;&nbsp;Alternative minimum tax</dt><dd>${money(s.amt)}</dd>` : ""}
        ${s.niit || s.addlMed ? `<dt>&nbsp;&nbsp;Medicare surtax + NIIT</dt><dd>${money(s.addlMed + s.niit)}</dd>` : ""}
        ${ca ? `<dt>Total ${stName} tax</dt><dd>${money(ca.totalTax)}</dd>` : ""}
        <dt>Paid so far</dt><dd>${money(s.payments + (ca ? ca.payments : 0))}</dd>
        <dt>Adjusted gross income</dt><dd>${money(s.agi)}</dd>
        <dt>Taxable income</dt><dd>${money(s.taxableIncome)}${ca ? ` <small>(${s.ca ? "CA" : stName} ${money(ca.taxableIncome)})</small>` : ""}</dd>
        <dt>Effective rate (of AGI)</dt><dd>${(((ca ? s.combinedTax : s.totalTax) / (s.agi || 1)) * 100 * (s.agi > 0 ? 1 : 0)).toFixed(1)}%</dd>
      </dl>
      <div class="setaside"><b>Set aside ${pct(mPayout.total)}</b> of each new prop payout for taxes
        <small>(${pct(mPayout.federal)} federal${hasState ? ` + ${pct(mPayout.state)} ${stName}` : ""}). Futures gains: ${pct(mFut.total)}.</small></div>
      ${retirementBox(s)}
      ${s.stateTaxRough ? `<p class="meta">Rough state tax at ${+(Number(state.stateRate) * 100).toFixed(2)}% of AGI: ${money(s.stateTaxRough)} (not included in the amount above).</p>` : ""}
      ${thisYearSchedule(r, s, fmtD)}
      <h3>Next year's estimated payments</h3>
      <p class="meta"><b>Federal:</b> pay at least <b>${money(s.nextQuarterly)}</b> each quarter (${dates.join(", ")}) to be safe from the underpayment penalty
        (${s.highIncomeSafeHarbor ? "110%" : "100%"} of this year's tax, less your current withholding).</p>
      ${s.ca ? `<p class="meta"><b>California:</b> ${ca.nextInstallments.some((x) => x > 0)
        ? `pay ${money(ca.nextInstallments[0])} by ${caDates[0]}, ${money(ca.nextInstallments[1])} by ${caDates[1]}, nothing in September, and ${money(ca.nextInstallments[3])} by ${caDates[3]}`
        : "no estimated payments needed if your withholding stays the same"}
        (${ca.currentOnly ? "90%" : ca.highIncomeSafeHarbor ? "110%" : "100%"} of this year's California tax, split 30% / 40% / 0% / 30%).</p>` : ""}
      ${r.warnings.length ? `<h3>Check these (${r.warnings.length})</h3><ul class="warns">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
      ${s.carryover.st || s.carryover.lt ? `<p class="meta">Capital loss to carry to next year: short-term ${money(s.carryover.st)}, long-term ${money(s.carryover.lt)}.</p>` : ""}
      ${s.qbiCarryforward ? `<p class="meta">QBI loss to carry to next year: ${money(s.qbiCarryforward)}.</p>` : ""}
      ${s.carryback && s.carryback.absorbed ? `<h3>Futures loss carryback</h3><p class="meta">${money(s.carryback.absorbed)} of your ${money(s.carryback.eligible)} futures loss goes back to
        ${s.carryback.years.filter((x) => x.absorbed).map((x) => `${x.year} (${money(x.absorbed)}${x.refund != null ? `, refund about ${money(x.refund)}` : ", enter that year's taxable income for a refund estimate"})`).join(", ")}.
        ${s.carryback.refund ? `<b>Estimated refund of earlier years' tax: ${money(s.carryback.refund)}</b> (income tax only; file Form 1045 within a year, or Form 1040-X). It isn't included in the amount you owe above.` : ""}
        ${s.carryback.unused ? `${money(s.carryback.unused)} couldn't be absorbed and stays with ${r.year}.` : ""}</p>` : ""}`;

    const sections = [];
    r.lines.forEach((l) => { let g = sections.find((x) => x.name === l.section); if (!g) sections.push(g = { name: l.section, items: [] }); g.items.push(l); });
    $("#worksheet").innerHTML = sections.map((g) => `<h3>${esc(g.name)}</h3><table>${g.items.map((l) =>
      `<tr><td class="n">${esc(l.label)}${l.formula ? `<small>${esc(l.formula)}</small>` : ""}</td><td class="v">${money(l.value, true)}</td>
       <td class="c">${esc(l.cite)}</td></tr>`).join("")}</table>`).join("");
    renderRecords(r, mPayout);
    $("#stamp").textContent = `Tax year ${r.year} · ${({ single: "Single", mfj: "Married filing jointly", mfs: "Married filing separately", hoh: "Head of household", qss: "Qualifying surviving spouse" })[state.status]} · calculated ${new Date().toLocaleString()}`;
  }

  // Most you could put into a solo 401(k) / SEP-IRA, and the tax that would save (federal + state, by recalculating)
  function retirementBox(s) {
    const m = s.retirementMax;
    if (!m || !(m.solo > 0)) return "";
    let saved = 0;
    const room = m.solo - m.deducted;
    if (room >= 1) {
      try {
        const x = JSON.parse(JSON.stringify(state));
        x.adjustments.retirement = m.solo;
        const s2 = E.compute(x).summary;
        saved = (s.combinedTax - s2.combinedTax);
      } catch (e) { saved = 0; }
    }
    return `<div class="setaside"><b>Retirement: up to ${money(m.solo)}</b> deductible with a solo 401(k) (${money(m.sep)} with a SEP-IRA).
      <small>${room >= 1 ? `Putting in the full ${money(m.solo)}${m.deducted ? ` instead of ${money(m.deducted)}` : ""} would cut this year's tax by about <b>${money(saved)}</b>${saved > 0 && room > 0 ? ` (${Math.round(saved / room * 100)}% of the extra amount)` : ""}. The money stays yours, invested for retirement.`
        : "You're contributing the maximum."} A solo 401(k) must be opened by Dec 31 for employee deferrals; a SEP-IRA can be opened and funded until your filing deadline.</small></div>`;
  }

  // This year's estimated tax: cumulative amounts to have paid by each due date to avoid the underpayment penalty
  // (regular installment method, IRC §6654(d): 25% of the required annual payment per quarter; withholding counts as paid evenly)
  function thisYearSchedule(r, s, fmtD) {
    const req = s.requiredThisYear;
    if (!(req > 0) || !isFinite(req)) return "";
    const need = Math.max(0, req - s.withholdingTotal);
    if (need < 1) return "";
    const dates = E.dueDates(r.year).map(fmtD);
    const est = Math.max(0, s.paidThisYear - s.withholdingTotal);
    const cum = [0.25, 0.5, 0.75, 1].map((q) => need * q);
    const today = new Date();
    const due = E.dueDates(r.year);
    let nextIdx = due.findIndex((d) => d >= new Date(today.getFullYear(), today.getMonth(), today.getDate()));
    const nextTxt = nextIdx >= 0 && cum[nextIdx] - est > 0
      ? ` <b>Next: ${money(cum[nextIdx] - est)} by ${dates[nextIdx]}</b> to catch up.` : nextIdx >= 0 ? " You're on track so far." : "";
    return `<h3>This year's estimated payments (${r.year})</h3><p class="meta">To avoid the federal underpayment penalty, have paid at least
      ${cum.map((c, i) => `${money(c)} by ${dates[i]}`).join(", ")} in estimated tax (on top of withholding; total needed ${money(need)}).
      You've entered ${money(est)} paid.${nextTxt} If most of your payouts came late in the year, Form 2210's annualized method can lower or remove the penalty.</p>`;
  }

  function empty() { const s = E.compute(state).summary; return !s.agi && !s.totalTax && !s.payments && !s.grossProp; }

  // Example: single prop trader in 2026 with a part-time job and a personal futures account
  function example() {
    const d = E.defaults();
    d.year = 2026; d.status = "single";
    d.prop.firms = [{ name: "", payouts: 0 }];
    d.prop.log = [["2026-01-22", "Topstep", 6000], ["2026-02-19", "Lucid Trading", 4500], ["2026-03-27", "Topstep", 9000],
      ["2026-04-30", "Lucid Trading", 7000], ["2026-06-12", "Topstep", 12000], ["2026-07-24", "Lucid Trading", 8000],
      ["2026-09-04", "Topstep", 10500], ["2026-10-16", "Lucid Trading", 12000], ["2026-11-13", "Topstep", 10500]]
      .map(([date, firm, amount]) => ({ date, firm, amount, note: "" }));
    d.prop.expenseLog = [["2026-01-03", "evaluations", "Topstep", 1650], ["2026-01-10", "evaluations", "Lucid Trading", 1250],
      ["2026-02-14", "resets", "Topstep", 850], ["2026-03-01", "equipment", "Monitor + PC", 2200], ["2026-05-02", "evaluations", "Lucid Trading", 1000]]
      .map(([date, category, vendor, amount]) => ({ date, category, vendor, amount, note: "" }));
    Object.assign(d.prop.expenses, { platformData: 1440, software: 600, internetPhone: 480, education: 500 });
    d.prop.homeOfficeSqFt = 120;
    d.trading.futures1256 = 12500; d.trading.shortTerm = -4200;
    d.income.wages = 32000; d.income.withholding = 2400; d.income.interest = 350;
    d.adjustments.retirement = 8000; d.adjustments.seHealthInsurance = 3600;
    d.itemized.stateLocalIncomeTax = 4200; d.itemized.charityCash = 600;
    d.payments.estimatedPaid = 9000;
    d.prior.totalTax = 14200; d.prior.agi = 88000;
    d.stateCode = "ca";
    Object.assign(d.ca, { withholding: 650, estimatedPaid: 2400, priorTax: 3100, priorAgi: 88000 });
    return d;
  }

  // ---------------- events
  document.addEventListener("DOMContentLoaded", () => {
    buildForm(); render();
    $("#cards").addEventListener("input", onInput);
    $("#cards").addEventListener("change", onInput);
    $("#cards").addEventListener("click", (e) => {
      if (onRecordClick(e.target)) return;
      if (e.target.classList.contains("add")) { state.prop.firms = (state.prop.firms || []).concat([{ name: "", payouts: 0 }]); buildForm(); schedule(); }
      if (e.target.classList.contains("del")) { state.prop.firms.splice(+e.target.dataset.i, 1); if (!state.prop.firms.length) state.prop.firms = [{ name: "", payouts: 0 }]; buildForm(); schedule(); }
    });
    $("#cards").addEventListener("focusout", (e) => {   // tidy money formatting after typing
      const el = e.target; if (!el.matches("input[data-t='money'], input[data-t='signed'], .fpay, input.lg[data-k='amount']")) return;
      const v = el.classList.contains("lg") ? LG.parseMoney(el.value) : parseVal(el.dataset.t || "money", el.value); if (v != null && v !== "" && v !== 0) el.value = Number(el.classList.contains("lg") ? Math.abs(v) : v).toLocaleString("en-US", { maximumFractionDigits: 2 });
    });
    $("#print").onclick = () => { const nb = native(); if (nb && nb.print_page) nb.print_page(); else window.print(); };
    const demo = () => { if (empty() || confirm("Replace your numbers with the example?")) { state = example(); save(); buildForm(); render(); } };
    $("#demo").onclick = demo;
    document.addEventListener("click", (e) => { if (e.target.id === "demo2") { e.preventDefault(); demo(); } });
    if (new URLSearchParams(location.search).has("demo")) { state = example(); buildForm(); render(); }
    $("#reset").onclick = () => { if (confirm("Clear all numbers and start over?")) { state = E.defaults(); save(); buildForm(); render(); } };
    $("#saveFile").onclick = () => download(`trading-taxes-${state.year}.json`, JSON.stringify(state, null, 2), "application/json");
    $("#loadFile").onchange = (e) => {
      const f = e.target.files[0]; if (!f) return;
      f.text().then((t) => { try { state = upgrade(Object.assign(E.defaults(), JSON.parse(t))); save(); buildForm(); render(); } catch (err) { alert("That file isn't a saved calculator file."); } });
      e.target.value = "";
    };
  });
})();
