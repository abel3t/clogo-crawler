// The network Chrome opens TikTok's pages through (agent/src/network.ts): chosen by the person, never guessed. Used by
// the setup guide and Settings.
import { CheckCircle2, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cn } from '@/lib/utils';
import { type AgentState, call, type NetworkMode } from './api.ts';

const OPTIONS: { mode: Exclude<NetworkMode, 'none'>; title: string; about: string }[] = [
  { mode: 'direct', title: 'Mạng của máy', about: 'Nên dùng: ổn định, không cần cài gì' },
  { mode: 'warp', title: 'Cloudflare WARP', about: 'TikTok đôi lúc chặn' },
  { mode: 'proxy', title: 'Proxy', about: 'http(s) hoặc socks5' },
];

export function NetworkPicker({ state, onChange }: { state: AgentState; onChange: (s: AgentState) => void }) {
  const [mode, setMode] = useState<NetworkMode>(state.config.network === 'none' ? 'direct' : state.config.network);
  const [proxyUrl, setProxyUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const net = state.network;
  const act = async (path: string, body?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await call<AgentState>('POST', path, body));
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  };
  const changed = mode !== state.config.network || (mode === 'proxy' && proxyUrl.trim() !== '');
  const working = state.config.network !== 'none' && net.ok && !net.blocked;
  // WARP only where it is installed (or already chosen); a proxy only for whoever asks for it.
  const [more, setMore] = useState(state.config.network === 'proxy');
  const shown = OPTIONS.filter(
    (o) =>
      (o.mode !== 'warp' || net.warp || state.config.network === 'warp') &&
      (o.mode !== 'proxy' || more || mode === 'proxy'),
  );
  return (
    <div className="flex flex-col gap-4">
      <RadioGroup value={mode} onValueChange={(v) => setMode(v as NetworkMode)} className="gap-2">
        {shown.map((o) => (
          <Label
            key={o.mode}
            htmlFor={`net-${o.mode}`}
            className={cn(
              'flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal',
              mode === o.mode && 'border-primary bg-primary/5',
            )}
          >
            <RadioGroupItem id={`net-${o.mode}`} value={o.mode} className="mt-0.5" />
            <span className="flex flex-col gap-1">
              <span className="font-medium">{o.title}</span>
              <span className="text-muted-foreground text-xs">{o.about}</span>
            </span>
          </Label>
        ))}
      </RadioGroup>
      {!more && mode !== 'proxy' && (
        <button
          type="button"
          onClick={() => setMore(true)}
          className="text-muted-foreground hover:text-foreground self-start text-xs underline-offset-2 hover:underline"
        >
          Dùng proxy…
        </button>
      )}
      {mode === 'proxy' && (
        <div className="flex flex-col gap-2">
          <Label htmlFor="proxy">
            Proxy{state.config.network === 'proxy' && net.label ? ` (đang dùng ${net.label})` : ''}
          </Label>
          <Input
            id="proxy"
            type="password"
            value={proxyUrl}
            onChange={(e) => setProxyUrl(e.target.value)}
            placeholder="http://user:pass@host:port hoặc socks5://host:port"
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy || !changed} onClick={() => act('/ui/network', { mode, proxyUrl })}>
          {busy && <Loader2 className="animate-spin" />} Dùng mạng này
        </Button>
        {state.config.network === 'warp' && !net.ok && (
          <Button variant="outline" disabled={busy} onClick={() => act('/ui/network/warp-start')}>
            Bật WARP
          </Button>
        )}
        {state.config.network !== 'none' && (
          <span className={cn('flex items-center gap-1 text-sm', working ? 'text-success' : 'text-muted-foreground')}>
            {working && <CheckCircle2 className="size-4" />}
            {net.why}
          </span>
        )}
      </div>
      {net.blocked && (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {net.blocked}.
            <Button size="sm" variant="outline" onClick={() => act('/ui/network/retry')}>
              Thử lại
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {error && <p className="text-destructive text-sm">{error}</p>}
    </div>
  );
}
