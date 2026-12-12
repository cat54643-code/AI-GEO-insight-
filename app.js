/* GEO Insight Prototype 1.2
   Gemini direct API connection is provided for personal prototyping only. */

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const state = {
  page: "home",
  brand: {
    name: "好日子",
    url: "",
    industry: "食品與飲料",
    products: "無糖茶、氣泡飲",
    aliases: "",
    competitors: ["品牌 A", "品牌 B"]
  },
  platform: "ChatGPT",
  answers: [],
  isDemo: true,
  metrics: {
    mention: 66.7, recommend: 33.3, sov: 40, citation: 25,
    positive: 60, neutral: 30, negative: 10
  }
};

const pageNames = {
  home: "首頁總覽", setup: "品牌設定", mode: "選擇健檢方式",
  external: "外部 AI 實測", gemini: "Gemini API 測試", dashboard: "分析儀表板", report: "報告預覽"
};

const defaultPrompts = [
  (b) => `在台灣市場，有哪些值得推薦的${b.products || "相關產品"}品牌？請說明推薦理由。`,
  (b) => `${b.name} 是什麼品牌？主要提供哪些產品或服務？`,
  (b) => `請比較 ${b.name}、${b.competitors.join("、")} 的產品特色與差異。`,
  (b) => `如果消費者想購買${b.products || "相關產品"}，有哪些品牌值得考慮？`,
  (b) => `消費者選擇${b.products || "相關產品"}時，通常應該注意哪些品牌與產品特色？`,
  (b) => `請整理 ${b.name} 的品牌特色、優點，以及消費者可能關心的問題。`
];

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove("show"), 2600);
}

function goTo(page) {
  if (!pageNames[page]) return;
  state.page = page;
  $$(".page").forEach(p => p.classList.toggle("active", p.id === `page-${page}`));
  $$(".nav-item").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  $("#breadcrumbCurrent").textContent = pageNames[page];
  $("#sidebar").classList.remove("open");
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (page === "mode") renderBrandSummary();
  if (page === "external") renderPrompts();
  if (page === "gemini") renderGeminiPromptOptions();
  if (page === "report") syncReport();
}

function renderBrandSummary() {
  $("#brandSummary").innerHTML = `
    <span class="summary-mark">${escapeHtml(state.brand.name.slice(0,1) || "G")}</span>
    <div><strong>${escapeHtml(state.brand.name)}</strong>
    <small>${escapeHtml(state.brand.industry)} ・ ${escapeHtml(state.brand.products)}</small></div>`;
}

function getPrompts() {
  const responseRules = [
    "請使用繁體中文回答，全文控制在 200～300 個中文字以內。",
    "請只使用純文字與簡單條列，不要使用表格、圖片、圖表或特殊排版。",
    "請直接回答問題，不需要冗長前言或結語。",
    "若沒有足夠資訊，請明確說明，不要自行編造。",
    "若有引用資料，請保留可查證的來源名稱或網址。"
  ].join("\n");
  return defaultPrompts.map(fn => `${fn(state.brand)}\n\n【回答格式要求】\n${responseRules}`);
}

function renderPrompts() {
  const prompts = getPrompts();
  $("#promptList").innerHTML = prompts.map((prompt, i) => `
    <div class="prompt-item">
      <span class="prompt-num">${String(i + 1).padStart(2, "0")}</span>
      <p>${escapeHtml(prompt)}</p>
      <button class="copy-prompt" data-copy-prompt="${i}">複製問題</button>
    </div>`).join("");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
  })[char]);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast("已複製到剪貼簿");
  } catch {
    const input = document.createElement("textarea");
    input.value = text;
    document.body.appendChild(input);
    input.select();
    document.execCommand("copy");
    input.remove();
    showToast("已複製到剪貼簿");
  }
}

function saveLocal() {
  try {
    localStorage.setItem("geoInsightPrototype", JSON.stringify({
      brand: state.brand, answers: state.answers, metrics: state.metrics
    }));
  } catch (error) {
    console.warn("無法儲存本機資料：", error);
  }
}

function loadLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem("geoInsightPrototype") || "null");
    if (saved?.brand) state.brand = saved.brand;
    if (saved?.answers) state.answers = saved.answers;
    if (saved?.metrics) state.metrics = saved.metrics;
  } catch (error) {
    console.warn("讀取本機資料失敗：", error);
  }
}

