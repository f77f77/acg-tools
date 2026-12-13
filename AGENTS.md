# ACG Tools 開發指引

## 恢復工作

1. 每次新任務先讀本檔及 [現況](PROJECT_STATE.md)。開新對話或上下文壓縮後重新讀取，核對 Git 分支、未提交修改、最新主線及相關測試。
2. 變更行為前看 [設計決策](DECISIONS.md)。查歷史或回歸時看 [修改紀錄](CHANGELOG.md)。按工作範圍查閱 [量化標準與改善清單](apps/champions/docs/improvement-plan.md) 的相關章節。
3. 完成重要修改時同步更新現況和修改紀錄。只有長期規則、決策或驗收項目改變時才更新對應文件。每項事實只保留一處詳述，以連結取代重複日誌。
4. 分清已確認需求、已實作、已驗證和待驗證。推測須明示，不能寫成使用者決定。不得擅自刪除需求、功能或降低測試標準。未經使用者確認，不重新採用已否決的方案。

## 架構

- 根目錄是靜態 Hub，見 [README](README.md)。根目錄的 data、scripts 同時服務其他工具，修改 Champions 時避免夾帶無關同步資料。
- [apps/champions](apps/champions/) 是 React、TypeScript、Vite 網頁與 Electron 桌面版。src/App.tsx 協調對戰，src/components/CapturePanel.tsx 管理來源，src/lib/roi.ts、previewAnchors.ts、recognize.ts 處理選隊畫面與辨認。速度、隊伍及儲存邏輯亦在 src/lib。
- 應用內 data 存合法名單及產物，public/data 是發布副本，public/sprites 存圖集，public/types 存屬性圖示。換季先看 [名單映射](apps/champions/docs/legal-allowlist-mapping.md)。根目錄 scripts/build-pages.sh 組裝 Pages，公開路徑為 /acg-tools/champions/。

## 協作與驗收

- 使用繁體中文，對使用者用廣東話。以日常 VGC 實戰為先，自主處理高價值問題，避免無實益功能。先重現及量度，再修改、建置、回歸、對照及記錄。
- 在 apps/champions 使用 Node 24 LTS 和鎖檔。乾淨環境先跑 `npm ci`。依序跑 `npm run typecheck`、`npm run check:usage`、`npm run test:unit`、`npm run build` 和 `npm run test:browser`，瀏覽器測試要設定 CHROME_PATH。依改動追加辨認、效能、桌面或日更驗收。
- 發布沿用分支與 PR，兩項 Champions 檢查成功後才在授權範圍內合併。確認 Pages 部署與公開版內容。不得提交私人截圖、憑證或本機打包檔。需要實體換線時先安排好監測，避免要求使用者在排位倒數期間冒險。
