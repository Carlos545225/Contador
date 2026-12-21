(() => {
  const HOST_ID = "contador-labs-drawer-host";

  if (
    window.__contadorLabsDrawer &&
    document.getElementById(HOST_ID)
  ) {
    window.__contadorLabsDrawer.toggle();
    return;
  }

  const host = document.createElement("div");
  host.id = HOST_ID;
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = `
    .drawer-panel {
      position: fixed;
      top: 0;
      right: 0;
      height: 100vh;
      width: 440px;
      max-width: 92vw;
      z-index: 2147483647;
      background: #f6f6f3;
      box-shadow: -4px 0 24px rgba(15, 23, 42, 0.09), -1px 0 4px rgba(15, 23, 42, 0.04);
      border-left: 1px solid #e2e2dc;
      transform: translateX(100%);
      transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), width 0.25s ease;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      pointer-events: none;
    }
    .drawer-panel.open {
      transform: translateX(0);
      pointer-events: auto;
    }
    .drawer-panel.wide {
      width: 680px;
    }
    iframe {
      width: 100%;
      height: 100%;
      border: none;
      display: block;
      background: #f6f6f3;
    }
  `;

  const panel = document.createElement("div");
  panel.className = "drawer-panel";

  const iframe = document.createElement("iframe");
  iframe.src = chrome.runtime.getURL("app.html?mode=drawer");
  iframe.title = "Contador de Laboratorios Clínicos";

  panel.appendChild(iframe);
  shadow.appendChild(style);
  shadow.appendChild(panel);

  const open = () => panel.classList.add("open");
  const close = () => panel.classList.remove("open");
  const toggle = () => {
    if (panel.classList.contains("open")) {
      close();
    } else {
      open();
    }
  };

  window.addEventListener("message", (event) => {
    if (event.source !== iframe.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;

    if (data.type === "CONTADOR_LABS_CLOSE") {
      close();
    } else if (data.type === "CONTADOR_LABS_TOGGLE_WIDTH") {
      const wide = panel.classList.toggle("wide");
      iframe.contentWindow.postMessage(
        { type: "CONTADOR_LABS_WIDTH_STATE", wide },
        "*"
      );
    }
  });

  window.__contadorLabsDrawer = { toggle, open, close };

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      open();
    });
  });
})();
