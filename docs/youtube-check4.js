const out = document.getElementById("out");
function log(message) {
  out.textContent += "\n" + message;
}
log("origin=" + location.origin);

window.addEventListener("message", (event) => {
  let data = "";
  try {
    data = typeof event.data === "string" ? event.data : JSON.stringify(event.data);
  } catch {
    data = String(event.data);
  }
  log("message from " + event.origin + ": " + data.slice(0, 160));
});

async function start() {
  log("serviceWorker support=" + ("serviceWorker" in navigator));
  try {
    const registration = await navigator.serviceWorker.register("/youtube-proxy-sw.js", { scope: "/" });
    log("registered scope=" + registration.scope);
    await navigator.serviceWorker.ready;
    log("ready controller=" + Boolean(navigator.serviceWorker.controller));
  } catch (error) {
    log("register failed: " + error);
  }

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
  direct.addEventListener("load", () => log("iframe loaded canRead=" + Boolean(direct.contentDocument)));
  document.getElementById("frame").appendChild(direct);

  setTimeout(() => {
    try {
      const doc = direct.contentDocument;
      log("title=" + (doc ? doc.title : "no-doc"));
      log(
        "video=" +
          (doc ? doc.querySelectorAll("video").length : -1) +
          " iframe=" +
          (doc ? doc.querySelectorAll("iframe").length : -1) +
          " player=" +
          (doc ? doc.querySelectorAll(".html5-video-player").length : -1),
      );
      const video = doc ? doc.querySelector("video") : null;
      if (video) {
        log("video paused=" + video.paused + " time=" + video.currentTime + " duration=" + video.duration);
      }
    } catch (error) {
      log("inspect threw: " + error);
    }
  }, 7000);
}

void start();
