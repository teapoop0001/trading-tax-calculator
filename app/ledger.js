/* Trading Tax Calculator - records: the prop payout log, the business-expense log and broker 1099-B imports.
   Pure functions (no screen code), shared by the app and the tests:
     parseCSV(text)                  -> array of rows (array of strings); handles quotes, commas/tabs/semicolons, BOM
     parseMoney(s)                   -> number or null; "$1,234.50", "(12.00)", "-12", "1,234-" all work
     parseDate(s)                    -> "YYYY-MM-DD" or null; MM/DD/YYYY, MM/DD/YY, YYYY-MM-DD, "Mar 4, 2026", with or without time
     parseLog(text, kind)            -> { rows, issues }   payout or expense log rows from a CSV (date, firm/category, amount...)
     logCSV(rows, kind)              -> CSV text           to save the log as a spreadsheet
     detectColumns(headerRow)        -> { field: columnIndex }
     parse1099B(text, opts)          -> { columns, header, rows, summary, issues }   a broker's 1099-B / realized gain-loss CSV
     summarize1099B(rows, opts)      -> per-term / per-Form-8949-box totals
     apply(input)                    -> { input, lines, warnings, info }  folds the logs and imports into the numbers the
                                        tax engine reads (prop.firms, prop.expenses, trading.*). The saved input is unchanged.
   Gain on each 1099-B row = proceeds (box 1d) - cost basis (box 1e) + wash sale loss disallowed (box 1g); Form 8949
   column (h) = (d) - (e) + (g). Holding period: long-term if sold more than one year after it was bought (IRC §1222);
   Rev. Rul. 66-7 counts from the day after purchase, so a sale on the 1-year anniversary is still short-term. */
