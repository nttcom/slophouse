// service worker はデータ経路を持たない。アクションクリックでサイドパネルを開くだけ。
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
  // sidePanel API が無い古い Chrome(<114)では何もしない
});
