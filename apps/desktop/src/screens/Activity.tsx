// Activity, the home screen: what this machine is doing for Clogo, in a person's words. Whether it runs and what needs
// the person; each task it holds and where that task is (taken, fetching, working, sending); what it just did; the
// steps it takes with their counts; and the full log for whoever asks.
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { AlertTriangle, CheckCircle2, Coffee, Loader2, Pause, Play, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { type AgentState, call, type LogLine, type TaskPhase } from '../api.ts';
import { ago, FAIL_LABEL, KIND_LABEL, KIND_SHORT, KINDS, taskLabel } from '../labels.ts';

// Where a task is, in words and as a share of its way.
const PHASE: Record<'taken' | TaskPhase, { label: string; done: number }> = {
  taken: { label: 'Đã nhận', done: 10 },
  download: { label: 'Tải dữ liệu', done: 30 },
  work: { label: 'Đang xử lý', done: 55 },
  upload: { label: 'Gửi kết quả', done: 80 },
  report: { label: 'Báo xong', done: 95 },
};

function Logs({ last }: { last: number }) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const box = useRef<HTMLPreElement>(null);
  const seen = useRef(0);
  useEffect(() => {
    if (last <= seen.current) return;
    void call<{ lines: LogLine[] }>('GET', `/ui/logs?after=${seen.current}`).then((r) => {
      // Two reads can cross (React runs effects twice in development): keep each line once, by its number.
      const fresh = r.lines.filter((l) => l.seq > seen.current);
      if (!fresh.length) return;
      seen.current = fresh.at(-1)?.seq ?? seen.current;
      setLines((old) => [...old, ...fresh].slice(-400));
    });
  }, [last]);
  // Newest first, at the top: back to the top whenever new lines arrive.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on each new batch of lines.
  useEffect(() => {
    box.current?.scrollTo(0, 0);
  }, [lines]);
  return (
    <pre ref={box} className="h-full overflow-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap">
      {lines
        .toReversed()
        .map((l) => `${new Date(l.at).toLocaleTimeString('vi-VN')}  ${l.text}`)
        .join('\n')}
    </pre>
  );
}

