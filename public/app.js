const state = {
  user: null,
  memories: [],
  graph: { nodes: [], links: [] },
  selectedId: null
};

const authPanel = document.querySelector("#authPanel");
const appContent = document.querySelector("#appContent");
const loginForm = document.querySelector("#loginForm");
const signupForm = document.querySelector("#signupForm");
const loginStatus = document.querySelector("#loginStatus");
const signupStatus = document.querySelector("#signupStatus");
const logoutButton = document.querySelector("#logoutButton");
const currentUserName = document.querySelector("#currentUserName");
const currentUserEmail = document.querySelector("#currentUserEmail");
const urlForm = document.querySelector("#urlForm");
const searchForm = document.querySelector("#searchForm");
const refreshButton = document.querySelector("#refreshButton");
const urlInput = document.querySelector("#urlInput");
const queryInput = document.querySelector("#queryInput");
const saveStatus = document.querySelector("#saveStatus");
const recallStatus = document.querySelector("#recallStatus");
const latestSummary = document.querySelector("#latestSummary");
const recallResults = document.querySelector("#recallResults");
const memoryItems = document.querySelector("#memoryItems");
const memoryCount = document.querySelector("#memoryCount");
const topicCloud = document.querySelector("#topicCloud");
const heatmap = document.querySelector("#heatmap");
const revisitList = document.querySelector("#revisitList");
const previewPanel = document.querySelector("#previewPanel");
const timeline = document.querySelector("#timeline");
const graphView = document.querySelector("#graphView");
const template = document.querySelector("#memoryTemplate");

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginStatus.textContent = "Signing in";
  try {
    const user = await authRequest("/api/auth/login", formPayload(loginForm));
    await enterApp(user);
  } catch (error) {
    loginStatus.textContent = error.message;
  }
});

signupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  signupStatus.textContent = "Creating";
  try {
    const user = await authRequest("/api/auth/signup", formPayload(signupForm));
    await enterApp(user);
  } catch (error) {
    signupStatus.textContent = error.message;
  }
});

logoutButton.addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST" });
  state.user = null;
  state.memories = [];
  state.graph = { nodes: [], links: [] };
  renderAuth();
});

urlForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setBusy(urlForm, true);
  saveStatus.textContent = "Extracting";
  latestSummary.className = "result thinking";
  latestSummary.innerHTML = `
    <strong>Building memory...</strong>
    <div class="progress-steps">
      <span>Reading source</span>
      <span>Summarizing</span>
      <span>Semantic indexing</span>
      <span>Clustering</span>
    </div>
  `;

  try {
    const response = await fetch("/api/summaries", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: urlInput.value })
    });
    const data = await response.json();
    if (response.status === 401) return renderAuth();
    if (!response.ok) throw new Error(data.error || "Could not summarize that URL.");

    saveStatus.textContent = "Saved";
    latestSummary.innerHTML = renderSavedSummary(data.item);
    urlInput.value = "";
    await loadMemory(data.item.id);
  } catch (error) {
    saveStatus.textContent = "Error";
    latestSummary.className = "result notice";
    latestSummary.textContent = error.message;
  } finally {
    setBusy(urlForm, false);
  }
});

searchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = queryInput.value.trim();
  recallStatus.textContent = query ? "Reasoning" : "Recent memory";
  recallResults.className = "result thinking";
  recallResults.textContent = "Searching meaning, keywords, topics, and saved dates...";

  try {
    const response = await fetch(`/api/ask?q=${encodeURIComponent(query)}`);
    const data = await response.json();
    if (response.status === 401) return renderAuth();
    if (!response.ok) throw new Error(data.error || "Search failed.");

    if (data.results.length === 0) {
      recallStatus.textContent = "No match";
      recallResults.className = "result empty";
      recallResults.textContent = data.answer;
      return;
    }

    recallStatus.textContent = `${data.results.length} memory match${data.results.length === 1 ? "" : "es"}`;
    recallResults.className = "result";
    recallResults.innerHTML = `
      <strong>${escapeHtml(data.answer)}</strong>
      <div class="search-hits">${data.results.map(renderRecall).join("")}</div>
    `;
  } catch (error) {
    recallStatus.textContent = "Error";
    recallResults.className = "result notice";
    recallResults.textContent = error.message;
  }
});

