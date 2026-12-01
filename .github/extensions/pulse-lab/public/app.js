const element = (id) => document.getElementById(id);
const controls = [element("scenario"), element("measure"), element("reset"), element("ask-copilot")];
let connected = false;
let busy = false;
let currentState;

function updateControls() {
  for (const control of controls) control.disabled = !connected || busy;
}

function splinePath(points) {
  if (!points.length) return "";
  const slopes = points.slice(1).map((point, i) =>
    (point.y - points[i].y) / (point.x - points[i].x));
  const tangents = points.map((_, i) => {
    if (i === 0) return slopes[0] ?? 0;
    if (i === points.length - 1) return slopes[i - 1];
    const before = slopes[i - 1];
    const after = slopes[i];
    // A monotone Hermite spline avoids inventing peaks between samples.
    return before * after <= 0 ? 0 : 2 * before * after / (before + after);
  });
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1];
    const point = points[i];
    const step = (point.x - previous.x) / 3;
    path += ` C ${previous.x + step} ${previous.y + tangents[i - 1] * step}`
      + ` ${point.x - step} ${point.y - tangents[i] * step} ${point.x} ${point.y}`;
  }
  return path;
}

function renderChart(history) {
  const chart = element("measurement-chart");
  const readings = [...history].reverse();
  const valid = readings.filter((reading) => reading.values);
  element("chart-status").textContent = valid.length
    ? `${valid.length} valid synthetic measurement${valid.length === 1 ? "" : "s"} shown.`
    : "No valid measurements yet. Simulate a reading to plot it.";
  chart.replaceChildren();
  if (!valid.length) return;

  const svgElement = (tag, attributes, text) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const svg = svgElement("svg", {
    viewBox: "0 0 760 340", class: "measurement-chart", role: "img",
    "aria-label": "Synthetic systolic and diastolic pressure above, pulse below, by attempt. Exact values in Shared history.",
  });
  svg.append(svgElement("title", {}, "Recent synthetic measurements, oldest to newest"));
  const x = (index) => readings.length === 1 ? 400 : 64 + index * 656 / (readings.length - 1);
  const panels = [
    { title: "Blood pressure (mmHg)", keys: ["systolic", "diastolic"], top: 36, bottom: 160 },
    { title: "Pulse (bpm)", keys: ["pulse"], top: 216, bottom: 292 },
  ];
  for (const panel of panels) {
    const values = valid.flatMap((reading) => panel.keys.map((key) => reading.values[key]));
    const min = Math.floor((Math.min(...values) - 10) / 10) * 10;
    const max = Math.ceil((Math.max(...values) + 10) / 10) * 10;
    const y = (value) => panel.bottom - (value - min) / (max - min) * (panel.bottom - panel.top);
    svg.append(svgElement("text", { x: 64, y: panel.top - 14, class: "chart-axis" }, panel.title));
    for (const value of [min, (min + max) / 2, max]) {
      svg.append(
        svgElement("line", { x1: 64, x2: 720, y1: y(value), y2: y(value), class: "chart-grid" }),
        svgElement("text", { x: 54, y: y(value) + 4, "text-anchor": "end", class: "chart-axis" }, value),
      );
    }
    for (const key of panel.keys) {
      const group = svgElement("g", { class: key === "pulse" ? "pulse-series" : key });
      let segment = [];
      const flush = () => {
        if (segment.length > 1) group.append(svgElement("path", {
          d: splinePath(segment), class: "chart-series",
          "stroke-dasharray": key === "diastolic" ? "8 5" : key === "pulse" ? "2 5" : "none",
        }));
        segment = [];
      };
      readings.forEach((reading, index) => {
        if (!reading.values) {
          flush();
          return;
        }
        const point = { x: x(index), y: y(reading.values[key]) };
        segment.push(point);
        const dot = svgElement("circle", { cx: point.x, cy: point.y, r: 4, class: "chart-point" });
        dot.append(svgElement("title", {},
          `Attempt #${reading.id}: ${key} ${reading.values[key]} ${key === "pulse" ? "bpm" : "mmHg"}`));
        group.append(dot);
      });
      flush();
      svg.append(group);
    }
  }
  readings.forEach((reading, index) => {
    svg.append(svgElement("text", {
      x: x(index), y: 314, "text-anchor": "middle", class: "chart-axis",
    }, `#${reading.id}${reading.values ? "" : " ×"}`));
  });
  svg.append(svgElement("text", {
    x: 392, y: 336, "text-anchor": "middle", class: "chart-axis",
  }, "Attempt (× = simulated error)"));
  chart.append(svg);
}

function render(state) {
  currentState = state;
  element("scenario").value = state.scenario;
  element("last-action").textContent = state.lastAction;
  element("count").textContent = `${state.attempts} attempts`;
  const latest = state.history[0];
  element("pressure").textContent = latest?.values
    ? `${latest.values.systolic} / ${latest.values.diastolic}` : "— / —";
  element("pulse").textContent = latest?.values?.pulse ?? "—";
  element("result").textContent = latest
    ? latest.error ?? `Random synthetic ${latest.scenario} sample. Not a clinical finding.`
    : "No readings yet. Choose a scenario to begin.";
  renderChart(state.history);
  element("history").replaceChildren(...state.history.map((reading) => {
    const row = document.createElement("tr");
    const values = reading.values;
    for (const text of [
      `#${reading.id}`, reading.scenario,
      values ? `${values.systolic}/${values.diastolic} mmHg · ${values.pulse} bpm` : reading.error,
      reading.source,
    ]) {
      const cell = document.createElement("td");
      cell.textContent = text;
      row.append(cell);
    }
    return row;
  }));
}

async function request(route, body) {
  if (!connected || busy) return;
  busy = true;
  updateControls();
  element("error").textContent = "";
  const isChat = route === "chat";
  if (isChat) element("chat-status").textContent = "Sending to Copilot chat…";
  try {
    const response = await fetch(`./${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error ?? `Host rejected the request (${response.status}).`);
    }
    if (isChat) element("chat-status").textContent = (await response.json()).message;
    // SSE is authoritative, so an older HTTP response cannot overwrite a newer agent action.
  } catch (error) {
    if (isChat) element("chat-status").textContent = "";
    element("error").textContent = `${error.message} ${isChat
      ? "Check Copilot chat before retrying to avoid duplicate messages."
      : "Check the connection before retrying."}`;
    if (currentState) render(currentState);
  } finally {
    busy = false;
    updateControls();
  }
}

const act = (action, input = {}) => request("action", { action, input });
element("scenario").addEventListener("change", (event) => {
  void act("set_scenario", { scenario: event.target.value });
});
element("measure").addEventListener("click", () => { void act("take_reading"); });
element("reset").addEventListener("click", () => { void act("reset"); });
element("ask-copilot").addEventListener("click", () => { void request("chat", {}); });

const events = new EventSource("./events");
events.addEventListener("state", (event) => {
  render(JSON.parse(event.data));
  connected = true;
  element("connection").textContent = "Connected · shared host state";
  updateControls();
});
events.onerror = () => {
  connected = false;
  element("connection").textContent = "Disconnected · showing last known state; reconnecting…";
  updateControls();
};
window.addEventListener("pagehide", () => events.close());
