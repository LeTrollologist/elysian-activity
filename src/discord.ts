import { DiscordSDK, Events } from "@discord/embedded-app-sdk";

import { DISCORD_CLIENT_ID } from "./config";
import type {
  ActivityConnection,
  Participant,
  RuntimeConfig,
  SessionResponse,
} from "./types";

export class ActivityError extends Error {
  constructor(
    message: string,
    readonly reloadable = true,
  ) {
    super(message);
    this.name = "ActivityError";
  }
}

export function isDiscordActivity(): boolean {
  return window.parent !== window || new URLSearchParams(window.location.search).has("frame_id");
}

export async function connectActivity(
  onProgress: (message: string) => void,
): Promise<ActivityConnection> {
  if (!isDiscordActivity()) {
    throw new ActivityError(
      "This Activity opens inside Discord. Go to #whiteboard in Elysium, open the App Launcher, and start Elysian.",
      false,
    );
  }

  const runtime = await loadRuntimeConfig();
  onProgress("Connecting to Discord…");

  const sdk = new DiscordSDK(DISCORD_CLIENT_ID);
  try {
    await withTimeout(
      sdk.ready(),
      15_000,
      "Discord did not finish the Activity handshake. Check the Activity entry point and URL mappings in the Discord Developer Portal, then reload.",
    );
  } catch (error) {
    if (error instanceof ActivityError) {
      throw error;
    }
    throw new ActivityError(
      "This Activity could not connect to Discord. Close it and try again.",
    );
  }

  onProgress("Signing in with Discord…");
  const codeVerifier = createCodeVerifier();
  const codeChallenge = await createCodeChallenge(codeVerifier);

  let code: string;
  try {
    ({ code } = await sdk.commands.authorize({
      client_id: DISCORD_CLIENT_ID,
      response_type: "code",
      state: "",
      prompt: "none",
      scope: ["identify", "guilds"],
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    }));
  } catch {
    throw new ActivityError(
      "Discord sign-in was cancelled or could not be completed. Reopen the Activity and allow access.",
    );
  }

  const session = await exchangeCode(runtime.apiBase, code, codeVerifier);
  try {
    await sdk.commands.authenticate({
      access_token: session.discord_access_token,
    });
  } catch {
    throw new ActivityError(
      "Discord could not finish signing in to Elysian. Reopen the Activity and try again.",
    );
  }

  onProgress("Opening the shared boards…");
  return {
    sdk,
    apiBase: runtime.apiBase,
    session,
    profile: session.profile,
  };
}

async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  let response: Response;
  try {
    const url = new URL("./runtime-config.json", window.location.href);
    url.searchParams.set("ts", Date.now().toString());
    response = await fetch(url, { cache: "no-store" });
  } catch {
    throw new ActivityError(
      "The Activity could not load its gateway configuration. Check the GitHub Pages deployment and reload.",
    );
  }
  if (!response.ok) {
    throw new ActivityError(
      "The Activity gateway configuration is missing. Deploy the Activity site and reload.",
    );
  }

  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw new ActivityError(
      "The Activity gateway configuration is unreadable. Redeploy the Activity site and reload.",
    );
  }

  const value = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const apiBase =
    typeof value.apiBase === "string" ? value.apiBase.trim().replace(/\/+$/, "") : "";
  const subdomain = apiBase.startsWith("/tunnel/") ? apiBase.slice("/tunnel/".length) : "";
  if (
    !subdomain ||
    subdomain.includes("..") ||
    subdomain.includes("/") ||
    !/^[a-z0-9-]+$/i.test(subdomain)
  ) {
    throw new ActivityError(
      "The Elysian Activity tunnel has not been published yet. Start the Activity tunnel on the Elysian host, wait for the configuration update, and reopen the Activity.",
    );
  }

  return {
    apiBase,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
  };
}

async function exchangeCode(
  apiBase: string,
  code: string,
  codeVerifier: string,
): Promise<SessionResponse> {
  let response: Response;
  try {
    response = await fetch(`${apiBase}/api/activity/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, code_verifier: codeVerifier }),
    });
  } catch {
    throw new ActivityError(
      "The Activity gateway could not be reached. Make sure the Elysian API and its tunnel are running, then reopen the Activity.",
    );
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Leave body null and fall back to a status-based message.
  }

  if (!response.ok) {
    const message =
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : `The Activity gateway returned ${response.status}.`;
    throw new ActivityError(message);
  }

  if (
    !body ||
    typeof body !== "object" ||
    typeof (body as { activity_token?: unknown }).activity_token !== "string" ||
    typeof (body as { discord_access_token?: unknown }).discord_access_token !== "string" ||
    !(body as { profile?: unknown }).profile
  ) {
    throw new ActivityError(
      "The Activity gateway returned an unexpected sign-in response. Reload the Activity.",
    );
  }

  return body as SessionResponse;
}

export async function loadParticipants(sdk: DiscordSDK): Promise<Participant[]> {
  try {
    const { participants } = await sdk.commands.getActivityInstanceConnectedParticipants();
    return participants as Participant[];
  } catch {
    return [];
  }
}

export function subscribeParticipants(
  sdk: DiscordSDK,
  listener: (participants: Participant[]) => void,
): void {
  void sdk
    .subscribe(Events.ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE, (event) => {
      listener(event.participants as Participant[]);
    })
    .catch(() => {
      // Presence is a nicety; the whiteboard keeps working without it.
    });
}

export async function loadChannelName(sdk: DiscordSDK): Promise<string | null> {
  if (!sdk.guildId || !sdk.channelId) {
    return null;
  }
  try {
    const channel = await sdk.commands.getChannel({ channel_id: sdk.channelId });
    return channel.name ?? null;
  } catch {
    return null;
  }
}

function createCodeVerifier(): string {
  const bytes = new Uint8Array(64);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

async function createCodeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new ActivityError(message)), milliseconds);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}