refreshButton.addEventListener("click", () => loadMemory(state.selectedId));

await boot();

async function boot() {
  const response = await fetch("/api/auth/me");
  const data = await response.json();
  if (!data.user) {
    renderAuth();
    return;
  }
  await enterApp(data.user);
}

async function enterApp(user) {
  state.user = user;
  loginForm.reset();
  signupForm.reset();
  loginStatus.textContent = "Welcome back";
  signupStatus.textContent = "First user claims local memories";
  authPanel.classList.add("hidden");
  appContent.classList.remove("hidden");
  currentUserName.textContent = user.name;
  currentUserEmail.textContent = user.email;
  await loadMemory();
}

function renderAuth() {
  authPanel.classList.remove("hidden");
  appContent.classList.add("hidden");
  memoryCount.textContent = "0";
}

async function authRequest(url, payload) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Authentication failed.");
  return data.user;
}

function formPayload(form) {
  return Object.fromEntries(new FormData(form).entries());
}

async function loadMemory(selectId = state.selectedId) {
  const [summaryResponse, graphResponse] = await Promise.all([
    fetch("/api/summaries"),
    fetch("/api/graph")
  ]);
  if (summaryResponse.status === 401 || graphResponse.status === 401) {
    renderAuth();
    return;
  }
  const data = await summaryResponse.json();
  state.graph = await graphResponse.json();
  state.memories = data.summaries;
  state.selectedId = selectId || state.memories[0]?.id || null;

  renderDashboard();
  renderMemoryCards();
  renderTimeline();
  renderGraph();
  renderPreview(state.selectedId);
}

function renderDashboard() {
  memoryCount.textContent = state.memories.length;

  const counts = countBy(state.memories, (item) => item.category || "General");
  topicCloud.innerHTML = Object.entries(counts).map(([topic, count]) => `
    <button class="topic-chip" type="button" data-topic="${escapeAttr(topic)}">
      ${escapeHtml(topic)} <span>${count}</span>
    </button>
  `).join("") || `<span class="muted">No topics yet.</span>`;

  for (const chip of topicCloud.querySelectorAll(".topic-chip")) {
    chip.addEventListener("click", () => {
      queryInput.value = chip.dataset.topic;
      searchForm.requestSubmit();
    });
  }

  heatmap.innerHTML = buildHeatmap(state.memories);
  revisitList.innerHTML = state.memories
    .slice()
    .sort((a, b) => new Date(a.savedAt) - new Date(b.savedAt))
    .slice(0, 4)
    .map((item) => `<button type="button" data-id="${escapeAttr(item.id)}">${escapeHtml(item.title)}</button>`)
    .join("") || `<span class="muted">Nothing to revisit yet.</span>`;

  for (const button of revisitList.querySelectorAll("button")) {
    button.addEventListener("click", () => selectMemory(button.dataset.id));
  }
}

function renderMemoryCards() {
  memoryItems.innerHTML = "";
  if (state.memories.length === 0) {
    memoryItems.innerHTML = `<div class="result empty">No saved summaries yet.</div>`;
    return;
  }

  for (const item of state.memories) {
    const node = template.content.firstElementChild.cloneNode(true);
    node.dataset.id = item.id;
    if (item.id === state.selectedId) node.classList.add("selected");

    const button = node.querySelector(".card-button");
    const thumb = node.querySelector(".thumb");
    if (item.thumbnail) {
      thumb.style.backgroundImage = `url("${item.thumbnail}")`;
      thumb.textContent = "";
    } else {
      thumb.textContent = (item.category || "?").slice(0, 2).toUpperCase();
    }

    node.querySelector(".category").textContent = item.category || "General";
    node.querySelector(".source").textContent = `${item.sourceType || "source"} · ${item.site || ""}`;
    node.querySelector("h3").textContent = item.title || item.url;
    node.querySelector(".summary").textContent = item.summaries?.oneSentence || item.summary;
    node.querySelector(".tags").innerHTML = (item.tags || []).slice(0, 5).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("");
    node.querySelector(".importance").textContent = `Importance ${item.importance || 50}`;
    node.querySelector(".sentiment").textContent = item.sentiment || "neutral";
    node.querySelector(".reading").textContent = `${item.readingTime || 1} min`;
    button.addEventListener("click", () => selectMemory(item.id));
    memoryItems.append(node);
  }
}

