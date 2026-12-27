import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  DEFAULT_BOARD_NAME,
  DEFAULT_COLOR,
  DEFAULT_WIDTH,
  MAX_DELETE_IDS,
  MAX_ELEMENTS,
  MAX_STROKE_POINTS,
  PALETTE,
} from "./config";
import {
  loadChannelName,
  loadParticipants,
  subscribeParticipants,
} from "./discord";
import type {
  ActivityConnection,
  Board,
  BoardElement,
  BoardSummary,
  ElementData,
  ElementKind,
  Participant,
  Point,
  ServerEvent,
  Tool,
  UserProfile,
} from "./types";

type DrawTool = "pen" | "line" | "rect" | "ellipse";
type ConnectionState = "connecting" | "live" | "reconnecting" | "offline";

interface Draft {
  kind: "stroke" | "line" | "rect" | "ellipse";
  data: ElementData;
  start: Point;
  current: Point;
  points: Point[];
  pointerId: number;
}

interface ViewTransform {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

interface ModalOptions {
  title: string;
  copy?: string;
  input?: boolean;
  initial?: string;
  placeholder?: string;
  maxLength?: number;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: (value: string) => void | Promise<void>;
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing Activity element #${id}`);
  }
  return element as T;
}

function finiteNumber(data: ElementData, key: string): number | null {
  const value = data[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function colorValue(data: ElementData): string {
  return typeof data.color === "string" && data.color.length > 0 ? data.color : "#ffffff";
}

function pointsValue(data: ElementData): Point[] {
  if (!Array.isArray(data.points)) {
    return [];
  }
  const points: Point[] = [];
  for (const value of data.points) {
    if (
      value &&
      typeof value === "object" &&
      Number.isFinite((value as { x?: unknown }).x) &&
      Number.isFinite((value as { y?: unknown }).y)
    ) {
      points.push({
        x: (value as { x: number }).x,
        y: (value as { y: number }).y,
      });
    }
  }
  return points;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function distanceToSegment(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    return distance(point, start);
  }
  const t = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared),
  );
  return distance(point, { x: start.x + t * dx, y: start.y + t * dy });
}

