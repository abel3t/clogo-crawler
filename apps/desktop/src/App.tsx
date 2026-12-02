// The agent's window. A machine not set up yet gets the setup guide, full screen, one step at a time; once set up,
// Activity (what it does) and Settings, over the agent service's state.

import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { type AgentState, restartService, useAgentState } from './api.ts';
import { Activity } from './screens/Activity.tsx';
import { Settings } from './screens/Settings.tsx';
import { isSetUp, Setup } from './screens/Setup.tsx';

type Screen = 'activity' | 'settings';

// A macOS notification when the crawl waits for the person (a captcha, a TikTok sign-in), once per wait: the window is
// often behind Chrome, where the captcha is.
function useNeedsYou(waiting: AgentState['extension']['waiting'] | undefined) {
  const told = useRef<number | null>(null);
  useEffect(() => {
    if (!waiting || told.current === waiting.since) return;
    told.current = waiting.since;
    void (async () => {
      const allowed = (await isPermissionGranted()) || (await requestPermission()) === 'granted';
      if (!allowed) return;
      sendNotification({
        title: 'TikTok đang hỏi captcha',
        body: 'Mở Chrome (profile đang cài extension Clogo crawler) để làm tiếp; xong thì app tự chạy lại.',
      });
    })();
  }, [waiting]);
}

// Where the machine is, as a dot and a word: green while it works (pulsing), amber when it needs the person.
function Status({ state }: { state: AgentState }) {
  const [dot, label] = state.extension.waiting
    ? ['bg-warning', 'Cần bạn']
    : state.stopping
      ? ['bg-muted-foreground', 'Đang dừng']
      : state.running
        ? ['bg-success', 'Đang làm việc']
        : ['bg-muted-foreground/50', 'Đang nghỉ'];
  return (
    <span className="flex items-center gap-2 text-sm">
      <span className="relative flex size-2.5">
        {state.running && !state.stopping && (
          <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-60 ${dot}`} />
        )}
        <span className={`relative inline-flex size-2.5 rounded-full ${dot}`} />
      </span>
      {label}
    </span>
  );
}

// The app runs its service with the machine's own Node (it does not carry one): without it, or with one too old, the
// first thing the person sees is how to install it.
function NodeNeeded({ error }: { error: string }) {
  const [checking, setChecking] = useState(false);
  const old = error.startsWith('NODE_OLD:') ? error.slice('NODE_OLD:'.length) : null;
  return (
    <Card className="w-full max-w-md gap-4 p-6 text-left">
      <div className="flex flex-col gap-1">
        <span className="font-semibold">{old ? 'Cần cập nhật Node.js' : 'Cần cài Node.js'}</span>
        <span className="text-muted-foreground text-sm">
          {old ? `Máy đang có Node ${old}, cần bản 22 trở lên.` : 'App cần Node.js để chạy.'}
        </span>
      </div>
      <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
        <li>Tải bản LTS cho macOS và cài như app bình thường.</li>
        <li>Cài xong, bấm Kiểm tra lại.</li>
      </ol>
      <div className="flex gap-2">
        <Button onClick={() => void openUrl('https://nodejs.org/en/download')}>Tải Node.js</Button>
        <Button
          variant="outline"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            await restartService().finally(() => setChecking(false));
          }}
        >
          {checking && <Loader2 className="animate-spin" />} Kiểm tra lại
        </Button>
      </div>
    </Card>
  );
}

export function App() {
  const { state, error, refresh } = useAgentState();
  useNeedsYou(state?.extension.waiting);
  const [screen, setScreen] = useState<Screen>('activity');
  // Opened from Settings ("Làm lại phần thiết lập"); otherwise shown until the machine is set up.
  const [redoSetup, setRedoSetup] = useState(false);

  if (!state) {
    return (
      <div className="grid h-screen place-items-center p-8">
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <h1 className="text-lg font-semibold">Clogo Agent</h1>
          {error?.startsWith('NODE_') ? (
            <NodeNeeded error={error} />
          ) : error ? (
            <>
              <p className="text-muted-foreground text-sm">Chưa khởi động được phần chạy nền: {error}</p>
              <Button variant="outline" onClick={() => void restartService()}>
                Thử lại
              </Button>
            </>
          ) : (
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" /> Đang khởi động…
            </p>
          )}
        </div>
      </div>
    );
  }

  if (redoSetup || !isSetUp(state)) {
    return (
      <Setup
        state={state}
        onChange={refresh}
        onDone={() => {
          setRedoSetup(false);
          setScreen('activity');
        }}
      />
    );
  }

  const tab = (id: Screen, label: string) => (
    <button
      type="button"
      onClick={() => setScreen(id)}
      className={cn(
        'rounded-md px-3 py-1 text-sm font-medium transition-all',
        screen === id ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="flex h-screen flex-col">
      <header className="bg-card border-b">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-6 px-5">
          <div className="flex items-center gap-2.5">
            <div className="bg-primary text-primary-foreground grid size-8 place-items-center rounded-lg text-sm font-bold">
              C
            </div>
            <div className="flex flex-col leading-tight">
              <span className="text-sm font-semibold">Clogo Agent</span>
              <span className="text-muted-foreground text-xs">{state.config.name}</span>
            </div>
          </div>
          <nav className="bg-muted inline-flex rounded-lg p-1">
            {tab('activity', 'Hoạt động')}
            {tab('settings', 'Cài đặt')}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            {error && <span className="text-destructive text-xs">Mất kết nối với phần chạy nền</span>}
            <Status state={state} />
          </div>
        </div>
      </header>
      <main className="flex-1 overflow-auto">
        <div className={cn('mx-auto max-w-5xl p-5', screen === 'activity' && 'h-full')}>
          {screen === 'activity' && <Activity state={state} onChange={refresh} />}
          {screen === 'settings' && (
            <Settings state={state} onChange={refresh} onRedoSetup={() => setRedoSetup(true)} />
          )}
        </div>
      </main>
    </div>
  );
}
