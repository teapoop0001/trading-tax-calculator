/* California personal income tax parameters (Form 540, full-year residents). Every number cites its source (saved in
   ../reference/ca/). B25 = FTB 2025 Form 540 Personal Income Tax Booklet; N26 = FTB Tax News October 2026 "2026 Indexing"
   (CCPI June 2025-June 2026 = 3.4%); ES26 = FTB 2026 Form 540-ES instructions; RTC = California Revenue & Taxation Code.
   CA schedules: X = single / married filing separately, Y = married filing jointly / qualifying surviving spouse,
   Z = head of household. */
(function (root) {
  const CA_RATES = [0.01, 0.02, 0.04, 0.06, 0.08, 0.093, 0.103, 0.113, 0.123];     // RTC §17041(a); B25 p.75

  const CA_DATA = {
    2025: {
      year: 2025,
      // B25 p.75, 2025 California Tax Rate Schedules (upper bound of each bracket; last is unlimited)
      brackets: {
        single: [11079, 26264, 41452, 57542, 72724, 371479, 445771, 742953],
        mfj:    [22158, 52528, 82904, 115084, 145448, 742958, 891542, 1485906],
        hoh:    [22173, 52530, 67716, 83805, 98990, 505208, 606251, 1010417],
      },
      standardDeduction: { single: 5706, mfj: 11412 },                              // B25 line 18 chart
      exemption: { personal: 153, dependent: 475 },                                 // B25 Form 540 lines 7-10
      agiThreshold: { single: 252203, mfj: 504411, hoh: 378310 },                   // B25 line 32 and Schedule CA line 29
      renter: { agiLimit: { single: 53994, joint: 107988 }, credit: { single: 60, joint: 120 } },   // B25 p.37 renter's credit record
      thresholdsEstimated: false,
    },
    2026: {
      year: 2026,
      // N26 "2026 California tax rate schedules"
      brackets: {
        single: [11456, 27157, 42861, 59498, 75197, 384109, 460927, 768213],
        mfj:    [22912, 54314, 85722, 118996, 150394, 768218, 921854, 1536426],
        hoh:    [22927, 54316, 70018, 86654, 102356, 522385, 626864, 1044771],
      },
      standardDeduction: { single: 5900, mfj: 11800 },                              // N26
      exemption: { personal: 158, dependent: 491 },                                 // N26 ($316 joint = 2 x $158)
      // Not yet published by FTB (due late December 2026): 2025 amounts indexed by the published 3.4% CCPI rate and rounded
      // to the dollar, the same method that reproduces every published 2026 bracket (RTC §17041(h), §17054.1, §17077).
      agiThreshold: { single: 260778, mfj: 521561, hoh: 391173 },
      renter: { agiLimit: { single: 55830, joint: 111660 }, credit: { single: 60, joint: 120 } },   // N26 (credit amounts not indexed)
      thresholdsEstimated: true,
    },
  };

  // Amounts fixed in the statute (not indexed)
  const CA_FIXED = {
    rates: CA_RATES,
    bhst: { rate: 0.01, threshold: 1000000 },                 // Behavioral Health Services Tax, RTC §17043; B25 line 62
    exemptionPhaseout: { per: 2500, perMfs: 1250, reduction: 6 },   // RTC §17054.1; B25 AGI Limitation Worksheet
    itemizedPhaseout: { rate: 0.06, maxShare: 0.80 },         // RTC §17077; B25 Itemized Deductions Worksheet
    medicalFloor: 0.075,                                      // Schedule CA (540) Part II line 3
    miscFloor: 0.02,                                          // Schedule CA (540) Part II line 24 (CA did not adopt IRC §67(g))
    sec179Limit: 25000,                                       // RTC §17255 (CA did not adopt the federal $2.5M limit)
    safeHarbor: { currentYearPct: 0.90, priorYearPct: 1.00, highIncomePct: 1.10, highIncomeAgi: { mfs: 75000, other: 150000 },
                  currentOnlyAgi: { mfs: 500000, other: 1000000 }, minimumOwed: { mfs: 250, other: 500 } },   // ES26 sections B, C
    installments: [0.30, 0.40, 0, 0.30],                      // ES26 general information
  };

  const out = { CA_DATA, CA_FIXED };
  if (typeof module !== "undefined" && module.exports) module.exports = out; else root.CaParams = out;
})(typeof window !== "undefined" ? window : globalThis);