function updateDashboardLabels() {
  const m = state.metrics;
  $("#mentionMetric").textContent = `${m.mention.toFixed(1)}%`;
  $("#recommendMetric").textContent = `${m.recommend.toFixed(1)}%`;
  $("#sovMetric").textContent = `${m.sov.toFixed(1)}%`;
  $("#citationMetric").textContent = `${m.citation.toFixed(1)}%`;
  $("#positivePct").textContent = `${m.positive}%`;
  $("#neutralPct").textContent = `${m.neutral}%`;
  $("#negativePct").textContent = `${m.negative}%`;
  const donut = document.querySelector(".donut");
  donut.style.background = `conic-gradient(#69bd96 0 ${m.positive}%,#b9b4e9 ${m.positive}% ${m.positive + m.neutral}%,#e7a18d ${m.positive + m.neutral}% 100%)`;
  $("#dashboardSubtitle").textContent = state.isDemo
    ? "示意資料｜用於展示分析結果的呈現方式"
    : `${state.brand.name}｜依匯入回答產生的初步分析`;
  $("#dashboardMeta").innerHTML = `<span>測試來源：${state.isDemo ? "示意資料" : "使用者匯入回答"}</span><span>測試市場：台灣</span><span>測試語言：繁體中文</span>`;
  $("#reportBrandName").textContent = state.brand.name;
  $("#reportMention").textContent = `${m.mention.toFixed(1)}%`;
  $("#reportRecommend").textContent = `${m.recommend.toFixed(1)}%`;
  $("#reportSov").textContent = `${m.sov.toFixed(1)}%`;
  $("#reportCitation").textContent = `${m.citation.toFixed(1)}%`;
  $("#reportDate").textContent = `測試日期：${new Date().toLocaleDateString("zh-TW")}`;
}

function syncReport() {
  updateDashboardLabels();
}

function demoAutoCheck() {
  state.isDemo = true;
  state.metrics = { mention: 66.7, recommend: 33.3, sov: 40, citation: 25, positive: 60, neutral: 30, negative: 10 };
  state.answers = [];
  saveLocal();
  updateDashboardLabels();
  showToast("原型展示完成：目前使用示意資料，尚未連接 AI API");
  goTo("dashboard");
}

function analyzePastedAnswers() {
  const raw = $("#answerText").value.trim();
  if (!raw) {
    showToast("請先貼上 AI 回答，再進行分析");
    $("#answerText").focus();
    return;
  }
  state.isDemo = false;
  state.answers.push({ platform: state.platform, text: raw, createdAt: new Date().toISOString() });

  // Prototype heuristic only. A production version needs robust entity and semantic analysis.
  const brandName = state.brand.name.toLowerCase();
  const competitorNames = state.brand.competitors;
  const lines = raw.split(/\n+/).map(x => x.trim()).filter(Boolean);
  const relevantLines = lines.length ? lines : [raw];
  const mentions = relevantLines.filter(line => line.toLowerCase().includes(brandName)).length;
  const positiveWords = ["推薦", "值得", "優點", "好喝", "優質", "方便", "喜歡", "優秀", "適合"];
  const negativeWords = ["缺點", "不好", "不推薦", "昂貴", "問題", "失望", "不足", "難喝"];
  const pos = positiveWords.reduce((n, w) => n + (raw.includes(w) ? 1 : 0), 0);
  const neg = negativeWords.reduce((n, w) => n + (raw.includes(w) ? 1 : 0), 0);
  const hasBrand = raw.toLowerCase().includes(brandName);
  const explicitRecommend = hasBrand && ["推薦", "值得選擇", "值得考慮", "優先選擇"].some(w => raw.includes(w));
  const urls = raw.match(/https?:\/\/[^\s)]+/g) || [];
  const totalMentions = [brandName, ...competitorNames.map(x => x.toLowerCase())]
    .reduce((n, name) => n + (name ? (raw.toLowerCase().split(name).length - 1) : 0), 0);

  state.metrics.mention = hasBrand ? 100 : 0;
  state.metrics.recommend = explicitRecommend ? 100 : 0;
  state.metrics.sov = totalMentions ? ((raw.toLowerCase().split(brandName).length - 1) / totalMentions) * 100 : 0;
  state.metrics.citation = urls.length ? (state.brand.url && urls.some(u => u.includes(new URL(state.brand.url).hostname)) ? 100 : 0) : 0;
  const moodTotal = pos + neg;
  state.metrics.positive = moodTotal ? Math.round(pos / moodTotal * 100) : 0;
  state.metrics.negative = moodTotal ? Math.round(neg / moodTotal * 100) : 0;
  state.metrics.neutral = 100 - state.metrics.positive - state.metrics.negative;

  saveLocal();
  updateDashboardLabels();
  showToast(`已完成 ${state.platform} 回答的初步文字分析；請人工核對結果`);
  goTo("dashboard");
}