function renderPreview(id) {
  const item = state.memories.find((memory) => memory.id === id);
  if (!item) {
    previewPanel.className = "preview empty";
    previewPanel.textContent = "Select a memory card to see summary layers, highlights, metadata, and related notes.";
    return;
  }

  previewPanel.className = "preview";
  const related = findRelated(item);
  previewPanel.innerHTML = `
    <div class="preview-hero">${item.thumbnail ? `<img src="${escapeAttr(item.thumbnail)}" alt="">` : `<div>${escapeHtml(item.category || "Memory")}</div>`}</div>
    <div class="preview-meta">
      <span class="pill">${escapeHtml(item.category || "General")}</span>
      <span>${formatDate(item.savedAt)}</span>
    </div>
    <h3>${escapeHtml(item.title)}</h3>
    <a href="${escapeAttr(item.url)}" target="_blank" rel="noreferrer">${escapeHtml(item.url)}</a>
    ${renderSummaryLayers(item)}
    ${renderHighlights(item)}
    <div class="preview-block">
      <h4>Related Memories</h4>
      ${related.length ? related.map((memory) => `<button type="button" data-id="${escapeAttr(memory.id)}">${escapeHtml(memory.title)}</button>`).join("") : `<p class="muted">No strong connections yet.</p>`}
    </div>
  `;

  for (const button of previewPanel.querySelectorAll("button[data-id]")) {
    button.addEventListener("click", () => selectMemory(button.dataset.id));
  }
}

function renderSummaryLayers(item) {
  const layers = item.summaries || {};
  return `
    <div class="summary-layers">
      <details open>
        <summary>1 sentence</summary>
        <p>${escapeHtml(layers.oneSentence || item.summary)}</p>
      </details>
      <details>
        <summary>30-second read</summary>
        <p>${escapeHtml(layers.shortRead || item.summary)}</p>
      </details>
      <details>
        <summary>Detailed breakdown</summary>
        <p>${escapeHtml(layers.detailed || item.summary)}</p>
      </details>
      <details>
        <summary>Bullet notes</summary>
        <ul>${(layers.bullets || [item.summary]).map((note) => `<li>${escapeHtml(note)}</li>`).join("")}</ul>
      </details>
      <details>
        <summary>Expert analysis</summary>
        <p>${escapeHtml(layers.expert || item.summary)}</p>
      </details>
      <details>
        <summary>ELI5</summary>
        <p>${escapeHtml(layers.eli5 || item.summary)}</p>
      </details>
    </div>
  `;
}

function renderHighlights(item) {
  const highlights = item.highlights || {};
  const groups = [
    ["Action steps", highlights.actionSteps],
    ["Recommendations", highlights.recommendations],
    ["Warnings", highlights.warnings],
    ["Statistics", highlights.stats],
    ["Quotes", highlights.quotes]
  ];

  return `
    <div class="preview-block">
      <h4>AI Highlights</h4>
      ${groups.map(([label, values]) => `
        <div class="highlight-row">
          <strong>${label}</strong>
          ${(values || []).length ? `<ul>${values.map((value) => `<li>${escapeHtml(value)}</li>`).join("")}</ul>` : `<span class="muted">None found</span>`}
        </div>
      `).join("")}
    </div>
  `;
}

