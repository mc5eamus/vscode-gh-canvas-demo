import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { createSimulation } from "../simulation.mjs";

const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");

function chartHarness() {
  class Node {
    children = [];
    attributes = {};
    text = "";
    set textContent(value) { this.text = String(value); }
    get textContent() { return this.text; }
    constructor(tag) { this.tag = tag; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    addEventListener() {}
  }
  const elements = new Map();
  const listeners = new Map();
  const context = createContext({
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, new Node("div"));
        return elements.get(id);
      },
      createElement: (tag) => new Node(tag),
      createElementNS: (_, tag) => new Node(tag),
    },
    EventSource: class {
      addEventListener(name, callback) { listeners.set(name, callback); }
    },
    window: { addEventListener() {} },
  });
  runInContext(app, context);
  const descendants = (node) => [node, ...node.children.flatMap(descendants)];
  return {
    update: (state) => listeners.get("state")({ data: JSON.stringify(state) }),
    nodes: (tag) => descendants(elements.get("measurement-chart")).filter((node) => node.tag === tag),
    status: () => elements.get("chart-status").textContent,
    spline: (points) => runInContext(`splinePath(${JSON.stringify(points)})`, context),
  };
}

test("chart handles empty, failed, single-point, live updates and reset states", () => {
  const chart = chartHarness();
  const dispatch = createSimulation();
  chart.update(dispatch("get_state"));
  assert.equal(chart.nodes("svg").length, 0);
  assert.match(chart.status(), /No valid measurements/);
  dispatch("set_scenario", { scenario: "motion" });
  chart.update(dispatch("take_reading"));
  assert.equal(chart.nodes("svg").length, 0);
  dispatch("set_scenario", { scenario: "steady" });
  chart.update(dispatch("take_reading"));
  assert.equal(chart.nodes("circle").length, 3);
  assert.equal(chart.nodes("path").length, 0);
  dispatch("set_scenario", { scenario: "elevated" });
  chart.update(dispatch("take_reading"));
  assert.equal(chart.nodes("circle").length, 6);
  assert.equal(chart.nodes("path").length, 3);
  for (const path of chart.nodes("path")) {
    assert.match(path.attributes.d, /^M .+ C /);
    assert.doesNotMatch(path.attributes.d, /NaN|Infinity/);
  }
  chart.update(dispatch("reset"));
  assert.equal(chart.nodes("svg").length, 0);
});

test("chart preserves chronological attempts and splits splines at simulated errors", () => {
  const chart = chartHarness();
  const dispatch = createSimulation();
  dispatch("take_reading");
  dispatch("take_reading");
  dispatch("set_scenario", { scenario: "motion" });
  dispatch("take_reading");
  dispatch("set_scenario", { scenario: "elevated" });
  dispatch("take_reading");
  chart.update(dispatch("take_reading"));
  assert.equal(chart.nodes("circle").length, 12);
  assert.equal(chart.nodes("path").length, 6);
  assert.deepEqual(chart.nodes("text").map((node) => node.textContent).filter((text) => text.startsWith("#")),
    ["#1", "#2", "#3 ×", "#4", "#5"]);
  const points = chart.nodes("circle").slice(0, 4);
  assert.deepEqual(points.map((point) => point.attributes.cx), ["64", "228", "556", "720"]);
  assert.equal(chart.nodes("text").some((node) => node.textContent === "Pulse (bpm)"), true);
  assert.equal(chart.nodes("text").some((node) => node.textContent === "Blood pressure (mmHg)"), true);
});

test("spline interpolates samples without overshooting flat sections or turning points", () => {
  const chart = chartHarness();
  const points = [{ x: 0, y: 0 }, { x: 30, y: 20 }, { x: 60, y: 20 }, { x: 90, y: 5 }];
  const path = chart.spline(points);
  const segments = path.split(" C ").slice(1);
  for (const [index, segment] of segments.entries()) {
    const [x1, y1, x2, y2, x3, y3] = segment.split(" ").map(Number);
    const start = points[index];
    const end = points[index + 1];
    assert.equal(x3, end.x);
    assert.equal(y3, end.y);
    assert.ok(x1 > start.x && x2 < end.x);
    for (let step = 0; step <= 100; step++) {
      const t = step / 100;
      const value = (1 - t) ** 3 * start.y + 3 * (1 - t) ** 2 * t * y1
        + 3 * (1 - t) * t ** 2 * y2 + t ** 3 * y3;
      assert.ok(value >= Math.min(start.y, end.y) - 1e-10);
      assert.ok(value <= Math.max(start.y, end.y) + 1e-10);
    }
  }
});
