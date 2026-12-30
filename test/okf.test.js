// knowledge/events/ is derived from the CSVs. It is committed, so it can drift;
// these tests are what stops it. Fix a failure with `npm run generate:okf`.

import { describe, it, expect } from "vitest";
import { readdirSync } from "node:fs";
import {
  EVENTS_DIR, loadCurated, readExisting, renderAll, renderConcept, selectCluster,
} from "../scripts/generate-okf.mjs";
import { buildLinkIndex } from "../src/data/links.js";

const corpus = loadCurated();
const cluster = selectCluster(corpus);
const links = buildLinkIndex(corpus);
const exported = new Set(cluster.map((event) => event.id));
const field = (text, key) => JSON.parse(text.match(new RegExp(`^x-timeline-${key}: (.*)$`, "m"))[1]);

describe("OKF event bundle", () => {
  it("holds exactly the exported cluster", () => {
    const expected = [...cluster.map((event) => `${event.id}.md`), "index.md"].sort();
    expect(readdirSync(EVENTS_DIR).filter((name) => name.endsWith(".md")).sort()).toEqual(expected);
  });

  it("is up to date with the CSVs", () => {
    for (const [name, content] of renderAll(readExisting)) {
      expect(readExisting(name) === content, `${name} is stale: run npm run generate:okf`).toBe(true);
    }
  });

  // Reads the files against the raw rows, not through the renderer, so a
  // rendering bug cannot agree with itself.
  it.each(cluster)("$id carries its CSV values", ({ id, raw }) => {
    const text = readExisting(`${id}.md`);
    for (const key of ["id", "start", "end", "category", "region", "certainty", "uncertainty"]) {
      expect(field(text, key), key).toBe(raw[key].trim());
    }
    expect(field(text, "follows").join(";")).toBe(raw.follows.trim());
    for (const target of field(text, "follows").filter((t) => exported.has(t))) {
      expect(text).toContain(`](/events/${target}.md)`);
    }
  });

  it("keeps hand-owned parts and re-dates only on change", () => {
    const event = cluster[0];
    const at = (iso) => ({ links, exported, now: new Date(iso) });
    const first = renderConcept(event, at("2026-01-01T00:00:00Z"));
    const reviewed =
      first.replace("status: draft\n", 'status: stable\nverified:\n  - by: "team:x"\n    at: "2026-01-02"\n') +
      "A note.\n";
    // Key order is the renderer's, so normalise once, then expect a fixed point.
    const settled = renderConcept(event, { ...at("2026-01-03T00:00:00Z"), existing: reviewed });
    expect(renderConcept(event, { ...at("2026-02-01T00:00:00Z"), existing: settled })).toBe(settled);

    const changed = renderConcept(
      { ...event, label: "Renamed" },
      { ...at("2026-03-01T00:00:00Z"), existing: settled },
    );
    expect(changed).toContain('at: "2026-03-01T00:00:00Z"');
    expect(changed).toContain('status: stable');
    expect(changed).toContain('  - by: "team:x"\n    at: "2026-01-02"');
    expect(changed.endsWith("A note.\n")).toBe(true);
  });
});
