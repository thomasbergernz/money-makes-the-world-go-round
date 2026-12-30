#!/usr/bin/env node
// Curated events -> OKF concepts in knowledge/events/.
//
// The CSVs stay authoritative; this is a derived, committed view for agents and
// readers. test/okf.test.js re-renders every concept and fails on any drift.
// Bulk layers are never exported.
//
// Usage: npm run generate:okf
//
// Three things in a concept are hand-owned and survive regeneration: `status`,
// `verified`, and everything below the notes marker.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { csvParse } from "d3-dsv";
import { CORE_DATASETS } from "../src/data/manifest.js";
import { CATEGORY_LABELS, REGION_LABELS, normaliseDataset } from "../src/data/schema.js";
import { buildLinkIndex } from "../src/data/links.js";

const ROOT = join(import.meta.dirname, "..");
export const EVENTS_DIR = join(ROOT, "knowledge", "events");

/** Each root is exported with everything that follows it, at any distance. */
export const CLUSTER_ROOTS = ["tambora-eruption"];

const NOTES_MARKER = "<!-- notes: hand-written below this line, kept on regeneration -->";
const EMPTY_NOTES = "\n";

/** The curated corpus. `raw` keeps the CSV text, so dates keep their written precision. */
export function loadCurated() {
  return CORE_DATASETS.flatMap(({ file }) => {
    const rows = csvParse(readFileSync(join(ROOT, "public", file), "utf8"));
    const { events, errors } = normaliseDataset(rows, file);
    if (errors.length) throw new Error(errors.join("\n"));
    return events.map((event, index) => ({ ...event, raw: rows[index] }));
  });
}

