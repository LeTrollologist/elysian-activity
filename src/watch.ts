import { patchUrlMappings } from "@discord/embedded-app-sdk";

import { isDiscordActivity } from "./discord";
import type { ActivityConnection } from "./types";

type WatchMode = "solo" | "group";

interface WatchPartyState {
  video_id: string | null;
  playing: boolean;
  position: number;
  updated_by: string | null;
  updated_at: string;
}

type ServerEvent =
  | { type: "snapshot"; state: WatchPartyState }
  | { type: "state"; state: WatchPartyState }
  | { type: "error"; message: string };

type ClientMessage =
  | { type: "load"; video_id: string }
  | { type: "play"; position: number }
  | { type: "pause"; position: number }
  | { type: "seek"; position: number };

interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  stopVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  loadVideoById(options: { videoId: string; startSeconds?: number }): void;
  cueVideoById(options: { videoId: string; startSeconds?: number }): void;
}

interface YTPlayerEvent {
  target: YTPlayer;
  data: number;
}

interface YTNamespace {
  Player: new (
    element: string | HTMLElement,
    options: {
      width?: string;
      height?: string;
      playerVars?: Record<string, number | string>;
      events?: {
        onReady?: (event: YTPlayerEvent) => void;
        onStateChange?: (event: YTPlayerEvent) => void;
        onError?: (event: YTPlayerEvent) => void;
      };
    },
  ) => YTPlayer;
}

interface YouTubeWindow extends Window {
  YT?: YTNamespace;
  onYouTubeIframeAPIReady?: () => void;
}

let youtubeApiPromise: Promise<YTNamespace> | null = null;
let youtubeMappingInstalled = false;

const YOUTUBE_MAPPING_ERROR =
  "Discord blocked the YouTube player. Add a /youtube -> www.youtube.com mapping under Activities -> URL Mappings, then reopen the Activity.";

function installYoutubeMapping(): void {
  if (youtubeMappingInstalled) {
    return;
  }
  patchUrlMappings([{ prefix: "/youtube", target: "www.youtube.com" }], {
    patchFetch: false,
    patchWebSocket: false,
    patchXhr: false,
    patchSrcAttributes: true,
  });
  youtubeMappingInstalled = true;
}

function loadYouTubeApi(mapped: boolean): Promise<YTNamespace> {
  const win = window as YouTubeWindow;
  if (mapped) {
    installYoutubeMapping();
  }
  if (win.YT?.Player) {
    return Promise.resolve(win.YT);
  }
  if (youtubeApiPromise) {
    return youtubeApiPromise;
  }
  youtubeApiPromise = new Promise<YTNamespace>((resolve, reject) => {
    let settled = false;
    let script: HTMLScriptElement | null = null;
    const fail = (message: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      script?.remove();
      youtubeApiPromise = null;
      reject(new Error(message));
    };
    const succeed = (youtube: YTNamespace): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(youtube);
    };
    const previous = win.onYouTubeIframeAPIReady;
    win.onYouTubeIframeAPIReady = () => {
      previous?.();
      if (win.YT?.Player) {
        succeed(win.YT);
      } else {
        fail("The YouTube player didn't initialize.");
      }
    };
    script = document.querySelector<HTMLScriptElement>(
      'script[data-elysian-youtube]',
    );
    if (!script) {
      script = document.createElement("script");
      script.dataset.elysianYoutube = "1";
      script.src = mapped ? "/youtube/iframe_api" : "https://www.youtube.com/iframe_api";
      script.async = true;
      script.addEventListener("error", () => {
        fail(mapped ? YOUTUBE_MAPPING_ERROR : "The YouTube player couldn't load. Check your connection and try again.");
      });
      document.head.appendChild(script);
    }
    window.setTimeout(() => {
      if (win.YT?.Player) {
        succeed(win.YT);
      } else {
        fail(mapped ? YOUTUBE_MAPPING_ERROR : "The YouTube player couldn't load. Check your connection and try again.");
      }
    }, mapped ? 12_000 : 20_000);
  });
  return youtubeApiPromise;
}

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

