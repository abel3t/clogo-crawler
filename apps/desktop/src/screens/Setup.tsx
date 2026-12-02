// The setup guide, for a person who knows nothing of how the app works: one step a screen, one thing to do, "Tiếp".
// Welcome → connect (paste the key) → network → the Chrome extension → what this machine will be given (and what the
// picture work still needs; optional) → done (start, open at login). Each step checks
// itself live (the service's state, every 1.5 s), so "Tiếp" lights up as soon as it is done.
import { AlertTriangle, CheckCircle2, Copy, FolderOpen, Loader2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import { Abilities } from '../Abilities.tsx';
import { type AgentState, call, loginItem } from '../api.ts';
import { ConnectForm, hubLabel } from '../ConnectForm.tsx';
import { NetworkPicker } from '../NetworkPicker.tsx';

// Set up once: then the app opens on what it does. A Chrome closed or a network down later is shown there, not here.
export const isSetUp = (state: AgentState) => !!state.agentId && state.config.setupDone;

const STEPS = ['Chào mừng', 'Kết nối', 'Mạng', 'Extension Chrome', 'Việc máy này nhận', 'Xong'] as const;

function Done({ children }: { children: ReactNode }) {
  return (
    <p className="text-success flex items-center gap-2 text-sm font-medium">
      <CheckCircle2 className="size-4" /> {children}
    </p>
  );
}

function Extension({ state }: { state: AgentState }) {
  const ext = state.extension;
  const [saved, setSaved] = useState<string | null>(ext.saved ? ext.dir : null);
  const [copied, setCopied] = useState<string | null>(null);
  const save = async () => {
    const r = await call<{ dir: string }>('POST', '/ui/extension/save');
    setSaved(r.dir);
  };
  // The folder is hidden (~/.clogo-crawler): Chrome's picker reaches it by its path.
  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(text);
  };
  const dir = saved ?? ext.dir;
  // A profile of its own, never signed in to TikTok: an account used to crawl gets banned, and the person's own profile
  // is where they are signed in. The extension refuses to open pages in a signed-in profile anyway.
  const steps: { title: ReactNode; action?: ReactNode }[] = [
    {
      title: (
        <>
          Tạo profile Chrome mới cho Clogo. <b>Không đăng nhập TikTok</b> trong profile này.
        </>
      ),
    },
    {
      title: saved ? 'Đã lưu extension' : 'Lưu extension',
      action: (
        <Button variant={saved ? 'outline' : 'default'} size="sm" onClick={save}>
          <FolderOpen /> {saved ? 'Lưu lại' : 'Lưu'}
        </Button>
      ),
    },
    {
      title: (
        <>
          Trong profile đó, mở <kbd className="bg-muted rounded px-1 text-xs">chrome://extensions</kbd>
        </>
      ),
      action: (
        <Button variant="outline" size="sm" onClick={() => copy('chrome://extensions')}>
          <Copy /> {copied === 'chrome://extensions' ? 'Đã chép' : 'Chép'}
        </Button>
      ),
    },
    { title: 'Bật Developer mode (góc phải)' },
    {
      title: (
        <>
          Load unpacked → <kbd className="bg-muted rounded px-1 text-xs">⌘ ⇧ G</kbd> → dán đường dẫn
        </>
      ),
      action: (
        <Button variant="outline" size="sm" onClick={() => copy(dir)}>
          <Copy /> {copied === dir ? 'Đã chép' : 'Chép đường dẫn'}
        </Button>
      ),
    },
  ];
  return (
    <div className="flex flex-col gap-4">
      <ol className="flex flex-col gap-3">
        {steps.map((s, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of steps.
          <li key={i} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2">
            <span className="bg-secondary grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold">
              {i + 1}
            </span>
            <span className="flex-1 text-sm">{s.title}</span>
            {s.action}
          </li>
        ))}
      </ol>
      {ext.connected && ext.loggedIn ? (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>Profile này đang đăng nhập TikTok</AlertTitle>
          <AlertDescription>
            Đăng xuất TikTok, hoặc cài extension vào profile mới. App không mở trang nào khi còn đăng nhập.
          </AlertDescription>
        </Alert>
      ) : ext.connected ? (
        <Done>Extension đang chạy</Done>
      ) : (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" /> Đang chờ extension…
        </p>
      )}
    </div>
  );
}