export function selectCluster(corpus, roots = CLUSTER_ROOTS) {
  const byId = new Map(corpus.map((event) => [event.id, event]));
  const links = buildLinkIndex(corpus);
  const cluster = new Map();
  for (const root of roots) {
    if (!byId.has(root)) throw new Error(`Unknown cluster root "${root}"`);
    for (const event of [byId.get(root), ...links.chainDown(root)]) cluster.set(event.id, event);
  }
  return [...cluster.values()].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

const quote = (value) => JSON.stringify(value);
const dates = ({ raw }) => (raw.end.trim() ? `${raw.start.trim()} to ${raw.end.trim()}` : raw.start.trim());

function frontmatterBlock(existing, key) {
  const frontmatter = existing?.match(/^---\n([\s\S]*?\n)---\n/)?.[1] ?? "";
  // The key's own line plus any indented or list continuation lines.
  return frontmatter.match(new RegExp(`^${key}:.*\\n(?:[ -].*\\n)*`, "m"))?.[0];
}

/**
 * Render one concept. Given the current file, `generated.at` moves only when
 * something else changed, so an up-to-date file renders to itself.
 */
export function renderConcept(event, { links, exported, existing, now = new Date() }) {
  const { raw } = event;
  const linkTo = (other) =>
    exported.has(other.id) ? `[${other.label}](/events/${other.id}.md)` : `${other.label} (\`${other.id}\`)`;
  const list = (events) => (events.length ? events.map((e) => `- ${linkTo(e)}`).join("\n") : "None recorded.");
  const row = (name, value) => `| ${name} | ${value.replaceAll("|", "\\|")} |`;

  const notesAt = existing?.indexOf(NOTES_MARKER) ?? -1;
  const notes = notesAt === -1 ? EMPTY_NOTES : existing.slice(notesAt + NOTES_MARKER.length);

  const render = (at) =>
    [
      "---",
      "type: Historical Event",
      `title: ${quote(event.label)}`,
      `description: ${quote(`${CATEGORY_LABELS[event.category]} event, ${REGION_LABELS[event.region]}, ${dates(event)}.`)}`,
      `tags: [${event.category}, ${event.region.toLowerCase().replaceAll("_", "-")}]`,
      (frontmatterBlock(existing, "status") ?? "status: draft\n").trimEnd(),
      `generated: { by: "process:generate-okf", at: "${at}" }`,
      ...[frontmatterBlock(existing, "verified")?.trimEnd()].filter(Boolean),
      "sources:",
      "  - id: dataset",
      `    resource: ${quote(`repo:public/${event.dataset}#${event.id}`)}`,
      `    title: "Curated dataset row"`,
      ...(event.source || event.link
        ? [
            "  - id: evidence",
            `    resource: ${quote(event.link || event.source)}`,
            `    title: ${quote(event.source || event.link)}`,
          ]
        : []),
      `x-timeline-id: ${quote(event.id)}`,
      `x-timeline-start: ${quote(raw.start.trim())}`,
      `x-timeline-end: ${quote(raw.end.trim())}`,
      `x-timeline-category: ${quote(event.category)}`,
      `x-timeline-region: ${quote(event.region)}`,
      `x-timeline-certainty: ${quote(event.certainty)}`,
      `x-timeline-uncertainty: ${quote(raw.uncertainty.trim())}`,
      `x-timeline-follows: ${JSON.stringify(event.follows)}`,
      "---",
      "",
      "# Overview",
      "",
      "| Field | Value |",
      "|---|---|",
      row("Dates", dates(event)),
      row("Region", REGION_LABELS[event.region]),
      row("Category", CATEGORY_LABELS[event.category]),
      row("Date certainty", event.certainty + (event.uncertainty ? `, ±${event.uncertainty} years` : "")),
      ...(event.source ? [row("Evidence", `${event.source}[^evidence]`)] : []),
      "",
      "# Follows",
      "",
      "A documented or argued connection, not a claim of cause.",
      "",
      list(links.follows(event.id)),
      "",
      "# Followed by",
      "",
      list(links.followedBy(event.id)),
      "",
      ...(event.source ? [`[^evidence]: ${event.source}`, ""] : []),
      "# Notes",
      "",
      NOTES_MARKER,
    ].join("\n") + notes;

  const previousAt = existing?.match(/^generated: \{ by: "process:generate-okf", at: "([^"]+)" \}$/m)?.[1];
  if (previousAt && render(previousAt) === existing) return existing;
  return render(now.toISOString().replace(/\.\d+Z$/, "Z"));
}

export function renderIndex(events) {
  const bullets = events.map((event) => `* [${event.label}](${event.id}.md) - ${dates(event)}`);
  return `# Events\n\n${bullets.join("\n")}\n`;
}

/** Every generated file, as name -> content, given what is on disk now. */
export function renderAll(read, now) {
  const corpus = loadCurated();
  const events = selectCluster(corpus);
  const context = { links: buildLinkIndex(corpus), exported: new Set(events.map((e) => e.id)), now };
  const files = new Map([["index.md", renderIndex(events)]]);
  for (const event of events) {
    const name = `${event.id}.md`;
    files.set(name, renderConcept(event, { ...context, existing: read(name) }));
  }
  return files;
}

export function readExisting(name) {
  const path = join(EVENTS_DIR, name);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  mkdirSync(EVENTS_DIR, { recursive: true });
  const files = renderAll(readExisting);
  let written = 0;
  for (const [name, content] of files) {
    if (readExisting(name) === content) continue;
    writeFileSync(join(EVENTS_DIR, name), content);
    written++;
  }
  // An event that left the cluster must not linger, but its notes are
  // hand-written: refuse to delete those silently.
  for (const name of readdirSync(EVENTS_DIR).filter((n) => n.endsWith(".md") && !files.has(n))) {
    const notes = readExisting(name).split(NOTES_MARKER)[1] ?? "";
    if (notes.trim()) {
      console.error(`${name} is no longer exported but has notes; move them, then delete it.`);
      process.exitCode = 1;
    } else {
      rmSync(join(EVENTS_DIR, name));
      console.log(`removed ${name}`);
    }
  }
  console.log(`${files.size - 1} events, ${written} files written`);
}
