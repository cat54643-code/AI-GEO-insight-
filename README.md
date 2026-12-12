# GEO Insight — Prototype 1.2

免費 AI 品牌能見度健檢工具的前端介面原型。

## 專案檔案

- `index.html`：網站頁面結構與五個主要畫面
- `styles.css`：視覺樣式、RWD 手機版與列印版面
- `app.js`：頁面切換、品牌表單、問題產生、複製問題、回答貼上及初步文字分析

## 如何檢視

### 方法一：直接在電腦開啟

下載並解壓縮 ZIP，直接用 Chrome、Edge、Firefox 或 Safari 開啟 `index.html`。

### 方法二：使用 GitHub Pages

1. 在 GitHub 建立一個新的 Repository。
2. 將 `index.html`、`styles.css`、`app.js`、`README.md` 上傳到 Repository 根目錄。
3. 進入 Repository 的 **Settings → Pages**。
4. 在 **Build and deployment** 選擇 **Deploy from a branch**。
5. Branch 選擇 `main`，資料夾選擇 `/ (root)`，按 Save。
6. 等待 GitHub Pages 部署完成，使用頁面提供的網址開啟網站。

## 目前已可操作的功能

- 首頁及功能介紹
- 品牌基本資料表單
- 自動健檢／外部 AI 實測模式選擇
- 依品牌資料產生六個測試問題（附 200～300 字、純文字回答要求）
- 產業類別新增「金融與保險證券」
- 複製單題或全部問題
- 選擇 ChatGPT、Gemini、Perplexity 匯入來源
- 貼上回答並執行簡易文字規則分析
- 分析儀表板及報告預覽
- 使用瀏覽器列印功能另存 PDF
- 使用 LocalStorage 暫存品牌設定與回答

## 重要：目前尚未完成的功能

這是 **前端介面原型**，不是已正式上線的 AI 監測服務。

- 自動健檢按鈕目前使用示意數據，不會呼叫 Gemini API。
- 回答分析目前是簡易關鍵字規則，不是完整語意模型。
- 首頁及儀表板的圖表數字為示意資料。
- 外部 AI 模式需要使用者自行到 AI 平台取得回答，再貼回本網站。
- PDF 使用瀏覽器列印功能，選擇「另存為 PDF」。
- 本版本使用 LocalStorage 示範本機儲存；正式版本建議將大量回答與歷史紀錄改用 IndexedDB。
- 尚未加入安全 API 代理、全站免費額度管理、正式引用解析及完整情緒分類。

## 隱私與安全注意事項

- 不要將任何 API Key 寫入 `app.js` 或其他公開前端檔案。
- GitHub Pages 是靜態網站託管，不適合直接保護伺服器端 API Key。
- 若未來串接 Gemini API，應另建安全的伺服器端代理，並設定免費額度上限、請求頻率限制及不自動付費機制。
- 本機資料可能因清除瀏覽資料、換裝置或使用無痕模式而遺失。

## 下一階段建議

1. 先檢視版面及操作流程。
2. 確認品牌欄位、測試問題及報告內容。
3. 強化回答匯入格式及分析規則。
4. 再設計 Gemini API 安全代理及免費額度控管。


## v1.2 更新
- 首頁入口調整為白底紫字「GEO健檢項目 →」。
- Hero 英文標語更新為 `GEO Insight : Spotting Brand Trends`。
- 新增 Gemini API 測試頁：使用者輸入自己的 Google AI Studio API Key，選擇問題與模型後呼叫 Gemini `generateContent`。
- API Key 僅留在當前頁面輸入欄位，不寫入 LocalStorage；重新整理後需重新輸入。

### Gemini API 安全注意
此為 GitHub Pages 前端原型測試，瀏覽器端呼叫 API 會暴露使用中的 API Key，僅適合個人測試，不適合公開正式服務。請在 Google AI Studio 限制 API Key 的網站來源與 API 使用範圍，並監控用量及可能費用。正式上線應改由伺服器端代理或具備安全機制的服務處理金鑰。免費額度與模型可用性依 Google 當時政策、帳戶與專案而定。


## v1.3 修正（依手機測試回饋）
- 首頁「GEO健檢項目」按鈕調整字體、字重、行高與主按鈕一致，避免像瀏覽器預設按鈕。
- 健檢方式頁新增 Gemini API Key 建立步驟、安全提醒及 Google AI Studio 入口。
- Gemini API 頁新增三步驟設定指引、Key 顯示/隱藏控制及更完整的錯誤診斷。
- 保留 API Key 僅存在當前頁面輸入欄位、不寫入 LocalStorage 的設計。
- Gemini 模型使用 `gemini-3.8-flash` 與 `gemini-3.5-flash-lite`；模型可用性與配額仍以 Google 帳戶當下狀態為準。

### 測試前請留意
GitHub Pages 直接從瀏覽器呼叫 Gemini 僅供個人原型測試。API Key 可能透過瀏覽器開發者工具被檢視；請使用專用測試 Key，設定網站來源與 API 限制，並留意可能費用。正式公開服務應改用安全的伺服器端代理或受控的 Firebase AI Logic 架構。
