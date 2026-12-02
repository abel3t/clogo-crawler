// Connecting this machine to a hub: the key a person was sent, and the machine's name. The hub is the default one
// (DEFAULT_HUB in apps/agent/src/config.ts) unless they pick another, which only Settings → Advanced offers.
import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { type AgentState, call } from './api.ts';

const HUB_LABEL: Record<string, string> = {
  production: 'Clogo',
  staging: 'Clogo (thử nghiệm)',
  local: 'Hub trên máy này (dev)',
};

// A hub as people read it: its name for the known ones, its address otherwise.
export function hubLabel(state: AgentState, url: string | null) {
  const name = Object.entries(state.hubs).find(([, u]) => u === url)?.[0];
  return name ? (HUB_LABEL[name] ?? name) : (url ?? 'chưa có');
}

export function ConnectForm({
  state,
  onChange,
  pickHub,
  onDone,
  onCancel,
}: {
  state: AgentState;
  onChange: (s: AgentState) => void;
  // Offer a choice of hub (Settings → Advanced); otherwise the default one.
  pickHub?: boolean;
  onDone?: () => void;
  onCancel?: () => void;
}) {
  const known = Object.entries(state.hubs);
  const named = (url: string | null) => known.find(([, u]) => u === url)?.[0];
  const start = pickHub ? (state.config.hub ?? state.defaultHub) : state.defaultHub;
  const [pick, setPick] = useState(named(start) ?? 'other');
  const [other, setOther] = useState(named(start) ? '' : start);
  const [key, setKey] = useState('');
  const [name, setName] = useState(state.config.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hub = pick === 'other' ? other.trim() : (state.hubs[pick] ?? '');
  // A hub this machine connected to before needs no key again.
  const needsKey = !pickHub || hub !== state.config.hub;

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      onChange(await call<AgentState>('POST', '/ui/connect', { hub, name, key }));
      setKey('');
      onDone?.();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {pickHub && (
        <div className="flex flex-col gap-2">
          <Label htmlFor="hub">Hub</Label>
          <select
            id="hub"
            value={pick}
            onChange={(e) => setPick(e.target.value)}
            className="border-input bg-background h-9 rounded-md border px-3 text-sm"
          >
            {known.map(([n]) => (
              <option key={n} value={n}>
                {HUB_LABEL[n] ?? n}
              </option>
            ))}
            <option value="other">Địa chỉ khác…</option>
          </select>
          {pick === 'other' && (
            <Input value={other} onChange={(e) => setOther(e.target.value)} placeholder="https://…" />
          )}
        </div>
      )}
      <div className="flex flex-col gap-2">
        <Label htmlFor="key">Key kết nối</Label>
        <Input
          id="key"
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={needsKey ? 'Dán key' : 'Để trống nếu đã từng kết nối hub này'}
          autoComplete="off"
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="name">Tên máy</Label>
        <Input id="name" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      {error && <p className="text-destructive text-sm">{error}</p>}
      {state.stopNote && !state.agentId && <p className="text-destructive text-sm">{state.stopNote}</p>}
      {state.running && <p className="text-muted-foreground text-sm">Tạm dừng trước khi đổi hub.</p>}
      <div className="flex gap-2">
        <Button onClick={connect} disabled={busy || state.running || !hub || !name.trim() || (needsKey && !key.trim())}>
          {busy && <Loader2 className="animate-spin" />} Kết nối
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Huỷ
          </Button>
        )}
      </div>
    </div>
  );
}
