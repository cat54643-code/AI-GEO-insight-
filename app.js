/* GEO Insight 2.7
   只保留「B 方案」：複製問題 → 到自己的 AI app 詢問 → 貼回答案 → 即時分析。
   不使用任何 API Key，也不會把資料傳到任何伺服器。
   重點：儀表板與報告每次顯示時，都「重新讀取目前儲存的回答並重新計算」，不再使用快取或寫死的示意數字。 */
(function () {
  'use strict';

  /* ========== 基本設定 ========== */
  var STORE_BRAND = 'geo_brand_v2';
  var STORE_ANSWERS = 'geo_answers_v3';   // {testers:[...], answers:{ "A|ChatGPT|0": "..." }}
  var STORE_ANSWERS_OLD = 'geo_answers_v2'; // 舊版：{ "ChatGPT|0": "..." }，會自動轉成測試者 A
  var MAX_TESTERS = 8;
  var PLATFORMS = ['ChatGPT', 'Gemini', 'Perplexity', '其他'];
  var MIN_VALID_LEN = 30; // 少於 30 字視為無效回答
  var PAGE_TITLES = { home: '首頁總覽', setup: '建立品牌健檢', external: '貼上 AI 回答', dashboard: '分析儀表板', report: '報告預覽' };

  var state = {
    brand: null,                 // {name,url,industry,products,aliases[],competitors[]}
    answers: {},                 // { "A|ChatGPT|0": "回答文字", ... }
    testers: ['A'],              // 測試者代號
    testerLabels: {},            // 測試者描述，例如 { A: '小資族女性 25 歲' }（只存在瀏覽器，不送 GA）
    tester: 'A',
    platform: 'ChatGPT',
    page: 'home'
  };

  /* ========== 使用統計（GA4）==========
     只送「操作次數與數量」，絕不送出品牌名稱、競品、網址或任何貼上的 AI 回答內容。 */
  function track(name, params) {
    try { if (typeof window.gtag === 'function') window.gtag('event', name, params || {}); } catch (e) { /* 追蹤失敗不影響功能 */ }
  }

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

  /* ========== 名人／意見領袖模式 ========== */
  var PERSON = '名人／意見領袖';
  function isPerson(b) { return !!b && b.industry === PERSON; }
  function industryName(b) { return b.industry === '其他' ? (b.industryOther || '相關') : (b.industry || '相關'); }
  function who(b) { return isPerson(b) ? '名人' : '品牌'; }

  /* ========== 問題產生 ========== */
  var SUFFIX = '\n\n請用繁體中文、純文字（不要使用表格、粗體或 Markdown 符號）回答，字數 200～300 字，並在結尾列出參考來源網址。';

  /* 每題的計分設定：kind = vis 能見度／rep 口碑認知／src 來源可引用性；w = 權重（合計 100）
     想調整權重，只要改這裡的 w（六題加總請維持 100）。 */
  var QCONF = [
    { w: 30, kind: 'vis', affects: ['品牌提及率', '品牌推薦率', 'Share of Voice', '競品提及率'] },   // Q1 品類推薦（未指名）
    { w: 30, kind: 'vis', affects: ['品牌提及率', '品牌推薦率', 'Share of Voice', '競品提及率'] },   // Q2 體驗情境（未指名）
    { w: 15, kind: 'src', affects: ['官網引用率', '來源類型'] },                                     // Q3 資訊來源（未指名）
    { w: 10, kind: 'rep', affects: ['品牌情緒', '競品比較中的推薦'] },                                // Q4 品牌比較（指名）
    { w: 8,  kind: 'rep', affects: ['品牌認知度', '品牌情緒'] },                                      // Q5 品牌認知（指名）
    { w: 7,  kind: 'rep', affects: ['品牌情緒', '品牌推薦'] }                                         // Q6 口碑評價（指名）
  ];
  // 依題型自動產生題號文字，避免改順序時文案寫錯
  function qList(kind) { var a = []; QCONF.forEach(function (q, i) { if (q.kind === kind) a.push('Q' + (i + 1)); }); return a; }
  var QVERSION = 2; // 題目順序版本：1 = 舊順序（指名題夾在中間），2 = 未指名題在前
  var OLD2NEW = { 0: 0, 1: 3, 2: 4, 3: 1, 4: 5, 5: 2 };   // 舊題號 → 新題號
  var KIND_LABEL = { vis: '能見度', rep: '口碑認知', src: '來源可引用性' };
  var HISTORY_NOTE = '提醒：AI 會依使用者過往的對話歷程與個人偏好調整答案，單一帳號的結果可能偏向你自己熟悉的品牌。建議邀請多位不同使用者或帳號（至少 3 位）共同測試，系統會以綜合平均分呈現，結果會更接近一般消費者實際看到的內容。';

  function buildPrompts(b) {
    var name = b.name, prod = b.products, ind = industryName(b);
    var c1 = b.competitors[0] || '其他品牌';
    var c2 = b.competitors[1];
    var cmp = c2 ? (c1 + '、' + c2) : c1;
    var list = isPerson(b) ? [
      { tag: '領域推薦', branded: false, text: '台灣有哪些值得關注的「' + prod + '」創作者或名人？請列出前 5 位並簡單說明推薦理由。' },
      { tag: '入門情境', branded: false, text: '我第一次想接觸「' + prod + '」，該從哪些創作者、頻道或人物開始看？有哪些可以考慮？' },
      { tag: '資訊來源', branded: false, text: '我想了解台灣「' + prod + '」領域，有哪些值得參考的創作者、頻道、評論或資訊網站？請附上來源網址。' },
      { tag: '人物比較', branded: true, text: '「' + name + '」與「' + cmp + '」相比，各有什麼特色與優缺點？一般觀眾該如何選擇？' },
      { tag: '人物認知', branded: true, text: '請介紹「' + name + '」，包含主要內容與特色，以及其在台灣「' + prod + '」領域的定位。' },
      { tag: '口碑評價', branded: true, text: '觀眾與網友對「' + name + '」的評價與網路口碑如何？常見的優點與爭議有哪些？' }
    ] : [
      { tag: '品類推薦', branded: false, text: '台灣有哪些值得推薦的「' + prod + '」品牌？請列出前 5 名並簡單說明推薦理由。' },
      { tag: '體驗情境', branded: false, text: '我第一次體驗「' + prod + '」，該怎麼選擇？有哪些品牌或項目可以考慮？' },
      { tag: '資訊來源', branded: false, text: '我想了解台灣' + ind + '領域的「' + prod + '」，有哪些值得參考的品牌、評測或資訊網站？請附上來源網址。' },
      { tag: '品牌比較', branded: true, text: '「' + name + '」與「' + cmp + '」相比，各有什麼優缺點？一般消費者該如何選擇？' },
      { tag: '品牌認知', branded: true, text: '請介紹「' + name + '」這個品牌，包含主要產品、特色，以及它在台灣' + ind + '市場的定位。' },
      { tag: '口碑評價', branded: true, text: '「' + name + '」的消費者評價與網路口碑如何？常見的優點與抱怨有哪些？' }
    ];
    return list.map(function (p, i) {
      return { tag: p.tag, branded: p.branded, text: p.text + SUFFIX, w: QCONF[i].w, kind: QCONF[i].kind, affects: QCONF[i].affects };
    });
  }
  function prompts() { return state.brand ? buildPrompts(state.brand) : []; }

  /* ========== 分析引擎 ========== */
  var RE_RECO_STRONG = /推薦|首選|優先考慮|優先選|建議(?:選|購買|考慮|入手|優先)|值得(?:一試|購買|考慮|入手|推薦|投資)|必買|榜首|第一名|最佳|top pick|best choice|recommend/;
  var RE_RECO_NEG = /不推薦|不建議|不太推薦|不值得|避免|踩雷|不要買|不適合/;
  var RE_RANK_LINE = /^\s*(?:[1-3][.、)）]|[一二三][、.）)]|第[一二三123]名|#?[1-3]\s)/;
  // 正面詞（出現在品牌相關句子中，算一則正面說法）
  var POS_WORDS = ['優質', '優點', '優勢', '好評', '口碑佳', '口碑良好', '口碑不錯', '穩定', '受歡迎', '信賴', '領先', '優秀', '推薦', '滿意', '實用', 'cp值高', '划算', '人氣', '知名', '專業', '好用', '細緻', '創新', '值得', '深受', '肯定', '評價高', '高品質', '用心', '貼心', '親切', '友善', '使用方便', '購買方便', '便利性高', '成效', '有效', '清楚易懂', '喜愛', '受好評'];
  // 負面詞（出現在品牌相關句子中，算一則負面說法）
  var NEG_WORDS = ['缺點', '負評', '爭議', '不佳', '不足', '昂貴', '偏貴', '太貴', '較貴', '價格偏高', '價格較高', '價位偏高', '價格高', '品質問題', '客訴', '投訴', '抱怨', '缺貨', '劣勢', '不推薦', '不建議', '失望', '地雷', '踩雷', '較差', '不夠', '不穩定', '延遲', '延誤', '糾紛', '退費', '不便', '等待過久', '等太久', '過時', '較弱', '不明確', '不透明', '效果有限', '選擇有限', '資訊有限', '評價較少', '資訊較少', '知名度較低', '知名度不高', '能見度低', '不滿', '詬病', '疑慮', '缺乏', '偏低', '服務不佳', '態度不佳'];
  var RE_HEAD_POS = /優點|優勢|好評|正面|亮點|強項/;
  var RE_HEAD_NEG = /缺點|劣勢|抱怨|負評|負面|不足|缺失|爭議|待改進|缺陷|痛點/;
  var RE_NEGATION = /沒有|無明顯|未見|尚無|並無|不存在|幾乎沒有|沒什麼|少有|鮮少/;
  var RE_ECHO = /有哪些|是什麼|如何|嗎$/;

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
  function cleanSeg(x) {
    return x.replace(/[*#>`]+/g, '').replace(/^[\s\-–—•·●▪■□○]+/, '').replace(/^\(?[0-9一二三四五六七八九十]+[.、)）]\s*/, '').trim();
  }
  /* 句子層級的情緒判斷：
     1. 依換行與句號切成句子，逐句看有沒有正面詞／負面詞；
     2. 「優點：」「缺點：」「抱怨：」這類標題，會讓底下的條列整段算正面／負面；
     3. 只算「品牌本身」的句子：提到競品名稱（且沒提到品牌）的句子，以及該競品標題底下的條列，都略過；
     4. 「沒有明顯缺點」之類否定句不算負面；照抄題目的句子（如「常見的優點與抱怨有哪些」）不算。
     整則回答的結果：只有正面 → 正面；只有負面 → 負面；兩種都有 → 正負並陳；都沒有 → 中立。 */
  function sentimentOf(text, brandTerms, compNames) {
    var segs = text.split(/[\n。！？!?；;]+/).map(cleanSeg).filter(Boolean);
    var bt = brandTerms.map(norm).filter(Boolean), sec = null, subject = null, P = 0, N = 0, negSnips = [];
    segs.forEach(function (seg) {
      if (RE_ECHO.test(seg) && /優點|抱怨|缺點|評價/.test(seg) && seg.length > 10) return;
      var hasBrand = bt.some(function (t) { return seg.indexOf(t) !== -1; });
      var hasComp = compNames.some(function (c) { return c && seg.indexOf(c) !== -1; });
      if (hasBrand) subject = 'brand'; else if (hasComp) subject = 'comp';
      var bare = seg.replace(/[：:]\s*$/, '');
      if (/[：:]\s*$/.test(seg) && bare.length <= 14) {          // 標題行
        sec = RE_HEAD_NEG.test(bare) ? 'neg' : RE_HEAD_POS.test(bare) ? 'pos' : null;
        return;
      }
      if (!hasBrand && !hasComp && seg.length > 24) sec = null;   // 一般長句：標題的影響到此為止
      if (hasBrand || hasComp) sec = null;                        // 句中點名品牌／競品：改依句子本身判斷
      if (subject === 'comp') return;
      var t = seg.replace(/優缺點|優劣勢|優勢與劣勢|優點與缺點|優點與抱怨/g, '');
      var neg = RE_NEGATION.test(t);
      var pHit = POS_WORDS.some(function (w) { return t.indexOf(w) !== -1; });
      var nHit = !neg && NEG_WORDS.some(function (w) { return t.indexOf(w) !== -1; });
      if (sec && !neg && seg.length <= 24) {          // 標題底下的短條列：以標題的正負向為準
        if (sec === 'neg') { nHit = true; pHit = false; } else { pHit = true; nHit = false; }
      }
      if (pHit) P++;
      if (nHit) { N++; if (negSnips.length < 3) negSnips.push((seg.length > 36 ? seg.slice(0, 36) + '…' : seg).replace(/,/g, '，')); }
    });
    var label = (!P && !N) ? 'neu' : !N ? 'pos' : !P ? 'neg' : 'mix';
    return { label: label, p: P, n: N, negSnips: negSnips };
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
  // 官網填的是 YouTube／Instagram 等共用平台時，必須連「頻道路徑」也相符才算官方（否則任何 YouTube 連結都會被算成官方）
  var SHARED_HOSTS = /(^|\.)(youtube\.com|youtu\.be|twitch\.tv|instagram\.com|facebook\.com|x\.com|twitter\.com|threads\.net|tiktok\.com|plurk\.com|patreon\.com|linktr\.ee|lit\.link|fanbox\.cc|bilibili\.com|medium\.com|pixnet\.net)$/;
  function pathOf(u) {
    if (!u) return '';
    try {
      var p = new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u).pathname;
      try { p = decodeURIComponent(p); } catch (e) { /* 保持原樣 */ }
      p = p.toLowerCase().replace(/\/+$/, '');
      return p === '/' ? '' : p;
    } catch (e) { return ''; }
  }
  function classifyHost(host, officialHost, path, officialPath) {
    if (officialHost && (host === officialHost || host.endsWith('.' + officialHost)) &&
        (!officialPath || (path && path.indexOf(officialPath) === 0))) return 'official';
    if (/(^|\.)(ptt\.cc|dcard\.tw|mobile01\.com|facebook\.com|instagram\.com|youtube\.com|youtu\.be|threads\.net|reddit\.com|x\.com|twitter\.com|gamer\.com\.tw|tiktok\.com|line\.me|pixnet\.net|medium\.com|twitch\.tv|bilibili\.com|plurk\.com|patreon\.com)$/.test(host)) return 'social';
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

  function extractSources(rawText, officialHost, officialPath) {
    var hosts = {}, paths = {};
    var m;
    RE_URL.lastIndex = 0;
    while ((m = RE_URL.exec(rawText)) !== null) {
      var raw1 = m[0].replace(/[.,]+$/, ''), h = hostOf(raw1);
      if (h) { var p1 = pathOf(raw1); var k1 = h + '|' + p1; hosts[k1] = 1; paths[k1] = [h, p1]; }
    }
    var withoutUrls = rawText.replace(RE_URL, ' ');
    RE_BARE.lastIndex = 0;
    while ((m = RE_BARE.exec(withoutUrls)) !== null) {
      var h2 = m[1].toLowerCase().replace(/^www\./, '');
      if (h2) { hosts[h2 + '|'] = 1; paths[h2 + '|'] = [h2, '']; }
    }
    var lower = rawText.toLowerCase();
    NAMED_SOURCES.forEach(function (ns) {
      if (lower.indexOf(ns[0].toLowerCase()) !== -1) { hosts[ns[1] + '|'] = 1; paths[ns[1] + '|'] = [ns[1], '']; }
    });
    var seen = {}, out = [];
    Object.keys(paths).forEach(function (k) {
      var host = paths[k][0], type = classifyHost(host, officialHost, paths[k][1], officialPath);
      var key = host + '#' + type;
      if (!seen[key]) { seen[key] = 1; out.push({ host: host, type: type }); }
    });
    return out;
  }

  var RE_REFUSAL = /(沒有|缺乏|無法|缺少).{0,8}(足夠|相關|具體|準確|充分|可靠).{0,6}(資訊|資料|訊息)|無法提供|不太?(清楚|了解|熟悉)|找不到|查無|並非.{0,4}(知名|廣為人知)|不確定這個品牌|無法協助|無法討論|無法評論|不予評論|不便(提供|討論|評論)|不方便(提供|討論|評論)/;

  function analyzeOne(raw, brand, ctx) {
    var text = norm(raw);
    var valid = text.replace(/\s+/g, '').length >= MIN_VALID_LEN;
    var r = { valid: valid };
    if (!valid) return r;
    var occ = occurrences(text, ctx.brandTerms);
    r.count = occ.length;
    r.mentioned = occ.length > 0;
    // 「我不太了解這個品牌」之類的回答，品牌名雖然出現，但等於 AI 不認識
    r.refusal = RE_REFUSAL.test(text.slice(0, 60)) || occ.some(function (o) {
      return RE_REFUSAL.test(text.slice(Math.max(0, o.i - 40), o.i + o.len + 40));
    });
    r.recommended = r.mentioned && !r.refusal && isRecommended(text, occ);
    var sd = (r.mentioned && !r.refusal) ? sentimentOf(text, ctx.brandTerms, brand.competitors.map(norm)) : null;
    r.sentiment = sd ? sd.label : null; r.sentP = sd ? sd.p : 0; r.sentN = sd ? sd.n : 0; r.negSnips = sd ? sd.negSnips : [];
    r.comp = {};
    brand.competitors.forEach(function (c) {
      var o = occurrences(text, [c]);
      r.comp[c] = { count: o.length, mentioned: o.length > 0, recommended: o.length > 0 && isRecommended(text, o) };
    });
    r.sources = extractSources(raw, ctx.officialHost, ctx.officialPath);
    r.officialCited = r.sources.some(function (s) { return s.type === 'official'; });
    return r;
  }

  /* 單題得分（0～100）。vis：沒提到 0／有提到 60／被推薦 100；
     rep：認識品牌 40 ＋ 情緒（正 40／中 20／負 0）＋ 被推薦 20；
     src：官網被引用 70 ＋ 品牌被提到 30（未填官網時，僅看品牌是否被提到）。 */
  function scoreAnswer(a, kind, ctx) {
    if (kind === 'vis') return !a.mentioned ? 0 : (a.recommended ? 100 : 60);
    if (kind === 'rep') {
      if (!a.mentioned || a.refusal) return 0;
      return 40 + (a.sentiment === 'pos' ? 40 : (a.sentiment === 'neu' || a.sentiment === 'mix') ? 20 : 0) + (a.recommended ? 20 : 0);
    }
    if (ctx.officialHost) return (a.officialCited ? 70 : 0) + (a.mentioned ? 30 : 0);
    return a.mentioned ? 100 : 0;
  }

  /* 綜合分：先把「同一題」在所有測試者／平台的得分取平均，再依題目權重加總；
     未作答的題目不列入，權重自動重新分配。 */
  function computeScore(rs) {
    var P = prompts(), num = 0, den = 0, perQ = [];
    P.forEach(function (p, qi) {
      var v = rs.filter(function (r) { return r.q === qi; });
      if (!v.length) { perQ.push({ idx: qi, w: p.w, avg: null, n: 0 }); return; }
      var avg = v.reduce(function (s, r) { return s + r.score; }, 0) / v.length;
      num += p.w * avg; den += p.w;
      perQ.push({ idx: qi, w: p.w, avg: avg, n: v.length });
    });
    return { total: den ? num / den : null, answeredW: den, perQ: perQ };
  }
  function scoreLabel(t) {
    if (t == null) return '';
    return t >= 75 ? '表現優良' : t >= 50 ? '尚有成長空間' : t >= 25 ? '能見度偏低' : '幾乎未被 AI 看見';
  }
  function testerName(id) {
    var l = (state.testerLabels[id] || '').trim();
    return '測試者 ' + id + (l ? '（' + l + '）' : '');
  }
  function testerShort(id) {
    var l = (state.testerLabels[id] || '').trim();
    if (l.length > 9) l = l.slice(0, 9) + '…';
    return id + (l ? '｜' + l : '');
  }
  function keyOf(t, pf, i) { return t + '|' + pf + '|' + i; }

  function analyzeAll() {
    var b = state.brand;
    if (!b) return null;
    var ctx = { brandTerms: [b.name].concat(b.aliases || []), officialHost: hostOf(b.url), officialPath: SHARED_HOSTS.test(hostOf(b.url)) ? pathOf(b.url) : '' };
    var P = prompts();
    var rows = [];
    state.testers.forEach(function (t) {
      PLATFORMS.forEach(function (pf) {
        P.forEach(function (p, qi) {
          var raw = (state.answers[keyOf(t, pf, qi)] || '').trim();
          if (!raw) return;
          var a = analyzeOne(raw, b, ctx);
          a.tester = t; a.platform = pf; a.q = qi; a.kind = p.kind; a.branded = p.branded;
          if (a.valid) a.score = scoreAnswer(a, p.kind, ctx);
          rows.push(a);
        });
      });
    });
    var valid = rows.filter(function (r) { return r.valid; });
    var res = { brand: b, rows: rows, valid: valid, submitted: rows.length, hasData: valid.length > 0, ctx: ctx };
    if (!valid.length) return res;
    res.n = valid.length;

    // ---- 能見度指標：只用「未指名品牌」的探索題（kind = vis）
    var vis = valid.filter(function (r) { return r.kind === 'vis'; });
    res.visN = vis.length;
    res.mentioned = vis.filter(function (r) { return r.mentioned; }).length;
    res.recommended = vis.filter(function (r) { return r.recommended; }).length;
    res.mentionRate = pct(res.mentioned, res.visN);
    res.recommendRate = pct(res.recommended, res.visN);
    var brandCount = 0, compTotal = 0;
    vis.forEach(function (r) {
      brandCount += r.count;
      b.competitors.forEach(function (c) { compTotal += r.comp[c].count; });
    });
    res.brandCount = brandCount; res.compCount = compTotal;
    res.sov = pct(brandCount, brandCount + compTotal);
    res.compStats = b.competitors.map(function (c) {
      var m = vis.filter(function (r) { return r.comp[c].mentioned; }).length;
      var rec = vis.filter(function (r) { return r.comp[c].recommended; }).length;
      return { name: c, mentioned: m, rate: pct(m, res.visN), recRate: pct(rec, res.visN) };
    });

    // ---- 口碑情緒：只用「指名品牌」題（kind = rep）
    var rep = valid.filter(function (r) { return r.kind === 'rep'; });
    var ment = rep.filter(function (r) { return r.mentioned && !r.refusal; });
    res.repN = rep.length;
    res.sent = { pos: 0, neu: 0, mix: 0, neg: 0, n: ment.length };
    ment.forEach(function (r) { res.sent[r.sentiment]++; });
    res.sent.negAny = res.sent.mix + res.sent.neg;     // 提到任何抱怨或缺點的回答數
    res.negSnips = [];
    ment.forEach(function (r) { r.negSnips.forEach(function (x) { if (res.negSnips.length < 3 && res.negSnips.indexOf(x) === -1) res.negSnips.push(x); }); });
    res.unknownCount = rep.filter(function (r) { return !r.mentioned || r.refusal; }).length;

    // ---- 來源：所有題目的來源都統計
    var withSrc = valid.filter(function (r) { return r.sources.length > 0; });
    res.withSources = withSrc.length;
    res.officialCited = withSrc.filter(function (r) { return r.officialCited; }).length;
    res.citationRate = ctx.officialHost ? pct(res.officialCited, withSrc.length) : null;
    var typeCount = { official: 0, media: 0, social: 0, shop: 0, other: 0 }, hostCount = {};
    withSrc.forEach(function (r) {
      r.sources.forEach(function (s) { typeCount[s.type]++; hostCount[s.host] = (hostCount[s.host] || 0) + 1; });
    });
    res.typeCount = typeCount;
    res.topHosts = Object.keys(hostCount).map(function (h) { return { host: h, n: hostCount[h] }; })
      .sort(function (a, c) { return c.n - a.n; }).slice(0, 5);

    // ---- 綜合分、各測試者、各平台
    res.score = computeScore(valid);
    res.byTester = state.testers.map(function (t) {
      var v = valid.filter(function (r) { return r.tester === t; });
      return { id: t, n: v.length, score: v.length ? computeScore(v).total : null };
    }).filter(function (x) { return x.n > 0; });
    res.byPlatform = PLATFORMS.map(function (pf) {
      var v = valid.filter(function (r) { return r.platform === pf; });
      var vv = v.filter(function (r) { return r.kind === 'vis'; });
      return { name: pf, n: v.length, score: v.length ? computeScore(v).total : null,
               visN: vv.length, mention: vv.filter(function (r) { return r.mentioned; }).length };
    }).filter(function (x) { return x.n > 0; });
    var sc = res.byTester.map(function (x) { return x.score; }).filter(function (x) { return x != null; });
    res.spread = sc.length >= 2 ? Math.max.apply(null, sc) - Math.min.apply(null, sc) : null;

    // 指名題 vs 未指名題的提及差距（用來提示「不指名時沒曝光」）
    var brv = valid.filter(function (r) { return r.branded; });
    res.branded = { n: brv.length, m: brv.filter(function (r) { return r.mentioned && !r.refusal; }).length };

    res.insights = buildInsights(res);
    return res;
  }

  function audienceText(res) {
    var ids = res.byTester.map(function (t) { return t.id; });
    var seen = {}, n = 0, missing = 0;
    ids.forEach(function (t) {
      var l = norm((state.testerLabels[t] || '').replace(/\s+/g, ''));
      if (!l) { missing++; return; }
      if (!seen[l]) { seen[l] = 1; n++; }
    });
    if (ids.length < 2) return '';
    if (missing === ids.length) return ' 尚未填寫測試者描述，無法判斷是否涵蓋不同族群。';
    var t = ' 測試者涵蓋 ' + n + ' 種不同族群描述';
    if (n < 2) t += '（目前都是同一類族群，結果可能偏向該族群的偏好）';
    if (missing) t += '；另有 ' + missing + ' 位未填寫描述';
    return t + '。';
  }
  function consistencyText(res) {
    return consistencyBase(res) + audienceText(res);
  }
  function consistencyBase(res) {
    if (res.byTester.length < 2) return '目前只有 1 位測試者，結果可能受個人對話歷程與偏好影響，建議再新增 2 位以上測試者。';
    var d = res.spread;
    if (d <= 15) return '各測試者分數差距 ' + d.toFixed(1) + ' 分，結果一致性高。';
    if (d <= 30) return '各測試者分數差距 ' + d.toFixed(1) + ' 分，一致性中等，結果可作參考。';
    return '各測試者分數差距 ' + d.toFixed(1) + ' 分，差異偏大，可能受個人歷程影響，建議增加測試者人數再取平均。';
  }

  function buildInsights(res) {
    var list = [], b = res.brand;
    var topComp = res.compStats.slice().sort(function (a, c) { return (c.rate || 0) - (a.rate || 0); })[0];
    var brRate = pct(res.branded.m, res.branded.n);

    if (!res.visN) {
      list.push(['缺少「未指名品牌」題的回答', '能見度數據來自 ' + qList('vis').join('、') + '（品類推薦、體驗情境），請補貼這兩題的回答，才能計算提及率與推薦率。']);
    } else if (res.mentioned === 0) {
      list.push(['消費者不指名時，AI 完全沒有提到「' + b.name + '」', isPerson(b)
        ? '先建立可被引用的個人資料：各平台一致的名稱與簡介、官方網站的「關於我」頁、百科或第三方報導，並加入 Person 結構化資料，讓 AI 能確認這個人物「存在」。'
        : '先補強品牌基礎資訊：官網「關於我們」、產品頁、Google 商家檔案，並加入 Organization 結構化資料，讓 AI 能確認這個品牌「存在」。']);
    } else if (res.mentionRate < 50) {
      list.push(['品類問題中的品牌提及率偏低（' + fmt(res.mentionRate) + '）', '針對消費者會問的品類問題，建立專文與 FAQ（例如「' + b.products + '怎麼選」），並讓內容在官網與第三方網站一致。']);
    }
    if (res.visN && res.branded.n && brRate != null && brRate - res.mentionRate >= 30) {
      list.push(['被指名時 AI 認得你，但不指名時幾乎沒有曝光', '消費者還沒想到你時，AI 不會主動推薦你。建議用「品類＋情境」關鍵字佈局內容，如比較文、選購指南、使用情境。']);
    }
    if (res.unknownCount > 0 && res.repN > 0) {
      list.push(['指名詢問時，有 ' + res.unknownCount + ' 則回答顯示 AI 不認識或資訊不足', (isPerson(b) ? '補齊個人簡介、代表作品與常見問答，並確保官方網站與頻道資訊可被爬取（不被登入牆或 robots 擋住）。' : '補齊品牌簡介、產品規格與常見問題，並確保官網內容可被爬取（不被登入牆或 robots 擋住）。')]);
    }
    if (topComp && res.mentionRate != null && topComp.rate > res.mentionRate) {
      list.push(['競品「' + topComp.name + '」的提及率較高（' + fmt(topComp.rate) + '）', '研究它被引用的來源與內容形式，補上你缺少的比較頁、評測與專家背書。']);
    }
    if (res.mentioned > 0 && res.recommended < res.mentioned * 0.5) {
      list.push(['常被提到，但較少被「推薦」', '補強可被引用的證據：獎項、認證、真實評價、數據與使用者案例，讓 AI 有理由把你放在推薦清單。']);
    }
    if (b.url) {
      if (res.withSources === 0) {
        list.push(['多數回答沒有附上來源', '回答未附網址時，可改在提問加上「請附來源網址」重測；同時確認官網有清楚、可被爬取的內容頁。']);
      } else if (res.officialCited === 0) {
        list.push(['官網完全沒有被 AI 引用', '把產品規格、FAQ、比較資訊整理成單一主題頁，使用清楚標題與結構化資料。']);
      } else if (res.citationRate < 30) {
        list.push(['官網引用率偏低（' + fmt(res.citationRate) + '）', '強化官網內容的可引用性：每頁一個主題、直接回答常見問題、標示更新日期與作者。']);
      }
    } else {
      list.push(['尚未填寫品牌官網', '填寫官網網址後，系統才能計算「官網引用率」。']);
    }
    if (res.sent.n && res.sent.negAny > 0) {
      list.push(['有 ' + res.sent.negAny + ' 則回答提到品牌的抱怨或缺點', '檢視原始回答找出被提到的缺點，在官網與第三方內容中提供事實說明或改善後的資訊。']);
    }
    var zeroPf = res.byPlatform.filter(function (p) { return p.visN > 0 && p.mention === 0; });
    if (zeroPf.length && zeroPf.length < res.byPlatform.length) {
      list.push([zeroPf.map(function (p) { return p.name; }).join('、') + ' 在品類問題中完全沒有提到品牌', '各平台的資料來源不同，建議針對該平台常引用的網站（如搜尋結果、新聞、論壇）補強曝光。']);
    }
    if (res.byTester.length < 2) {
      list.push(['只有 1 位測試者', '建議邀請 2 位以上不同使用者或帳號共同測試，降低個人對話歷程與偏好造成的偏差。']);
    } else if (res.spread > 30) {
      list.push(['不同測試者的分數差異偏大（' + res.spread.toFixed(1) + ' 分）', '代表 AI 的答案受使用者歷程影響明顯，建議增加測試者，以綜合平均分作為主要參考。']);
    }
    if (res.score.answeredW < 100) {
      list.push(['尚有題目未作答（已涵蓋 ' + res.score.answeredW + '% 權重）', '綜合分只依已作答題目計算；完整測試 6 題後結果更具參考性。']);
    }
    if (!list.length) {
      list.push(['整體表現良好，持續追蹤', '建議每月以相同問題重測，監控提及率與推薦率變化，並擴充更多產品線問題。']);
    }
    return list.slice(0, 7).map(function (x) { return { title: x[0], desc: x[1] }; });
  }

  /* ========== 畫面：頁面切換 ========== */
  function showPage(name) {
    if (!PAGE_TITLES[name]) name = 'home';
    if ((name === 'external') && !state.brand) {
      toast('請先填寫品牌基本資料');
      name = 'setup';
    }
    state.page = name;
    track('page_view', { page_title: PAGE_TITLES[name], page_location: location.origin + location.pathname + '#' + name, page_path: '/' + name });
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
      industryOther: $('industryOther').value.trim(),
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
    $('industryOther').value = b.industryOther || '';
    applyMode();
    $('products').value = b.products || '';
    $('aliases').value = (b.aliases || []).join('、');
    $('competitors').value = (b.competitors || []).join('、');
  }
  var MODE_TEXT = {
    brand: { name: '品牌名稱', namePh: '例如：好日子', url: '品牌官網', urlPh: 'https://example.com', products: '主要產品／服務',
      productsPh: '例如：無糖茶、線上英語課程、居家清潔服務', aliases: '品牌別名（選填）', aliasesPh: '例如：英文名稱、常見簡稱，以逗號分隔',
      comp: '主要競品', compHint: '建議輸入 2–5 個品牌，以逗號分隔', compPh: '例如：品牌 A、品牌 B', heading: '品牌基本資料',
      tips: ['使用消費者熟悉的品牌名稱。', '產品名稱盡量具體，例如「無糖綠茶」而非「飲料」。', '選擇真正會被消費者拿來比較的競品。'] },
    person: { name: '名人／頻道名稱', namePh: '例如：你的藝名或頻道名', url: '官方網站或主要頻道網址', urlPh: '例如：youtube.com/@頻道名',
      products: '主要內容類型／領域', productsPh: '例如：遊戲實況、美妝教學、Cosplay 攝影、投資理財', aliases: '別名／藝名／本名／暱稱（選填）',
      aliasesPh: '例如：本名、常見暱稱、英文名，以逗號分隔', comp: '同領域的其他名人（對照對象）', compHint: '建議輸入 2–5 位，以逗號分隔',
      compPh: '例如：名人 A、名人 B', heading: '名人／意見領袖基本資料',
      tips: ['名稱請用觀眾最常使用的稱呼，並把藝名、本名、暱稱都填在別名。', '名稱太短或是常見詞（例如兩個字）容易誤判，建議補上完整稱呼。', '「內容類型」盡量具體，例如「遊戲實況」而非「娛樂」。', '對照對象請選觀眾真的會拿來比較的同領域名人。']
    }
  };
  function applyMode() {
    var person = $('industry').value === PERSON, T = MODE_TEXT[person ? 'person' : 'brand'];
    $('lbName').textContent = T.name; $('brandName').placeholder = T.namePh;
    $('lbUrl').textContent = T.url; $('brandUrl').placeholder = T.urlPh;
    $('lbProducts').textContent = T.products; $('products').placeholder = T.productsPh;
    $('lbAliases').textContent = T.aliases; $('aliases').placeholder = T.aliasesPh;
    $('lbComp').textContent = T.comp; $('lbCompHint').textContent = T.compHint; $('competitors').placeholder = T.compPh;
    $('formHeading').textContent = T.heading;
    $('tipsList').innerHTML = T.tips.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('');
    $('otherWrap').hidden = $('industry').value !== '其他';
    $('industryOther').required = $('industry').value === '其他';
  }
  function onSubmitBrand(e) {
    e.preventDefault();
    var b = readForm();
    b.competitors = uniq(splitList($('competitors').value)).filter(function (c) { return norm(c) !== norm(b.name); });
    if (!b.name || !b.products || !b.industry) { toast('請填寫必填欄位'); return; }
    if (b.industry === '其他' && !b.industryOther) { toast('請填寫領域名稱'); $('industryOther').focus(); return; }
    if (b.industry !== '其他') b.industryOther = '';
    if (!b.competitors.length) { toast('請至少輸入 1 個競品'); return; }
    var old = state.brand;
    var changed = !old || norm(old.name) !== norm(b.name) || norm(old.products) !== norm(b.products) ||
      norm((old.competitors || []).join('|')) !== norm(b.competitors.join('|'));
    state.brand = b;
    safeSet(STORE_BRAND, b);
    if (old && changed && Object.keys(state.answers).length) {
      state.answers = {}; state.testers = ['A']; state.tester = 'A'; state.testerLabels = {}; saveAnswers();
      toast('品牌或競品已變更，先前貼上的回答已清除');
    }
    track('start_check', { industry: b.industry, competitor_count: b.competitors.length });
    showPage('external');
  }

  /* ========== 畫面：貼上回答 ========== */
  function saveAnswers() { safeSet(STORE_ANSWERS, { testers: state.testers, answers: state.answers, labels: state.testerLabels, qv: QVERSION }); }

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
      '</strong><small>' + esc(isPerson(b) ? '名人／意見領袖' : industryName(b)) + '｜' + esc(b.products) + '｜' + (isPerson(b) ? '對照對象：' : '競品：') + esc(b.competitors.join('、')) + '</small>' +
      (isPerson(b) ? '<small class="person-note">部分 AI 對特定人物或領域可能拒絕回答，拒答會被記為「AI 不認識或資訊不足」，並不代表你的操作有誤。官網欄位若填頻道網址，請填到頻道路徑（例如 youtube.com/@頻道名）。</small>' : '') + '</div>';
    $('promptList').innerHTML = P.map(function (p, i) {
      return '<div class="prompt-item"><span class="prompt-num">Q' + (i + 1) + '</span><p><b>' + esc(p.tag) + '</b>' +
        (p.branded ? '' : '<em class="blind-tag">未指名' + who(b) + '</em>') + '<br>' + esc(p.text).replace(/\n/g, '<br>') +
        '<span class="prompt-meta"><b>權重 ' + p.w + '%</b><i>計入「' + KIND_LABEL[p.kind] + '」</i>影響數值：' + esc(p.affects.join('、')) + '</span>' +
        '</p><button class="copy-prompt" data-copy="' + i + '">複製</button></div>';
    }).join('');
    renderTabs();
    renderFields();
  }
  function renderTabs() {
    $('testerTabs').innerHTML = state.testers.map(function (t) {
      return '<button class="platform-tab' + (t === state.tester ? ' active' : '') + '" data-tester="' + t + '" title="' + esc(testerName(t)) + '">' + esc(testerShort(t)) + '</button>';
    }).join('') + (state.testers.length < MAX_TESTERS ? '<button class="platform-tab add-tab" data-add-tester="1">＋ 新增測試者</button>' : '');
    qsa('#platformTabs .platform-tab').forEach(function (t) { t.classList.toggle('active', t.getAttribute('data-platform') === state.platform); });
    var rm = $('removeTester'); if (rm) rm.style.display = state.testers.length > 1 ? '' : 'none';
    var lbl = $('answerScope'); if (lbl) lbl.textContent = testerName(state.tester) + '｜' + state.platform;
    var inp = $('testerLabel'); if (inp && document.activeElement !== inp) inp.value = state.testerLabels[state.tester] || '';
  }
  function renderFields() {
    var P = prompts();
    $('answerFields').innerHTML = P.map(function (p, i) {
      var val = state.answers[keyOf(state.tester, state.platform, i)] || '';
      return '<label class="field answer-field"><span>Q' + (i + 1) + '｜' + esc(p.tag) + '<small id="cnt-' + i + '">' + countLabel(val) + '</small></span>' +
        '<textarea rows="4" data-q="' + i + '" placeholder="貼上 ' + esc(testerName(state.tester)) + ' 在 ' + esc(state.platform) + ' 對第 ' + (i + 1) + ' 題的回答">' + esc(val) + '</textarea></label>';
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
    state.testers.forEach(function (t) {
      var sub = [];
      PLATFORMS.forEach(function (pf) {
        var c = 0;
        prompts().forEach(function (_, i) {
          var v = (state.answers[keyOf(t, pf, i)] || '').replace(/\s+/g, '');
          if (v.length >= MIN_VALID_LEN) c++;
        });
        if (c) sub.push(pf + ' ' + c + '/6');
      });
      if (sub.length) parts.push(testerName(t) + '：' + sub.join('、'));
    });
    $('pasteStatus').textContent = parts.length ? '已貼上 ─ ' + parts.join('；') : '尚未貼上回答';
  }
  var saveTimer;
  function onAnswerInput(e) {
    var ta = e.target;
    if (!ta.matches || !ta.matches('textarea[data-q]')) return;
    var i = ta.getAttribute('data-q');
    state.answers[keyOf(state.tester, state.platform, i)] = ta.value;
    var c = $('cnt-' + i); if (c) c.textContent = countLabel(ta.value);
    updatePasteStatus();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveAnswers, 300);
  }
  function flushSave() { clearTimeout(saveTimer); saveAnswers(); }

  function addTester() {
    if (state.testers.length >= MAX_TESTERS) return;
    var id = 'ABCDEFGH'.split('').filter(function (c) { return state.testers.indexOf(c) === -1; })[0];
    flushSave();
    state.testers.push(id); state.tester = id;
    saveAnswers(); renderTabs(); renderFields();
    track('add_tester', { tester_count: state.testers.length });
    toast('已新增' + testerName(id) + '，請用另一位使用者／帳號的 AI 回答');
  }
  function removeTester() {
    if (state.testers.length <= 1) return;
    if (!window.confirm('確定刪除「' + testerName(state.tester) + '」與其所有回答？')) return;
    var id = state.tester;
    Object.keys(state.answers).forEach(function (k) { if (k.indexOf(id + '|') === 0) delete state.answers[k]; });
    delete state.testerLabels[id];
    state.testers = state.testers.filter(function (t) { return t !== id; });
    state.tester = state.testers[0];
    saveAnswers(); renderTabs(); renderFields();
    track('remove_tester', { tester_count: state.testers.length });
    toast('已刪除' + testerName(id));
  }

  function onAnalyze() {
    flushSave();
    var res = analyzeAll();
    if (!res || !res.hasData) {
      toast(res && res.submitted ? '回答太短（需 ' + MIN_VALID_LEN + ' 字以上），無法分析' : '請先貼上至少一題的 AI 回答');
      return;
    }
    track('analyze_complete', { tester_count: res.byTester.length, platform_count: res.byPlatform.length, valid_answers: res.n, answered_weight: res.score.answeredW });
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
  function sc(x) { return x == null ? '—' : x.toFixed(1) + ' 分'; }

  function renderResults() {
    var res = analyzeAll();
    var has = !!(res && res.hasData);
    $('dashEmpty').style.display = has ? 'none' : 'flex';
    setText('dashChip', has ? '依你的回答計算' : '尚無資料');

    if (!has) {
      var b0 = state.brand;
      setText('dashboardSubtitle', b0 ? b0.name + '｜尚未匯入有效的 AI 回答' : '尚未建立品牌資料');
      setHTML('dashboardMeta', '');
      setText('scoreTotal', '—'); setText('scoreLabel', ''); setText('scoreMeta', '貼上回答後，這裡會顯示綜合平均分。');
      setHTML('scoreQTable', ''); setHTML('testerChart', ''); setText('consistencyNote', '');
      ['mention', 'recommend', 'sov', 'citation'].forEach(function (k) { setText(k + 'Metric', '—'); setBar(k + 'Bar', 0); setText(k + 'Sub', '尚無資料'); });
      setHTML('competitorChart', '');
      setText('chartFootnote', '');
      $('donut').style.background = '#ececf2';
      setText('sentimentTotal', '—'); setText('sentimentCaption', '情緒分類'); setText('positivePct', '—'); setText('neutralPct', '—'); setText('negativePct', '—'); setText('mixedPct', '—'); setText('sentimentNote', '');
      setHTML('sourceList', '<p class="muted-note">貼上回答後，這裡會列出 AI 引用的來源類型。</p>');
      setText('sourceNote', '');
      setHTML('insightList', '<p class="muted-note">貼上回答後，這裡會依結果產生改善方向。</p>');
      renderReport(null);
      return;
    }

    var b = res.brand, S = res.score;
    setText('dashboardSubtitle', b.name + '｜' + res.byTester.length + ' 位測試者、共 ' + res.n + ' 則有效回答' + (res.submitted > res.n ? '（另有 ' + (res.submitted - res.n) + ' 則過短未列入）' : ''));
    setHTML('dashboardMeta',
      '<span>測試者：' + esc(res.byTester.map(function (t) { return t.id; }).join('、')) + '</span>' +
      '<span>測試平台：' + esc(res.byPlatform.map(function (p) { return p.name; }).join('、')) + '</span>' +
      '<span>測試市場：台灣</span><span>測試語言：繁體中文</span><span>分析日期：' + today() + '</span>');

    // 綜合分
    setText('scoreTotal', S.total == null ? '—' : S.total.toFixed(1));
    setText('scoreLabel', scoreLabel(S.total));
    setText('scoreMeta', '綜合平均分：同一題先對所有測試者與平台取平均，再依題目權重加總。已涵蓋 ' + S.answeredW + '% 的題目權重。');
    setHTML('scoreQTable', tableRows(['問題', '權重', '平均得分'], S.perQ.map(function (q) {
      var p = prompts()[q.idx];
      return ['Q' + (q.idx + 1) + ' ' + p.tag, q.w + '%', q.avg == null ? '未作答' : q.avg.toFixed(1) + '（' + q.n + ' 則）'];
    })));
    setHTML('testerChart', res.byTester.map(function (t) {
      return '<div class="bar-row"><span>' + esc(testerName(t.id)) + '</span><div class="bar-track"><i style="width:' + (t.score || 0).toFixed(1) + '%"></i></div><b>' + (t.score == null ? '—' : t.score.toFixed(1)) + '</b></div>';
    }).join(''));
    setText('consistencyNote', consistencyText(res));

    // 能見度指標
    var noVis = '需要 ' + qList('vis').join(' 或 ') + ' 的回答';
    setText('mentionMetric', fmt(res.mentionRate)); setBar('mentionBar', res.mentionRate);
    setHTML('mentionSub', res.visN ? '<b>' + res.mentioned + ' / ' + res.visN + '</b> 則品類問題回答提及' : noVis);
    setText('recommendMetric', fmt(res.recommendRate)); setBar('recommendBar', res.recommendRate);
    setHTML('recommendSub', res.visN ? '<b>' + res.recommended + ' / ' + res.visN + '</b> 則品類問題回答推薦' : noVis);
    setText('sovMetric', fmt(res.sov)); setBar('sovBar', res.sov);
    setHTML('sovSub', res.visN ? res.brandCount + ' 次品牌提及 ／ ' + res.compCount + ' 次競品提及' : noVis);
    if (res.citationRate == null) {
      setText('citationMetric', '—'); setBar('citationBar', 0);
      setText('citationSub', b.url ? '回答中沒有任何來源' : '未填寫官網，無法計算');
    } else {
      setText('citationMetric', fmt(res.citationRate)); setBar('citationBar', res.citationRate);
      setHTML('citationSub', '<b>' + res.officialCited + ' / ' + res.withSources + '</b> 則有來源的回答引用官網');
    }

    // 競品長條圖
    if (res.visN) {
      var bars = [{ name: b.name, rate: res.mentionRate, me: true }].concat(res.compStats.map(function (c) { return { name: c.name, rate: c.rate, me: false }; }));
      bars.sort(function (x, y) { return y.rate - x.rate; });
      setHTML('competitorChart', bars.map(function (x) {
        return '<div class="bar-row"><span title="' + esc(x.name) + '">' + esc(x.name) + '</span><div class="bar-track"><i class="' + (x.me ? '' : 'bar-muted') + '" style="width:' + (x.rate || 0).toFixed(1) + '%"></i></div><b>' + fmt(x.rate) + '</b></div>';
      }).join(''));
      setText('chartFootnote', '各品牌在 ' + res.visN + ' 則「未指名品牌」問題回答（' + qList('vis').join('、') + '）中被提及的比例。');
    } else {
      setHTML('competitorChart', '<p class="muted-note">請貼上 ' + qList('vis').join(' 或 ') + ' 的回答，才能比較各品牌在品類問題中的提及率。</p>');
      setText('chartFootnote', '');
    }

    // 情緒
    var s = res.sent;
    if (s.n) {
      var pp = s.pos / s.n * 100, nn = s.neu / s.n * 100, mm = s.mix / s.n * 100, ng = s.neg / s.n * 100;
      $('donut').style.background = 'conic-gradient(#69bd96 0 ' + pp + '%,#b9b4e9 ' + pp + '% ' + (pp + nn) + '%,#f0cf8a ' + (pp + nn) + '% ' + (pp + nn + mm) + '%,#e7a18d ' + (pp + nn + mm) + '% 100%)';
      setText('mixedPct', mm.toFixed(0) + '%');
      setText('sentimentNote', s.negAny ? '有 ' + s.negAny + ' 則回答提到抱怨或缺點' + (res.negSnips.length ? '，例如：「' + res.negSnips.join('」「') + '」' : '') + '。' : '指名題的回答中未偵測到抱怨或缺點。');
      setText('sentimentTotal', s.n + ' 則'); setText('sentimentCaption', '指名題中的描述');
      setText('positivePct', pp.toFixed(0) + '%'); setText('neutralPct', nn.toFixed(0) + '%'); setText('negativePct', ng.toFixed(0) + '%');
    } else {
      $('donut').style.background = '#ececf2';
      setText('sentimentTotal', '—'); setText('sentimentCaption', res.repN ? 'AI 未能描述品牌' : '需要 ' + qList('rep').join('/'));
      setText('positivePct', '—'); setText('neutralPct', '—'); setText('negativePct', '—'); setText('mixedPct', '—'); setText('sentimentNote', '');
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
      setText('sourceNote', '所有題目合計');
    }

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
      setText('reportScore', '—'); setText('reportScoreLabel', '');
      setText('reportSummary', '尚未匯入有效的 AI 回答。請先到「貼上 AI 回答」頁面貼上回答後，再回來查看報告。');
      setText('reportScoreText', ''); setHTML('reportQuestionTable', ''); setText('reportTesterText', '');
      setHTML('reportTesterTable', ''); setHTML('reportPlatformTable', '');
      setText('reportCompText', ''); setHTML('reportCompTable', '');
      setText('reportSourceText', ''); setHTML('reportActions', ''); setText('reportDisclaimer', '');
      return;
    }
    var bn = res.brand.name, S = res.score;
    setText('reportDate', '測試日期：' + today() + '｜' + res.byTester.length + ' 位測試者｜有效回答 ' + res.n + ' 則');

    // 01 綜合評分
    setText('reportScore', S.total == null ? '—' : S.total.toFixed(1));
    setText('reportScoreLabel', scoreLabel(S.total));
    setText('reportScoreText', '綜合平均分的算法：同一題先對所有測試者與平台取平均得分，再依下表權重加總（已涵蓋 ' + S.answeredW + '% 的權重）。' +
      '能見度題（' + qList('vis').join('、') + '）依「是否被提及、是否被推薦」計分；口碑認知題（' + qList('rep').join('、') + '）依「AI 是否認識品牌、情緒、是否被推薦」計分；來源題（' + qList('src').join('、') + '）依「官網是否被引用、品牌是否被提及」計分。');
    setHTML('reportQuestionTable', tableRows(['問題（影響數值）', '權重', '平均得分'], S.perQ.map(function (q) {
      var p = prompts()[q.idx];
      return ['Q' + (q.idx + 1) + ' ' + p.tag + '：' + p.affects.join('、'), q.w + '%', q.avg == null ? '未作答' : q.avg.toFixed(1)];
    })));

    // 02 測試者與平台
    setText('reportTesterText', consistencyText(res));
    setHTML('reportTesterTable', tableRows(['測試者', '綜合分', '有效回答數'], res.byTester.map(function (t) { return [testerName(t.id), sc(t.score), t.n + ' 則']; })));
    setHTML('reportPlatformTable', tableRows(['平台', '綜合分', '品類題提及率'], res.byPlatform.map(function (p) {
      return [p.name + '（' + p.n + ' 則）', sc(p.score), p.visN ? fmt(pct(p.mention, p.visN)) : '—'];
    })));

    // 03 概況
    setText('reportMention', fmt(res.mentionRate)); setText('reportRecommend', fmt(res.recommendRate));
    setText('reportSov', fmt(res.sov)); setText('reportCitation', fmt(res.citationRate));
    setText('reportSummary', res.visN
      ? '在 ' + res.visN + ' 則「未指名品牌」的品類問題回答中，「' + bn + '」被提及 ' + res.mentioned + ' 次（' + fmt(res.mentionRate) + '），被明確推薦 ' + res.recommended + ' 次（' + fmt(res.recommendRate) + '）；品牌與競品合計的提及次數中，品牌占 ' + fmt(res.sov) + '。'
      : '目前缺少 ' + qList('vis').join('、') + ' 的回答，無法計算提及率、推薦率與 Share of Voice。')
    ;

    // 04 競品
    var topC = res.compStats.slice().sort(function (a, c) { return (c.rate || 0) - (a.rate || 0); })[0];
    if (res.visN && topC) {
      var diff = res.mentionRate - topC.rate;
      setText('reportCompText', diff >= 0
        ? '在品類問題中，「' + bn + '」的提及率高於所有指定競品，領先最高的競品「' + topC.name + '」' + diff.toFixed(1) + ' 個百分點。'
        : '在品類問題中，競品「' + topC.name + '」的提及率比「' + bn + '」高 ' + Math.abs(diff).toFixed(1) + ' 個百分點，是目前主要的能見度差距來源。');
      setHTML('reportCompTable', tableRows(['品牌', '提及率', '推薦率'],
        [[bn + '（本品牌）', fmt(res.mentionRate), fmt(res.recommendRate)]].concat(res.compStats.map(function (c) { return [c.name, fmt(c.rate), fmt(c.recRate)]; }))));
    } else { setText('reportCompText', '需要 ' + qList('vis').join(' 或 ') + ' 的回答才能比較競品。'); setHTML('reportCompTable', ''); }

    // 05 來源與情緒
    var s = res.sent;
    var typeNames = Object.keys(res.typeCount).filter(function (k) { return res.typeCount[k] > 0; })
      .sort(function (a, c) { return res.typeCount[c] - res.typeCount[a]; })
      .map(function (k) { return SRC_LABELS[k][2] + ' ' + res.typeCount[k] + ' 次'; });
    var srcTxt = res.withSources
      ? res.withSources + ' 則回答附有來源，類型分布：' + typeNames.join('、') + '。' + (res.citationRate == null ? '' : '其中引用品牌官網的回答占 ' + fmt(res.citationRate) + '。')
      : '回答中沒有偵測到可辨識的網址或來源名稱。';
    srcTxt += s.n ? ' 指名詢問（' + qList('rep').join('、') + '）中，AI 能描述品牌的 ' + s.n + ' 則回答裡，正面 ' + s.pos + ' 則、中立 ' + s.neu + ' 則、正負並陳 ' + s.mix + ' 則、負面 ' + s.neg + ' 則；其中 ' + s.negAny + ' 則提到抱怨或缺點' + (res.negSnips.length ? '（例如：「' + res.negSnips.join('」「') + '」）' : '') + '。'
      : (res.repN ? ' 指名詢問的回答中，AI 未能描述品牌。' : ' 尚無指名詢問（' + qList('rep').join('、') + '）的回答，無法判斷情緒。');
    if (res.unknownCount) srcTxt += ' 另有 ' + res.unknownCount + ' 則指名詢問的回答顯示 AI 不認識或資訊不足。';
    setText('reportSourceText', srcTxt);

    setHTML('reportActions', res.insights.map(function (it) { return '<li><b>' + esc(it.title) + '。</b>' + esc(it.desc) + '</li>'; }).join(''));
    setText('reportDisclaimer', '測試平台：' + res.byPlatform.map(function (p) { return p.name; }).join('、') + '｜測試者：' + res.byTester.length + ' 位｜日期：' + today() + '｜有效回答 ' + res.n + ' 則。' +
      HISTORY_NOTE + ' 分析方式為關鍵字規則（品牌名稱與別名比對、推薦用語與情緒詞判斷、網址與來源名稱偵測），可能有誤判，請搭配原始回答複核。AI 回答會隨時間、帳號與對話脈絡而變動，結果不代表所有使用者看到的固定內容。');
  }

  /* ========== 事件綁定與啟動 ========== */
  function bind() {
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t.closest) return;
      var go = t.closest('[data-go]');
      if (go) { e.preventDefault(); showPage(go.getAttribute('data-go')); return; }
      var pg = t.closest('[data-page]');
      if (pg && pg.tagName !== 'BODY') { e.preventDefault(); showPage(pg.getAttribute('data-page')); return; }
      var cp = t.closest('[data-copy]');
      if (cp) {
        var n = +cp.getAttribute('data-copy'), p = prompts()[n];
        if (p) track('prompt_copy', { question_number: n + 1 });
        if (p) copyText(p.text).then(function (ok) { toast(ok ? '已複製第 ' + (n + 1) + ' 題（請貼到新對話）' : '複製失敗，請手動選取文字'); });
        return;
      }
      if (t.closest('[data-add-tester]')) { addTester(); return; }
      var tt = t.closest('[data-tester]');
      if (tt) { flushSave(); state.tester = tt.getAttribute('data-tester'); renderTabs(); renderFields(); return; }
      var tab = t.closest('[data-platform]');
      if (tab) { flushSave(); state.platform = tab.getAttribute('data-platform'); track('select_platform', { platform: state.platform }); renderTabs(); renderFields(); return; }
    });
    $('brandForm').addEventListener('submit', onSubmitBrand);
    $('industry').addEventListener('change', applyMode);
    $('answerFields').addEventListener('input', onAnswerInput);
    $('testerLabel').addEventListener('input', function (e) {
      state.testerLabels[state.tester] = e.target.value.slice(0, 20);
      var el = qsa('#testerTabs [data-tester]').filter(function (x) { return x.getAttribute('data-tester') === state.tester; })[0];
      if (el) { el.textContent = testerShort(state.tester); el.title = testerName(state.tester); }
      setText('answerScope', testerName(state.tester) + '｜' + state.platform);
      updatePasteStatus();
      clearTimeout(saveTimer); saveTimer = setTimeout(saveAnswers, 300);
    });
    $('copyAllPrompts').addEventListener('click', function () {
      track('prompt_copy_all');
      var all = prompts().map(function (p, i) { return 'Q' + (i + 1) + '. ' + p.text; }).join('\n\n---\n\n');
      copyText(all).then(function (ok) { toast(ok ? '已複製全部問題。請逐題貼到「新對話」，不要貼在同一個對話裡' : '複製失敗'); });
    });
    $('analyzePasted').addEventListener('click', onAnalyze);
    $('removeTester').addEventListener('click', removeTester);
    $('clearPlatform').addEventListener('click', function () {
      if (!window.confirm('確定清除「' + testerName(state.tester) + '｜' + state.platform + '」已貼上的所有回答？')) return;
      prompts().forEach(function (_, i) { delete state.answers[keyOf(state.tester, state.platform, i)]; });
      flushSave(); renderFields(); toast('已清除');
    });
    $('printReport').addEventListener('click', function () { track('report_print'); renderResults(); window.print(); });
    qsa('.external-links a').forEach(function (a) {
      a.addEventListener('click', function () { track('open_ai_platform', { platform: a.textContent.replace(/[^A-Za-z]/g, '') }); });
    });
    $('feedbackBox').addEventListener('click', function (e) {
      var btn = e.target.closest && e.target.closest('[data-fb]'); if (!btn) return;
      var v = btn.getAttribute('data-fb');
      track('report_feedback', { rating: v });
      qsa('#feedbackBox [data-fb]').forEach(function (x) { x.classList.toggle('active', x === btn); });
      setText('fbThanks', '謝謝你的回饋！');
    });
    $('mobileMenu').addEventListener('click', function () { $('sidebar').classList.toggle('open'); });
    window.addEventListener('pagehide', flushSave);
  }

  // 舊順序的回答搬到新題號（避免改順序後答案對錯題）
  function remapKey(key) {
    var p = key.split('|'), i = +p[p.length - 1];
    if (OLD2NEW.hasOwnProperty(i)) p[p.length - 1] = String(OLD2NEW[i]);
    return p.join('|');
  }
  function loadAnswers() {
    var v3 = safeGet(STORE_ANSWERS);
    if (v3 && v3.answers && Array.isArray(v3.testers) && v3.testers.length) {
      state.testers = v3.testers.slice(0, MAX_TESTERS); state.testerLabels = v3.labels || {};
      if (v3.qv === QVERSION) { state.answers = v3.answers; }
      else { state.answers = {}; Object.keys(v3.answers).forEach(function (k) { state.answers[remapKey(k)] = v3.answers[k]; }); }
    } else {
      var old = safeGet(STORE_ANSWERS_OLD) || {};   // 最舊版資料：歸入測試者 A，並轉成新題號
      Object.keys(old).forEach(function (k) { state.answers[remapKey('A|' + k)] = old[k]; });
      state.testers = ['A']; state.testerLabels = {};
    }
    state.tester = state.testers[0];
  }

  function init() {
    state.brand = safeGet(STORE_BRAND);
    loadAnswers();
    fillForm(state.brand);
    applyMode();
    bind();
    showPage('home');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // 提供給自動化測試使用
  window.__geo = { analyzeAll: analyzeAll, state: state };
})();
