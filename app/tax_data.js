/* Federal tax parameters by tax year. Every number cites its source (saved in ../reference/).
   RP = IRS Revenue Procedure (inflation adjustments); IRC = Internal Revenue Code section text (current, incl. P.L. 119-21 "OBBBA").
   Statuses: single, mfj (married filing jointly), mfs (married filing separately), hoh (head of household),
             qss (qualifying surviving spouse: uses joint brackets/standard deduction; see notes per item). */
(function (root) {
  const RATES = [0.10, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37];

  const TAX_DATA = {
    2025: {
      year: 2025,
      // RP 2024-40 §3.01 Tables 1-4 (upper bound of each bracket; last bracket is unlimited)
      brackets: {
        single: [11925, 48475, 103350, 197300, 250525, 626350],
        mfj:    [23850, 96950, 206700, 394600, 501050, 751600],
        mfs:    [11925, 48475, 103350, 197300, 250525, 375800],
        hoh:    [17000, 64850, 103350, 197300, 250500, 626350],
      },
      // RP 2024-40 §3.03: maximum zero-rate amount / maximum 15% rate amount
      capGains: { single: [48350, 533400], mfj: [96700, 600050], mfs: [48350, 300000], hoh: [64750, 566700] },
      // IRC §63(c)(7) as amended by OBBBA (also RP 2025-32 §3.01); aged/blind: RP 2024-40 §3.15(3)
      standardDeduction: { single: 15750, mfj: 31500, mfs: 15750, hoh: 23625 },
      agedBlind: { married: 1600, unmarried: 2000 },
      ssWageBase: 176100,                         // IRS Pub 334 (2025)
      // RP 2024-40 §3.27: §199A threshold and phase-in range (range = phase-in amount minus threshold)
      qbi: { threshold: { mfj: 394600, mfs: 197300, other: 197300 }, range: { mfj: 100000, mfs: 50000, other: 50000 },
             minDeduction: 0, minQbiForMin: 0 },   // §199A(i) minimum applies to years after 2025 only
      // IRC §24(h) as amended (OBBBA): $2,200/child for 2025; refundable portion RP 2024-40 §3.05 $1,700
      ctc: { perChild: 2200, refundable: 1700, otherDependent: 500 },
      // IRC §164(b)(6)-(7): $40,000 cap for 2025, reduced by 30% of MAGI over $500,000, floor $10,000
      salt: { cap: 40000, phaseThreshold: 500000, floor: 10000 },
      seniorDeduction: 6000,                       // IRC §151(d)(5)(C) (2025-2028)
      tipsCap: 25000, overtimeCap: { joint: 25000, other: 12500 }, carLoanCap: 10000,   // IRC §224, §225, §163(h)(4)
      charityNonItemizer: null,                    // IRC §170(p): starts 2026
      charityFloorPct: 0,                          // IRC §170(b)(1)(I) 0.5% floor: starts 2026
      itemizedLimit237: false,                     // IRC §68 (2/37 limit): starts 2026
      // Alternative minimum tax: RP 2024-40 §3.11 (exemption, 28% bracket start, phase-out start / complete phase-out); Form 6251 (2025)
      amt: { exemption: { single: 88100, mfj: 137000, mfs: 68500 }, phaseoutStart: { single: 626350, mfj: 1252700, mfs: 626350 },
             phaseoutEnd: { single: 978750, mfj: 1800700, mfs: 900350 }, rate28Over: { mfs: 119550, other: 239100 } },
      // Retirement plans, Notice 2024-80: §402(g) deferral, §414(v) catch-up (50+; 60-63 under §414(v)(2)(E)), §415(c), §401(a)(17)
      retirement: { deferral: 23500, catchUp50: 7500, catchUp6063: 11250, total415c: 70000, compCap: 350000 },
      // IRA, Notice 2024-80: §219(b)(5) limit + 50+ catch-up; §219(g) deduction phase-out when covered by a workplace plan
      ira: { limit: 7000, catchUp50: 1000, covered: { single: [79000, 89000], mfj: [126000, 146000], mfs: [0, 10000] }, spouseCovered: [236000, 246000] },
      studentLoanPhase: { mfj: [170000, 200000], other: [85000, 100000] },      // RP 2024-40 §3.30 (IRC §221(b)(2))
    },
    2026: {
      year: 2026,
      // RP 2025-32 §4.01 Tables 1-4
      brackets: {
        single: [12400, 50400, 105700, 201775, 256225, 640600],
        mfj:    [24800, 100800, 211400, 403550, 512450, 768700],
        mfs:    [12400, 50400, 105700, 201775, 256225, 384350],
        hoh:    [17700, 67450, 105700, 201750, 256200, 640600],
      },
      capGains: { single: [49450, 545500], mfj: [98900, 613700], mfs: [49450, 306850], hoh: [66200, 579600] },  // RP 2025-32 §4.03
      standardDeduction: { single: 16100, mfj: 32200, mfs: 16100, hoh: 24150 },                                  // RP 2025-32 §4.14(1)
      agedBlind: { married: 1650, unmarried: 2050 },                                                              // RP 2025-32 §4.14(3)
      ssWageBase: 184500,                                                                                         // 2026 Form 1040-ES; Pub 334
      qbi: { threshold: { mfj: 403500, mfs: 201775, other: 201750 }, range: { mfj: 150000, mfs: 75000, other: 75000 },  // RP 2025-32 §4.26
             minDeduction: 400, minQbiForMin: 1000 },                                                             // IRC §199A(i)
      ctc: { perChild: 2200, refundable: 1700, otherDependent: 500 },                                             // RP 2025-32 §4.05
      salt: { cap: 40400, phaseThreshold: 505000, floor: 10000 },                                                 // IRC §164(b)(7)
      seniorDeduction: 6000,
      tipsCap: 25000, overtimeCap: { joint: 25000, other: 12500 }, carLoanCap: 10000,
      charityNonItemizer: { joint: 2000, other: 1000 },                                                           // IRC §170(p)
      charityFloorPct: 0.005,                                                                                     // IRC §170(b)(1)(I)
      itemizedLimit237: true,                                                                                     // IRC §68
      // RP 2025-32 §4.10; OBBBA §70107: phase-out starts at $500,000 / $1,000,000 and the phase-out rate is 50%
      amt: { exemption: { single: 90100, mfj: 140200, mfs: 70100 }, phaseoutStart: { single: 500000, mfj: 1000000, mfs: 500000 },
             phaseoutEnd: { single: 680200, mfj: 1280400, mfs: 640200 }, rate28Over: { mfs: 122250, other: 244500 } },
      retirement: { deferral: 24500, catchUp50: 8000, catchUp6063: 11250, total415c: 72000, compCap: 360000 },  // Notice 2025-67
      ira: { limit: 7500, catchUp50: 1100, covered: { single: [81000, 91000], mfj: [129000, 149000], mfs: [0, 10000] }, spouseCovered: [242000, 252000] },  // Notice 2025-67
      studentLoanPhase: { mfj: [175000, 205000], other: [85000, 100000] },      // RP 2025-32 §4.29
    },
  };

  /* Earlier years, used only to estimate the refund from carrying a futures (§1256) loss back 3 years (IRC §1212(c)):
     regular-tax brackets and capital-gain rate thresholds. RP 2021-45 §3.01, §3.03 (2022); RP 2022-38 §3.01, §3.03 (2023);
     RP 2023-34 §3.01, §3.03 (2024). 2025 comes from TAX_DATA above. */
  const PRIOR_YEARS = {
    2022: { year: 2022,
      brackets: { single: [10275, 41775, 89075, 170050, 215950, 539900], mfj: [20550, 83550, 178150, 340100, 431900, 647850],
                  mfs: [10275, 41775, 89075, 170050, 215950, 323925], hoh: [14650, 55900, 89050, 170050, 215950, 539900] },
      capGains: { single: [41675, 459750], mfj: [83350, 517200], mfs: [41675, 258600], hoh: [55800, 488500] } },
    2023: { year: 2023,
      brackets: { single: [11000, 44725, 95375, 182100, 231250, 578125], mfj: [22000, 89450, 190750, 364200, 462500, 693750],
                  mfs: [11000, 44725, 95375, 182100, 231250, 346875], hoh: [15700, 59850, 95350, 182100, 231250, 578100] },
      capGains: { single: [44625, 492300], mfj: [89250, 553850], mfs: [44625, 276900], hoh: [59750, 523050] } },
    2024: { year: 2024,
      brackets: { single: [11600, 47150, 100525, 191950, 243725, 609350], mfj: [23200, 94300, 201050, 383900, 487450, 731200],
                  mfs: [11600, 47150, 100525, 191950, 243725, 365600], hoh: [16550, 63100, 100500, 191950, 243700, 609350] },
      capGains: { single: [47025, 518900], mfj: [94050, 583750], mfs: [47025, 291850], hoh: [63000, 551350] } },
  };

  // Amounts fixed in the statute (not inflation-adjusted)
  const FIXED = {
    seRate: { ss: 0.124, medicare: 0.029, netEarningsFactor: 0.9235, minimum: 400 },        // IRC §1401(a),(b); §1402(a)(12),(b)
    addlMedicare: { rate: 0.009, threshold: { mfj: 250000, mfs: 125000, other: 200000 } },  // IRC §1401(b)(2), §3101(b)(2)
    niit: { rate: 0.038, threshold: { mfj: 250000, qss: 250000, mfs: 125000, other: 200000 } }, // IRC §1411(b)
    capLossLimit: { mfs: 1500, other: 3000 },                                                // IRC §1211(b)
    sec1256: { longTerm: 0.60, shortTerm: 0.40 },                                            // IRC §1256(a)(3)
    ctcPhaseout: { joint: 400000, other: 200000, per1000: 50 },                              // IRC §24(b)
    actcEarnedFloor: 2500, actcRate: 0.15,                                                   // IRC §24(d)(1)(B)
    seniorPhaseout: { joint: 150000, other: 75000, rate: 0.06 },                             // IRC §151(d)(5)(C)(iii)
    tipsOvertimePhaseout: { joint: 300000, other: 150000, per1000: 100 },                    // IRC §224(b)(2), §225(b)(2); Sch. 1-A
    carLoanPhaseout: { joint: 200000, other: 100000, per1000: 200 },                         // IRC §163(h)(4)(C); Sch. 1-A
    medicalFloor: 0.075,                                                                     // IRC §213(a)
    saltPhaseRate: 0.30,                                                                     // IRC §164(b)(7)(B)
    qbiRate: 0.20,                                                                           // IRC §199A(a)
    retirementEmployerRate: 0.20, retirementPlanRate: 0.25,                                  // IRC §404(a)(3), (a)(8)(D); Pub 560 rate worksheet
    studentLoanCap: 2500,                                                                    // IRC §221(b)(1)
    homeOfficeSimplified: { rate: 5, maxSqFt: 300 },                                         // Rev. Proc. 2013-13
    safeHarbor: { currentYearPct: 0.90, priorYearPct: 1.00, highIncomePct: 1.10, highIncomeAgi: { mfs: 75000, other: 150000 },
                  minimumOwed: 1000 },                                                      // IRC §6654(d),(e)
    rates: RATES,
    amtRates: { low: 0.26, high: 0.28 },                                                     // IRC §55(b)(1)(A)
  };

  const out = { TAX_DATA, FIXED, PRIOR_YEARS };
  if (typeof module !== "undefined" && module.exports) module.exports = out; else root.TaxParams = out;
})(typeof window !== "undefined" ? window : globalThis);
