import { afterEach, describe, expect, test } from "bun:test";
import { zodSchema } from "ai";
import { getWeekDates, holidayForDate, zagrebDate } from "../src/lib/dates";
import {
  extractHoursArticle,
  extractPageContent,
  hoursArticleUrls,
  POOLS,
  scrapePoolContent,
} from "../src/lib/pools";
import {
  availabilityFromExtraction,
  ExtractionSchema,
  intervalMinutes,
  PARSER_MODEL,
  type Extraction,
  type PoolAvailability,
} from "../src/lib/ai";
import { sourceCheckIsStale } from "../src/lib/cache-policy";
import { sourceHash } from "../src/lib/refresh";
import { scheduleChanges } from "../src/lib/changes";
import { describeDays, hoursHistory } from "../src/lib/change-history";
import {
  detectLanguage,
  holidayName,
  weekday,
  weekLabel,
  sourceTexts,
} from "../src/lib/i18n";
import {
  createOwnerSession,
  matchesSecret,
  OWNER_SESSION_SECONDS,
  validOwnerSession,
} from "../src/lib/owner-session";
const now = new Date("2026-10-24T08:00:00Z");
function extraction(): Extraction {
  const week = getWeekDates(now);
  return {
    days: [...week.currentWeek.days, ...week.nextWeek.days].map((d) => ({
      date: d.date,
      status: "open",
      reason: null,
      window: null,
      timetable: null,
      pools: [
        {
          poolType: "olympic",
          slots: [{ hours: "06:30 - 20:00", lanes: null }],
        },
      ],
    })),
    alerts: [],
    notices: [],
  };
}
describe("sources and dates", () => {
  test("eight unique pools, verified public-hours URLs", () => {
    expect(POOLS).toHaveLength(8);
    expect(new Set(POOLS.map((p) => p.id)).size).toBe(8);
    expect(POOLS.find((p) => p.id === "bazen-spansko")?.url).toEndWith(
      "?tab=2316",
    );
    expect(
      POOLS.find((p) => p.id === "bazenski-kompleks-svetice")?.url,
    ).toEndWith("/1366");
    expect(POOLS.find((p) => p.id === "bazen-iver")?.url).toEndWith("/1388");
    expect(POOLS.find((p) => p.id === "src-salata")?.url).toEndWith(
      "?tab=1361",
    );
    expect(new Set(POOLS.map((p) => p.color)).size).toBe(8);
    expect(PARSER_MODEL).toBe("gpt-6-luna");
  });
  test("Zagreb week rolls on local Monday, even on UTC Sunday", () => {
    const date = new Date("2026-10-25T23:15:00Z");
    expect(zagrebDate(date)).toBe("2026-10-26");
    expect(getWeekDates(date).currentWeek.monday).toBe("26.10.2026");
    expect(getWeekDates(now).nextWeek.sunday).toBe("01.11.2026");
    expect(
      getWeekDates(new Date("2026-12-31T23:30:00Z")).currentWeek.monday,
    ).toBe("28.12.2026");
  });
  test("fixed and movable holidays retain the correct year", () => {
    expect(holidayForDate("05.04.2026")).toBe("Uskrs");
    expect(holidayForDate("06.04.2026")).toBe("Uskrsni ponedjeljak");
    expect(holidayForDate("04.06.2026")).toBe("Tijelovo");
    expect(holidayForDate("28.03.2027")).toBe("Uskrs");
    expect(holidayForDate("01.11.2026")).toBe("Svi sveti");
    expect(holidayForDate("24.10.2026")).toBeNull();
  });
  test("scraper isolates hours/notices and preserves blank and merged table cells", () => {
    const html = `<button class="nav-link" data-bs-target="#objekt-tab2-pane">Wellness</button><button class="nav-link" data-bs-target="#objekt-tab3-pane">Obavijesti</button><div id="objekt-content"><div class="tab-pane active" id="objekt-tab1-pane"><h2>Građanstvo</h2><table><tr><th rowspan="2">Pon</th><td></td><td colspan="2">06:30 - 20:00</td></tr></table></div><div class="tab-pane" id="objekt-tab2-pane">Wellness 08:00 - 21:30</div><div class="tab-pane" id="objekt-tab3-pane"><p>24.10.2026. ne radi</p></div><div class="tab-pane" id="classes">Tečaj 19:00</div></div>`;
    const result = extractPageContent(
      html,
      "https://www.sportskiobjekti.hr/bazen/1?tab=1",
    );
    expect(result.text).toContain(
      "Pon [rowspan=2] | (empty) | 06:30 - 20:00 [colspan=2]",
    );
    expect(result.text).toContain("24.10.2026. ne radi");
    expect(result.text).not.toContain("Wellness");
    expect(result.text).not.toContain("Tečaj");
  });
  test("PDF is discovered from official page each time, not a pinned filename", () => {
    const page = `<div class="page-intro"><p>Radno vrijeme</p><a href="/UserDocsImages/new.pdf?vel=123">Radno vrijeme bazena za građanstvo</a></div>`;
    expect(
      extractPageContent(page, "https://www.sportskiobjekti.hr/bazen/1")
        .pdfUrls,
    ).toEqual([
      "https://www.sportskiobjekti.hr/UserDocsImages/new.pdf?vel=123",
    ]);
    expect(() =>
      extractPageContent(
        "<h1>Not found</h1>",
        "https://www.sportskiobjekti.hr/x",
      ),
    ).toThrow();
  });
  test("a shared notices page contributes only its named tab", () => {
    const html = `<button class="nav-link" data-bs-target="#objekt-tab5-pane">Radno vrijeme</button><div id="objekt-content"><div class="tab-pane active" id="objekt-tab4-pane"><p>31.12. Stara godina: 06:00 - 13:00 sati</p></div><div class="tab-pane" id="objekt-tab5-pane">Atletska staza 20:00-22:00</div></div>`;
    const url = "https://www.sportskiobjekti.hr/centar/1?tab=4";
    expect(extractPageContent(html, url, { tabOnly: true }).text).toBe(
      "31.12. Stara godina: 06:00 - 13:00 sati",
    );
    expect(() =>
      extractPageContent(html, url.replace("tab=4", "tab=9"), {
        tabOnly: true,
      }),
    ).toThrow("missing schedule tabs");
  });
  test("Šalata extraction includes the season closure and swimming tab, excluding skating", () => {
    const html = `<button class="nav-link" data-bs-target="#objekt-tab2-pane">Obavijesti</button><div id="objekt-content"><div class="tab-pane active" id="objekt-tab3-pane">Klizalište 09:00 - 22:00</div><div class="tab-pane" id="objekt-tab1361-pane">Radno vrijeme bazena za građanstvo 13:30 - 18:00</div><div class="tab-pane" id="objekt-tab2-pane">Kupališna sezona završava 13.rujna 2026.</div></div>`;
    const result = extractPageContent(
      html,
      POOLS.find((p) => p.id === "src-salata")!.url,
    );
    expect(result.text).toContain("13:30 - 18:00");
    expect(result.text).toContain("sezona završava 13.rujna 2026.");
    expect(result.text).not.toContain("Klizalište");
  });
  test("fingerprints ignore chrome, other tabs, price widgets and formatting, but track notices and hours", () => {
    const page = (
      chrome: string,
      other: string,
      widget: string,
      hours = "06:30 - 20:00",
      notice = "Otvoreno",
    ) =>
      `<header>${chrome}</header><button class="nav-link" data-bs-target="#objekt-tab2-pane">Obavijesti</button>
      <div id="objekt-content"><div class="unrelated">${chrome}</div>
      <div class="tab-pane" id="objekt-tab1-pane"><p>${hours}</p><div class="cjenik-wrapper">${widget}</div></div>
      <div class="tab-pane" id="objekt-tab2-pane"><p>${notice}</p></div>
      <div class="tab-pane" id="wellness">${other}</div></div><footer>${chrome}</footer>`;
    const fingerprint = (html: string) =>
      sourceHash(
        extractPageContent(html, "https://www.sportskiobjekti.hr/bazen/1?tab=1")
          .text,
      );
    const original = fingerprint(page("a", "Wellness 08:00", "Price 1"));
    expect(fingerprint(page("b", "Wellness 10:00", "Price 2"))).toBe(original);
    expect(
      fingerprint(
        page("b", "x", "x")
          .replaceAll("<p>", "<p>\n  ")
          .replaceAll("</p>", "\n </p>"),
      ),
    ).toBe(original);
    expect(fingerprint(page("a", "x", "x", "07:00 - 20:00"))).not.toBe(
      original,
    );
    expect(
      fingerprint(page("a", "x", "x", undefined, "Zatvoreno 18.11.2026.")),
    ).not.toBe(original);
  });
});

