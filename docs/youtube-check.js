const out = document.getElementById("out");
function log(message) {
  out.textContent += "\n" + message;
}
log("origin=" + location.origin);

window.onYouTubeIframeAPIReady = () => log("onYouTubeIframeAPIReady fired");

function rewrite(node) {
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
}

const observer = new MutationObserver((records) => {
  for (const record of records) {
    if (record.type === "attributes") {
      rewrite(record.target);
    } else {
      for (const node of record.addedNodes) {
        rewrite(node);
        if (node instanceof Element) node.querySelectorAll("script[src]").forEach(rewrite);
      }
    }
  }
});
observer.observe(document.head, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });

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
    startPlayer();
  }
}, 1000);

function startPlayer() {
  log("starting player");
  const frame = document.createElement("iframe");
  frame.src =
    location.origin +
    "/youtube/embed/dQw4w9WgXcQ?enablejsapi=1&origin=" +
    encodeURIComponent(location.origin) +
    "&playsinline=1&rel=0&fs=1&autoplay=0&controls=1";
  frame.width = "640";
  frame.height = "360";
  frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  frame.allowFullscreen = true;
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  document.getElementById("frame").appendChild(frame);
  try {
    new window.YT.Player(frame, {
      videoId: "dQw4w9WgXcQ",
      events: {
        onReady: () => log("player onReady state=" + frame.src),
        onStateChange: (event) => log("player state=" + event.data),
        onError: (event) => log("player error=" + event.data),
      },
    });
  } catch (error) {
    log("player constructor threw: " + error);
  }
}

setTimeout(() => log("finished YT=" + Boolean(window.YT) + " Player=" + Boolean(window.YT && window.YT.Player)), 12000);