function renderTimeline() {
  timeline.innerHTML = state.memories.map((item) => `
    <button type="button" class="timeline-item" data-id="${escapeAttr(item.id)}">
      <time>${formatDate(item.savedAt)}</time>
      <span>${escapeHtml(item.category || "General")}</span>
      <strong>${escapeHtml(item.title)}</strong>
    </button>
  `).join("") || `<div class="muted">Timeline appears after you save URLs.</div>`;

  for (const button of timeline.querySelectorAll("button")) {
    button.addEventListener("click", () => selectMemory(button.dataset.id));
  }
}

function renderGraph() {
  const nodes = state.graph.nodes || [];
  const links = state.graph.links || [];
  if (!nodes.length) {
    graphView.innerHTML = `<div class="muted">Graph appears after you save memories.</div>`;
    return;
  }

  const width = 620;
  const height = 360;
  const positioned = nodes.map((node, index) => {
    const angle = (Math.PI * 2 * index) / nodes.length;
    const radius = node.type === "topic" ? 90 : 145;
    return {
      ...node,
      x: width / 2 + Math.cos(angle) * radius,
      y: height / 2 + Math.sin(angle) * radius
    };
  });
  const byId = new Map(positioned.map((node) => [node.id, node]));

  graphView.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Connected memory graph">
      ${links.map((link) => {
        const source = byId.get(link.source);
        const target = byId.get(link.target);
        if (!source || !target) return "";
        return `<line x1="${source.x}" y1="${source.y}" x2="${target.x}" y2="${target.y}" stroke-width="${Math.max(1, link.strength * 3)}"></line>`;
      }).join("")}
      ${positioned.map((node) => `
        <g class="graph-node ${node.type}" data-id="${escapeAttr(node.id)}">
          <circle cx="${node.x}" cy="${node.y}" r="${node.size || 10}"></circle>
          <text x="${node.x}" y="${node.y + (node.size || 10) + 14}">${escapeHtml(truncate(node.label, 22))}</text>
        </g>
      `).join("")}
    </svg>
  `;

  for (const node of graphView.querySelectorAll(".graph-node:not(.topic)")) {
    node.addEventListener("click", () => selectMemory(node.dataset.id));
  }
}

function selectMemory(id) {
  state.selectedId = id;
  renderMemoryCards();
  renderPreview(id);
}

function findRelated(item) {
  const linkedIds = new Set((state.graph.links || [])
    .filter((link) => link.source === item.id || link.target === item.id)
    .map((link) => link.source === item.id ? link.target : link.source));
  return state.memories.filter((memory) => linkedIds.has(memory.id) && memory.id !== item.id).slice(0, 4);
}

function renderSavedSummary(item) {
  return `
    <strong>Summary generated and saved to memory.</strong>
    ${escapeHtml(item.summary)}
    <div class="tags">${(item.tags || []).slice(0, 5).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>
  `;
}

function renderRecall(item) {
  return `
    <button class="hit" type="button" data-id="${escapeAttr(item.id)}">
      <span>${escapeHtml(item.category || "General")} · score ${escapeHtml(item.matchScore || "")}</span>
      <strong>${escapeHtml(item.title || item.url)}</strong>
      <p>${escapeHtml(item.summary)}</p>
    </button>
  `;
}

recallResults.addEventListener("click", (event) => {
  const hit = event.target.closest(".hit");
  if (hit) selectMemory(hit.dataset.id);
});

function buildHeatmap(memories) {
  const days = [];
  for (let index = 27; index >= 0; index -= 1) {
    const date = new Date();
    date.setDate(date.getDate() - index);
    const key = date.toISOString().slice(0, 10);
    const count = memories.filter((item) => item.savedAt?.slice(0, 10) === key).length;
    days.push(`<span title="${key}: ${count}" data-level="${Math.min(count, 4)}"></span>`);
  }
  return days.join("");
}

function countBy(items, getter) {
  return items.reduce((counts, item) => {
    const key = getter(item);
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
}

function setBusy(form, busy) {
  for (const element of form.querySelectorAll("button, input")) {
    element.disabled = busy;
  }
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

function truncate(value, length) {
  return String(value || "").length > length ? `${String(value).slice(0, length - 1)}...` : String(value || "");
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}