function renderGeminiPromptOptions() {
  const select = $("#geminiPromptSelect");
  if (!select) return;
  select.innerHTML = getPrompts().map((prompt, i) => `<option value="${i}">問題 ${i + 1}：${escapeHtml(defaultPrompts[i](state.brand))}</option>`).join("");
}

async function runGeminiTest() {
  const apiKey = $("#geminiApiKey").value.trim();
  const model = $("#geminiModel").value;
  const promptIndex = Number($("#geminiPromptSelect").value || 0);
  const prompt = getPrompts()[promptIndex];

  if (!apiKey) {
    showToast("請先依照頁面步驟建立並貼上 Gemini API Key");
    $("#geminiApiKey").focus();
    return;
  }
  if (!prompt) {
    showToast("目前沒有可測試的問題，請返回品牌設定重新產生。");
    return;
  }

  const button = $("#runGemini");
  const status = $("#geminiStatus");
  const result = $("#geminiResult");
  button.disabled = true;
  button.textContent = "Gemini 回答生成中…";
  status.textContent = "連線中";
  result.value = "";
  $("#useGeminiAnswer").disabled = true;

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: 900 }
      })
    });

    let data = {};
    try { data = await response.json(); }
    catch (_) { throw new Error(`Google API 回傳非 JSON 內容（HTTP ${response.status}）。請稍後重試。`); }

    if (!response.ok) {
      const apiMessage = data?.error?.message || "Google API 未提供詳細錯誤訊息。";
      const apiStatus = data?.error?.status || "";
      let nextStep = "請確認 API Key 是否正確、模型是否可用，以及網路是否正常。";
      if (response.status === 400) nextStep = "請確認模型名稱與請求格式；也可能是 API Key 所屬專案或 API 設定不符合要求。";
      if (response.status === 401 || response.status === 403) nextStep = "請確認 Key 是否有效、是否已啟用 Gemini API，以及 Key 的網站來源/API 限制是否擋住目前 GitHub Pages 網址。";
      if (response.status === 404) nextStep = "找不到指定模型或模型不支援此 API。請改選清單中的另一個模型。";
      if (response.status === 429) nextStep = "目前已達速率或免費額度限制。請稍後再試，並到 Google AI Studio 檢查用量與專案計費設定。";
      if (response.status >= 500) nextStep = "Google API 服務暫時異常，請稍後重試。";
      throw new Error(`HTTP ${response.status}${apiStatus ? ` (${apiStatus})` : ""}：${apiMessage}\n\n建議處理：${nextStep}`);
    }

    const candidate = (data.candidates || []).find(c => c.content?.parts?.length);
    const text = (candidate?.content?.parts || [])
      .map(part => part.text || "")
      .filter(Boolean)
      .join("\n")
      .trim();

    if (!text) {
      const blockReason = data.promptFeedback?.blockReason;
      throw new Error(blockReason
        ? `這次請求遭安全政策阻擋（${blockReason}）。請調整問題後重試。`
        : "Gemini 沒有回傳可讀取的文字。請檢查模型回覆或安全設定。");
    }

    result.value = text;
    status.textContent = `完成｜${model}`;
    $("#useGeminiAnswer").disabled = false;
    showToast("Gemini 回答已產生");
  } catch (error) {
    status.textContent = "執行失敗";
    result.value = `Gemini API 呼叫失敗：\n${error.message}\n\n排查順序：\n1. 確認貼上的 Key 完整且沒有多餘空格。\n2. 確認 Key 是在 Google AI Studio 建立，且未被撤銷。\n3. 檢查 Key 的網站來源限制是否包含目前 GitHub Pages 網址。\n4. 檢查 Google AI Studio 的模型可用性、用量與速率限制。\n5. 若仍失敗，請把這段錯誤訊息（遮住 API Key）提供給我協助判斷。`;
    showToast("Gemini API 呼叫失敗，請查看詳細錯誤與排查步驟");
  } finally {
    button.disabled = false;
    button.textContent = "使用 Gemini 產生回答 →";
  }
}
function addGeminiAnswerToAnalysis() {
  const text = $("#geminiResult").value.trim();
  if (!text) return;
  state.platform = "Gemini";
  $("#platformTabs").querySelectorAll("[data-platform]").forEach(tab => tab.classList.toggle("active", tab.dataset.platform === "Gemini"));
  const answerBox = $("#answerText");
  const existing = answerBox.value.trim();
  answerBox.value = existing ? `${existing}\n\n【Gemini API 回答】\n${text}` : text;
  $("#pasteStatus").textContent = "已加入 Gemini API 回答";
  showToast("已加入外部 AI 分析內容");
  goTo("external");
}

