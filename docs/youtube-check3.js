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
  log("message from " + event.origin + ": " + data.slice(0, 180));
});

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
document.getElementById("frame").appendChild(direct);

setTimeout(() => {
  try {
    const doc = direct.contentDocument;
    log("iframe title=" + (doc ? doc.title : "no-doc"));
    log(
      "iframe tags: video=" +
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
    const inner = doc ? doc.querySelector("iframe") : null;
    if (inner) log("inner iframe src=" + inner.src + " readable=" + Boolean(inner.contentDocument));
  } catch (error) {
    log("inspect threw: " + error);
  }
}, 5000);

setTimeout(() => {
  try {
    direct.contentWindow.postMessage(JSON.stringify({ event: "listening", id: "probe", channel: "widget" }), "*");
    direct.contentWindow.postMessage(JSON.stringify({ event: "command", func: "playVideo", args: [] }), "*");
    log("sent playVideo command");
  } catch (error) {
    log("postMessage threw: " + error);
  }
}, 6000);

setTimeout(() => {
  try {
    const video = direct.contentDocument ? direct.contentDocument.querySelector("video") : null;
    if (video) {
      log("after command paused=" + video.paused + " time=" + video.currentTime);
    }
  } catch (error) {
    log("after inspect threw: " + error);
  }
}, 9000);