describe("separate notices page", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const svetice = POOLS.find((p) => p.id === "bazenski-kompleks-svetice")!;
  const serve = (notices: () => Response) => {
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) =>
        String(input) === svetice.noticesUrl
          ? notices()
          : new Response(
              `<div class="page-intro">Redovno radno vrijeme 06:00 - 20:00</div>`,
            ),
      { preconnect: realFetch.preconnect },
    );
  };
  test("Svetice's dated changes reach the extracted source", async () => {
    serve(
      () =>
        new Response(
          `<div id="objekt-content"><div class="tab-pane" id="objekt-tab2347-pane"><p>31.12. Stara godina: 06:00 - 13:00</p></div></div>`,
        ),
    );
    const body = await scrapePoolContent(svetice);
    expect(body).toContain("Redovno radno vrijeme 06:00 - 20:00");
    expect(body).toContain(
      "OFFICIAL NOTICES TAB:\n31.12. Stara godina: 06:00 - 13:00",
    );
  });
  test("an unavailable notices page fails the check instead of publishing regular hours", async () => {
    serve(() => new Response("", { status: 503 }));
    await expect(scrapePoolContent(svetice)).rejects.toThrow("HTTP 503");
  });
});

describe("site-wide hours articles", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const url = "https://www.sportskiobjekti.hr/radno-vrijeme-blagdani/896";
  const news = (title: string, href: string) =>
    `<div class="news-item"><a href="${href}"><img></a><div><a href="${href}">${title}</a><a href="${href}">Vidi više</a></div></div>`;
  const home = `<ul><li><a href="/radno-vrijeme-staro/1">Radno vrijeme 2024.</a></li></ul>${news("Radno vrijeme objekata tijekom blagdana", "/radno-vrijeme-blagdani/896")}${news("Vrijeme je za sanjke!", "/sanjke/2")}${news("Radno vrijeme blagajne", "https://www.ulaznice.hr/3")}`;
  const article = `<h1>Radno vrijeme objekata tijekom blagdana</h1><div class="page-intro">Donosimo pregled.<br><strong>BAZENI<br></strong>Bazeni&nbsp;Mladost<br><ul><li>31. 12.: 6:00 - 12:00</li></ul><hr>Bazen Iver<br><ul><li>31. 12. (Stara godina): 7:00 - 14:00</li></ul><hr>Zimsko plivalište Mladost<br><ul><li>31. 12.: ne radi</li></ul><hr><strong>KLIZALIŠTA<br></strong>Klizalište Šalata<br><ul><li>31. 12.: 11:30 - 13:30</li></ul></div>`;
  const section = (id: string, html = article) =>
    extractHoursArticle(html, url, id);
  test("only current homepage news about opening hours is followed", () => {
    expect(hoursArticleUrls(home)).toEqual([url]);
  });
  test("each pool gets only its own section, never another pool or an ice rink", () => {
    const title = "Radno vrijeme objekata tijekom blagdana";
    expect(section("bazen-iver")).toBe(
      `${title}\nBazen Iver\n31. 12. (Stara godina): 7:00 - 14:00`,
    );
    expect(section("sportski-park-mladost")).toBe(
      `${title}\nBazeni Mladost\n31. 12.: 6:00 - 12:00`,
    );
    expect(section("zimsko-plivaliste-mladost")).toContain("ne radi");
    expect(section("zimsko-plivaliste-mladost")).not.toContain("6:00");
    expect(section("src-salata")).toBeNull();
    expect(section("bazen-jelkovec")).toBeNull();
  });
  test("an article about one facility reaches only the pool its title names", () => {
    const single = (title: string) =>
      `<h1>${title}</h1><div class="page-intro">Od 23.06. radi od 11:00 do 19:00.</div>`;
    const salata = single("Radno vrijeme SRC Šalata od 23.-25.06.2025.");
    expect(section("src-salata", salata)).toContain("11:00 do 19:00");
    expect(section("bazen-iver", salata)).toBeNull();
    expect(
      section("src-salata", single("Radno vrijeme: Klizalište Šalata")),
    ).toBeNull();
  });
  const iver = POOLS.find((p) => p.id === "bazen-iver")!;
  const serve = (articleResponse: () => Response) => {
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        const href = String(input);
        if (href === url) return articleResponse();
        return new Response(
          href === iver.url
            ? `<div class="page-intro">ponedjeljak - petak 07:00-21:00</div>`
            : home,
        );
      },
      { preconnect: realFetch.preconnect },
    );
  };
  test("holiday hours missing from the pool's own page still reach the extracted source", async () => {
    serve(() => new Response(article));
    const body = await scrapePoolContent(iver);
    expect(body).toContain("ponedjeljak - petak 07:00-21:00");
    expect(body).toContain("OFFICIAL SITE-WIDE HOURS ARTICLE:\n");
    expect(body).toContain("31. 12. (Stara godina): 7:00 - 14:00");
    expect(body).not.toContain("6:00 - 12:00");
  });
  test("an unavailable article fails the check instead of publishing regular hours", async () => {
    serve(() => new Response("", { status: 503 }));
    await expect(scrapePoolContent(iver)).rejects.toThrow("HTTP 503");
  });
});

