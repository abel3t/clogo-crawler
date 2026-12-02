// What this machine will be given to do, and for each kind of work what it still lacks: the setup guide's last check
// and a group in Settings. Crawling needs only the extension and a network; the picture work needs the picture part
// (downloaded here, ~1 GB), and drawing and try-on also Codex and Claude Code on paid plans (a free plan's quota runs
// out after a handful of pictures).
import { Check, CheckCircle2, CircleDashed, Download, Loader2, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';
import { type AgentState, call, type Kind } from './api.ts';
import { KIND_LABEL, KIND_SHORT } from './labels.ts';

// `download`: what the button below gets (the picture AI), as opposed to what the person sets up elsewhere.
type Need = { label: string; ok: boolean; download?: boolean };
type Work = { title: string; about: string; kinds: Kind[]; needs: Need[] };

function works(state: AgentState): Work[] {
  const ext = state.extension.connected && !state.extension.loggedIn;
  const net = state.network.ok && !state.network.blocked;
  const pics = state.pictures.state === 'ready' || state.pictures.state === 'repo';
  const silicon = state.pictures.state !== 'unsupported';
  const picture: Need = silicon
    ? { label: 'Bộ AI xử lý ảnh', ok: pics, download: true }
    : { label: 'Mac chip Apple', ok: false };
  const codex = { label: 'Codex · ChatGPT trả phí', ok: state.tools.codex.ok };
  const claude = { label: 'Claude Code trả phí', ok: state.tools.claude.ok };
  const one = (kind: Kind, needs: Need[]): Work => ({
    title: KIND_SHORT[kind],
    about: KIND_LABEL[kind],
    kinds: [kind],
    needs,
  });
  return [
    {
      title: 'Lấy sản phẩm từ TikTok',
      about: `${KIND_SHORT.search} · ${KIND_SHORT.pdp} · ${KIND_SHORT.refresh}`,
      kinds: ['search', 'pdp', 'refresh'],
      needs: [
        { label: 'Extension Chrome', ok: ext },
        { label: 'Mạng', ok: net },
      ],
    },
    one('images', [picture]),
    one('render', [picture, codex, claude]),
    one('tryon', [picture, claude]),
  ];
}

// A kind is given to this machine when its check passes and Settings has not turned it off (0 at once).
export const takenKinds = (state: AgentState) =>
  state.checks.filter((c) => c.ok && (state.config.slots[c.kind] ?? 0) > 0).map((c) => c.kind);

function NeedChip({ need }: { need: Need }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs',
        need.ok ? 'text-muted-foreground' : 'border-destructive/40 text-destructive bg-destructive/5',
      )}
    >
      {need.ok ? <Check className="size-3" /> : <X className="size-3" />}
      {need.label}
    </span>
  );
}

function PicturePart({ state, onChange }: { state: AgentState; onChange: (s: AgentState) => void }) {
  const p = state.pictures;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (path: string) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await call<AgentState>('POST', path));
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  };
  if (p.state === 'repo') return null;
  if (p.state === 'unsupported') {
    return (
      <p className="text-muted-foreground text-sm">
        Các việc ảnh chỉ chạy trên Mac chip Apple (M1 trở lên). Máy này vẫn crawl bình thường.
      </p>
    );
  }
  if (p.state === 'installing') {
    const done = p.mb ?? 0;
    const of = p.expectedMb ?? 1;
    return (
      <div className="flex flex-col gap-2 rounded-lg border p-3">
        <div className="flex items-center justify-between text-sm">
          <span className="flex items-center gap-2 font-medium">
            <Loader2 className="size-4 animate-spin" />
            {p.step === 'models' ? 'Đang tải mô hình (2/2)' : 'Đang tải thư viện (1/2)'}
          </span>
          <span className="text-muted-foreground tabular-nums">
            {done} / ~{of} MB
          </span>
        </div>
        <Progress value={Math.min(99, (done / of) * 100)} />
        <span className="text-muted-foreground text-xs">Có thể để app chạy, tải xong máy tự nhận thêm việc.</span>
      </div>
    );
  }
  if (p.state === 'ready') {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
        <span className="text-success flex items-center gap-2 text-sm font-medium">
          <CheckCircle2 className="size-4" /> Đã tải bộ AI xử lý ảnh ({((p.mb ?? 0) / 1024).toFixed(1)} GB)
        </span>
        <Button variant="ghost" size="sm" disabled={busy || state.running} onClick={() => act('/ui/pictures/remove')}>
          Gỡ
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col">
          <span className="text-sm font-medium">
            {p.state === 'outdated' ? 'Bộ AI xử lý ảnh cần tải lại' : 'Bộ AI xử lý ảnh (~1 GB)'}
          </span>
          <span className="text-muted-foreground text-xs">
            {p.state === 'outdated'
              ? 'App vừa cập nhật, cần tải lại một lần.'
              : 'Chạy trên máy, miễn phí. Tải một lần, cần cho các việc ảnh.'}
          </span>
        </div>
        <Button size="sm" disabled={busy} onClick={() => act('/ui/pictures/install')}>
          <Download /> {p.error ? 'Tải lại' : 'Tải về'}
        </Button>
      </div>
      {(p.error || error) && <p className="text-destructive text-xs break-words">Lần trước lỗi: {p.error ?? error}</p>}
    </div>
  );
}

