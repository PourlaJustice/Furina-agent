// 同机正向 OneBot v11 WebSocket。仅处理传输，不调用模型。
import { randomUUID } from 'node:crypto';

type Pending = {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class OneBotClient {
  private socket?: WebSocket;
  private stopped = true;
  private reconnect?: ReturnType<typeof setTimeout>;
  private watchdog?: ReturnType<typeof setInterval>;
  private lastFrame = 0;
  private attempts = 0;
  private pending = new Map<string, Pending>();

  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly onEvent: (event: Record<string, unknown>) => void,
    private readonly onConnectionChange: (connected: boolean) => void = () => {},
  ) {}

  start(): void {
    if (!this.stopped) return;
    if (typeof WebSocket !== 'function') throw new Error('此 Electron 未提供全局 WebSocket');
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.onConnectionChange(false);
    if (this.reconnect) clearTimeout(this.reconnect);
    if (this.watchdog) clearInterval(this.watchdog);
    const socket = this.socket;
    this.socket = undefined;
    this.failPending();
    try { socket?.close(); } catch { /* 已断开 */ }
  }

  private failPending(): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error('OneBot 连接已断开，发送结果可能未知'));
    }
    this.pending.clear();
  }

  private lost(socket: WebSocket): void {
    if (this.socket !== socket) return;
    this.onConnectionChange(false);
    this.socket = undefined;
    if (this.watchdog) clearInterval(this.watchdog);
    this.failPending();
    try { socket.close(); } catch { /* 已断开 */ }
    if (this.stopped) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempts++, 5));
    console.warn(`[QQ] WS断开；${delay / 1000}秒后重连`);
    this.reconnect = setTimeout(() => this.connect(), delay);
  }

  private connect(): void {
    if (this.stopped) return;
    const url = new URL(this.baseUrl);
    url.searchParams.set('access_token', this.token);
    // 不打印带 token 的 URL，也不打印底层握手错误对象。
    const socket = new WebSocket(url);
    this.socket = socket;
    this.lastFrame = Date.now();
    this.watchdog = setInterval(() => {
      if (Date.now() - this.lastFrame > 90_000) this.lost(socket);
    }, 15_000);
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      this.attempts = 0;
      this.lastFrame = Date.now();
      this.onConnectionChange(true);
      console.log('[QQ] WS已连接');
      void this.call('get_login_info', {}).then((value) => {
        const info = value as { user_id?: unknown };
        console.log(`[QQ] 登录身份=${String(info?.user_id ?? '未知')}`);
      }).catch(() => console.warn('[QQ] 获取登录身份失败，请检查 OneBot 网关及 QQ 在线状态'));
    });
    socket.addEventListener('message', (frame) => {
      if (this.socket !== socket) return;
      this.lastFrame = Date.now();
      if (typeof frame.data !== 'string') return;
      let message: Record<string, unknown>;
      try { message = JSON.parse(frame.data); } catch { return; }
      if (!message || typeof message !== 'object') return;
      if (typeof message.echo === 'string') {
        const request = this.pending.get(message.echo);
        if (!request) return;
        clearTimeout(request.timer);
        this.pending.delete(message.echo);
        if (message.status === 'ok' && Number(message.retcode) === 0) {
          request.resolve(message.data);
        } else {
          request.reject(new Error(`OneBot调用失败，retcode=${String(message.retcode)}`));
        }
        return;
      }
      try { this.onEvent(message); } catch {
        console.error('[QQ] 事件处理失败，请检查配置和状态目录写入权限');
      }
    });
    socket.addEventListener('error', () => this.lost(socket));
    socket.addEventListener('close', () => this.lost(socket));
  }

  call(action: string, params: Record<string, unknown>, timeoutMs = 15000): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('OneBot尚未连接'));
    }
    const echo = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error('OneBot响应超时，发送结果可能未知'));
      }, Math.min(120000, Math.max(1000, timeoutMs)));
      this.pending.set(echo, { resolve, reject, timer });
      try { socket.send(JSON.stringify({ action, params, echo })); } catch {
        clearTimeout(timer);
        this.pending.delete(echo);
        reject(new Error('OneBot发送失败，发送结果可能未知'));
      }
    });
  }
}
