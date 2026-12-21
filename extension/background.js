function isRestrictedUrl(url) {
  if (!url) return true;
  const lower = url.toLowerCase();
  return (
    lower.startsWith("chrome://") ||
    lower.startsWith("chrome-extension://") ||
    lower.startsWith("edge://") ||
    lower.startsWith("about:") ||
    lower.startsWith("view-source:") ||
    lower.includes("chrome.google.com/webstore") ||
    lower.includes("chromewebstore.google.com") ||
    /\.pdf($|[?#])/.test(lower)
  );
}

function openFallbackTab() {
  chrome.tabs.create({ url: chrome.runtime.getURL("app.html") });
}

chrome.action.onClicked.addListener((tab) => {
  if (!tab || !tab.id) return;

  if (isRestrictedUrl(tab.url)) {
    if (chrome.sidePanel && typeof chrome.sidePanel.open === "function") {
      try {
        const result = chrome.sidePanel.open({ windowId: tab.windowId });
        if (result && typeof result.catch === "function") {
          result.catch(() => openFallbackTab());
        }
      } catch (_err) {
        openFallbackTab();
      }
    } else {
      openFallbackTab();
    }
    return;
  }

  chrome.scripting
    .executeScript({
      target: { tabId: tab.id },
      files: ["drawer.js"],
    })
    .catch(() => openFallbackTab());
});