(function (root) {
  const EXPENSE_CATEGORIES = [
    ["evaluations", "Evaluation / challenge fees"], ["resets", "Resets & activation fees"],
    ["platformData", "Platform & market data"], ["software", "Software, indicators, journals"],
    ["equipment", "Computer & equipment"], ["internetPhone", "Internet & phone (business share)"],
    ["education", "Education, courses, coaching"], ["other", "Other business expense"]];

  // ---------------------------------------------------------------- CSV and value parsing
  function parseCSV(text) {
    text = String(text || "").replace(/^﻿/, "");
    const firstLines = text.split(/\r?\n/).slice(0, 30).join("\n");
    const count = (ch) => (firstLines.match(new RegExp("\\" + ch, "g")) || []).length;
    const delim = count("\t") > count(",") ? "\t" : count(";") > count(",") * 2 ? ";" : ",";
    const rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"' && cell.trim() === "") { q = true; cell = ""; }
      else if (ch === delim) { row.push(cell.trim()); cell = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(cell.trim()); rows.push(row); row = []; cell = "";
      } else cell += ch;
    }
    if (cell !== "" || row.length) { row.push(cell.trim()); rows.push(row); }
    return rows.filter((r) => r.some((c) => c !== ""));
  }

  function parseMoney(s) {
    if (s == null) return null;
    if (typeof s === "number") return isFinite(s) ? s : null;
    let t = String(s).trim();
    if (!t || /^(--?|n\/?a|none|various|\*+)$/i.test(t)) return null;
    let neg = false;
    t = t.replace(/[$€£\s,]|USD/gi, "");
    if (t.startsWith("-")) { neg = true; t = t.slice(1); }
    else if (t.startsWith("+")) t = t.slice(1);
    if (/^\(.*\)$/.test(t)) { neg = !neg; t = t.slice(1, -1); }     // "(12.00)", "$(12.00)"
    if (/-$/.test(t)) { neg = !neg; t = t.slice(0, -1); }           // "1,234.00-" (some brokers)
    if (!/^\d*\.?\d+$/.test(t)) return null;
    const n = parseFloat(t);
    return neg ? -n : n;
  }

  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  const pad = (n) => String(n).padStart(2, "0");
  function validYmd(y, m, d) {
    if (y < 100) y += y < 70 ? 2000 : 1900;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
  }
  function parseDate(s) {
    if (s == null) return null;
    const t = String(s).trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[ap]\.?m\.?)?.*$/i, "").replace(/T\d.*$/, "");
    let m;
    if ((m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) return validYmd(+m[1], +m[2], +m[3]);
    if ((m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/))) return validYmd(+m[3], +m[1], +m[2]);   // US order
    if ((m = t.match(/^(\d{4})(\d{2})(\d{2})$/))) return validYmd(+m[1], +m[2], +m[3]);
    const mon = (w) => MONTHS[w.toLowerCase()] || MONTHS[w.slice(0, 3).toLowerCase()];
    if ((m = t.match(/^([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/i)) && mon(m[1])) return validYmd(+m[3], mon(m[1]), +m[2]);
    if ((m = t.match(/^(\d{1,2})[\s-]([a-z]{3,9})[\s,-]+(\d{2,4})$/i)) && mon(m[2])) return validYmd(+m[3], mon(m[2]), +m[1]);
    return null;
  }
  const yearOf = (ymd) => (ymd ? +ymd.slice(0, 4) : null);

  // Long-term = held more than one year: sold after the 1-year anniversary of the purchase date (Feb 29 -> Feb 28).
  function isLongTerm(acquired, sold) {
    if (!acquired || !sold) return null;
    const [y, m, d] = acquired.split("-").map(Number);
    const anniv = validYmd(y + 1, m, d) || validYmd(y + 1, m, d - 1);
    return sold > anniv;
  }

  const norm = (h) => String(h || "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z0-9]+/g, "");
  const r2 = (x) => Math.round(x * 100) / 100;

  // ---------------------------------------------------------------- payout / expense logs
  const LOG_FIELDS = {
    payout: { date: ["date", "paid", "paydate", "payoutdate", "datepaid", "transactiondate", "posted", "postingdate"],
              firm: ["firm", "propfirm", "company", "payer", "from", "source", "name", "description", "memo", "merchant"],
              amount: ["amount", "payout", "payouts", "net", "netamount", "received", "credit", "deposit", "value", "usd"],
              note: ["note", "notes", "comment", "comments", "reference", "account"] },
    expense: { date: ["date", "paid", "transactiondate", "posted", "postingdate", "purchasedate"],
               category: ["category", "type", "expensetype", "kind"],
               vendor: ["vendor", "payee", "merchant", "description", "name", "to", "store", "memo"],
               amount: ["amount", "cost", "price", "debit", "total", "charge", "value", "usd"],
               note: ["note", "notes", "comment", "comments", "reference"] },
  };
  function matchLogColumns(header, kind) {
    const spec = LOG_FIELDS[kind], cols = {}, used = new Set();
    for (const [field, names] of Object.entries(spec)) {
      for (const name of names) {
        const i = header.findIndex((h, j) => !used.has(j) && norm(h) === name);
        if (i >= 0) { cols[field] = i; used.add(i); break; }
      }
    }
    return cols;
  }
  // Category names a person (or a bank export) might use -> expense keys
  function guessCategory(text) {
    const t = norm(text);
    const exact = EXPENSE_CATEGORIES.find(([k, label]) => t === norm(k) || t === norm(label));
    if (exact) return exact[0];
    if (/eval|challenge|combine|assessment|audition|subscription/.test(t)) return "evaluations";
    if (/reset|activation|reactivat/.test(t)) return "resets";
    if (/data|platform|ninja|tradovate|rithmic|cqg|sierra|quantower|tradingview|cme/.test(t)) return "platformData";
    if (/software|indicator|journal|app|plugin|tradezella|edgewonk/.test(t)) return "software";
    if (/computer|monitor|laptop|equipment|keyboard|desk|chair|hardware|pc/.test(t)) return "equipment";
    if (/internet|phone|wifi|cell|mobile|isp|comcast|xfinity|verizon|att|tmobile|spectrum/.test(t)) return "internetPhone";
    if (/course|education|coach|mentor|book|class|training|seminar/.test(t)) return "education";
    return "other";
  }

  function parseLog(text, kind) {
    const rows = parseCSV(text), issues = [], out = [];
    if (!rows.length) return { rows: out, issues: ["The file is empty."] };
    const hi = rows.findIndex((r) => { const c = matchLogColumns(r, kind); return c.date != null && c.amount != null; });
    if (hi < 0) return { rows: out, issues: [`Couldn't find a header row with "Date" and "Amount" columns.`] };
    const cols = matchLogColumns(rows[hi], kind);
    let negatives = 0;
    rows.slice(hi + 1).forEach((r, k) => {
      const date = parseDate(r[cols.date]), amt = parseMoney(r[cols.amount]);
      if (kind === "payout" && amt != null && amt < 0) { negatives++; return; }      // withdrawals in a bank export
      if ((amt == null && !date) || r.some((c) => /^(grand\s*)?(sub)?totals?\b/i.test(c))) return;   // blank / total line
      if (amt == null || !date) { issues.push(`Row ${hi + k + 2}: ${amt == null ? "no amount" : "date not recognised"} - skipped.`); return; }
      const cell = (f) => (cols[f] != null ? r[cols[f]] || "" : "");
      if (kind === "payout") out.push({ date, firm: cell("firm"), amount: Math.abs(amt), note: cell("note") });
      else {
        const cat = cols.category != null ? guessCategory(cell("category")) : guessCategory(cell("vendor"));
        out.push({ date, category: cat, vendor: cell("vendor"), amount: Math.abs(amt), note: cell("note") });
      }
    });
    if (negatives) issues.push(`${negatives} negative amount(s) (money going out) were skipped - only deposits count as payouts.`);
    return { rows: out, issues };
  }

  const csvCell = (v) => { const s = String(v == null ? "" : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  function logCSV(rows, kind) {
    const head = kind === "payout" ? ["Date", "Firm", "Amount", "Note"] : ["Date", "Category", "Vendor", "Amount", "Note"];
    const lines = (rows || []).map((r) => (kind === "payout" ? [r.date, r.firm, r.amount, r.note] : [r.date, r.category, r.vendor, r.amount, r.note]).map(csvCell).join(","));
    return [head.join(",")].concat(lines).join("\r\n") + "\r\n";
  }

  // IRS estimated-tax periods (Form 2210 Schedule AI): Jan-Mar, Apr-May, Jun-Aug, Sep-Dec
  function period(ymd) { const m = +ymd.slice(5, 7); return m <= 3 ? 0 : m <= 5 ? 1 : m <= 8 ? 2 : 3; }

  function logTotals(log, year, keyFn) {
    const inYear = [], other = [];
    (log || []).forEach((r) => {
      const amt = parseMoney(r.amount);
      if (!amt) return;
      if (r.date && yearOf(r.date) !== year) other.push(r); else inYear.push(Object.assign({}, r, { amount: Math.abs(amt) }));
    });
    const by = {}, byPeriod = [0, 0, 0, 0];
    inYear.forEach((r) => { const k = keyFn(r); by[k] = (by[k] || 0) + r.amount; if (r.date) byPeriod[period(r.date)] += r.amount; });
    Object.keys(by).forEach((k) => { by[k] = r2(by[k]); });
    return { rows: inYear, by, byPeriod: byPeriod.map(r2), total: r2(inYear.reduce((s, r) => s + r.amount, 0)), otherYear: other.length,
             undated: inYear.filter((r) => !r.date).length };
  }
  const firmKey = (r) => (r.firm || "").trim() || "Unnamed firm";

  // ---------------------------------------------------------------- 1099-B import
  // Each field: exact names first, then a test on the normalised header. Order matters (wash before gain/loss, etc).
  const B_FIELDS = [
    ["wash", ["1g", "washsalelossdisallowed", "washsale", "washsaleloss", "disallowedloss", "washsaleadjustment", "washsaledisallowed", "adjustment", "adjustments", "adjustmentamount", "amountofadjustment", "8949adjustment", "adjustmentstogainorloss"], (h) => /wash/.test(h) || /disallow/.test(h)],
    ["proceeds", ["1d", "proceeds", "grossproceeds", "salesproceeds", "totalproceeds", "proceedsamount", "saleproceeds", "salesprice", "amountreceived"], (h) => /proceed/.test(h)],
    ["cost", ["1e", "costbasis", "cost", "basis", "costorotherbasis", "adjustedcostbasis", "adjustedbasis", "totalcost", "costbasisamount"], (h) => /cost|basis/.test(h)],
    ["acquired", ["1b", "dateacquired", "acquired", "acquireddate", "opendate", "dateopened", "purchasedate", "datepurchased", "buydate", "openingdate", "tradedateacquired"], (h) => /acqui|purchas|opened|opendate|buydate|openingdate|bought|buytime/.test(h)],
    ["sold", ["1c", "datesold", "sold", "solddate", "saledate", "closedate", "dateclosed", "datedisposed", "datesoldordisposed", "selldate", "closingdate", "datesoldorexchanged"], (h) => /sold|dispos|closed|closedate|closingdate|saledate|selldate|selltime/.test(h)],
    ["gain", ["gainloss", "gain", "realizedgainloss", "netgainloss", "pl", "pnl", "profitloss", "realizedpl", "realizedpnl", "gainorloss", "totalgainloss", "realizedgain", "netpl", "amountofgainorloss"], (h) => /gain|profit|^p(n)?l$|realizedp|netp/.test(h)],
    ["term", ["term", "holdingperiod", "shortlong", "longshort", "termtype", "gainlosstype", "holdingtype", "st/lt", "stlt", "type"], (h) => /term|holding/.test(h)],
    ["box", ["box", "form8949box", "8949box", "8949code", "reportingcategory", "category", "formtype", "form8949code", "checkbox", "applicablecheckbox"], (h) => /8949|box|category/.test(h)],
    ["quantity", ["quantity", "shares", "qty", "contracts", "1aquantity", "units"], (h) => /quantit|shares|^qty/.test(h)],
    ["description", ["description", "1a", "security", "securitydescription", "symbol", "name", "instrument", "descriptionofproperty", "securityname", "contract"], (h) => /descr|security|symbol|instrument/.test(h)],
  ];
  const B_LABELS = { description: "Description", quantity: "Quantity", acquired: "Date acquired", sold: "Date sold", proceeds: "Proceeds",
                     cost: "Cost basis", wash: "Wash sale disallowed", gain: "Gain / loss", term: "Short / long term", box: "Form 8949 box / category" };

  function detectColumns(header) {
    const n = header.map(norm), cols = {}, used = new Set();
    for (const pass of [0, 1]) {
      for (const [field, names, test] of B_FIELDS) {
        if (cols[field] != null) continue;
        const i = n.findIndex((h, j) => !used.has(j) && h && (pass === 0 ? names.includes(h) : test(h)));
        if (i >= 0) { cols[field] = i; used.add(i); }
      }
    }
    return cols;
  }
  const headerScore = (cols) => ["proceeds", "cost", "gain", "sold", "acquired", "wash", "term", "box"].filter((f) => cols[f] != null).length;

  // A one-cell line like "Short-term transactions for covered tax lots (Box A)" or "Regulated futures contracts" sets context
  function sectionOf(text) {
    const t = String(text).toLowerCase();
    if (/1256|regulated futures|futures contracts|form 6781/.test(t)) return { is1256: true };
    const box = (t.match(/\bbox\s*\(?([a-l])\b/i) || [])[1];
    const s = {};
    if (/short[\s-]*term/.test(t)) s.term = "S";
    else if (/long[\s-]*term/.test(t)) s.term = "L";
    if (box) s.box = box.toUpperCase();
    return Object.keys(s).length ? s : null;
  }
  const SHORT_BOXES = "ABCGHI", LONG_BOXES = "DEFJKL";
  function termFromText(t) {
    const s = String(t || "").trim().toLowerCase();
    if (!s) return null;
    if (/1256/.test(s)) return "1256";
    if (/^s(hort)?\b|short|^st$/.test(s)) return "S";
    if (/^l(ong)?\b|long|^lt$/.test(s)) return "L";
    return null;
  }
  function boxFromText(t) {
    const s = String(t || "").trim();
    if (/1256/.test(s)) return "1256";
    const m = s.match(/^\(?([A-La-l])\)?$/) || s.match(/\bbox\s*\(?([A-La-l])\b/i) || s.match(/^(?:8949\s*)?(?:part\s*i+\s*)?\(?([A-La-l])\)?\b/i);
    return m ? m[1].toUpperCase() : null;
  }

  /* opts: { year: tax year (rows sold in other years are left out), treat: "auto" | "1256" | "securities",
             columns: optional manual mapping { field: index } } */
  function parse1099B(text, opts) {
    opts = opts || {};
    const all = parseCSV(text), issues = [];
    let hi = -1, cols = null;
    for (let i = 0; i < Math.min(all.length, 400); i++) {
      const c = detectColumns(all[i]);
      if (headerScore(c) >= 2 && (c.proceeds != null || c.gain != null)) { hi = i; cols = c; break; }
    }
    if (opts.columns) { cols = Object.assign({}, opts.columns); if (hi < 0) hi = opts.headerRow != null ? opts.headerRow : 0; }
    if (hi < 0) return { columns: {}, header: all[0] || [], rows: [], summary: summarize1099B([], opts), issues: ["Couldn't find the column headings (need at least proceeds or gain/loss, plus cost basis or dates). Check that this is the CSV version of your 1099-B or realized gain/loss report."] };
    const header = all[hi];
    let ctx = {};
    // context from title lines above the header (e.g. "Form 1099-B ... Short-term ... Box A")
    all.slice(Math.max(0, hi - 5), hi).forEach((r) => { const s = sectionOf(r.join(" ")); if (s) ctx = Object.assign({}, ctx, s); });
    const rows = [];
    let skipped = 0, otherYear = 0;
    for (let i = hi + 1; i < all.length; i++) {
      const r = all[i];
      const filled = r.filter((c) => c !== "");
      // a repeated header (multi-section files) re-maps the columns
      if (!opts.columns) { const c = detectColumns(r); if (headerScore(c) >= 2 && (c.proceeds != null || c.gain != null) && filled.every((x) => parseMoney(x) == null)) { cols = c; continue; } }
      const get = (f) => (cols[f] != null ? r[cols[f]] : undefined);
      const proceeds = parseMoney(get("proceeds")), cost = parseMoney(get("cost")), gainCol = parseMoney(get("gain"));
      const wash = Math.abs(parseMoney(get("wash")) || 0);
      if (proceeds == null && gainCol == null) {
        if (filled.length <= 2 || filled.every((x) => parseMoney(x) == null)) { const s = sectionOf(filled.join(" ")); if (s) ctx = s; }
        continue;
      }
      const desc = String(get("description") || "");
      const sold = parseDate(get("sold")), acquiredRaw = String(get("acquired") || ""), acquired = parseDate(acquiredRaw);
      // totals / subtotal lines
      if (/^(grand\s*)?(sub)?totals?\b|^total\b/i.test(desc) || (/total/i.test(r.join(" ")) && !sold && !acquired)) { skipped++; continue; }
      if (opts.year && sold && yearOf(sold) !== Number(opts.year)) { otherYear++; continue; }
      let term = termFromText(get("term"));
      let box = boxFromText(get("box"));
      let is1256 = opts.treat === "1256" || (opts.treat !== "securities" && (term === "1256" || box === "1256" || !!ctx.is1256 || /§?\s*1256|regulated futures/i.test(desc)));
      let termSource = "column";
      if (!is1256) {
        if (term === "1256") term = null;
        if (box === "1256") box = null;
        if (!box && ctx.box) box = ctx.box;
        if (!term && box) { term = SHORT_BOXES.includes(box) ? "S" : LONG_BOXES.includes(box) ? "L" : null; termSource = "box"; }
        if (!term && ctx.term) { term = ctx.term; termSource = "section"; }
        if (!term) { const lt = isLongTerm(acquired, sold); if (lt != null) { term = lt ? "L" : "S"; termSource = "dates"; } }
        if (!term) { term = "S"; termSource = "assumed"; }
      }
      let gain, computed = null;
      if (proceeds != null && cost != null) { computed = proceeds - cost + wash; gain = computed; }
      else if (gainCol != null) gain = gainCol;
      else gain = proceeds + wash;                      // no basis and no gain column: the whole proceeds are gain
      const mismatch = computed != null && gainCol != null && Math.abs(gainCol - (proceeds - cost)) > 0.01 && Math.abs(gainCol - computed) > 0.01;
      rows.push({ line: i + 1, desc, acquired: acquired || (/variou/i.test(acquiredRaw) ? "various" : ""), sold: sold || "",
                  proceeds: proceeds == null ? 0 : proceeds, cost: cost == null ? 0 : cost, wash, gain: r2(gain),
                  gainNoWash: r2(computed != null ? proceeds - cost : gain - wash),
                  term: is1256 ? "1256" : term, box: is1256 ? "" : box || "", termSource: is1256 ? "1256" : termSource, mismatch, noBasis: cost == null && proceeds != null });
    }
    const summary = summarize1099B(rows, opts);
    summary.skippedTotals = skipped; summary.otherYear = otherYear;
    if (summary.assumedShort) issues.push(`${summary.assumedShort} sale(s) had no holding period or dates; counted as short-term. Check them against your 1099-B.`);
    if (summary.mismatches) issues.push(`${summary.mismatches} row(s) had a gain/loss column that doesn't equal proceeds - cost (+ wash sale). The calculator used proceeds - cost + wash sale; compare with your broker's totals.`);
    if (summary.noBasis) issues.push(`${summary.noBasis} sale(s) have no cost basis in the file (often "basis not reported", box B/E). Their full proceeds were counted as gain - enter the basis from your records if you have it.`);
    if (otherYear) issues.push(`${otherYear} sale(s) dated in another year were left out.`);
    if (cols.wash == null && rows.some((x) => x.term !== "1256")) issues.push("No wash-sale column found. If your broker reported wash sales (box 1g), the gain may be understated.");
    if (!rows.length) issues.push("No sale rows were found under the headings.");
    return { columns: cols, header, headerRow: hi, rows, summary, issues };
  }

  function blank() { return { count: 0, proceeds: 0, cost: 0, wash: 0, gain: 0, gainNoWash: 0 }; }
  function add(t, r) { t.count++; t.proceeds += r.proceeds; t.cost += r.cost; t.wash += r.wash; t.gain += r.gain; t.gainNoWash += r.gainNoWash; }
  function round(t) { ["proceeds", "cost", "wash", "gain", "gainNoWash"].forEach((k) => { t[k] = r2(t[k]); }); return t; }
  function summarize1099B(rows) {
    const s = { st: blank(), lt: blank(), f1256: blank(), boxes: {}, assumedShort: 0, mismatches: 0, noBasis: 0, rows: rows.length };
    rows.forEach((r) => {
      add(r.term === "1256" ? s.f1256 : r.term === "L" ? s.lt : s.st, r);
      if (r.term !== "1256") { const b = r.box || (r.term === "L" ? "D/E" : "A/B"); s.boxes[b] = s.boxes[b] || blank(); add(s.boxes[b], r); }
      if (r.termSource === "assumed") s.assumedShort++;
      if (r.mismatch) s.mismatches++;
      if (r.noBasis) s.noBasis++;
    });
    round(s.st); round(s.lt); round(s.f1256); Object.values(s.boxes).forEach(round);
    return s;
  }

  // ---------------------------------------------------------------- fold everything into the engine's input
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const money = (v) => { const n = Math.round(v); return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US"); };

  function apply(raw) {
    const inp = clone(raw), year = Number(inp.year), lines = [], warnings = [];
    const L = (label, value, formula, cite, section) => lines.push({ section: section || "Records", label, value, formula: formula || "", cite: cite || "" });
    inp.prop = inp.prop || {}; inp.trading = inp.trading || {}; inp.prop.expenses = inp.prop.expenses || {};

    // payout log -> one firm row per firm
    const pay = logTotals(inp.prop.log, year, firmKey);
    const firmsTyped = (inp.prop.firms || []).filter((f) => parseMoney(f.payouts) || (f.name || "").trim());
    const firmsLogged = Object.entries(pay.by).map(([name, amt]) => ({ name: `${name} (log, ${pay.rows.filter((r) => firmKey(r) === name).length} payouts)`, payouts: amt, logged: true }));
    if (firmsLogged.length) {
      inp.prop.firms = firmsTyped.concat(firmsLogged);
      const typedNames = firmsTyped.map((f) => norm(f.name)).filter(Boolean);
      const dup = Object.keys(pay.by).filter((n) => typedNames.includes(norm(n)));
      if (dup.length) warnings.push(`${dup.join(", ")} appears both in the payout log and in the yearly totals per firm. Both are counted - remove one so the payouts aren't added twice.`);
      L("Payout log: payouts dated " + year, pay.total, Object.entries(pay.by).map(([k, v]) => `${k} ${money(v)}`).join("; "), "your payout records");
    }
    if (pay.otherYear) warnings.push(`${pay.otherYear} payout(s) in your log are dated outside ${year} and aren't counted. Payouts count in the year you received them.`);

    // expense log -> expense categories
    const exp = logTotals(inp.prop.expenseLog, year, (r) => (EXPENSE_CATEGORIES.some(([k]) => k === r.category) ? r.category : "other"));
    Object.entries(exp.by).forEach(([k, v]) => { inp.prop.expenses[k] = r2((parseMoney(inp.prop.expenses[k]) || 0) + v); });
    if (exp.total) L("Expense log: expenses dated " + year, exp.total, Object.entries(exp.by).map(([k, v]) => `${(EXPENSE_CATEGORIES.find((c) => c[0] === k) || [k, k])[1]} ${money(v)}`).join("; "), "your receipts; IRC §162(a)");
    if (exp.otherYear) warnings.push(`${exp.otherYear} expense(s) in your log are dated outside ${year} and aren't counted. Expenses count in the year you paid them (cash method).`);

    // 1099-B imports -> trading totals
    const T = inp.trading;
    const mtm = !!T.tts && !!T.mtm475;
    const imp = { st: 0, lt: 0, f1256: 0, mtm: 0, files: 0, otherYear: 0 };
    (T.imports || []).forEach((im) => {
      if (im.include === false) return;
      if (Number(im.year) !== year) { imp.otherYear++; return; }
      const s = im.summary || {};
      const st = (s.st || {}).gain || 0, lt = (s.lt || {}).gain || 0, f = (s.f1256 || {}).gain || 0;
      imp.files++; imp.f1256 += f;
      if (mtm && im.account !== "investment") imp.mtm += ((s.st || {}).gainNoWash || 0) + ((s.lt || {}).gainNoWash || 0);
      else { imp.st += st; imp.lt += lt; }
      L(`1099-B import: ${im.name || im.fileName || "broker"}`, r2(st + lt + f),
        `${(s.rows || 0).toLocaleString()} sales: short-term ${money(st)}, long-term ${money(lt)}, §1256 ${money(f)}`, "Form 1099-B; Form 8949 / 6781");
    });
    if (imp.files) {
      T.futures1256 = r2((parseMoney(T.futures1256) || 0) + imp.f1256);
      T.shortTerm = r2((parseMoney(T.shortTerm) || 0) + imp.st);
      T.longTerm = r2((parseMoney(T.longTerm) || 0) + imp.lt);
      if (mtm) {
        T.securitiesMtmNet = r2((parseMoney(T.securitiesMtmNet) || 0) + imp.mtm);
        if (imp.mtm) warnings.push("With the §475 election, imported stock/option sales were counted as ordinary mark-to-market gain (wash-sale adjustments removed). Also add the year-end mark on positions still open on December 31, which the 1099-B doesn't show.");
      }
    }
    if (imp.otherYear) warnings.push(`${imp.otherYear} imported 1099-B file(s) are for a different tax year and aren't counted.`);

    return { input: inp, lines, warnings,
             info: { payouts: pay, expenses: exp, imports: imp } };
  }

  const api = { EXPENSE_CATEGORIES, B_LABELS, parseCSV, parseMoney, parseDate, isLongTerm, parseLog, logCSV, guessCategory, logTotals,
                detectColumns, parse1099B, summarize1099B, apply, period };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Ledger = api;
})(typeof window !== "undefined" ? window : globalThis);
