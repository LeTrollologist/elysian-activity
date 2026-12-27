const out = document.getElementById("out");
function log(message) {
  out.textContent += "\n" + message;
}
log("origin=" + location.origin);

window.onYouTubeIframeAPIReady = () => log("onYouTubeIframeAPIReady fired");

function rewrite(node) {
  if (node instanceof HTMLScriptElement) {
    const raw = node.getAttribute("src");
    if (!raw) return;
    let source;
    try {
      source = new URL(raw, location.href);
    } catch {
      return;
    }
    if (source.origin !== "https://www.youtube.com") return;
    if (
      source.pathname !== "/iframe_api" &&
      !/^\/s\/player\/[\w-]+\/www-widgetapi(?:\.vflset)?\/www-widgetapi\.js$/.test(source.pathname)
    ) {
      return;
    }
    const replacement = document.createElement("script");
    for (const attribute of node.attributes) replacement.setAttribute(attribute.name, attribute.value);
    replacement.src = location.origin + "/youtube" + source.pathname;
    node.replaceWith(replacement);
    log("rewrote script " + source.pathname);
    return;
  }
  if (node instanceof HTMLIFrameElement) {
    const raw = node.getAttribute("src");
    if (!raw) return;
    let source;
    try {
      source = new URL(raw, location.href);
    } catch {
      return;
    }
    if (source.origin !== "https://www.youtube.com" || !/^\/embed\/[\w-]{11}$/.test(source.pathname)) return;
    node.src = location.origin + "/youtube" + source.pathname + source.search;
    log("rewrote iframe " + source.pathname);
  }
}

const observer = new MutationObserver((records) => {
  for (const record of records) {
    if (record.type === "attributes") {
      rewrite(record.target);
    } else {
      for (const node of record.addedNodes) {
        rewrite(node);
        if (node instanceof Element) {
          node.querySelectorAll("script[src], iframe[src]").forEach(rewrite);
        }
      }
    }
  }
});
observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });

// 1. Direct mapped iframe: does it load at all?
const direct = document.createElement("iframe");
direct.src =
  location.origin +
  "/youtube/embed/dQw4w9WgXcQ?enablejsapi=1&origin=" +
  encodeURIComponent(location.origin) +
  "&playsinline=1&rel=0&fs=1&autoplay=0&controls=1";
direct.width = "640";
direct.height = "360";
direct.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
direct.allowFullscreen = true;
direct.referrerPolicy = "strict-origin-when-cross-origin";
direct.addEventListener("load", () => {
  log("direct iframe load; canRead=" + Boolean(direct.contentDocument));
});
direct.addEventListener("error", () => log("direct iframe error"));
document.getElementById("frame").appendChild(direct);

const script = document.createElement("script");
script.src = location.origin + "/youtube/iframe_api";
script.referrerPolicy = "strict-origin-when-cross-origin";
script.onload = () => log("loader script onload");
script.onerror = () => log("loader script error");
document.head.appendChild(script);

let started = false;
const poll = setInterval(() => {
  log("poll YT=" + Boolean(window.YT) + " Player=" + Boolean(window.YT && window.YT.Player));
  if (!started && window.YT && window.YT.Player) {
    started = true;
    clearInterval(poll);
    startDivPlayer();
  }
}, 1000);

function startDivPlayer() {
  log("starting div player");
  const target = document.createElement("div");
  target.id = "div-player";
  document.body.appendChild(target);
  try {
    new window.YT.Player(target, {
      videoId: "dQw4w9WgXcQ",
      width: "640",
      height: "360",
      events: {
        onReady: (event) => log("DIV player onReady target=" + event.target.getVideoUrl()),
        onStateChange: (event) => log("DIV player state=" + event.data),
        onError: (event) => log("DIV player error=" + event.data),
      },
    });
  } catch (error) {
    log("div player constructor threw: " + error);
  }
}

setTimeout(() => log("finished YT=" + Boolean(window.YT) + " Player=" + Boolean(window.YT && window.YT.Player)), 14000);