describe("owner access", () => {
  const secret = "unit-test-owner-key";
  const issuedAt = now.getTime();
  test("signed sessions expire and rotating the key invalidates them", () => {
    const session = createOwnerSession(secret, issuedAt);
    expect(session).not.toContain(secret);
    expect(validOwnerSession(session, secret, issuedAt)).toBe(true);
    expect(validOwnerSession(session, "rotated-test-key", issuedAt)).toBe(
      false,
    );
    expect(
      validOwnerSession(
        session,
        secret,
        issuedAt + OWNER_SESSION_SECONDS * 1000,
      ),
    ).toBe(false);
  });
  test("missing keys, raw keys, tampered signatures and changed expiry fail closed", () => {
    const session = createOwnerSession(secret, issuedAt);
    expect(matchesSecret(secret, undefined)).toBe(false);
    expect(matchesSecret("wrong-key", secret)).toBe(false);
    expect(matchesSecret(secret, secret)).toBe(true);
    expect(validOwnerSession(session, undefined, issuedAt)).toBe(false);
    expect(validOwnerSession(undefined, secret, issuedAt)).toBe(false);
    expect(validOwnerSession(secret, secret, issuedAt)).toBe(false);
    const parts = session.split(".");
    parts[1] = String(Number(parts[1]) + 86400000);
    expect(validOwnerSession(parts.join("."), secret, issuedAt)).toBe(false);
    expect(
      validOwnerSession(
        `${session.slice(0, -1)}${session.endsWith("0") ? "1" : "0"}`,
        secret,
        issuedAt,
      ),
    ).toBe(false);
  });
});

