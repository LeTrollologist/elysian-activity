const out = document.getElementById("out");
function log(message) {
  out.textContent += "\n" + message;
}
log("origin=" + location.origin);

window.onYouTubeIframeAPIReady = () => log("onYouTubeIframeAPIReady fired");

function rewriteScript(node) {
  if (!(node instanceof HTMLScriptElement)) return;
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
}

const observer = new MutationObserver((records) => {
  for (const record of records) {
    if (record.type === "attributes") {
      rewriteScript(record.target);
    } else {
      for (const node of record.addedNodes) {
        rewriteScript(node);
        if (node instanceof Element) node.querySelectorAll("script[src]").forEach(rewriteScript);
      }
    }
  }
});
observer.observe(document.head, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });

const direct = document.createElement("iframe");
direct.src =
  "https://www.youtube.com/embed/dQw4w9WgXcQ?enablejsapi=1&origin=" +
  encodeURIComponent(location.origin) +
  "&playsinline=1&rel=0&fs=1&autoplay=0&controls=1";
direct.width = "640";
direct.height = "360";
direct.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
direct.allowFullscreen = true;
direct.referrerPolicy = "strict-origin-when-cross-origin";
direct.addEventListener("load", () => log("direct cross-origin iframe load event"));
document.getElementById("direct-wrap").appendChild(direct);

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
  document.getElementById("player-wrap").appendChild(target);
  try {
    new window.YT.Player(target, {
      videoId: "dQw4w9WgXcQ",
      width: "640",
      height: "360",
      events: {
        onReady: (event) => log("DIV player onReady " + event.target.getVideoUrl()),
        onStateChange: (event) => log("DIV player state=" + event.data),
        onError: (event) => log("DIV player error=" + event.data),
      },
    });
  } catch (error) {
    log("div player constructor threw: " + error);
  }
}

setTimeout(() => {
  const resources = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((name) => /youtube|googlevideo|ytimg/.test(name));
  log("resources=" + resources.slice(-12).join(" | "));
  log("finished YT=" + Boolean(window.YT) + " Player=" + Boolean(window.YT && window.YT.Player));
}, 12000);