function baseName(participant: Participant): string {
  return participant.nickname || participant.global_name || participant.username || "Member";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

export class WhiteboardController {
  private readonly apiBase: string;
  private readonly token: string;
  private readonly profile: UserProfile;
  private readonly sdk: ActivityConnection["sdk"];

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly canvasHint: HTMLElement;
  private readonly boardSelect: HTMLSelectElement;
  private readonly newBoardButton: HTMLButtonElement;
  private readonly refreshButton: HTMLButtonElement;
  private readonly clearButton: HTMLButtonElement;
  private readonly widthInput: HTMLInputElement;
  private readonly swatches: HTMLElement;
  private readonly toolButtons: HTMLElement;
  private readonly connection: HTMLElement;
  private readonly connectionLabel: HTMLElement;
  private readonly participants: HTMLElement;
  private readonly channelLabel: HTMLElement;
  private readonly toastElement: HTMLElement;
  private readonly modal: HTMLElement;
  private readonly modalTitle: HTMLElement;
  private readonly modalCopy: HTMLElement;
  private readonly modalInput: HTMLInputElement;
  private readonly modalCancel: HTMLButtonElement;
  private readonly modalConfirm: HTMLButtonElement;

  private boards: BoardSummary[] = [];
  private currentBoardId: string | null = null;
  private elements = new Map<string, BoardElement>();
  private socket: WebSocket | null = null;
  private reconnectTimer: number | undefined;
  private reconnectDelay = 1_200;
  private draft: Draft | null = null;
  private tool: Tool = "pen";
  private color = DEFAULT_COLOR;
  private width = DEFAULT_WIDTH;
  private view: ViewTransform | null = null;
  private renderQueued = false;
  private toastTimer: number | undefined;
  private modalCallback: ((value: string) => void | Promise<void>) | null = null;
  private modalNeedsInput = true;
  private resizeObserver: ResizeObserver;

  constructor(connection: ActivityConnection) {
    this.apiBase = connection.apiBase;
    this.token = connection.session.activity_token;
    this.profile = connection.profile;
    this.sdk = connection.sdk;

    this.canvas = byId<HTMLCanvasElement>("board");
    const context = this.canvas.getContext("2d");
    if (!context) {
      throw new Error("This browser cannot create a drawing surface.");
    }
    this.ctx = context;
    this.canvasHint = byId<HTMLElement>("canvas-hint");
    this.boardSelect = byId<HTMLSelectElement>("board-select");
    this.newBoardButton = byId<HTMLButtonElement>("new-board");
    this.refreshButton = byId<HTMLButtonElement>("refresh-boards");
    this.clearButton = byId<HTMLButtonElement>("clear-board");
    this.widthInput = byId<HTMLInputElement>("width");
    this.swatches = byId<HTMLElement>("swatches");
    this.toolButtons = byId<HTMLElement>("tool-buttons");
    this.connection = byId<HTMLElement>("connection");
    this.connectionLabel = byId<HTMLElement>("connection-label");
    this.participants = byId<HTMLElement>("participants");
    this.channelLabel = byId<HTMLElement>("channel-label");
    this.toastElement = byId<HTMLElement>("toast");

    this.modal = byId<HTMLElement>("modal");
    this.modalTitle = byId<HTMLElement>("modal-title");
    this.modalCopy = byId<HTMLElement>("modal-copy");
    this.modalInput = byId<HTMLInputElement>("modal-input");
    this.modalCancel = byId<HTMLButtonElement>("modal-cancel");
    this.modalConfirm = byId<HTMLButtonElement>("modal-confirm");

    this.widthInput.value = String(this.width);
    this.buildSwatches();
    this.bindDomEvents();
    this.bindCanvasEvents();

    const observed = this.canvas.parentElement;
    if (!observed) {
      throw new Error("The drawing surface has no container.");
    }
    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
      this.requestRender();
    });
    this.resizeObserver.observe(observed);
  }

  async start(): Promise<void> {
    subscribeParticipants(this.sdk, (participants) => this.setParticipants(participants));
    const [initialParticipants, channelName] = await Promise.all([
      loadParticipants(this.sdk),
      loadChannelName(this.sdk),
    ]);
    this.setParticipants(initialParticipants);
    if (channelName) {
      this.channelLabel.textContent = `#${channelName}`;
    }
    await this.refreshBoards(true);
    this.resize();
  }

  refreshViewport(): void {
    this.resize();
    this.requestRender();
  }

  private bindDomEvents(): void {
    this.toolButtons.querySelectorAll<HTMLButtonElement>(".tool").forEach((button) => {
      button.addEventListener("click", () => {
        const tool = button.dataset.tool;
        if (tool) {
          this.setTool(tool as Tool);
        }
      });
    });

    this.widthInput.addEventListener("input", () => {
      this.width = Number(this.widthInput.value) || DEFAULT_WIDTH;
    });

    this.clearButton.addEventListener("click", () => this.openClearDialog());
    this.newBoardButton.addEventListener("click", () => this.openNewBoardDialog());
    this.refreshButton.addEventListener("click", () => {
      void this.refreshBoards(true).catch((error) => this.toast(errorMessage(error)));
    });

    this.boardSelect.addEventListener("change", () => {
      const boardId = this.boardSelect.value;
      if (boardId && boardId !== this.currentBoardId) {
        this.openBoard(boardId);
      }
    });

    this.modalCancel.addEventListener("click", () => this.closeModal());
    this.modalConfirm.addEventListener("click", () => {
      void this.submitModal();
    });
    this.modalInput.addEventListener("input", () => this.updateModalConfirm());
    this.modalInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void this.submitModal();
      }
    });
    this.modal.addEventListener("click", (event) => {
      if (event.target === this.modal) {
        this.closeModal();
      }
    });
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !this.modal.classList.contains("hidden")) {
        this.closeModal();
      }
    });
  }

  private bindCanvasEvents(): void {
    this.canvas.addEventListener("pointerdown", (event) => this.onPointerDown(event));
    this.canvas.addEventListener("pointermove", (event) => this.onPointerMove(event));
    this.canvas.addEventListener("pointerup", (event) => this.onPointerUp(event));
    this.canvas.addEventListener("pointercancel", (event) => this.onPointerCancel(event));
  }

  private buildSwatches(): void {
    for (const color of PALETTE) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "swatch";
      button.style.setProperty("--swatch", color);
      button.dataset.color = color;
      button.title = color;
      button.setAttribute("aria-label", `Colour ${color}`);
      button.addEventListener("click", () => this.setColor(color));
      this.swatches.append(button);
    }
    this.updateSwatches();
  }

  private setColor(color: string): void {
    this.color = color;
    this.updateSwatches();
  }

  private updateSwatches(): void {
    this.swatches.querySelectorAll<HTMLButtonElement>(".swatch").forEach((button) => {
      const active = button.dataset.color === this.color;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  private setTool(tool: Tool): void {
    this.tool = tool;
    this.toolButtons.querySelectorAll<HTMLButtonElement>(".tool").forEach((button) => {
      const active = button.dataset.tool === tool;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    this.canvas.style.cursor = tool === "eraser" ? "cell" : tool === "text" ? "text" : "crosshair";
    this.updateHint();
  }

  private updateHint(): void {
    const hints: Record<Tool, string> = {
      pen: "Draw with the pen.",
      line: "Drag to draw a line.",
      rect: "Drag to draw a box.",
      ellipse: "Drag to draw an oval.",
      text: "Click the board to add text.",
      eraser: "Click an element to erase it.",
    };
    this.canvasHint.textContent = hints[this.tool];
  }

  private resize(): void {
    const parent = this.canvas.parentElement;
    if (!parent) {
      return;
    }
    const rect = parent.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      this.view = null;
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    const scale = Math.min(rect.width / BOARD_WIDTH, rect.height / BOARD_HEIGHT);
    this.view = {
      cssWidth: rect.width,
      cssHeight: rect.height,
      dpr,
      scale,
      offsetX: (rect.width - BOARD_WIDTH * scale) / 2,
      offsetY: (rect.height - BOARD_HEIGHT * scale) / 2,
    };
  }

  private requestRender(): void {
    if (this.renderQueued) {
      return;
    }
    this.renderQueued = true;
    window.requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  private render(): void {
    const view = this.view;
    if (!view) {
      return;
    }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);

    ctx.save();
    ctx.translate(view.offsetX, view.offsetY);
    ctx.scale(view.scale, view.scale);

    roundedRect(ctx, 0, 0, BOARD_WIDTH, BOARD_HEIGHT, 28);
    ctx.fillStyle = "#101729";
    ctx.fill();

    ctx.save();
    roundedRect(ctx, 0, 0, BOARD_WIDTH, BOARD_HEIGHT, 28);
    ctx.clip();
    this.drawGrid(ctx);
    for (const element of this.sortedElements()) {
      drawData(ctx, element.kind, element.data);
    }
    if (this.draft) {
      drawData(ctx, this.draft.kind, this.draft.data);
    }
    ctx.restore();

    roundedRect(ctx, 0, 0, BOARD_WIDTH, BOARD_HEIGHT, 28);
    ctx.lineWidth = 2 / Math.max(view.scale, 0.01);
    ctx.strokeStyle = "rgba(120, 142, 200, 0.35)";
    ctx.stroke();
    ctx.restore();
  }

  private drawGrid(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.035)";
    ctx.lineWidth = 1;
    for (let x = 50; x < BOARD_WIDTH; x += 50) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, BOARD_HEIGHT);
      ctx.stroke();
    }
    for (let y = 50; y < BOARD_HEIGHT; y += 50) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(BOARD_WIDTH, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private sortedElements(): BoardElement[] {
    return [...this.elements.values()].sort((first, second) => {
      const byTime = (first.created_at || "").localeCompare(second.created_at || "");
      return byTime || first.id.localeCompare(second.id);
    });
  }

  private eventToPoint(event: PointerEvent): Point | null {
    const view = this.view;
    if (!view) {
      return null;
    }
    const rect = this.canvas.getBoundingClientRect();
    const cssX = event.clientX - rect.left;
    const cssY = event.clientY - rect.top;
    const x = (cssX - view.offsetX) / view.scale;
    const y = (cssY - view.offsetY) / view.scale;
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x < 0 ||
      x > BOARD_WIDTH ||
      y < 0 ||
      y > BOARD_HEIGHT
    ) {
      return null;
    }
    return { x, y };
  }

  private onPointerDown(event: PointerEvent): void {
    if (!event.isPrimary || this.draft || !this.currentBoardId) {
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    const point = this.eventToPoint(event);
    if (!point) {
      return;
    }
    if (!this.connected) {
      this.toast("The board is reconnecting. Try again in a moment.");
      return;
    }

    if (this.tool === "text") {
      event.preventDefault();
      this.openTextDialog(point);
      return;
    }
    if (this.tool === "eraser") {
      event.preventDefault();
      this.eraseAt(point);
      return;
    }

    const tool = this.tool as DrawTool;
    event.preventDefault();
    this.canvas.setPointerCapture(event.pointerId);
    const kind: Draft["kind"] = tool === "pen" ? "stroke" : tool;
    const data: ElementData =
      tool === "pen"
        ? {
            color: this.color,
            width: this.width,
            points: [point],
          }
        : {
            color: this.color,
            width: this.width,
            x1: point.x,
            y1: point.y,
            x2: point.x,
            y2: point.y,
          };
    this.draft = {
      kind,
      data,
      start: point,
      current: point,
      points: tool === "pen" ? [{ ...point }] : [],
      pointerId: event.pointerId,
    };
    this.requestRender();
  }

  private onPointerMove(event: PointerEvent): void {
    const draft = this.draft;
    if (!draft || draft.pointerId !== event.pointerId) {
      return;
    }
    const point = this.eventToPoint(event);
    if (!point) {
      return;
    }
    event.preventDefault();

    if (draft.kind === "stroke") {
      const points = draft.points;
      if (points.length >= MAX_STROKE_POINTS) {
        return;
      }
      const previous = points[points.length - 1];
      if (previous && distance(previous, point) < 1.2) {
        return;
      }
      points.push({ ...point });
      draft.data.points = points;
      draft.current = point;
    } else {
      draft.current = point;
      draft.data.x2 = point.x;
      draft.data.y2 = point.y;
    }
    this.requestRender();
  }

  private onPointerUp(event: PointerEvent): void {
    const draft = this.draft;
    if (!draft || draft.pointerId !== event.pointerId) {
      return;
    }
    if (this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId);
    }
    this.draft = null;
    event.preventDefault();

    const valid =
      draft.kind === "stroke"
        ? draft.points.length > 0
        : draft.kind === "line"
          ? distance(draft.start, draft.current) > 1.5
          : Math.abs(Number(draft.data.x2) - Number(draft.data.x1)) > 1.5 &&
            Math.abs(Number(draft.data.y2) - Number(draft.data.y1)) > 1.5;
    if (valid) {
      this.commitElement(draft.kind, draft.data);
    }
    this.requestRender();
  }

  private onPointerCancel(event: PointerEvent): void {
    const draft = this.draft;
    if (!draft || draft.pointerId !== event.pointerId) {
      return;
    }
    if (this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId);
    }
    this.draft = null;
    this.requestRender();
  }

  private commitElement(kind: ElementKind, data: ElementData): void {
    if (!this.connected) {
      this.toast("The board is reconnecting. Your change wasn't saved.");
      return;
    }
    if (this.elements.size >= MAX_ELEMENTS) {
      this.toast("This board is full. Clear some elements first.");
      return;
    }
    const now = new Date().toISOString();
    const element: BoardElement = {
      id: crypto.randomUUID(),
      kind,
      data,
      created_by: this.profile.id,
      created_at: now,
      updated_at: now,
    };
    this.elements.set(element.id, element);
    this.sendSocket({ type: "upsert", element });
    this.requestRender();
  }

  private eraseAt(point: Point): void {
    if (!this.connected) {
      this.toast("The board is reconnecting. Try again in a moment.");
      return;
    }
    const element = this.hitTest(point);
    if (!element) {
      this.toast("Nothing to erase there.");
      return;
    }
    this.deleteElements([element.id]);
  }

  private deleteElements(ids: string[]): void {
    if (ids.length === 0) {
      return;
    }
    if (!this.connected) {
      this.toast("The board is reconnecting. Try again in a moment.");
      return;
    }
    for (const id of ids) {
      this.elements.delete(id);
    }
    this.requestRender();
    this.sendDelete(ids);
  }

  private sendDelete(ids: string[]): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      for (let index = 0; index < ids.length; index += MAX_DELETE_IDS) {
        this.socket.send(
          JSON.stringify({
            type: "delete",
            ids: ids.slice(index, index + MAX_DELETE_IDS),
          }),
        );
      }
    } catch {
      this.toast("The board connection dropped while saving.");
    }
  }

  private sendSocket(message: { type: "upsert"; element: BoardElement }): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.toast("The board is reconnecting. Your change wasn't saved.");
      return;
    }
    try {
      this.socket.send(JSON.stringify(message));
    } catch {
      this.toast("The board connection dropped while saving.");
    }
  }

  private hitTest(point: Point): BoardElement | null {
    const elements = this.sortedElements();
    for (let index = elements.length - 1; index >= 0; index -= 1) {
      if (elementContains(elements[index], point, this.ctx)) {
        return elements[index];
      }
    }
    return null;
  }

  private openClearDialog(): void {
    if (this.elements.size === 0) {
      this.toast("This board is already empty.");
      return;
    }
    if (!this.connected) {
      this.toast("The board is reconnecting. Try again in a moment.");
      return;
    }
    this.openModal({
      title: "Clear this board?",
      copy: "This removes every drawing element from the board for everyone. It cannot be undone.",
      input: false,
      confirmLabel: "Clear board",
      danger: true,
      onConfirm: () => {
        const ids = [...this.elements.keys()];
        this.deleteElements(ids);
      },
    });
  }

  private openNewBoardDialog(): void {
    this.openModal({
      title: "New whiteboard",
      copy: "The board is shared with everyone in Elysian.",
      input: true,
      placeholder: "Board name",
      maxLength: 80,
      confirmLabel: "Create board",
      onConfirm: async (value) => {
        const name = value.trim();
        if (!name) {
          return;
        }
        try {
          await this.createBoard(name);
        } catch (error) {
          this.toast(errorMessage(error));
        }
      },
    });
  }

  private openTextDialog(point: Point): void {
    const size = Math.min(96, Math.max(28, this.width * 5));
    this.openModal({
      title: "Add text",
      copy: "Text size follows the width slider.",
      input: true,
      placeholder: "Write something…",
      maxLength: 2000,
      confirmLabel: "Place text",
      onConfirm: (value) => {
        const text = value.trim();
        if (!text) {
          return;
        }
        this.commitElement("text", {
          color: this.color,
          x: point.x,
          y: point.y,
          size,
          text,
        });
      },
    });
  }

  private openModal(options: ModalOptions): void {
    this.modalCallback = options.onConfirm;
    this.modalNeedsInput = options.input !== false;
    this.modalTitle.textContent = options.title;

    this.modalCopy.textContent = options.copy ?? "";
    this.modalCopy.classList.toggle("hidden", !options.copy);
    this.modalInput.classList.toggle("hidden", !this.modalNeedsInput);
    this.modalInput.value = options.initial ?? "";
    this.modalInput.placeholder = options.placeholder ?? "";
    this.modalInput.maxLength = options.maxLength ?? 80;

    this.modalConfirm.textContent = options.confirmLabel ?? "Confirm";
    this.modalConfirm.classList.toggle("danger", Boolean(options.danger));
    this.modalConfirm.classList.toggle("primary", !options.danger);
    this.modal.classList.remove("hidden");
    this.updateModalConfirm();
    if (this.modalNeedsInput) {
      this.modalInput.focus();
      this.modalInput.select();
    }
  }

  private closeModal(): void {
    this.modal.classList.add("hidden");
    this.modalCallback = null;
  }

  private updateModalConfirm(): void {
    this.modalConfirm.disabled =
      this.modalNeedsInput && this.modalInput.value.trim().length === 0;
  }

  private async submitModal(): Promise<void> {
    const callback = this.modalCallback;
    if (!callback) {
      return;
    }
    if (this.modalNeedsInput && this.modalInput.value.trim().length === 0) {
      this.modalInput.focus();
      return;
    }
    const value = this.modalInput.value;
    this.closeModal();
    try {
      await callback(value);
    } catch (error) {
      this.toast(errorMessage(error));
    }
  }

  private async refreshBoards(createIfEmpty: boolean): Promise<void> {
    let boards = await this.fetchBoards();
    if (boards.length === 0 && createIfEmpty) {
      await this.createBoard(DEFAULT_BOARD_NAME);
      return;
    }
    this.boards = boards;
    this.renderBoardOptions();
    if (boards.length === 0) {
      this.currentBoardId = null;
      this.elements.clear();
      this.closeSocket();
      this.setConnectionState("offline");
      this.requestRender();
      return;
    }
    if (!this.currentBoardId || !boards.some((board) => board.id === this.currentBoardId)) {
      this.openBoard(boards[0].id);
    } else {
      this.boardSelect.value = this.currentBoardId;
    }
  }

  private async fetchBoards(): Promise<BoardSummary[]> {
    return this.api<BoardSummary[]>("GET", "/api/whiteboards");
  }

  private renderBoardOptions(): void {
    this.boardSelect.replaceChildren();
    for (const board of this.boards) {
      const option = document.createElement("option");
      option.value = board.id;
      option.textContent = board.name;
      this.boardSelect.append(option);
    }
    if (this.currentBoardId && this.boards.some((board) => board.id === this.currentBoardId)) {
      this.boardSelect.value = this.currentBoardId;
    }
    this.boardSelect.disabled = this.boards.length === 0;
  }

  private async createBoard(name: string): Promise<void> {
    const board = await this.api<Board>("POST", "/api/whiteboards", { name });
    this.boards = await this.fetchBoards();
    this.renderBoardOptions();
    this.openBoard(board.id);
  }

  private openBoard(boardId: string): void {
    this.closeSocket();
    this.currentBoardId = boardId;
    this.boardSelect.value = boardId;
    this.elements.clear();
    this.draft = null;
    this.reconnectDelay = 1_200;
    this.setConnectionState("connecting");
    this.requestRender();
    this.connectSocket();
  }

  private connectSocket(): void {
    if (!this.currentBoardId) {
      return;
    }
    if (this.reconnectTimer !== undefined) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.closeSocket();
    this.setConnectionState("connecting");

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const boardId = encodeURIComponent(this.currentBoardId);
    const token = encodeURIComponent(this.token);
    const url = `${protocol}//${window.location.host}${this.apiBase}/api/whiteboards/${boardId}/ws?access_token=${token}`;

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.addEventListener("open", () => {
      if (this.socket !== socket) {
        return;
      }
      this.reconnectDelay = 1_200;
      this.setConnectionState("live");
    });
    socket.addEventListener("message", (event) => {
      if (this.socket !== socket) {
        return;
      }
      this.handleSocketMessage(event.data);
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      if (this.currentBoardId) {
        this.scheduleReconnect();
      } else {
        this.setConnectionState("offline");
      }
    });
    socket.addEventListener("error", () => {
      if (this.socket === socket) {
        this.setConnectionState("reconnecting");
      }
    });
  }

  private closeSocket(): void {
    if (this.reconnectTimer !== undefined) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const socket = this.socket;
    this.socket = null;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      socket.close();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== undefined || !this.currentBoardId) {
      return;
    }
    this.setConnectionState("reconnecting");
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(15_000, Math.round(this.reconnectDelay * 1.6));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connectSocket();
    }, delay);
  }

  private handleSocketMessage(raw: unknown): void {
    if (typeof raw !== "string") {
      return;
    }
    let message: ServerEvent;
    try {
      message = JSON.parse(raw) as ServerEvent;
    } catch {
      return;
    }
    switch (message.type) {
      case "snapshot":
        this.elements = new Map(
          (Array.isArray(message.elements) ? message.elements : []).map((element) => [
            element.id,
            element,
          ]),
        );
        this.requestRender();
        break;
      case "upsert":
        if (message.element?.id) {
          this.elements.set(message.element.id, message.element);
          this.requestRender();
        }
        break;
      case "delete":
        for (const id of Array.isArray(message.ids) ? message.ids : []) {
          this.elements.delete(id);
        }
        this.requestRender();
        break;
      case "board_deleted":
        this.currentBoardId = null;
        this.elements.clear();
        this.closeSocket();
        this.toast("This whiteboard was deleted.");
        void this.refreshBoards(true).catch((error) => this.toast(errorMessage(error)));
        break;
      case "error":
        this.toast(typeof message.message === "string" ? message.message : "The board rejected a change.");
        break;
      default:
        break;
    }
  }

  private get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  private setConnectionState(state: ConnectionState): void {
    this.connection.dataset.state = state;
    const labels: Record<ConnectionState, string> = {
      connecting: "Connecting",
      live: "Live",
      reconnecting: "Reconnecting",
      offline: "Offline",
    };
    this.connectionLabel.textContent = labels[state];
  }

  private setParticipants(participants: Participant[]): void {
    const unique = new Map<string, Participant>();
    for (const participant of participants) {
      unique.set(participant.id, participant);
    }
    this.participants.replaceChildren();
    for (const participant of [...unique.values()].slice(0, 6)) {
      this.participants.append(participantElement(participant));
    }
    const remaining = unique.size - 6;
    if (remaining > 0) {
      const more = document.createElement("div");
      more.className = "participant more";
      more.title = `${remaining} more`;
      more.textContent = `+${remaining}`;
      this.participants.append(more);
    }
  }

  private toast(message: string): void {
    this.toastElement.textContent = message;
    this.toastElement.classList.remove("hidden");
    if (this.toastTimer !== undefined) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastElement.classList.add("hidden");
    }, 4_000);
  }

  private async api<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.apiBase}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error(
        "The whiteboard service could not be reached. Check the Elysian API and its tunnel, then reopen the Activity.",
      );
    }

    if (!response.ok) {
      let message = `The whiteboard service returned ${response.status}.`;
      try {
        const payload = (await response.json()) as { error?: unknown };
        if (typeof payload.error === "string") {
          message = payload.error;
        }
      } catch {
        // Use the status-based fallback above.
      }
      if (response.status === 401) {
        message = "Your Elysian session has expired. Reopen the Activity and sign in again.";
      }
      throw new Error(message);
    }
    if (response.status === 204) {
      return undefined as T;
    }
    if (!response.headers.get("content-type")?.includes("application/json")) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }
}