// How to get Codex and Claude Code on a paid plan, shown only while one is missing and the picture part is there.
function Tools({ state, onChange }: { state: AgentState; onChange: (s: AgentState) => void }) {
  const [checking, setChecking] = useState(false);
  const pics = state.pictures.state === 'ready' || state.pictures.state === 'repo';
  const { codex, claude } = state.tools;
  if (!pics || (codex.ok && claude.ok)) return null;
  return (
    <Alert>
      <AlertTitle>
        Muốn nhận “{KIND_SHORT.render}” và “{KIND_SHORT.tryon}”
      </AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <ul className="flex list-disc flex-col gap-1 pl-4">
          {!codex.ok && (
            <li>
              <b>Codex</b> ({codex.why}): cài bằng{' '}
              <kbd className="bg-muted rounded px-1 text-xs">npm i -g @openai/codex</kbd>, rồi{' '}
              <kbd className="bg-muted rounded px-1 text-xs">codex login</kbd> bằng tài khoản ChatGPT Plus trở lên.
            </li>
          )}
          {!claude.ok && (
            <li>
              <b>Claude Code</b> ({claude.why}): cài bằng{' '}
              <kbd className="bg-muted rounded px-1 text-xs">npm i -g @anthropic-ai/claude-code</kbd>, rồi chạy{' '}
              <kbd className="bg-muted rounded px-1 text-xs">claude</kbd> và đăng nhập gói Pro trở lên.
            </li>
          )}
        </ul>
        <span>Gói miễn phí không đủ lượt, nên máy dùng gói Free không nhận các việc này.</span>
        <Button
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            try {
              onChange(await call<AgentState>('POST', '/ui/recheck'));
            } finally {
              setChecking(false);
            }
          }}
        >
          {checking ? <Loader2 className="animate-spin" /> : <RefreshCw />} Kiểm tra lại
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export function Abilities({ state, onChange }: { state: AgentState; onChange: (s: AgentState) => void }) {
  const taken = takenKinds(state);
  // The kinds the download alone would add: everything else they need is there, and Settings has not turned them off.
  const unlocks = works(state)
    .filter((w) => w.needs.some((n) => n.download && !n.ok) && w.needs.every((n) => n.ok || n.download))
    .flatMap((w) => w.kinds)
    .filter((k) => (state.config.slots[k] ?? 0) > 0);
  const canDownload = state.pictures.state === 'missing' || state.pictures.state === 'outdated';
  return (
    <div className="flex flex-col gap-4">
      <div className="bg-muted/50 rounded-lg px-3 py-2.5 text-sm">
        {taken.length ? (
          <>
            Máy này sẽ nhận: <b>{taken.map((k) => KIND_SHORT[k]).join(', ')}</b>
          </>
        ) : (
          <span className="text-destructive">Máy này chưa nhận được việc nào: xem các mục còn thiếu bên dưới.</span>
        )}
        {canDownload && unlocks.length > 0 && (
          <p className="text-muted-foreground mt-1 flex items-start gap-1.5">
            <Download className="mt-0.5 size-3.5 shrink-0" />
            <span>
              Bấm <b className="text-foreground">Tải về</b> ở cuối trang để nhận thêm:{' '}
              <b className="text-foreground">{unlocks.map((k) => KIND_SHORT[k]).join(', ')}</b>
            </span>
          </p>
        )}
      </div>
      <ul className="flex flex-col gap-2">
        {works(state).map((w) => {
          const on = w.kinds.some((k) => taken.includes(k));
          const off = w.kinds.every((k) => (state.config.slots[k] ?? 0) === 0);
          return (
            <li key={w.title} className="flex items-start gap-3 rounded-lg border p-3">
              {on ? (
                <CheckCircle2 className="text-success mt-0.5 size-5 shrink-0" />
              ) : (
                <CircleDashed className="text-muted-foreground mt-0.5 size-5 shrink-0" />
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex flex-col">
                  <span className={cn('text-sm font-semibold', !on && 'text-muted-foreground')}>{w.title}</span>
                  <span className="text-muted-foreground text-xs">{w.about}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {off ? (
                    <span className="text-muted-foreground text-xs">Đã tắt trong Cài đặt → Số việc cùng lúc</span>
                  ) : (
                    w.needs.map((n) => <NeedChip key={n.label} need={n} />)
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <PicturePart state={state} onChange={onChange} />
      <Tools state={state} onChange={onChange} />
    </div>
  );
}