function parseVideoId(raw: string): string | null {
  const value = raw.trim();
  if (VIDEO_ID_PATTERN.test(value)) {
    return value;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  let candidate = "";
  if (url.hostname === "youtu.be") {
    candidate = url.pathname.replace(/^\/+/, "").split("/")[0] ?? "";
  } else if (url.hostname.includes("youtube.com")) {
    if (url.pathname === "/watch") {
      candidate = url.searchParams.get("v") ?? "";
    } else if (url.pathname.startsWith("/embed/")) {
      candidate = url.pathname.slice("/embed/".length).split("/")[0] ?? "";
    } else if (url.pathname.startsWith("/shorts/")) {
      candidate = url.pathname.slice("/shorts/".length).split("/")[0] ?? "";
    } else if (url.pathname.startsWith("/live/")) {
      candidate = url.pathname.slice("/live/".length).split("/")[0] ?? "";
    }
  }
  return VIDEO_ID_PATTERN.test(candidate) ? candidate : null;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const remainder = whole % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  }
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The YouTube player couldn't start.";
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing Activity element #${id}`);
  }
  return element as T;
}

export class WatchPartyController {
  private readonly apiBase: string;
  private readonly token: string;
  private readonly channelId: string | null;
  private readonly sdk: ActivityConnection["sdk"];
  private readonly mapped: boolean;

  private readonly soloButton: HTMLButtonElement;
  private readonly groupButton: HTMLButtonElement;
  private readonly loadForm: HTMLFormElement;
  private readonly urlInput: HTMLInputElement;
  private readonly playerElement: HTMLElement;
  private readonly emptyElement: HTMLElement;
  private readonly toggleButton: HTMLButtonElement;
  private readonly openButton: HTMLButtonElement;
  private readonly seekInput: HTMLInputElement;
  private readonly timeLabel: HTMLElement;
  private readonly statusLabel: HTMLElement;

  private mode: WatchMode = "solo";
  private socket: WebSocket | null = null;
  private reconnectTimer: number | undefined;
  private reconnectDelay = 1_200;
  private player: YTPlayer | null = null;
  private playerPromise: Promise<YTPlayer> | null = null;
  private videoId: string | null = null;
  private playing = false;
  private seeking = false;
  private progressTimer: number;