function participantElement(participant: Participant): HTMLElement {
  const element = document.createElement("div");
  element.className = "participant";
  const name = baseName(participant);
  element.title = name;
  if (participant.avatar) {
    const image = document.createElement("img");
    const extension = participant.avatar.startsWith("a_") ? "gif" : "png";
    image.src = `https://cdn.discordapp.com/avatars/${participant.id}/${participant.avatar}.${extension}?size=64`;
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener("error", () => {
      element.textContent = name.slice(0, 1).toUpperCase() || "?";
    });
    element.append(image);
  } else {
    element.textContent = name.slice(0, 1).toUpperCase() || "?";
  }
  return element;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function drawData(ctx: CanvasRenderingContext2D, kind: ElementKind, data: ElementData): void {
  const color = colorValue(data);
  const width = Math.max(0.5, finiteNumber(data, "width") ?? 4);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  switch (kind) {
    case "stroke": {
      const points = pointsValue(data);
      if (points.length === 0) {
        break;
      }
      if (points.length === 1) {
        ctx.beginPath();
        ctx.arc(points[0].x, points[0].y, width / 2, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let index = 1; index < points.length; index += 1) {
        ctx.lineTo(points[index].x, points[index].y);
      }
      ctx.stroke();
      break;
    }
    case "line": {
      const x1 = finiteNumber(data, "x1");
      const y1 = finiteNumber(data, "y1");
      const x2 = finiteNumber(data, "x2");
      const y2 = finiteNumber(data, "y2");
      if (x1 === null || y1 === null || x2 === null || y2 === null) {
        break;
      }
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      break;
    }
    case "rect": {
      const x1 = finiteNumber(data, "x1");
      const y1 = finiteNumber(data, "y1");
      const x2 = finiteNumber(data, "x2");
      const y2 = finiteNumber(data, "y2");
      if (x1 === null || y1 === null || x2 === null || y2 === null) {
        break;
      }
      ctx.strokeRect(
        Math.min(x1, x2),
        Math.min(y1, y2),
        Math.abs(x2 - x1),
        Math.abs(y2 - y1),
      );
      break;
    }
    case "ellipse": {
      const x1 = finiteNumber(data, "x1");
      const y1 = finiteNumber(data, "y1");
      const x2 = finiteNumber(data, "x2");
      const y2 = finiteNumber(data, "y2");
      if (x1 === null || y1 === null || x2 === null || y2 === null) {
        break;
      }
      ctx.beginPath();
      ctx.ellipse(
        (x1 + x2) / 2,
        (y1 + y2) / 2,
        Math.abs(x2 - x1) / 2,
        Math.abs(y2 - y1) / 2,
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
      break;
    }
    case "text": {
      const x = finiteNumber(data, "x");
      const y = finiteNumber(data, "y");
      const size = finiteNumber(data, "size");
      const text = typeof data.text === "string" ? data.text : "";
      if (x === null || y === null || size === null || !text) {
        break;
      }
      const lineHeight = size * 1.25;
      ctx.font = `${size}px "Manrope", "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      const lines = text.split(/\r?\n/);
      lines.forEach((line, index) => {
        ctx.fillText(line, x, y + index * lineHeight);
      });
      break;
    }
    default:
      break;
  }
  ctx.restore();
}

function rectContains(
  point: Point,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  padding: number,
): boolean {
  return (
    point.x >= Math.min(x1, x2) - padding &&
    point.x <= Math.max(x1, x2) + padding &&
    point.y >= Math.min(y1, y2) - padding &&
    point.y <= Math.max(y1, y2) + padding
  );
}

function elementContains(
  element: BoardElement,
  point: Point,
  ctx: CanvasRenderingContext2D,
): boolean {
  const data = element.data;
  const width = Math.max(0.5, finiteNumber(data, "width") ?? 4);
  const padding = width / 2 + 8;
  switch (element.kind) {
    case "stroke": {
      const points = pointsValue(data);
      if (points.length === 0) {
        return false;
      }
      if (points.length === 1) {
        return distance(point, points[0]) <= padding;
      }
      for (let index = 1; index < points.length; index += 1) {
        if (distanceToSegment(point, points[index - 1], points[index]) <= padding) {
          return true;
        }
      }
      return false;
    }
    case "line": {
      const x1 = finiteNumber(data, "x1");
      const y1 = finiteNumber(data, "y1");
      const x2 = finiteNumber(data, "x2");
      const y2 = finiteNumber(data, "y2");
      if (x1 === null || y1 === null || x2 === null || y2 === null) {
        return false;
      }
      return distanceToSegment(point, { x: x1, y: y1 }, { x: x2, y: y2 }) <= padding;
    }
    case "rect": {
      const x1 = finiteNumber(data, "x1");
      const y1 = finiteNumber(data, "y1");
      const x2 = finiteNumber(data, "x2");
      const y2 = finiteNumber(data, "y2");
      if (x1 === null || y1 === null || x2 === null || y2 === null) {
        return false;
      }
      return rectContains(point, x1, y1, x2, y2, padding);
    }
    case "ellipse": {
      const x1 = finiteNumber(data, "x1");
      const y1 = finiteNumber(data, "y1");
      const x2 = finiteNumber(data, "x2");
      const y2 = finiteNumber(data, "y2");
      if (x1 === null || y1 === null || x2 === null || y2 === null) {
        return false;
      }
      const rx = Math.abs(x2 - x1) / 2 + padding;
      const ry = Math.abs(y2 - y1) / 2 + padding;
      if (rx <= 0 || ry <= 0) {
        return false;
      }
      const dx = (point.x - (x1 + x2) / 2) / rx;
      const dy = (point.y - (y1 + y2) / 2) / ry;
      return dx * dx + dy * dy <= 1;
    }
    case "text": {
      const x = finiteNumber(data, "x");
      const y = finiteNumber(data, "y");
      const size = finiteNumber(data, "size");
      const text = typeof data.text === "string" ? data.text : "";
      if (x === null || y === null || size === null || !text) {
        return false;
      }
      const lines = text.split(/\r?\n/);
      ctx.save();
      ctx.font = `${size}px "Manrope", "Segoe UI", system-ui, sans-serif`;
      const maxWidth = Math.max(
        ...lines.map((line) => ctx.measureText(line).width),
        1,
      );
      ctx.restore();
      return (
        point.x >= x - 4 &&
        point.x <= x + maxWidth + 4 &&
        point.y >= y - 4 &&
        point.y <= y + lines.length * size * 1.25 + 4
      );
    }
    default:
      return false;
  }
}
