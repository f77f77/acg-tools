# Champions 重要修改

按功能版本記錄。例行統計日期見 [資料快照](apps/champions/data/meta.json)，詳細測試見 [驗收計劃](apps/champions/docs/improvement-plan.md)。

## 2026-12-14

- 修復屬性 PNG 載入失敗後持續漏認。短暫錯誤自動重試，逾時或持續失敗時提示重掃，無須重新整理頁面。
- 加入開發指引、現況、設計決策及本紀錄，連回獨立驗收計劃。

## 2026-12-13

- [#33](https://github.com/f77f77/acg-tools/pull/33) 去除重複裁切、重用重疊像素。同機熱辨認 p95 從 1403.0 降至 828.9 ms。
- [#32](https://github.com/f77f77/acg-tools/pull/32) 復訊補回空格，修正純色遮擋誤認及意外重設場地。
- [#31](https://github.com/f77f77/acg-tools/pull/31) 修正巨鍛匠在初篩被漏掉。
- [#30](https://github.com/f77f77/acg-tools/pull/30) GC551 短時間 USB 中斷後可自動重連。

## 2026-12-12

- #25–29 改善隊伍匯入、速度範圍與努力值單位。離開選隊畫面時取消過期辨認，同隊重掃保留被遮格。
- #20–24 補回一家鼠使用率，加入 PR 雙檢查，更新 Node 與 Electron 工具鏈，修復跨分頁存檔及資料庫重連。

## 2026-12-11

- [#19](https://github.com/f77f77/acg-tools/pull/19) 更新 M9／M-D 合法名單、寶可夢資料、辨認庫及圖集，從 262 增至 288 個形態。
