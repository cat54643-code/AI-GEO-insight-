/* GEO Insight 2.0
   只保留「B 方案」：複製問題 → 到自己的 AI app 詢問 → 貼回答案 → 即時分析。
   不使用任何 API Key，也不會把資料傳到任何伺服器。
   重點：儀表板與報告每次顯示時，都「重新讀取目前儲存的回答並重新計算」，不再使用快取或寫死的示意數字。 */
(function () {
  'use strict';

  /* ========== 基本設定 ========== */
  var STORE_BRAND = 'geo_brand_v2';
  var STORE_ANSWERS = 'geo_answers_v2';
  var PLATFORMS = ['ChatGPT', 'Gemini', 'Perplexity', '其他'];
  var MIN_VALID_LEN = 30; // 少於 30 字視為無效回答
  var PAGE_TITLES = { home: '首頁總覽', setup: '建立品牌健檢', external: '貼上 AI 回答', dashboard: '分析儀表板', report: '報告預覽' };

  var state = {
    brand: null,                 // {name,url,industry,products,aliases[],competitors[]}
    answers: {},                 // { "ChatGPT|0": "回答文字", ... }
    platform: 'ChatGPT',
    page: 'home'
  };

  /* ========== 小工具 ========== */
  function $(id) { return document.getElementById(id); }
  function qsa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pct(n, d) { return d > 0 ? (n / d * 100) : null; }
  function fmt(p) { return p == null ? '—' : p.toFixed(1) + '%'; }
  function splitList(s) {
    return String(s || '').split(/[,，、;；\n]+/).map(function (x) { return x.trim(); }).filter(Boolean);
  }
  function uniq(arr) {
    var seen = {}, out = [];
    arr.forEach(function (x) { var k = norm(x); if (k && !seen[k]) { seen[k] = 1; out.push(x); } });
    return out;
  }
  function norm(s) {
    return String(s || '').normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '').toLowerCase();
  }
  function safeGet(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
  function safeSet(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* 無痕模式或空間已滿時略過 */ } }
  var toastTimer;
  function toast(msg) {
    var t = $('toast'); if (!t) return;
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }
  function hostOf(u) {
    if (!u) return '';
    try {
      var h = new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u).hostname.toLowerCase();
      return h.replace(/^www\./, '');
    } catch (e) { return ''; }
  }

  /* ========== 問題產生 ========== */
  var SUFFIX = '\n\n請用繁體中文、純文字（不要使用表格、粗體或 Markdown 符號）回答，字數 200～300 字，並在結尾列出參考來源網址。';

  function buildPrompts(b) {
    var name = b.name, prod = b.products, ind = b.industry || '相關';
    var c1 = b.competitors[0] || '其他品牌';
    var c2 = b.competitors[1];
    var cmp = c2 ? (c1 + '、' + c2) : c1;
    return [
      { tag: '品類推薦', branded: false, text: '台灣有哪些值得推薦的「' + prod + '」品牌？請列出前 5 名並簡單說明推薦理由。' },
      { tag: '品牌比較', branded: true, text: '「' + name + '」與「' + cmp + '」相比，各有什麼優缺點？一般消費者該如何選擇？' },
      { tag: '品牌認知', branded: true, text: '請介紹「' + name + '」這個品牌，包含主要產品、特色，以及它在台灣' + ind + '市場的定位。' },
      { tag: '購買情境', branded: false, text: '我第一次要購買「' + prod + '」，預算有限，該怎麼挑選？有哪些品牌或產品可以考慮？' },
      { tag: '口碑評價', branded: true, text: '「' + name + '」的消費者評價與網路口碑如何？常見的優點與抱怨有哪些？' },
      { tag: '資訊來源', branded: false, text: '我想了解台灣' + ind + '領域的「' + prod + '」，有哪些值得參考的品牌、評測或資訊網站？請附上來源網址。' }
    ].map(function (p) { return { tag: p.tag, branded: p.branded, text: p.text + SUFFIX }; });
  }
  function prompts() { return state.brand ? buildPrompts(state.brand) : []; }

  /* ========== 分析引擎 ========== */
  var RE_RECO_STRONG = /推薦|首選|優先考慮|優先選|建議(?:選|購買|考慮|入手|優先)|值得(?:一試|購買|考慮|入手|推薦|投資)|必買|榜首|第一名|最佳|top pick|best choice|recommend/;
  var RE_RECO_NEG = /不推薦|不建議|不太推薦|不值得|避免|踩雷|不要買|不適合/;
  var RE_RANK_LINE = /^\s*(?:[1-3][.、)）]|[一二三][、.）)]|第[一二三123]名|#?[1-3]\s)/;
  var POS_WORDS = ['優質', '優點', '好評', '口碑佳', '口碑良好', '口碑不錯', '穩定', '受歡迎', '信賴', '領先', '優秀', '推薦', '滿意', '實用', 'cp值高', '划算', '人氣', '知名', '專業', '好用', '細緻', '創新', '值得', '深受', '肯定', '評價高', '高品質'];
  var NEG_WORDS = ['缺點', '負評', '爭議', '不佳', '不足', '昂貴', '偏貴', '太貴', '品質問題', '客訴', '投訴', '抱怨', '缺貨', '較少', '有限', '劣勢', '不推薦', '不建議', '失望', '地雷', '踩雷', '較差', '不夠'];

  function isAsciiShort(t) { return /^[\x00-\x7f]+$/.test(t) && t.length <= 3; }
  function indicesOf(text, term) {
    var out = [], idx = 0;
    if (!term) return out;
    while ((idx = text.indexOf(term, idx)) !== -1) {
      if (isAsciiShort(term)) {
        var before = text.charAt(idx - 1), after = text.charAt(idx + term.length);
        if (/[a-z0-9]/.test(before) || /[a-z0-9]/.test(after)) { idx += term.length; continue; }
      }
      out.push(idx); idx += term.length;
    }
    return out;
  }
  function occurrences(text, terms) {
    var res = [];
    terms.forEach(function (t) {
      indicesOf(text, norm(t)).forEach(function (i) { res.push({ i: i, len: norm(t).length }); });
    });
    res.sort(function (a, b) { return a.i - b.i; });
    // 去除重疊（例如名稱與別名互相包含）
    var out = [], lastEnd = -1;
    res.forEach(function (o) { if (o.i >= lastEnd) { out.push(o); lastEnd = o.i + o.len; } });
    return out;
  }
  function lineAt(text, i) {
    var s = text.lastIndexOf('\n', i) + 1, e = text.indexOf('\n', i);
    return text.slice(s, e === -1 ? text.length : e);
  }
  function isRecommended(text, occ) {
    return occ.some(function (o) {
      var win = text.slice(Math.max(0, o.i - 30), o.i + o.len + 50);
      var strong = RE_RECO_STRONG.test(win) && !RE_RECO_NEG.test(win);
      var ranked = RE_RANK_LINE.test(lineAt(text, o.i));
      return strong || ranked;
    });
  }
  function sentimentOf(text, occ) {
    var score = 0;
    occ.forEach(function (o) {
      var win = text.slice(Math.max(0, o.i - 40), o.i + o.len + 60).replace(/優缺點|優劣勢|優勢與劣勢/g, '');
      POS_WORDS.forEach(function (w) { if (win.indexOf(w) !== -1) score += 1; });
      NEG_WORDS.forEach(function (w) { if (win.indexOf(w) !== -1) score -= 1; });
    });
    return score > 0 ? 'pos' : score < 0 ? 'neg' : 'neu';
  }

  var TLD = '(?:com|tw|net|org|io|co|info|tv|me|app|shop|store|news|cc|asia|edu|gov|jp|cn|hk|ai|dev|blog|tech|online|site|xyz|biz)';
  var RE_URL = /https?:\/\/[^\s)）\]】>"'，。、；;「」『』]+/gi;
  var RE_BARE = new RegExp('(?:^|[^a-z0-9@.\\-/])((?:[a-z0-9][a-z0-9\\-]*\\.)+' + TLD + '(?:\\.[a-z]{2})?)(?![a-z0-9\\-])', 'gi');

  var NAMED_SOURCES = [
    ['PTT', 'ptt.cc'], ['Dcard', 'dcard.tw'], ['Mobile01', 'mobile01.com'], ['巴哈姆特', 'gamer.com.tw'],
    ['Facebook', 'facebook.com'], ['Instagram', 'instagram.com'], ['YouTube', 'youtube.com'], ['Threads', 'threads.net'],
    ['維基百科', 'wikipedia.org'], ['Wikipedia', 'wikipedia.org'], ['momo', 'momoshop.com.tw'], ['蝦皮', 'shopee.tw'],
    ['PChome', 'pchome.com.tw'], ['博客來', 'books.com.tw'], ['天下雜誌', 'cw.com.tw'], ['商業周刊', 'businessweekly.com.tw'],
    ['經濟日報', 'money.udn.com'], ['聯合新聞網', 'udn.com'], ['自由時報', 'ltn.com.tw'], ['ETtoday', 'ettoday.net'],
    ['數位時代', 'bnext.com.tw'], ['Yahoo', 'yahoo.com']
  ];
  function classifyHost(host, officialHost) {
    if (officialHost && (host === officialHost || host.endsWith('.' + officialHost))) return 'official';
    if (/(^|\.)(ptt\.cc|dcard\.tw|mobile01\.com|facebook\.com|instagram\.com|youtube\.com|youtu\.be|threads\.net|reddit\.com|x\.com|twitter\.com|gamer\.com\.tw|tiktok\.com|line\.me|pixnet\.net|medium\.com)$/.test(host)) return 'social';
    if (/(^|\.)(momoshop\.com\.tw|pchome\.com\.tw|shopee\.tw|books\.com\.tw|amazon\.[a-z.]+|coupang\.com|ruten\.com\.tw|carrefour\.com\.tw|pxmart\.com\.tw|7-11\.com\.tw|ibon\.com\.tw)$/.test(host)) return 'shop';
    if (/news|udn\.com|ltn\.com\.tw|ettoday\.net|cna\.com\.tw|cw\.com\.tw|businessweekly|bnext\.com|storm\.mg|setn\.com|tvbs\.com|ctee\.com|yahoo\.com|wikipedia\.org|cnyes\.com|commonhealth|gvm\.com|ithome|sogi\.com|kocpc|techbang|3c\.|ctwant|vogue|elle\.com|marieclaire/.test(host)) return 'media';
    return 'other';
  }
  var SRC_LABELS = {
    official: ['W', '', '品牌官方網站', '官網・產品頁'],
    media: ['M', 'orange', '媒體／百科／新聞', '第三方報導'],
    social: ['S', 'purple', '社群／評測論壇', '使用者經驗'],
    shop: ['E', 'orange', '電商平台', '商品頁・評價'],
    other: ['O', 'purple', '其他網站', '未分類來源']
  };

  function extractSources(rawText, officialHost) {
    var hosts = {};
    var m;
    RE_URL.lastIndex = 0;
    while ((m = RE_URL.exec(rawText)) !== null) {
      var h = hostOf(m[0].replace(/[.,]+$/, ''));
      if (h) hosts[h] = 1;
    }
    var withoutUrls = rawText.replace(RE_URL, ' ');
    RE_BARE.lastIndex = 0;
    while ((m = RE_BARE.exec(withoutUrls)) !== null) {
      var h2 = m[1].toLowerCase().replace(/^www\./, '');
      if (h2) hosts[h2] = 1;
    }
    var lower = rawText.toLowerCase();
    NAMED_SOURCES.forEach(function (ns) {
      if (lower.indexOf(ns[0].toLowerCase()) !== -1) hosts[ns[1]] = 1;
    });
    return Object.keys(hosts).map(function (h) { return { host: h, type: classifyHost(h, officialHost) }; });
  }

  function analyzeOne(raw, brand, ctx) {
    var text = norm(raw);
    var valid = text.replace(/\s+/g, '').length >= MIN_VALID_LEN;
    var r = { valid: valid };
    if (!valid) return r;
    var occ = occurrences(text, ctx.brandTerms);
    r.count = occ.length;
    r.mentioned = occ.length > 0;
    r.recommended = r.mentioned && isRecommended(text, occ);
    r.sentiment = r.mentioned ? sentimentOf(text, occ) : null;
    r.comp = {};
    brand.competitors.forEach(function (c) {
      var o = occurrences(text, [c]);
      r.comp[c] = { count: o.length, mentioned: o.length > 0, recommended: o.length > 0 && isRecommended(text, o) };
    });
    r.sources = extractSources(raw, ctx.officialHost);
    r.officialCited = r.sources.some(function (s) { return s.type === 'official'; });
    return r;
  }

  function analyzeAll() {
    var b = state.brand;
    if (!b) return null;
    var ctx = {
      brandTerms: [b.name].concat(b.aliases || []),
      officialHost: hostOf(b.url)
    };
    var P = prompts();
    var rows = []; // 每一筆有效／無效回答
    PLATFORMS.forEach(function (pf) {
      P.forEach(function (p, qi) {
        var raw = (state.answers[pf + '|' + qi] || '').trim();
        if (!raw) return;
        var a = analyzeOne(raw, b, ctx);
        a.platform = pf; a.q = qi; a.branded = p.branded;
        rows.push(a);
      });
    });
    var valid = rows.filter(function (r) { return r.valid; });
    var res = { brand: b, rows: rows, valid: valid, submitted: rows.length, hasData: valid.length > 0, ctx: ctx };
    if (!valid.length) return res;

    res.n = valid.length;
    res.mentioned = valid.filter(function (r) { return r.mentioned; }).length;
    res.recommended = valid.filter(function (r) { return r.recommended; }).length;
    res.mentionRate = pct(res.mentioned, res.n);
    res.recommendRate = pct(res.recommended, res.n);

    // Share of Voice（依出現次數）
    var brandCount = 0, compTotal = 0;
    valid.forEach(function (r) {
      brandCount += r.count;
      b.competitors.forEach(function (c) { compTotal += r.comp[c].count; });
    });
    res.brandCount = brandCount; res.compCount = compTotal;
    res.sov = pct(brandCount, brandCount + compTotal);

    // 競品提及率
    res.compStats = b.competitors.map(function (c) {
      var m = valid.filter(function (r) { return r.comp[c].mentioned; }).length;
      var rec = valid.filter(function (r) { return r.comp[c].recommended; }).length;
      return { name: c, mentioned: m, rate: pct(m, res.n), recRate: pct(rec, res.n) };
    });

    // 情緒
    var ment = valid.filter(function (r) { return r.mentioned; });
    res.sent = { pos: 0, neu: 0, neg: 0, n: ment.length };
    ment.forEach(function (r) { res.sent[r.sentiment]++; });

    // 來源
    var withSrc = valid.filter(function (r) { return r.sources.length > 0; });
    res.withSources = withSrc.length;
    res.officialCited = withSrc.filter(function (r) { return r.officialCited; }).length;
    res.citationRate = ctx.officialHost ? pct(res.officialCited, withSrc.length) : null;
    var typeCount = { official: 0, media: 0, social: 0, shop: 0, other: 0 };
    var hostCount = {};
    withSrc.forEach(function (r) {
      r.sources.forEach(function (s) { typeCount[s.type]++; hostCount[s.host] = (hostCount[s.host] || 0) + 1; });
    });
    res.typeCount = typeCount;
    res.topHosts = Object.keys(hostCount).map(function (h) { return { host: h, n: hostCount[h] }; })
      .sort(function (a, b2) { return b2.n - a.n; }).slice(0, 5);

    // 平台別
    res.byPlatform = PLATFORMS.map(function (pf) {
      var v = valid.filter(function (r) { return r.platform === pf; });
      return { name: pf, n: v.length, mention: v.filter(function (r) { return r.mentioned; }).length, reco: v.filter(function (r) { return r.recommended; }).length };
    }).filter(function (x) { return x.n > 0; });

    // 題目別
    res.byQuestion = prompts().map(function (p, qi) {
      var v = valid.filter(function (r) { return r.q === qi; });
      return { idx: qi, tag: p.tag, branded: p.branded, n: v.length, mention: v.filter(function (r) { return r.mentioned; }).length, reco: v.filter(function (r) { return r.recommended; }).length };
    });
    var un = valid.filter(function (r) { return !r.branded; }), br = valid.filter(function (r) { return r.branded; });
    res.unbranded = { n: un.length, m: un.filter(function (r) { return r.mentioned; }).length };
    res.branded = { n: br.length, m: br.filter(function (r) { return r.mentioned; }).length };

    res.insights = buildInsights(res);
    return res;
  }

  function buildInsights(res) {
    var list = [], b = res.brand;
    var topComp = res.compStats.slice().sort(function (a, c) { return c.rate - a.rate; })[0];
    var unRate = pct(res.unbranded.m, res.unbranded.n), brRate = pct(res.branded.m, res.branded.n);

    if (res.mentioned === 0) {
      list.push(['AI 回答中完全沒有出現「' + b.name + '」', '先補強品牌基礎資訊：官網「關於我們」、產品頁、Google 商家檔案，並加入 Organization 結構化資料，讓 AI 能確認這個品牌「存在」。']);
    } else if (res.mentionRate < 50) {
      list.push(['品牌提及率偏低（' + fmt(res.mentionRate) + '）', '針對消費者會問的品類問題，建立專文與 FAQ（例如「' + b.products + '怎麼選」），並讓內容在官網與第三方網站一致。']);
    }
    if (unRate != null && brRate != null && res.unbranded.n && res.branded.n && brRate - unRate >= 30) {
      list.push(['指名品牌時被提到，但不指名時幾乎沒有曝光', '消費者還沒想到你時，AI 不會主動推薦你。建議用「品類＋情境」關鍵字佈局內容，如比較文、選購指南、使用情境。']);
    }
    if (topComp && res.mentionRate != null && topComp.rate > res.mentionRate) {
      list.push(['競品「' + topComp.name + '」的提及率較高（' + fmt(topComp.rate) + '）', '研究它被引用的來源與內容形式，補上你缺少的比較頁、評測與專家背書。']);
    }
    if (res.mentioned > 0 && res.recommended < res.mentioned * 0.5) {
      list.push(['常被提到，但較少被「推薦」', '補強可被引用的證據：獎項、認證、真實評價、數據與使用者案例，讓 AI 有理由把你放在推薦清單。']);
    }
    if (res.brand.url) {
      if (res.withSources === 0) {
        list.push(['多數回答沒有附上來源', '回答未附網址時，可改在提問加上「請附來源」重測；同時確認官網有清楚、可被爬取的內容頁。']);
      } else if (res.officialCited === 0) {
        list.push(['官網完全沒有被 AI 引用', '把產品規格、FAQ、比較資訊整理成單一主題頁，使用清楚標題與結構化資料，並確認未被 robots 或登入牆擋住。']);
      } else if (res.citationRate < 30) {
        list.push(['官網引用率偏低（' + fmt(res.citationRate) + '）', '強化官網內容的可引用性：每頁一個主題、直接回答常見問題、標示更新日期與作者。']);
      }
    } else {
      list.push(['尚未填寫品牌官網', '填寫官網網址後，系統才能計算「官網引用率」。']);
    }
    if (res.sent.n && res.sent.neg > 0) {
      list.push(['部分回答對品牌描述偏負面（' + res.sent.neg + ' 則）', '檢視原始回答找出被提到的缺點，在官網與第三方內容中提供事實說明或改善後的資訊。']);
    }
    var zeroPf = res.byPlatform.filter(function (p) { return p.mention === 0; });
    if (zeroPf.length && res.byPlatform.length > 1 && zeroPf.length < res.byPlatform.length) {
      list.push([zeroPf.map(function (p) { return p.name; }).join('、') + ' 完全沒有提到品牌', '各平台的資料來源不同，建議針對該平台常引用的網站（如搜尋結果、新聞、論壇）補強曝光。']);
    }
    if (res.n < 6) {
      list.push(['有效回答只有 ' + res.n + ' 則，結果僅供初步參考', '建議每個平台都完成全部 6 題，並隔一段時間重測，才能看出趨勢。']);
    }
    if (!list.length) {
      list.push(['整體表現良好，持續追蹤', '建議每月以相同問題重測，監控提及率與推薦率變化，並擴充更多產品線問題。']);
    }
    return list.slice(0, 6).map(function (x) { return { title: x[0], desc: x[1] }; });
  }

  /* ========== 畫面：頁面切換 ========== */
  function showPage(name) {
    if (!PAGE_TITLES[name]) name = 'home';
    if ((name === 'external') && !state.brand) {
      toast('請先填寫品牌基本資料');
      name = 'setup';
    }
    state.page = name;
    qsa('.page').forEach(function (p) { p.classList.toggle('active', p.id === 'page-' + name); });
    qsa('.nav-item').forEach(function (n) { n.classList.toggle('active', n.getAttribute('data-page') === name); });
    var bc = $('breadcrumbCurrent'); if (bc) bc.textContent = PAGE_TITLES[name];
    if (name === 'external') renderExternal();
    if (name === 'dashboard' || name === 'report') renderResults(); // 每次進入都重新計算，確保與最新回答一致
    $('sidebar').classList.remove('open');
    window.scrollTo(0, 0);
  }

  /* ========== 畫面：品牌表單 ========== */
  function readForm() {
    return {
      name: $('brandName').value.trim(),
      url: $('brandUrl').value.trim(),
      industry: $('industry').value,
      products: $('products').value.trim(),
      aliases: uniq(splitList($('aliases').value)),
      competitors: null
    };
  }
  function fillForm(b) {
    if (!b) return;
    $('brandName').value = b.name || '';
    $('brandUrl').value = b.url || '';
    $('industry').value = b.industry || '';
    $('products').value = b.products || '';
    $('aliases').value = (b.aliases || []).join('、');
    $('competitors').value = (b.competitors || []).join('、');
  }
  function onSubmitBrand(e) {
    e.preventDefault();
    var b = readForm();
    b.competitors = uniq(splitList($('competitors').value)).filter(function (c) { return norm(c) !== norm(b.name); });
    if (!b.name || !b.products || !b.industry) { toast('請填寫必填欄位'); return; }
    if (!b.competitors.length) { toast('請至少輸入 1 個競品'); return; }
    var old = state.brand;
    var changed = !old || norm(old.name) !== norm(b.name) || norm(old.products) !== norm(b.products) ||
      norm((old.competitors || []).join('|')) !== norm(b.competitors.join('|'));
    state.brand = b;
    safeSet(STORE_BRAND, b);
    if (old && changed && Object.keys(state.answers).length) {
      state.answers = {}; safeSet(STORE_ANSWERS, state.answers);
      toast('品牌或競品已變更，先前貼上的回答已清除');
    }
    showPage('external');
  }

  /* ========== 畫面：貼上回答 ========== */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = document.execCommand('copy'); document.body.removeChild(ta); return ok;
    } catch (e) { return false; }
  }

  function renderExternal() {
    var b = state.brand; if (!b) return;
    var P = prompts();
    $('brandSummary').innerHTML = '<span class="summary-mark">' + esc(b.name.charAt(0)) + '</span><div><strong>' + esc(b.name) +
      '</strong><small>' + esc(b.industry) + '｜' + esc(b.products) + '｜競品：' + esc(b.competitors.join('、')) + '</small></div>';
    $('promptList').innerHTML = P.map(function (p, i) {
      return '<div class="prompt-item"><span class="prompt-num">Q' + (i + 1) + '</span><p><b>' + esc(p.tag) + '</b>' +
        (p.branded ? '' : '<em class="blind-tag">未指名品牌</em>') + '<br>' + esc(p.text).replace(/\n/g, '<br>') +
        '</p><button class="copy-prompt" data-copy="' + i + '">複製</button></div>';
    }).join('');
    qsa('.platform-tab').forEach(function (t) { t.classList.toggle('active', t.getAttribute('data-platform') === state.platform); });
    renderFields();
  }
  function renderFields() {
    var P = prompts();
    $('answerFields').innerHTML = P.map(function (p, i) {
      var key = state.platform + '|' + i;
      var val = state.answers[key] || '';
      return '<label class="field answer-field"><span>Q' + (i + 1) + '｜' + esc(p.tag) + '<small id="cnt-' + i + '">' + countLabel(val) + '</small></span>' +
        '<textarea rows="4" data-q="' + i + '" placeholder="貼上 ' + esc(state.platform) + ' 對第 ' + (i + 1) + ' 題的回答">' + esc(val) + '</textarea></label>';
    }).join('');
    updatePasteStatus();
  }
  function countLabel(val) {
    var n = (val || '').replace(/\s+/g, '').length;
    if (!n) return '尚未貼上';
    return n < MIN_VALID_LEN ? n + ' 字（太短，不列入計算）' : n + ' 字 ✓';
  }
  function updatePasteStatus() {
    var parts = [];
    PLATFORMS.forEach(function (pf) {
      var c = 0;
      prompts().forEach(function (_, i) {
        var v = (state.answers[pf + '|' + i] || '').replace(/\s+/g, '');
        if (v.length >= MIN_VALID_LEN) c++;
      });
      if (c) parts.push(pf + ' ' + c + '/6');
    });
    $('pasteStatus').textContent = parts.length ? '已貼上：' + parts.join('、') : '尚未貼上回答';
  }
  var saveTimer;
  function onAnswerInput(e) {
    var ta = e.target;
    if (!ta.matches || !ta.matches('textarea[data-q]')) return;
    var i = ta.getAttribute('data-q');
    state.answers[state.platform + '|' + i] = ta.value;
    var c = $('cnt-' + i); if (c) c.textContent = countLabel(ta.value);
    updatePasteStatus();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { safeSet(STORE_ANSWERS, state.answers); }, 300);
  }
  function flushSave() { clearTimeout(saveTimer); safeSet(STORE_ANSWERS, state.answers); }

  function onAnalyze() {
    flushSave();
    var res = analyzeAll();
    if (!res || !res.hasData) {
      toast(res && res.submitted ? '回答太短（需 ' + MIN_VALID_LEN + ' 字以上），無法分析' : '請先貼上至少一題的 AI 回答');
      return;
    }
    toast('已分析 ' + res.n + ' 則有效回答');
    showPage('dashboard');
  }

  /* ========== 畫面：儀表板與報告 ========== */
  function setBar(id, p) { var el = $(id); if (el) el.style.width = (p == null ? 0 : Math.max(0, Math.min(100, p))) + '%'; }
  function setText(id, t) { var el = $(id); if (el) el.textContent = t; }
  function setHTML(id, h) { var el = $(id); if (el) el.innerHTML = h; }
  function tableRows(head, rows) {
    return '<div><b>' + esc(head[0]) + '</b><b>' + esc(head[1]) + '</b><b>' + esc(head[2]) + '</b></div>' +
      rows.map(function (r) { return '<div><span>' + esc(r[0]) + '</span><span>' + esc(r[1]) + '</span><span>' + esc(r[2]) + '</span></div>'; }).join('');
  }
  function today() {
    var d = new Date();
    return d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0');
  }

  function renderResults() {
    var res = analyzeAll();
    var has = !!(res && res.hasData);
    $('dashEmpty').style.display = has ? 'none' : 'flex';
    setText('dashChip', has ? '依你的回答計算' : '尚無資料');

    if (!has) {
      var b0 = state.brand;
      setText('dashboardSubtitle', b0 ? b0.name + '｜尚未匯入有效的 AI 回答' : '尚未建立品牌資料');
      setHTML('dashboardMeta', '');
      ['mention', 'recommend', 'sov', 'citation'].forEach(function (k) { setText(k + 'Metric', '—'); setBar(k + 'Bar', 0); setText(k + 'Sub', '尚無資料'); });
      setHTML('competitorChart', '');
      setText('chartFootnote', '');
      $('donut').style.background = '#ececf2';
      setText('sentimentTotal', '—'); setText('positivePct', '—'); setText('neutralPct', '—'); setText('negativePct', '—');
      setHTML('sourceList', '<p class="muted-note">貼上回答後，這裡會列出 AI 引用的來源類型。</p>');
      setText('sourceNote', '');
      setHTML('insightList', '<p class="muted-note">貼上回答後，這裡會依結果產生改善方向。</p>');
      renderReport(null);
      return;
    }

    var b = res.brand;
    setText('dashboardSubtitle', b.name + '｜共分析 ' + res.n + ' 則有效回答' + (res.submitted > res.n ? '（另有 ' + (res.submitted - res.n) + ' 則過短未列入）' : ''));
    setHTML('dashboardMeta',
      '<span>測試來源：' + esc(res.byPlatform.map(function (p) { return p.name + ' ' + p.n + ' 則'; }).join('、')) + '</span>' +
      '<span>測試市場：台灣</span><span>測試語言：繁體中文</span><span>分析日期：' + today() + '</span>');

    setText('mentionMetric', fmt(res.mentionRate)); setBar('mentionBar', res.mentionRate);
    setHTML('mentionSub', '<b>' + res.mentioned + ' / ' + res.n + '</b> 則有效回答提及');
    setText('recommendMetric', fmt(res.recommendRate)); setBar('recommendBar', res.recommendRate);
    setHTML('recommendSub', '<b>' + res.recommended + ' / ' + res.n + '</b> 則有效回答推薦');
    setText('sovMetric', fmt(res.sov)); setBar('sovBar', res.sov);
    setHTML('sovSub', res.brandCount + ' 次品牌提及 ／ ' + res.compCount + ' 次競品提及');
    if (res.citationRate == null) {
      setText('citationMetric', '—'); setBar('citationBar', 0);
      setText('citationSub', b.url ? '回答中沒有任何來源' : '未填寫官網，無法計算');
    } else {
      setText('citationMetric', fmt(res.citationRate)); setBar('citationBar', res.citationRate);
      setHTML('citationSub', '<b>' + res.officialCited + ' / ' + res.withSources + '</b> 則有來源的回答引用官網');
    }

    // 競品長條圖
    var bars = [{ name: b.name, rate: res.mentionRate, me: true }].concat(res.compStats.map(function (c) { return { name: c.name, rate: c.rate, me: false }; }));
    bars.sort(function (x, y) { return y.rate - x.rate; });
    setHTML('competitorChart', bars.map(function (x) {
      return '<div class="bar-row"><span title="' + esc(x.name) + '">' + esc(x.name) + '</span><div class="bar-track"><i class="' + (x.me ? '' : 'bar-muted') + '" style="width:' + (x.rate || 0).toFixed(1) + '%"></i></div><b>' + fmt(x.rate) + '</b></div>';
    }).join(''));
    setText('chartFootnote', '各品牌在 ' + res.n + ' 則有效回答中被提及的比例（同一組問題）。');

    // 情緒
    var s = res.sent;
    if (s.n) {
      var pp = s.pos / s.n * 100, nn = s.neu / s.n * 100, ng = s.neg / s.n * 100;
      $('donut').style.background = 'conic-gradient(#69bd96 0 ' + pp + '%,#b9b4e9 ' + pp + '% ' + (pp + nn) + '%,#e7a18d ' + (pp + nn) + '% 100%)';
      setText('sentimentTotal', s.n + ' 則'); setText('sentimentCaption', '提及品牌的回答');
      setText('positivePct', pp.toFixed(0) + '%'); setText('neutralPct', nn.toFixed(0) + '%'); setText('negativePct', ng.toFixed(0) + '%');
    } else {
      $('donut').style.background = '#ececf2';
      setText('sentimentTotal', '—'); setText('sentimentCaption', '無提及品牌的回答');
      setText('positivePct', '—'); setText('neutralPct', '—'); setText('negativePct', '—');
    }

    // 來源
    var types = Object.keys(res.typeCount).filter(function (k) { return res.typeCount[k] > 0; })
      .sort(function (a, c) { return res.typeCount[c] - res.typeCount[a]; });
    if (!types.length) {
      setHTML('sourceList', '<p class="muted-note">回答中沒有偵測到網址或來源名稱。可在提問時加上「請附來源網址」。</p>');
      setText('sourceNote', '');
    } else {
      setHTML('sourceList', types.map(function (k) {
        var L = SRC_LABELS[k];
        return '<div><span class="source-favicon ' + L[1] + '">' + L[0] + '</span><span><strong>' + L[2] + '</strong><small>' + L[3] + '</small></span><b>' + res.typeCount[k] + ' 次</b></div>';
      }).join('') + (res.topHosts.length ? '<p class="muted-note">最常出現：' + res.topHosts.map(function (h) { return esc(h.host) + '（' + h.n + '）'; }).join('、') + '</p>' : ''));
      setText('sourceNote', '依回答實際內容統計');
    }

    // 改善方向
    setHTML('insightList', res.insights.slice(0, 4).map(function (it, i) {
      return '<div class="insight-item"><span>' + String(i + 1).padStart(2, '0') + '</span><p><strong>' + esc(it.title) + '</strong><small>' + esc(it.desc) + '</small></p></div>';
    }).join(''));

    renderReport(res);
  }

  function renderReport(res) {
    var b = state.brand;
    setText('reportBrandName', b ? b.name : '你的品牌');
    if (!res || !res.hasData) {
      setText('reportDate', '測試日期：尚未分析');
      ['Mention', 'Recommend', 'Sov', 'Citation'].forEach(function (k) { setText('report' + k, '—'); });
      setText('reportSummary', '尚未匯入有效的 AI 回答。請先到「貼上 AI 回答」頁面貼上回答後，再回來查看報告。');
      setText('reportCompText', ''); setHTML('reportCompTable', ''); setHTML('reportPlatformTable', ''); setHTML('reportQuestionTable', '');
      setText('reportSourceText', ''); setHTML('reportActions', ''); setText('reportDisclaimer', '');
      return;
    }
    var bn = res.brand.name;
    setText('reportDate', '測試日期：' + today() + '｜有效回答 ' + res.n + ' 則');
    setText('reportMention', fmt(res.mentionRate)); setText('reportRecommend', fmt(res.recommendRate));
    setText('reportSov', fmt(res.sov)); setText('reportCitation', fmt(res.citationRate));
    setText('reportSummary', '在 ' + res.n + ' 則有效 AI 回答中，「' + bn + '」被提及 ' + res.mentioned + ' 次（' + fmt(res.mentionRate) + '），被明確推薦 ' + res.recommended + ' 次（' + fmt(res.recommendRate) + '）。' +
      '品牌與競品合計的提及次數中，品牌占 ' + fmt(res.sov) + '。');

    var topC = res.compStats.slice().sort(function (a, c) { return c.rate - a.rate; })[0];
    var diff = topC ? res.mentionRate - topC.rate : 0;
    setText('reportCompText', !topC ? '' : diff >= 0
      ? '本次測試中，「' + bn + '」的提及率高於所有指定競品，領先最高的競品「' + topC.name + '」' + diff.toFixed(1) + ' 個百分點。'
      : '本次測試中，競品「' + topC.name + '」的提及率比「' + bn + '」高 ' + Math.abs(diff).toFixed(1) + ' 個百分點，是目前主要的能見度差距來源。');
    setHTML('reportCompTable', tableRows(['品牌', '提及率', '推薦率'],
      [[bn + '（本品牌）', fmt(res.mentionRate), fmt(res.recommendRate)]].concat(res.compStats.map(function (c) { return [c.name, fmt(c.rate), fmt(c.recRate)]; }))));

    setHTML('reportPlatformTable', tableRows(['平台（有效回答數）', '品牌提及率', '品牌推薦率'],
      res.byPlatform.map(function (p) { return [p.name + '（' + p.n + '）', fmt(pct(p.mention, p.n)), fmt(pct(p.reco, p.n))]; })));
    setHTML('reportQuestionTable', tableRows(['問題', '品牌提及率', '品牌推薦率'],
      res.byQuestion.filter(function (q) { return q.n > 0; }).map(function (q) {
        return ['Q' + (q.idx + 1) + ' ' + q.tag + (q.branded ? '' : '（未指名品牌）'), fmt(pct(q.mention, q.n)), fmt(pct(q.reco, q.n))];
      })));

    var s = res.sent, srcTxt;
    var typeNames = Object.keys(res.typeCount).filter(function (k) { return res.typeCount[k] > 0; })
      .sort(function (a, c) { return res.typeCount[c] - res.typeCount[a]; })
      .map(function (k) { return SRC_LABELS[k][2] + ' ' + res.typeCount[k] + ' 次'; });
    srcTxt = res.withSources
      ? res.withSources + ' 則回答附有來源，類型分布：' + typeNames.join('、') + '。' + (res.citationRate == null ? '' : '其中引用品牌官網的回答占 ' + fmt(res.citationRate) + '。')
      : '回答中沒有偵測到可辨識的網址或來源名稱。';
    srcTxt += s.n ? ' 提及品牌的 ' + s.n + ' 則回答中，正面 ' + s.pos + ' 則、中立 ' + s.neu + ' 則、負面 ' + s.neg + ' 則。' : ' 沒有回答提及品牌，因此無法判斷情緒。';
    setText('reportSourceText', srcTxt);

    setHTML('reportActions', res.insights.map(function (it) { return '<li><b>' + esc(it.title) + '。</b>' + esc(it.desc) + '</li>'; }).join(''));
    setText('reportDisclaimer', '測試平台：' + res.byPlatform.map(function (p) { return p.name; }).join('、') + '｜日期：' + today() + '｜有效回答 ' + res.n + ' 則' +
      '。分析方式為關鍵字規則（品牌名稱與別名比對、推薦用語與情緒詞判斷、網址與來源名稱偵測），可能有誤判，請搭配原始回答複核。AI 回答會隨時間、帳號與對話脈絡而變動，結果不代表所有使用者看到的固定內容。');
  }

  /* ========== 事件綁定與啟動 ========== */
  function bind() {
    document.addEventListener('click', function (e) {
      var t = e.target;
      var go = t.closest && t.closest('[data-go]');
      if (go) { e.preventDefault(); showPage(go.getAttribute('data-go')); return; }
      var pg = t.closest && t.closest('[data-page]');
      if (pg && pg.tagName !== 'BODY') { e.preventDefault(); showPage(pg.getAttribute('data-page')); return; }
      var cp = t.closest && t.closest('[data-copy]');
      if (cp) {
        var p = prompts()[+cp.getAttribute('data-copy')];
        if (p) copyText(p.text).then(function (ok) { toast(ok ? '已複製第 ' + (+cp.getAttribute('data-copy') + 1) + ' 題' : '複製失敗，請手動選取文字'); });
        return;
      }
      var tab = t.closest && t.closest('.platform-tab');
      if (tab) { flushSave(); state.platform = tab.getAttribute('data-platform'); qsa('.platform-tab').forEach(function (x) { x.classList.toggle('active', x === tab); }); renderFields(); return; }
    });
    $('brandForm').addEventListener('submit', onSubmitBrand);
    $('answerFields').addEventListener('input', onAnswerInput);
    $('copyAllPrompts').addEventListener('click', function () {
      var all = prompts().map(function (p, i) { return 'Q' + (i + 1) + '. ' + p.text; }).join('\n\n---\n\n');
      copyText(all).then(function (ok) { toast(ok ? '已複製全部問題（建議逐題貼到新對話）' : '複製失敗'); });
    });
    $('analyzePasted').addEventListener('click', onAnalyze);
    $('clearPlatform').addEventListener('click', function () {
      if (!window.confirm('確定清除「' + state.platform + '」已貼上的所有回答？')) return;
      Object.keys(state.answers).forEach(function (k) { if (k.indexOf(state.platform + '|') === 0) delete state.answers[k]; });
      flushSave(); renderFields(); toast('已清除 ' + state.platform + ' 的回答');
    });
    $('printReport').addEventListener('click', function () { renderResults(); window.print(); });
    $('mobileMenu').addEventListener('click', function () { $('sidebar').classList.toggle('open'); });
    window.addEventListener('pagehide', flushSave);
  }

  function init() {
    state.brand = safeGet(STORE_BRAND);
    state.answers = safeGet(STORE_ANSWERS) || {};
    fillForm(state.brand);
    bind();
    showPage('home');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // 提供給自動化測試使用
  window.__geo = { analyzeAll: analyzeAll, state: state };
})();