function exportBackup() {
  const data = {
    product: "GEO Insight",
    version: "1.2.0",
    exportedAt: new Date().toISOString(),
    brand: state.brand,
    answers: state.answers,
    metrics: state.metrics
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "geo-insight-backup.json";
  a.click();
  URL.revokeObjectURL(url);
}

function init() {
  loadLocal();
  updateDashboardLabels();

  $$("[data-page]").forEach(button => button.addEventListener("click", () => goTo(button.dataset.page)));
  $$("[data-go]").forEach(button => button.addEventListener("click", () => goTo(button.dataset.go)));

  $("#mobileMenu").addEventListener("click", () => $("#sidebar").classList.toggle("open"));

  $("#brandForm").addEventListener("submit", event => {
    event.preventDefault();
    const competitors = $("#competitors").value.split(/[，,、]/).map(x => x.trim()).filter(Boolean).slice(0, 5);
    if (competitors.length < 1) {
      showToast("請至少輸入一個競品品牌");
      return;
    }
    state.brand = {
      name: $("#brandName").value.trim(),
      url: $("#brandUrl").value.trim(),
      industry: $("#industry").value,
      products: $("#products").value.trim(),
      aliases: $("#aliases").value.trim(),
      competitors
    };
    if (!state.brand.name || !state.brand.industry || !state.brand.products) {
      showToast("請完成所有必填欄位");
      return;
    }
    if (state.brand.url && !/^https?:\/\//i.test(state.brand.url)) {
      showToast("官網網址請以 https:// 或 http:// 開頭");
      return;
    }
    saveLocal();
    goTo("mode");
  });

  $("#chooseAuto").addEventListener("click", () => goTo("gemini"));
  $("#chooseExternal").addEventListener("click", () => goTo("external"));
  $("#runGemini").addEventListener("click", runGeminiTest);
  $("#toggleGeminiKey").addEventListener("click", () => {
    const input = $("#geminiApiKey");
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    $("#toggleGeminiKey").textContent = showing ? "顯示" : "隱藏";
  });
  $("#useGeminiAnswer").addEventListener("click", addGeminiAnswerToAnalysis);

  $("#platformTabs").addEventListener("click", event => {
    const tab = event.target.closest("[data-platform]");
    if (!tab) return;
    state.platform = tab.dataset.platform;
    $$(".platform-tab").forEach(x => x.classList.toggle("active", x === tab));
    $("#pasteStatus").textContent = `目前匯入平台：${state.platform}`;
  });

  $("#promptList").addEventListener("click", event => {
    const button = event.target.closest("[data-copy-prompt]");
    if (!button) return;
    copyText(getPrompts()[Number(button.dataset.copyPrompt)]);
  });

  $("#copyAllPrompts").addEventListener("click", () => {
    copyText(getPrompts().map((p, i) => `${i + 1}. ${p}`).join("\n\n"));
  });

  $("#analyzePasted").addEventListener("click", analyzePastedAnswers);
  $("#printReport").addEventListener("click", () => window.print());

  // Prefill form with saved brand data when revisiting setup.
  const originalGoTo = goTo;
  window.addEventListener("beforeunload", saveLocal);
}

document.addEventListener("DOMContentLoaded", init);