describe("language preferences and display", () => {
  test("negotiates supported regional tags by HTTP quality and preference order", () => {
    expect(detectLanguage("en-US,en;q=0.9")).toBe("en");
    expect(detectLanguage("hr-HR,hr;q=0.9,en;q=0.8")).toBe("hr");
    expect(detectLanguage("hr;q=0.4,en-GB;q=0.9")).toBe("en");
    expect(detectLanguage("de-DE,de;q=0.9,hr-HR;q=0.8,en;q=0.7")).toBe("hr");
    expect(detectLanguage("hr,en")).toBe("hr");
    expect(detectLanguage("en;q=0,hr;q=0.5")).toBe("hr");
    expect(detectLanguage("hr;q=invalid,en;q=0.8")).toBe("en");
    expect(detectLanguage("en;q=2,hr;q=0.5")).toBe("hr");
  });
  test("explicit saved language wins; unsupported or missing preferences fall back to English", () => {
    expect(detectLanguage("hr-HR", "en")).toBe("en");
    expect(detectLanguage("en-GB", "hr")).toBe("hr");
    expect(detectLanguage("hr-HR", "de")).toBe("hr");
    expect(detectLanguage("de-DE,fr;q=0.8")).toBe("en");
    expect(detectLanguage(null)).toBe("en");
    expect(detectLanguage("*")).toBe("en");
  });
  test("weekdays, date ranges and all holiday names are localized", () => {
    expect(weekday("19.10.2026", "en")).toBe("Monday");
    expect(weekday("19.10.2026", "hr")).toBe("ponedjeljak");
    expect(weekLabel("19.10.2026", "25.10.2026", "en")).toContain("Oct");
    expect(weekLabel("19.10.2026", "25.10.2026", "hr")).toContain("lis");
    expect(holidayName("01.11.2026", "en")).toBe("All Saints’ Day");
    expect(holidayName("05.04.2026", "en")).toBe("Easter Sunday");
    expect(holidayName("04.06.2026", "en")).toBe("Corpus Christi");
    expect(holidayName("01.11.2026", "hr")).toBe("Svi sveti");
    expect(holidayName("24.10.2026", "en")).toBeNull();
    expect(sourceTexts(["Izvor"], ["Source"], "en")).toEqual(["Source"]);
    expect(sourceTexts(["Izvor"], ["Source"], "hr")).toEqual(["Izvor"]);
  });
});
describe("model output validation", () => {
  test("one extraction preserves Croatian API text and its aligned English translations", () => {
    const raw = extraction();
    raw.days[0].reason = { hr: "Samo 3 pruge", en: "Only 3 lanes" };
    raw.days[0].pools[0].slots[0].lanes = { hr: "3 pruge", en: "3 lanes" };
    raw.alerts = [
      { hr: "Radovi do 25.10.2026.", en: "Maintenance until 25.10.2026." },
    ];
    raw.notices = [
      { hr: "Kapa je obavezna", en: "A swimming cap is required" },
    ];
    const data = availabilityFromExtraction("Iver", raw, now);
    expect(data.currentWeek.days[0].reason).toBe("Samo 3 pruge");
    expect(data.currentWeek.days[0].reasonEn).toBe("Only 3 lanes");
    expect(data.currentWeek.days[0].pools[0].slots[0]).toMatchObject({
      hours: "06:30 - 20:00",
      lanes: "3 pruge",
      lanesEn: "3 lanes",
    });
    expect(data.alerts).toEqual(["Radovi do 25.10.2026."]);
    expect(data.alertsEn).toEqual(["Maintenance until 25.10.2026."]);
    expect(data.noticesEn).toEqual(["A swimming cap is required"]);
    raw.notices[0].en = "";
    expect(() => availabilityFromExtraction("Iver", raw, now)).toThrow();
  });
  test("dates and holiday metadata come from deterministic Zagreb calendar", () => {
    const data = availabilityFromExtraction("Špansko", extraction(), now);
    expect(data.currentWeek.days[0].day).toBe("Ponedjeljak");
    expect(data.nextWeek.days[6].holidayName).toBe("Svi sveti");
  });
  test("rejects a day filled in from another weekday's timetable", () => {
    const raw = extraction();
    const accepts = (day: number, heading: string) => {
      raw.days.forEach((d) => (d.timetable = null));
      raw.days[day].timetable = heading;
      return () => availabilityFromExtraction("Jelkovec", raw, now);
    };
    expect(accepts(3, "Ponedjeljak, srijeda, petak")).toThrow(
      "another weekday's timetable for 22.10.2026",
    );
    expect(accepts(3, "Utorak, četvrtak")).not.toThrow();
    expect(accepts(4, "Ponedjeljak,srijeda i petak")).not.toThrow();
    // Ranges, general headings and holidays are not second-guessed.
    expect(accepts(1, "Pon-Pet")).not.toThrow();
    expect(accepts(1, "od ponedjeljka do petka")).not.toThrow();
    expect(accepts(1, "Radnim danom")).not.toThrow();
    expect(accepts(13, "Subota, blagdan")).not.toThrow();
  });
  test("rejects duplicate dates and incorrect years", () => {
    let raw = extraction();
    raw.days[0].date = raw.days[1].date;
    expect(() => availabilityFromExtraction("x", raw, now)).toThrow("dates");
    raw = extraction();
    raw.days[0].date = "19.10.2025";
    expect(() => availabilityFromExtraction("x", raw, now)).toThrow("dates");
  });
  test("does not confuse unknown with closed, or publish hours on either", () => {
    const raw = extraction();
    raw.days[0] = {
      date: raw.days[0].date,
      status: "unknown",
      window: null,
      timetable: null,
      pools: [],
      reason: {
        hr: "Raspored nije objavljen",
        en: "The schedule has not been published",
      },
    };
    expect(
      availabilityFromExtraction("x", raw, now).currentWeek.days[0].status,
    ).toBe("unknown");
    raw.days[0].pools = raw.days[1].pools;
    expect(() => availabilityFromExtraction("x", raw, now)).toThrow(
      "Closed/unknown",
    );
  });
  test("rejects invalid and overlapping intervals", () => {
    expect(intervalMinutes("06:30 - 24:00")).toEqual([390, 1440]);
    for (const hours of [
      "06:00 - 25:00",
      "20:00 - 06:00",
      "06:60 - 20:00",
      "6:00-20:00",
    ])
      expect(intervalMinutes(hours)).toBeNull();
    const raw = extraction();
    raw.days[0].pools[0].slots.push({ hours: "08:00 - 09:00", lanes: null });
    expect(() => availabilityFromExtraction("x", raw, now)).toThrow(
      "Overlapping",
    );
  });
  test("a dated facility window trims that day's timetable and keeps its lanes", () => {
    const raw = extraction();
    const lanes = (n: number) => ({ hr: `${n} pruga`, en: `${n} lanes` });
    raw.days[3].window = "06:30 - 13:00";
    raw.days[3].pools = [
      {
        poolType: "olympic",
        slots: [
          { hours: "06:00 - 07:00", lanes: lanes(1) },
          { hours: "09:00 - 10:00", lanes: lanes(8) },
          { hours: "10:00 - 14:00", lanes: lanes(10) },
          { hours: "14:00 - 15:00", lanes: lanes(5) },
        ],
      },
      { poolType: "small", slots: [{ hours: "13:00 - 16:00", lanes: null }] },
    ];
    const days = availabilityFromExtraction("x", raw, now).currentWeek.days;
    expect(days[3].pools).toEqual([
      {
        poolType: "olympic",
        slots: [
          { hours: "06:30 - 07:00", lanes: "1 pruga", lanesEn: "1 lanes" },
          { hours: "09:00 - 10:00", lanes: "8 pruga", lanesEn: "8 lanes" },
          { hours: "10:00 - 13:00", lanes: "10 pruga", lanesEn: "10 lanes" },
        ],
      },
    ]);
    expect(days[4].pools[0].slots[0].hours).toBe("06:30 - 20:00");
    raw.days[3].window = "20:00 - 21:00";
    expect(() => availabilityFromExtraction("x", raw, now)).toThrow(
      "leaves no timetable hours",
    );
    raw.days[3].window = "do 13 sati";
    expect(() => availabilityFromExtraction("x", raw, now)).toThrow(
      "invalid facility window",
    );
  });
  test("children's hours are preserved separately from warm-up pool", () => {
    const raw = extraction();
    raw.days[0].pools.push(
      {
        poolType: "small",
        slots: [
          { hours: "13:00 - 19:00", lanes: { hr: "3 pruge", en: "3 lanes" } },
        ],
      },
      {
        poolType: "children",
        slots: [{ hours: "13:00 - 15:00", lanes: null }],
      },
    );
    expect(
      availabilityFromExtraction("Svetice", raw, now).currentWeek.days[0].pools,
    ).toHaveLength(3);
  });
});
describe("schedule change history", () => {
  // `now` is Saturday 24.10.2026; the fortnight is 19.10.–01.11.
  const schedule = (edit: (raw: Extraction) => void = () => {}, at = now) => {
    const raw = extraction();
    const weeks = getWeekDates(at);
    [...weeks.currentWeek.days, ...weeks.nextWeek.days].forEach((day, i) => {
      raw.days[i].date = day.date;
    });
    edit(raw);
    return availabilityFromExtraction("Bazen", raw, at);
  };
  const day = (raw: Extraction, date: string) =>
    raw.days.find((d) => d.date === date)!;

  test("an identical result is not a change, whatever order the model lists pools in", () => {
    const small = {
      poolType: "small" as const,
      slots: [{ hours: "08:00 - 10:00", lanes: null }],
    };
    const before = schedule((raw) => raw.days[6].pools.push(small));
    const after = schedule((raw) => raw.days[6].pools.unshift(small));
    expect(scheduleChanges(before, after, true, now)).toBeNull();
  });

  test("records the old and new day plus added and removed notices", () => {
    const before = schedule((raw) => {
      raw.alerts = [{ hr: "Stara obavijest", en: "Old notice" }];
    });
    const after = schedule((raw) => {
      raw.alerts = [{ hr: "Nova obavijest", en: "New notice" }];
      day(raw, "26.10.2026").pools[0].slots[0].hours = "06:30 - 13:00";
    });
    const changes = scheduleChanges(before, after, true, now)!;
    expect(changes.days).toHaveLength(1);
    expect(changes.days[0]).toMatchObject({
      date: "26.10.2026",
      before: { pools: [{ slots: [{ hours: "06:30 - 20:00" }] }] },
      after: { pools: [{ slots: [{ hours: "06:30 - 13:00" }] }] },
    });
    expect(changes.alerts).toEqual({
      added: ["Nova obavijest"],
      removed: ["Stara obavijest"],
    });
    expect(changes.notices).toEqual({ added: [], removed: [] });
  });

  test("dates already past are ignored; today is not", () => {
    const edited = (date: string) =>
      schedule((raw) => {
        day(raw, date).pools[0].slots[0].hours = "06:30 - 13:00";
      });
    expect(
      scheduleChanges(schedule(), edited("23.10.2026"), true, now),
    ).toBeNull();
    expect(
      scheduleChanges(schedule(), edited("24.10.2026"), true, now)?.days,
    ).toHaveLength(1);
  });

  test("a new week compares only the dates both schedules cover", () => {
    const monday = new Date("2026-10-26T08:00:00Z");
    const after = (hours: string, date: string) =>
      schedule((raw) => {
        day(raw, date).pools[0].slots[0].hours = hours;
      }, monday);
    expect(
      scheduleChanges(
        schedule(),
        after("06:30 - 13:00", "02.11.2026"),
        false,
        monday,
      ),
    ).toBeNull();
    expect(
      scheduleChanges(
        schedule(),
        after("06:30 - 13:00", "27.10.2026"),
        false,
        monday,
      )?.days.map((d) => d.date),
    ).toEqual(["27.10.2026"]);
  });

  test("rephrased text counts only when the source itself changed", () => {
    const text = (hr: string) =>
      schedule((raw) => {
        const target = day(raw, "26.10.2026");
        target.reason = { hr, en: "Same" };
        target.pools[0].slots[0].lanes = { hr, en: "Same" };
        raw.alerts = [{ hr, en: "Same" }];
      });
    const [before, after] = [text("Skraćeno"), text("Skraćeno vrijeme")];
    expect(scheduleChanges(before, after, false, now)).toBeNull();
    expect(scheduleChanges(before, after, true, now)?.days).toHaveLength(1);
  });

  test("history shows only differing lines and groups dates that changed alike", () => {
    const small = {
      poolType: "small" as const,
      slots: [{ hours: "08:00 - 10:00", lanes: null }],
    };
    const dates = ["26.10.2026", "28.10.2026"];
    const before = schedule((raw) =>
      dates.forEach((date) => day(raw, date).pools.push(small)),
    );
    const after = schedule((raw) => {
      for (const date of dates) {
        day(raw, date).pools.push(small);
        day(raw, date).pools[0].slots[0] = {
          hours: "06:30 - 13:00",
          lanes: { hr: "4 pruge", en: "4 lanes" },
        };
      }
      Object.assign(day(raw, "30.10.2026"), {
        status: "closed",
        reason: { hr: "Natjecanje", en: "Competition" },
        pools: [],
      });
    });
    expect(
      describeDays(scheduleChanges(before, after, true, now)!.days, true),
    ).toEqual([
      {
        dates,
        before: ["Main pool: 06:30 - 20:00"],
        after: ["Main pool: 06:30 - 13:00 (4 pruge)"],
      },
      {
        dates: ["30.10.2026"],
        before: ["Open", "Main pool: 06:30 - 20:00"],
        after: ["Closed", "Natjecanje"],
      },
    ]);
  });

  test("the hours view drops rewording, lane details and differently split slots", () => {
    const slot = (hours: string, lanes: string) => ({
      hours,
      lanes: { hr: lanes, en: lanes },
    });
    const slots = (raw: Extraction, date: string, list: unknown[]) =>
      Object.assign(day(raw, date).pools[0], { slots: list });
    const before = schedule((raw) => {
      raw.notices = [{ hr: "Nosite kape", en: "Wear caps" }];
      slots(raw, "26.10.2026", [slot("08:00 - 10:00", "11 pruga")]);
      slots(raw, "27.10.2026", [slot("08:00 - 12:00", "2 pruge x 50 m")]);
    });
    const reworded = (raw: Extraction) => {
      raw.notices = [{ hr: "Kape su obavezne", en: "Caps are required" }];
      slots(raw, "26.10.2026", [
        slot("08:00 - 09:00", "11 staza"),
        slot("09:00 - 10:00", "11 staza"),
      ]);
    };
    const record = (after: PoolAvailability) => ({
      id: "1",
      pool_id: "bazen-iver",
      observed_at: now,
      source_changed: true,
      changes: scheduleChanges(before, after, true, now)!,
    });
    const wording = record(
      schedule((raw) => {
        reworded(raw);
        slots(raw, "27.10.2026", [slot("08:00 - 12:00", "2 pruge x 50 m")]);
      }),
    );
    const real = record(
      schedule((raw) => {
        reworded(raw);
        // A gap is a real change, unlike a split at the same minute.
        slots(raw, "27.10.2026", [
          slot("08:00 - 10:00", "2 pruge po 50 m"),
          slot("11:00 - 12:00", "2 pruge po 50 m"),
        ]);
      }),
    );
    expect(wording.changes.days).toHaveLength(1);
    const [shown, ...rest] = hoursHistory([wording, real]);
    expect(rest).toEqual([]);
    expect(shown.changes.notices).toEqual({ added: [], removed: [] });
    expect(describeDays(shown.changes.days, false)).toEqual([
      {
        dates: ["27.10.2026"],
        before: ["Main pool: 08:00 - 12:00"],
        after: ["Main pool: 08:00 - 10:00, 11:00 - 12:00"],
      },
    ]);
  });
});
describe("background cache freshness", () => {
  test("flags missed daytime checks but allows the intentional overnight pause", () => {
    expect(
      sourceCheckIsStale(
        new Date("2026-11-12T11:00:00Z"),
        new Date("2026-11-12T11:30:00Z"),
      ),
    ).toBe(false);
    expect(
      sourceCheckIsStale(
        new Date("2026-11-12T11:00:00Z"),
        new Date("2026-11-12T12:00:00Z"),
      ),
    ).toBe(true);
    expect(
      sourceCheckIsStale(
        new Date("2026-11-12T20:00:00Z"),
        new Date("2026-11-13T03:59:00Z"),
      ),
    ).toBe(false);
    expect(
      sourceCheckIsStale(
        new Date("2026-11-12T19:00:00Z"),
        new Date("2026-11-13T03:59:00Z"),
      ),
    ).toBe(true);
    expect(
      sourceCheckIsStale(
        new Date("2026-11-12T20:00:00Z"),
        new Date("2026-11-13T04:30:00Z"),
      ),
    ).toBe(true);
  });
});

// Verify the actual SDK conversion, including objects inside nullable anyOf branches.
test("every structured-output object forbids additional properties", () => {
  function check(value: unknown) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(check);
      return;
    }
    const schema = value as Record<string, unknown>;
    if (schema.type === "object")
      expect(schema.additionalProperties).toBe(false);
    Object.values(schema).forEach(check);
  }
  check(zodSchema(ExtractionSchema).jsonSchema);
});