export function Setup({
  state,
  onChange,
  onDone,
}: {
  state: AgentState;
  onChange: (s: AgentState) => void;
  onDone: () => void;
}) {
  const [step, setStep] = useState(0);
  const [openAtLogin, setOpenAtLogin] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const networkOk = state.config.network !== 'none' && state.network.ok && !state.network.blocked;
  const ready = [true, !!state.agentId, networkOk, state.extension.connected, true, true][step] ?? true;

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      await loginItem.set(openAtLogin).catch(() => {});
      onChange(await call<AgentState>('POST', '/ui/config', { ...state.config, setupDone: true }));
      if (!state.running) onChange(await call<AgentState>('POST', '/ui/start'));
      onDone();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  };

  const content: { title: string; about?: string; body?: ReactNode }[] = [
    {
      title: 'Clogo Agent',
      about: 'Thu thập sản phẩm TikTok Shop cho Clogo.',
    },
    {
      title: 'Kết nối',
      about: 'Dán key được gửi.',
      body: state.agentId ? (
        <Done>
          Đã kết nối {hubLabel(state, state.config.hub)} · {state.config.name}
        </Done>
      ) : (
        <ConnectForm state={state} onChange={onChange} onDone={() => setStep(2)} />
      ),
    },
    { title: 'Mạng', body: <NetworkPicker state={state} onChange={onChange} /> },
    { title: 'Extension Chrome', body: <Extension state={state} /> },
    {
      title: 'Việc máy này nhận',
      about:
        'Máy nào cũng lấy được sản phẩm từ TikTok. Các việc ảnh cần thêm vài thứ, không bắt buộc, làm sau cũng được.',
      body: <Abilities state={state} onChange={onChange} />,
    },
    {
      title: 'Xong',
      about: 'App tự nhận việc. Cứ để app chạy.',
      body: (
        <div className="flex flex-col gap-3">
          <label htmlFor="login" className="flex items-center justify-between gap-4 rounded-lg border p-3">
            <span className="text-sm font-medium">Mở app khi bật máy</span>
            <Switch id="login" checked={openAtLogin} onCheckedChange={setOpenAtLogin} />
          </label>
          {error && <p className="text-destructive text-sm">{error}</p>}
        </div>
      ),
    },
  ];
  const c = content[step] ?? content[0];

  return (
    <div className="bg-muted/40 flex min-h-screen w-full items-center justify-center p-6">
      <Card className="mx-auto w-full max-w-xl">
        <CardHeader className="gap-3">
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground text-xs">
              {step + 1}/{STEPS.length}
            </span>
            <Progress value={((step + 1) / STEPS.length) * 100} className="max-w-40" />
          </div>
          <CardTitle className="text-xl">{c?.title}</CardTitle>
          {c?.about && <CardDescription>{c.about}</CardDescription>}
        </CardHeader>
        {c?.body && <CardContent>{c.body}</CardContent>}
        <CardFooter className="justify-between">
          {step > 0 ? (
            <Button variant="ghost" onClick={() => setStep(step - 1)}>
              Quay lại
            </Button>
          ) : (
            <span />
          )}
          {step < STEPS.length - 1 ? (
            <Button disabled={!ready} onClick={() => setStep(step + 1)}>
              {step === 0 ? 'Bắt đầu' : 'Tiếp'}
            </Button>
          ) : (
            <Button disabled={busy} onClick={finish}>
              {busy && <Loader2 className="animate-spin" />} Bắt đầu nhận việc
            </Button>
          )}
        </CardFooter>
      </Card>
    </div>
  );
}
