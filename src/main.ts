import "./style.css";

import { ActivityError, connectActivity, isDiscordActivity } from "./discord";
import type { ActivityConnection, Participant, UserProfile } from "./types";
import { WatchPartyController } from "./watch";
import { WhiteboardController } from "./whiteboard";

const boot = document.getElementById("boot")!;
const bootMessage = document.getElementById("boot-message")!;
const bootReload = document.getElementById("boot-reload") as HTMLButtonElement;
const app = document.getElementById("app")!;

bootReload.addEventListener("click", () => {
  window.location.reload();
});

async function bootActivity(): Promise<void> {
  if (!isDiscordActivity() && !(import.meta.env.DEV && localDevRequested())) {
    bootMessage.textContent =
      "This Activity opens inside Discord. Open the App Launcher in Elysium and start Elysian.";
    return;
  }

  try {
    bootMessage.textContent = "Connecting to Discord…";
    const connection = await (localDevRequested() ? connectLocalDev() : connectActivity((message) => {
      bootMessage.textContent = message;
    }));
    const controller = new WhiteboardController(connection);
    await controller.start();
    const watch = new WatchPartyController(connection);
    watch.start();

    boot.classList.add("hidden");
    app.classList.remove("hidden");
    controller.refreshViewport();
    installViewSwitch(controller, watch);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "The Elysian Activity could not start.";
    bootMessage.textContent = message;
    const reloadable = !(error instanceof ActivityError) || error.reloadable;
    bootReload.classList.toggle("hidden", !reloadable);
    boot.classList.remove("hidden");
    app.classList.add("hidden");
    console.error("Elysian Activity failed to start:", error);
  }
}

function installViewSwitch(
  whiteboard: WhiteboardController,
  watch: WatchPartyController,
): void {
  const boardsView = document.getElementById("boards-view");
  const watchView = document.getElementById("watch-view");
  const boardControls = document.getElementById("board-controls");
  const boardsTab = document.getElementById("show-boards");
  const watchTab = document.getElementById("show-watch");
  if (!boardsView || !watchView || !boardControls || !boardsTab || !watchTab) {
    return;
  }

  const show = (view: "boards" | "watch"): void => {
    const isWatch = view === "watch";
    boardControls.classList.toggle("hidden", isWatch);
    boardsView.classList.toggle("hidden", isWatch);
    watchView.classList.toggle("hidden", !isWatch);
    boardsTab.classList.toggle("active", !isWatch);
    watchTab.classList.toggle("active", isWatch);
    boardsTab.setAttribute("aria-selected", String(!isWatch));
    watchTab.setAttribute("aria-selected", String(isWatch));
    if (isWatch) {
      watch.refreshViewport();
    } else {
      whiteboard.refreshViewport();
    }
  };

  boardsTab.addEventListener("click", () => show("boards"));
  watchTab.addEventListener("click", () => show("watch"));
}

function localDevRequested(): boolean {
  return import.meta.env.DEV && new URLSearchParams(window.location.search).has("dev");
}

async function connectLocalDev(): Promise<ActivityConnection> {
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token");
  if (!token) {
    throw new ActivityError(
      "Local development needs ?token=<a live Elysian Activity session token>.",
      false,
    );
  }
  const apiBase = params.get("api") ?? "";
  let response: Response;
  try {
    response = await fetch(`${apiBase}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new ActivityError(
      "Local development could not reach the API. Start Elysian and Vite, then try again.",
      false,
    );
  }
  if (!response.ok) {
    throw new ActivityError(
      "The local Activity token was rejected. Generate a fresh session token and reload.",
      false,
    );
  }
  const profile = (await response.json()) as UserProfile;
  const participant: Participant = {
    id: profile.discord_user_id ?? profile.id,
    username: profile.username,
    global_name: profile.display_name,
    avatar: null,
  };
  const sdk = {
    guildId: null,
    channelId: null,
    commands: {
      getActivityInstanceConnectedParticipants: async () => ({ participants: [participant] }),
      getChannel: async () => ({ name: null }),
    },
    subscribe: async () => ({}),
  } as unknown as ActivityConnection["sdk"];
  return {
    apiBase,
    profile,
    session: {
      activity_token: token,
      discord_access_token: "",
      expires_in: 0,
      profile,
    },
    sdk,
  };
}

void bootActivity();