  constructor(connection: ActivityConnection) {
    this.apiBase = connection.apiBase;
    this.token = connection.session.activity_token;
    this.channelId = connection.sdk.channelId ?? null;
    this.sdk = connection.sdk;
    this.mapped = isDiscordActivity();

    this.soloButton = byId<HTMLButtonElement>("watch-solo");
    this.groupButton = byId<HTMLButtonElement>("watch-group");
    this.loadForm = byId<HTMLFormElement>("watch-load-form");
    this.urlInput = byId<HTMLInputElement>("watch-url");
    this.playerElement = byId<HTMLElement>("watch-player");
    this.emptyElement = byId<HTMLElement>("watch-empty");
    this.toggleButton = byId<HTMLButtonElement>("watch-toggle");
    this.openButton = byId<HTMLButtonElement>("watch-open");
    this.seekInput = byId<HTMLInputElement>("watch-seek");
    this.timeLabel = byId<HTMLElement>("watch-time");
    this.statusLabel = byId<HTMLElement>("watch-status");

    if (!this.channelId) {
      this.groupButton.disabled = true;
      this.groupButton.title = "Group mode needs a Discord channel.";
    }

    this.loadForm.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.loadFromInput();
    });
    this.soloButton.addEventListener("click", () => this.setMode("solo"));
    this.groupButton.addEventListener("click", () => this.setMode("group"));
    this.toggleButton.addEventListener("click", () => {
      void this.togglePlayback();
    });
    this.openButton.addEventListener("click", () => {
      if (this.videoId) {
        void this.openOnYouTube(this.videoId);
      }
    });
    this.seekInput.addEventListener("input", () => this.previewSeek());
    this.seekInput.addEventListener("change", () => {
      const position = Number(this.seekInput.value);
      this.seeking = false;
      void this.seek(position);
    });

    this.progressTimer = window.setInterval(() => this.updateProgress(), 500);
    this.setMode("solo");
  }

  start(): void {
    // The player is created on the first Load, and group mode connects only
    // when selected. Nothing else is needed after the initial wiring.
  }

  refreshViewport(): void {
    this.updateProgress();
  }

  private setStatus(message: string): void {
    this.statusLabel.textContent = message;
  }

  private setMode(mode: WatchMode): void {
    if (mode === "group" && !this.channelId) {
      this.setStatus("Group mode needs a Discord channel. Solo mode still works.");
      return;
    }
    this.mode = mode;
    this.soloButton.classList.toggle("active", mode === "solo");
    this.groupButton.classList.toggle("active", mode === "group");
    this.soloButton.setAttribute("aria-pressed", String(mode === "solo"));
    this.groupButton.setAttribute("aria-pressed", String(mode === "group"));
    if (mode === "group") {
      this.setStatus("Joining the channel watch party…");
      this.connectGroup();
    } else {
      this.disconnectGroup();
      this.setStatus("Solo mode. Nothing is shared.");
    }
  }

  private async loadFromInput(): Promise<void> {
    const videoId = parseVideoId(this.urlInput.value);
    if (!videoId) {
      this.setStatus("Paste a valid YouTube URL or an 11-character video ID.");
      return;
    }
    this.urlInput.value = videoId;
    if (this.mode === "group") {
      if (!this.groupSocketOpen()) {
        this.setStatus("The channel watch party is still connecting. Try again in a moment.");
        return;
      }
      this.setStatus("Loading the video for everyone…");
      this.send({ type: "load", video_id: videoId });
      return;
    }
    this.videoId = videoId;
    this.playing = false;
    this.updateControls();
    try {
      const player = await this.ensurePlayer(videoId);
      player.cueVideoById({ videoId, startSeconds: 0 });
      this.emptyElement.classList.add("hidden");
      this.updateControls();
      this.updateProgress();
      this.setStatus("Solo mode. Nothing is shared.");
    } catch (error) {
      this.setStatus(errorMessage(error));
    }
  }

  private async ensurePlayer(videoId: string): Promise<YTPlayer> {
    if (this.player) {
      return this.player;
    }
    if (!this.playerPromise) {
      this.playerPromise = (async () => {
        const youtube = await loadYouTubeApi(this.mapped);
        return await new Promise<YTPlayer>((resolve, reject) => {
          const target = this.mapped
            ? this.mappedPlayerFrame(videoId)
            : document.createElement("div");
          if (!this.mapped) {
            target.id = "watch-player-surface";
          }
          this.playerElement.replaceChildren(target);
          const player = new youtube.Player(target, {
            width: "100%",
            height: "100%",
            playerVars: {
              autoplay: 0,
              controls: 0,
              disablekb: 1,
              fs: 1,
              iv_load_policy: 3,
              modestbranding: 1,
              playsinline: 1,
              rel: 0,
            },
            events: {
              onReady: (event) => resolve(event.target),
              onStateChange: (event) => this.onPlayerState(event.data),
              onError: () => {
                this.setStatus("YouTube couldn't play that video. Check the link or try another one.");
              },
            },
          });
          window.setTimeout(
            () => reject(new Error("The YouTube player didn't become ready.")),
            20_000,
          );
          void player;
        });
      })();
    }
    try {
      this.player = await this.playerPromise;
      return this.player;
    } catch (error) {
      this.playerPromise = null;
      throw error;
    }
  }

  private mappedPlayerFrame(videoId: string): HTMLIFrameElement {
    const iframe = document.createElement("iframe");
    iframe.id = "watch-player-surface";
    const origin = encodeURIComponent(window.location.origin);
    iframe.src = `/youtube/embed/${encodeURIComponent(videoId)}?enablejsapi=1&origin=${origin}&autoplay=0&fs=1&playsinline=1&rel=0`;
    iframe.allow = "autoplay; fullscreen; encrypted-media; picture-in-picture";
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    return iframe;
  }

  private async openOnYouTube(videoId: string): Promise<void> {
    const url = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    try {
      const result = await this.sdk.commands.openExternalLink({ url });
      if (result.opened) {
        return;
      }
    } catch {
      // Fall back to a normal browser tab in local development.
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  private onPlayerState(state: number): void {
    if (state === 1) {
      this.playing = true;
    } else if (state === 0 || state === 2) {
      this.playing = false;
    }
    this.updateControls();
  }

  private currentTime(): number {
    const value = this.player?.getCurrentTime() ?? 0;
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }

  private duration(): number {
    const value = this.player?.getDuration() ?? 0;
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }

  private previewSeek(): void {
    this.seeking = true;
    const position = Number(this.seekInput.value);
    this.timeLabel.textContent = `${formatTime(position)} / ${formatTime(this.duration())}`;
  }

  private updateProgress(): void {
    if (!this.player || !this.videoId) {
      this.timeLabel.textContent = "0:00 / 0:00";
      return;
    }
    const duration = this.duration();
    const current = this.currentTime();
    this.seekInput.max = String(Math.max(duration, 1));
    if (!this.seeking) {
      this.seekInput.value = String(Math.min(current, Math.max(duration, current)));
    }
    this.timeLabel.textContent = `${formatTime(current)} / ${formatTime(duration)}`;
  }

  private updateControls(): void {
    const hasVideo = Boolean(this.videoId);
    this.toggleButton.disabled = !hasVideo || !this.player;
    this.seekInput.disabled = !hasVideo || !this.player;
    this.openButton.disabled = !hasVideo;
    this.toggleButton.textContent = this.playing ? "Pause" : "Play";
    this.emptyElement.classList.toggle("hidden", hasVideo);
  }

  private async togglePlayback(): Promise<void> {
    if (!this.videoId) {
      return;
    }
    if (this.mode === "group") {
      this.send(
        this.playing
          ? { type: "pause", position: this.currentTime() }
          : { type: "play", position: this.currentTime() },
      );
      return;
    }
    try {
      const player = await this.ensurePlayer(this.videoId);
      if (this.playing) {
        player.pauseVideo();
      } else {
        player.playVideo();
      }
    } catch (error) {
      this.setStatus(errorMessage(error));
    }
  }

  private async seek(position: number): Promise<void> {
    if (!this.videoId) {
      return;
    }
    const target = Math.max(0, position);
    if (this.mode === "group") {
      this.send({ type: "seek", position: target });
      return;
    }
    try {
      const player = await this.ensurePlayer(this.videoId);
      player.seekTo(target, true);
    } catch (error) {
      this.setStatus(errorMessage(error));
    }
  }

  private groupSocketOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  private connectGroup(): void {
    if (!this.channelId) {
      return;
    }
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (this.reconnectTimer !== undefined) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const room = encodeURIComponent(this.channelId);
    const token = encodeURIComponent(this.token);
    const url = `${protocol}//${window.location.host}${this.apiBase}/api/watch-parties/${room}/ws?access_token=${token}`;
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.setStatus("The watch party couldn't connect. Reconnecting…");
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.addEventListener("open", () => {
      this.reconnectDelay = 1_200;
      if (this.mode === "group") {
        this.setStatus("Group mode. Everyone in this channel follows the same player.");
      }
    });
    socket.addEventListener("message", (event) => {
      let parsed: ServerEvent;
      try {
        parsed = JSON.parse(String(event.data)) as ServerEvent;
      } catch {
        return;
      }
      if (parsed.type === "snapshot" || parsed.type === "state") {
        void this.applyRemoteState(parsed.state);
      } else if (parsed.type === "error") {
        this.setStatus(parsed.message);
      }
    });
    socket.addEventListener("close", () => {
      if (this.socket === socket) {
        this.socket = null;
      }
      if (this.mode === "group") {
        this.setStatus("Watch party connection lost. Reconnecting…");
        this.scheduleReconnect();
      }
    });
    socket.addEventListener("error", () => {
      socket.close();
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== undefined) {
      return;
    }
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.mode === "group") {
        this.connectGroup();
      }
    }, this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 1.6, 8_000);
  }

  private disconnectGroup(): void {
    if (this.reconnectTimer !== undefined) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.close();
    }
  }

  private send(message: ClientMessage): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.setStatus("The channel watch party isn't connected yet.");
      return;
    }
    this.socket.send(JSON.stringify(message));
  }

  private async applyRemoteState(state: WatchPartyState): Promise<void> {
    if (!state.video_id) {
      this.videoId = null;
      this.playing = false;
      this.remoteReset();
      this.setStatus("The room is waiting for someone to load a video.");
      return;
    }
    const previousVideoId = this.videoId;
    try {
      const player = await this.ensurePlayer(state.video_id);
      let target = Math.max(0, state.position);
      if (state.playing) {
        const changedAt = Date.parse(state.updated_at);
        if (Number.isFinite(changedAt)) {
          target += Math.max(0, (Date.now() - changedAt) / 1_000);
        }
      }
      if (previousVideoId !== state.video_id) {
        if (state.playing) {
          player.loadVideoById({ videoId: state.video_id, startSeconds: target });
        } else {
          player.cueVideoById({ videoId: state.video_id, startSeconds: target });
        }
      } else {
        if (state.playing) {
          if (player.getPlayerState() !== 1) {
            player.playVideo();
          }
        } else if (player.getPlayerState() === 1) {
          player.pauseVideo();
        }
        if (Math.abs(this.currentTime() - target) > 1.5) {
          player.seekTo(target, true);
        }
      }
      this.videoId = state.video_id;
      this.playing = state.playing;
      this.updateControls();
      this.setStatus("Group mode. Everyone in this channel follows the same player.");
      this.updateProgress();
    } catch (error) {
      this.videoId = state.video_id;
      this.playing = state.playing;
      this.updateControls();
      this.setStatus(errorMessage(error));
    }
  }

  private remoteReset(): void {
    if (this.player) {
      this.player.stopVideo();
    }
    this.updateControls();
    this.timeLabel.textContent = "0:00 / 0:00";
  }
}