export function Activity({ state, onChange }: { state: AgentState; onChange: (s: AgentState) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'recent' | 'log'>('recent');
  const act = async (path: '/ui/start' | '/ui/stop' | '/ui/network/retry', body?: { now: boolean }) => {
    setError(null);
    try {
      onChange(await call<AgentState>('POST', path, body));
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    }
  };
  const kinds = KINDS.filter((k) => (state.config.slots[k] ?? 0) > 0 && state.checks.find((c) => c.kind === k)?.ok);
  const waiting = state.extension.waiting;
  const loggedIn = state.extension.connected && state.extension.loggedIn;
  const browserDown =
    state.running && (state.network.blocked || !state.network.ok || !state.extension.connected || loggedIn);
  // Why no TikTok page opens, in plain words (the technical reason is in the alert's tooltip and the log).
  const netName = { none: 'Mạng', direct: 'Mạng của máy', warp: 'WARP', proxy: 'Proxy' }[state.network.mode];
  const retryIn = state.network.why.match(/thử lại sau (\d+) giây/)?.[1];
  const blockedFor = state.network.blockedUntil
    ? Math.max(1, Math.ceil((state.network.blockedUntil - Date.now()) / 60_000))
    : null;
  const browserProblem = !state.extension.connected
    ? { title: 'Chrome chưa mở', line: 'Mở Chrome (profile có extension Clogo crawler) là máy tự làm tiếp.' }
    : loggedIn
      ? {
          title: 'Profile Chrome đang đăng nhập TikTok',
          line: 'App không mở trang nào để giữ an toàn cho tài khoản. Đăng xuất TikTok trong profile này, hoặc dùng profile riêng.',
        }
      : state.network.blocked
        ? {
            title: 'TikTok chặn mạng này',
            line: `${blockedFor ? `Tự thử lại sau ${blockedFor} phút. ` : ''}Hoặc đổi mạng ở Cài đặt → Mạng (thử "Mạng của máy").`,
          }
        : {
            title: `${netName} chưa kết nối được`,
            line: retryIn ? `Tự thử lại sau ${retryIn} giây.` : 'Kiểm tra mạng, hoặc đổi ở Cài đặt → Mạng.',
          };
  const done = Object.values(state.counts).reduce((n, c) => n + (c?.done ?? 0), 0);
  const failed = Object.values(state.counts).reduce((n, c) => n + (c?.failed ?? 0), 0);

  return (
    <div className="flex h-full flex-col gap-3">
      <Card className="flex-row items-center gap-6 px-5 py-4">
        <div className="flex flex-1 items-baseline gap-6">
          <span className="text-lg font-semibold">
            {state.stopping ? 'Đang dừng' : state.running ? 'Đang làm việc' : 'Đang nghỉ'}
          </span>
          <span className="text-muted-foreground text-sm">
            <b className="text-foreground tabular-nums">{done}</b> xong
            {failed > 0 && (
              <>
                {' · '}
                <b className="text-foreground tabular-nums">{failed}</b> lỗi
              </>
            )}
            {state.running && state.startedAt ? ` · chạy ${ago(state.startedAt)}` : ''}
            {` · ${state.pace.today}/${state.pace.perDay} trang TikTok hôm nay`}
          </span>
        </div>
        {!state.running ? (
          <Button onClick={() => act('/ui/start')} disabled={!state.agentId}>
            <Play /> Bắt đầu
          </Button>
        ) : state.stopping ? (
          <Button variant="outline" onClick={() => act('/ui/stop', { now: true })}>
            Dừng ngay
          </Button>
        ) : (
          <Button variant="outline" onClick={() => act('/ui/stop', { now: false })}>
            <Pause /> Tạm dừng
          </Button>
        )}
      </Card>

      {error && <p className="text-destructive text-sm">{error}</p>}
      {waiting && (
        <Alert className="border-warning">
          <AlertTriangle className="text-warning" />
          <AlertTitle>
            {waiting.what === 'captcha_agent' ? 'Agent đang thử giải captcha' : 'Captcha cần bạn giải tay'}
          </AlertTitle>
          <AlertDescription>
            {waiting.what === 'captcha_agent'
              ? `Lần ${waiting.attempt ?? 1}/3. Không thao tác trong tab này khi agent đang thử.`
              : `Mở Chrome để giải captcha; xong thì crawler tự chạy tiếp (${ago(waiting.since)} trước).`}
          </AlertDescription>
        </Alert>
      )}
      {state.stopNote && !state.running && (
        <Alert variant="destructive">
          <XCircle />
          <AlertTitle>Máy đã tự dừng</AlertTitle>
          <AlertDescription>{state.stopNote}</AlertDescription>
        </Alert>
      )}
      {state.stopping && (
        <Alert>
          <AlertDescription>Chờ {state.tasks.length} việc làm xong, hoặc bấm Dừng ngay.</AlertDescription>
        </Alert>
      )}
      {browserDown && (
        <Alert>
          <AlertTriangle />
          <AlertTitle>{browserProblem.title}</AlertTitle>
          <AlertDescription
            title={state.network.blocked ?? state.network.why}
            className="flex flex-wrap items-center gap-2"
          >
            {browserProblem.line}
            {state.network.blocked && (
              <Button size="sm" variant="outline" onClick={() => act('/ui/network/retry')}>
                Thử lại ngay
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {state.running && !browserDown && state.pace.resting && (
        <Alert>
          <Coffee />
          <AlertTitle>Đang nghỉ mở trang TikTok</AlertTitle>
          <AlertDescription>Máy {state.pace.resting}. Nghỉ như người dùng thật để giữ an toàn.</AlertDescription>
        </Alert>
      )}

      {kinds.length > 0 && (
        <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${kinds.length}, minmax(0, 1fr))` }}>
          {kinds.map((k) => {
            const running = state.tasks.some((t) => t.kind === k);
            const c = state.counts[k];
            return (
              <div
                key={k}
                title={KIND_LABEL[k]}
                className={`bg-card flex flex-col gap-0.5 rounded-lg border px-3 py-2 ${running ? 'border-primary/60' : ''}`}
              >
                <span className="text-muted-foreground flex items-center gap-1 text-xs">
                  {KIND_SHORT[k]}
                  {running && <Loader2 className="text-primary size-3 animate-spin" />}
                </span>
                <span className="flex items-baseline gap-1.5">
                  <span className="text-lg font-semibold tabular-nums">{c?.done ?? 0}</span>
                  {c?.failed ? <span className="text-destructive text-xs">{c.failed} lỗi</span> : null}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <Card className="gap-2 px-5 py-4">
        <span className="text-sm font-semibold">Đang làm</span>
        {state.tasks.length ? (
          <ul className="flex flex-col gap-2.5">
            {state.tasks.map((t) => {
              const p = PHASE[t.phase ?? 'taken'];
              return (
                <li key={`${t.kind}${t.key}`} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1">
                  <span className="truncate text-sm">{taskLabel(t.kind, t.key)}</span>
                  <span className="text-muted-foreground flex items-center gap-1 text-xs">
                    <Loader2 className="size-3 animate-spin" /> {p.label} · {ago(t.phaseAt)}
                  </span>
                  <Progress value={p.done} className="col-span-2 h-1" />
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">{state.running ? 'Đang chờ việc…' : 'Không có việc.'}</p>
        )}
      </Card>

      <Card className="min-h-64 flex-1 gap-0 overflow-hidden py-0">
        <div className="flex items-center justify-between border-b px-4 py-2">
          <div className="bg-muted inline-flex rounded-lg p-1">
            {(['recent', 'log'] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                className={`rounded-md px-3 py-1 text-sm font-medium transition-all ${
                  view === v ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {v === 'recent' ? 'Vừa xong' : 'Nhật ký'}
              </button>
            ))}
          </div>
          {view === 'log' && (
            <Button variant="ghost" size="sm" onClick={() => void revealItemInDir(state.logFile)}>
              Mở file nhật ký
            </Button>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {view === 'log' ? (
            <Logs last={state.lastLog} />
          ) : state.recent.length ? (
            <ul className="divide-y px-4">
              {state.recent.map((e) => {
                const ok = e.type === 'done' && e.accepted;
                return (
                  <li key={`${e.kind}${e.key}${e.at}`} className="flex items-center gap-2 py-2 text-sm">
                    {ok ? (
                      <CheckCircle2 className="text-success size-4 shrink-0" />
                    ) : (
                      <XCircle className="text-muted-foreground size-4 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {taskLabel(e.kind, e.key)}
                      {e.type === 'fail' && (
                        <span className="text-muted-foreground"> · {FAIL_LABEL[e.reason] ?? e.reason}</span>
                      )}
                      {e.type === 'done' && !e.accepted && (
                        <span className="text-muted-foreground"> · máy khác đã làm</span>
                      )}
                    </span>
                    <span className="text-muted-foreground shrink-0 text-xs">{ago(e.at)} trước</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-muted-foreground p-4 text-sm">Chưa có.</p>
          )}
        </div>
      </Card>
    </div>
  );
}
