// The timeline: region lanes on a shared year axis, a navigation band with a
// brush, and a cursor that reports what overlaps a single moment.

import { pointer, select } from "d3-selection";
import { extent } from "d3-array";
import { createChart } from "./bands.js";
import { buildLanes, layoutLanes, packTracks } from "./lanes.js";
import { renderItems } from "./render.js";
import { attachBrush } from "./brush.js";
import { eventsAt } from "./cursor.js";
import { eventEnd } from "../data/schema.js";
import { formatYear } from "../time/year.js";

const CURSOR_HIT_RADIUS_PX = 4;

/** True when two year ranges are the same to within a rounding error. */
function sameRange([a, b], [c, d]) {
  return Math.abs(a - c) < 1e-6 && Math.abs(b - d) < 1e-6;
}

/** Keep a range inside an extent, collapsing to the extent if it no longer fits. */
function clamp([lo, hi], [min, max]) {
  const start = Math.max(lo, min);
  const end = Math.min(hi, max);
  return end > start ? [start, end] : [min, max];
}

/**
 * @param {HTMLElement} container
 * @param {{height?: number, onCursor?: (info: {year: number, groups: Array}|null) => void,
 *          onHover?: (event: object|null, position: {x: number, y: number}) => void}} [options]
 */
export function createTimeline(container, options = {}) {
  const { onCursor = () => {}, onHover = () => {}, onWindowChange = () => {} } = options;

  const chart = createChart(container, options);

  let visible = [];
  let windowed = [];
  // The true extent of the corpus, before the scale's cosmetic padding. The
  // padding exists so end-points are not flush against the edge; reporting it
  // as part of a selection would claim years the data does not reach.
  let dataExtent = null;
  let lanes = [];
  let trackHeight = 12;
  let brushControl = null;
  /** Ids of the hovered event's chain, or null when nothing is highlighted. */
  let highlight = null;

  /** True when the chain has something to show: at least two members in view. */
  function chainInView(ids) {
    let inView = 0;
    for (const event of windowed) {
      if (ids.has(event.id) && ++inView >= 2) return true;
    }
    return false;
  }

  chart.resize();

  // --- lanes ---------------------------------------------------------------

  /**
   * Lanes are packed against the events in the current time window, not the
   * whole corpus. Zooming into a quiet century therefore gives its events room
   * to carry labels, instead of squeezing them into tracks sized for the
   * busiest period on the axis.
   */
  function rebuildLanes() {
    const [lo, hi] = chart.mainScale.domain();
    windowed = visible.filter((event) => event.start <= hi && eventEnd(event) >= lo);
    // A window change can move a highlighted chain's partners out of view; a
    // highlight that no longer shows a partner is dropped rather than left to
    // dim the whole band around one lit bar.
    if (highlight && !chainInView(highlight)) highlight = null;
    const packed = buildLanes(windowed);
    // The one place that already knows the visible range and the visible
    // events. Anything wanting the current selection reads it from here rather
    // than keeping its own copy.
    onWindowChange({
      from: dataExtent ? Math.max(lo, dataExtent[0]) : lo,
      to: dataExtent ? Math.min(hi, dataExtent[1]) : hi,
      events: windowed,
    });
    const laid = layoutLanes(packed, { height: chart.mainHeight });
    lanes = laid.lanes;
    trackHeight = laid.trackHeight;
    renderLaneScaffolding();
  }

  function renderLaneScaffolding() {
    chart.mainBand
      .selectAll("g.lane")
      .data(lanes, (lane) => lane.region)
      .join((enter) => {
        const lane = enter.append("g").attr("class", "lane");
        lane.append("rect").attr("class", "lane-bg");
        lane.append("g").attr("class", "lane-items");
        return lane;
      })
      .attr("transform", (lane) => `translate(0,${lane.y})`)
      .classed("is-empty", (lane) => lane.trackCount === 0)
      .select("rect.lane-bg")
      .attr("width", chart.plotWidth)
      .attr("height", (lane) => lane.height);

    chart.gutter
      .selectAll("g.lane-label")
      .data(lanes, (lane) => lane.region)
      .join((enter) => {
        const label = enter.append("g").attr("class", "lane-label");
        label.append("text").attr("class", "lane-name").attr("x", 8);
        label.append("text").attr("class", "lane-count").attr("x", 8);
        return label;
      })
      .attr("transform", (lane) => `translate(0,${lane.y})`)
      .classed("is-empty", (lane) => lane.trackCount === 0)
      .call((selection) => {
        selection.select("text.lane-name").attr("y", 10).text((lane) => lane.label);
        selection
          .select("text.lane-count")
          .attr("y", 22)
          .attr("display", (lane) => (lane.height > 26 && lane.events.length ? null : "none"))
          .text((lane) => `${lane.events.length}`);
      });
  }

  // --- drawing -------------------------------------------------------------

  chart.onRedraw(() => {
    chart.mainBand.selectAll("g.lane").each(function (lane) {
      renderItems(
        select(this).select("g.lane-items"),
        lane.events,
        lane.tracks,
        chart.mainScale,
        trackHeight,
        { highlight },
      );
    });
  });

  function renderNavi() {
    // The overview ignores regions: it is a density picture of the whole
    // corpus, so the brush shows you where the data is before you zoom in.
    const { tracks, trackCount } = packTracks(visible);
    const naviTrackHeight = trackCount ? Math.max(1, Math.min(4, chart.naviHeight / trackCount)) : 1;
    renderItems(chart.naviItems, visible, tracks, chart.naviScale, naviTrackHeight, {
      labels: false,
    });
  }

  // --- cursor --------------------------------------------------------------

  /** A vertical line with its year, drawn in one band's own pixel space. */
  function createRuler(layer, height) {
    const line = layer.append("line").attr("class", "cursor-line").attr("y1", 0).attr("y2", height);
    const label = layer.append("text").attr("class", "cursor-label").attr("y", 11);
    const ruler = {
      show(px, year) {
        const flip = px > chart.plotWidth - 60;
        line.attr("x1", px).attr("x2", px).style("display", null);
        label
          .attr("x", flip ? px - 4 : px + 4)
          .attr("text-anchor", flip ? "end" : "start")
          .text(formatYear(year))
          .style("display", null);
      },
      hide() {
        line.style("display", "none");
        label.style("display", "none");
      },
    };
    ruler.hide();
    return ruler;
  }

  const mainRuler = createRuler(chart.cursorLayer, chart.mainHeight);
  const naviRuler = createRuler(chart.naviCursorLayer, chart.naviHeight);

  /** Years covered by the cursor's pixel hit radius at a scale's zoom. */
  const hitTolerance = (scale) =>
    Math.abs(scale.invert(CURSOR_HIT_RADIUS_PX) - scale.invert(0));

  /**
   * The event under a point, found geometrically rather than by hit-testing the
   * DOM. The cursor overlay has to sit above the items to keep receiving
   * mousemove everywhere, which means the items themselves never see the
   * pointer — so the lane and track are derived from the y coordinate instead.
   */
  function eventUnder(px, py, year, tolerance) {
    const lane = lanes.find((entry) => py >= entry.y && py < entry.y + entry.height);
    if (!lane || lane.trackCount === 0) return null;
    const track = Math.floor((py - lane.y) / trackHeight);
    return (
      lane.events.find((event) => {
        if (lane.tracks.get(event.id) !== track) return false;
        return event.instant
          ? Math.abs(event.start - year) <= tolerance
          : event.start <= year && year <= eventEnd(event);
      }) ?? null
    );
  }

  function moveCursor(px, py, clientX, clientY) {
    const year = chart.mainScale.invert(px);
    const tolerance = hitTolerance(chart.mainScale);
    mainRuler.show(px, year);
    onCursor({ year, groups: eventsAt(windowed, year, { tolerance }) });
    onHover(eventUnder(px, py, year, tolerance), { x: clientX, y: clientY });
  }

  /**
   * The same moment, pointed at on the navigation band. The detail band shows
   * its ruler only while that year is in its window: pinning it to an edge
   * would mark a year the reader is not pointing at. The events come from the
   * whole filtered corpus, because the pointer can be outside the window.
   */
  function moveNaviCursor(event) {
    const [x] = pointer(event, chart.brushGroup.node());
    const px = Math.max(0, Math.min(chart.plotWidth, x));
    const year = chart.naviScale.invert(px);
    const [lo, hi] = chart.mainScale.domain();
    naviRuler.show(px, year);
    if (year >= lo && year <= hi) mainRuler.show(chart.mainScale(year), year);
    else mainRuler.hide();
    onCursor({ year, groups: eventsAt(visible, year, { tolerance: hitTolerance(chart.naviScale) }) });
  }

  function hideCursor() {
    mainRuler.hide();
    naviRuler.hide();
    onCursor(null);
    onHover(null, { x: 0, y: 0 });
  }

  chart.overlay
    .on("mousemove", (event) => {
      const [px, py] = pointer(event, chart.overlay.node());
      moveCursor(px, py, event.clientX, event.clientY);
    })
    .on("mouseleave", hideCursor);

  // Bound to the group, which outlives the brush being re-attached on resize.
  chart.brushGroup.on("mousemove.ruler", moveNaviCursor).on("mouseleave.ruler", hideCursor);

  // --- brush ---------------------------------------------------------------

  function attach() {
    brushControl = attachBrush(chart.brushGroup, {
      width: chart.plotWidth,
      height: chart.naviHeight,
      x: (year) => chart.naviScale(year),
      invert: (px) => chart.naviScale.invert(px),
      onDomain(domain, isFinal, sourceEvent) {
        chart.mainScale.domain(domain ?? chart.naviScale.domain());
        if (isFinal) rebuildLanes();
        chart.redraw();
        // d3-brush swallows mousemove during a drag, so the ruler follows the
        // brush's own events, after the detail scale has moved. A drag may end
        // outside the band, where no mouseleave is left to clear the ruler.
        if (!(sourceEvent instanceof MouseEvent)) return;
        const [px, py] = pointer(sourceEvent, chart.brushGroup.node());
        const outside = px < 0 || px > chart.plotWidth || py < 0 || py > chart.naviHeight;
        if (isFinal && outside) hideCursor();
        else moveNaviCursor(sourceEvent);
      },
    });
  }

  // --- public API ----------------------------------------------------------

  return {
    /** Set the full corpus. Fixes the overall extent that the navi band shows. */
    setData(events) {
      const [lo, hi] = extent(events.flatMap((event) => [event.start, eventEnd(event)]));
      dataExtent = [lo, hi];
      const pad = Math.max(10, (hi - lo) * 0.01);
      const full = [lo - pad, hi + pad];

      // Switching a bulk layer on must not throw away the reader's zoom. Keep
      // whatever range is in view, clamped into the new extent, and move the
      // brush to match — a selection rect that disagrees with the detail band
      // is worse than no selection at all.
      //
      // "Was the reader zoomed in?" has to be asked against the *old* extent.
      // A bulk layer usually widens the extent, so comparing the old view to
      // the new full range would read an unzoomed view as a selection and
      // paint a brush across nearly the whole band.
      const wasZoomed =
        brushControl != null && !sameRange(chart.mainScale.domain(), chart.naviScale.domain());
      const current = wasZoomed ? clamp(chart.mainScale.domain(), full) : null;

      chart.naviScale.domain(full);
      chart.mainScale.domain(current ?? full);
      if (!brushControl) attach();
      else brushControl.setDomain(current);
    },

    /** Set the filtered subset that is actually drawn. */
    setVisible(events) {
      visible = events;
      rebuildLanes();
      renderNavi();
      chart.redraw();
      hideCursor();
    },

    /** Zoom the detail band; null restores the full range. */
    setDomain(domain) {
      chart.mainScale.domain(domain ?? chart.naviScale.domain());
      brushControl?.setDomain(domain);
      rebuildLanes();
      chart.redraw();
    },

    /**
     * Dim everything outside the given chain. Null clears. Applied directly to
     * the live items (no redraw); redraws reapply it from state via renderItems.
     * Detail band only — the navigation band is a density picture, not a place
     * to read a chain.
     */
    setHighlight(ids) {
      // A chain whose partners are all outside the window would dim the whole
      // band around one lit bar — that reads as a glitch, not a highlight, so
      // it only applies when at least one partner is actually in view.
      const effective = ids != null && chainInView(ids) ? ids : null;
      if (effective === highlight || (effective == null && highlight == null)) return;
      highlight = effective;
      chart.mainBand
        .selectAll("g.item")
        .classed("is-chained", (event) => highlight != null && highlight.has(event.id))
        .classed("is-dimmed", (event) => highlight != null && !highlight.has(event.id));
    },

    resize() {
      // d3-brush stores its selection in pixels. Re-attaching against a new
      // width leaves that rect denoting a different year range than the detail
      // band is showing, so the domain is captured and repainted afterwards.
      const domain = chart.mainScale.domain();
      const full = chart.naviScale.domain();

      chart.resize();
      attach();
      chart.mainScale.domain(domain);
      brushControl.setDomain(sameRange(domain, full) ? null : domain);

      rebuildLanes();
      renderNavi();
      chart.redraw();
    },
  };
}
