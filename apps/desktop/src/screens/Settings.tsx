// Settings, laid out like the system's: groups of rows, a label on the left and a small control on the right. What a
// person may want to change first (name, opening at login, network); under Advanced what they should not need to.
// Saved as soon as it changes (no secret here: the hub token is in the Keychain).
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { ChevronDown, FolderOpen, Minus, Plus } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Abilities } from '../Abilities.tsx';
import { type AgentState, type Config, call, loginItem } from '../api.ts';
import { ConnectForm, hubLabel } from '../ConnectForm.tsx';
import { KIND_LABEL, KIND_SHORT, KINDS } from '../labels.ts';
import { NetworkPicker } from '../NetworkPicker.tsx';

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="px-1 text-sm font-semibold">{title}</h3>
      <Card className="gap-0 divide-y py-0">{children}</Card>
    </section>
  );
}

function Row({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-2.5">
      <div className="flex min-w-0 flex-col">
        <span className="text-sm">{label}</span>
        {hint && <span className="text-muted-foreground truncate text-xs">{hint}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

function Stepper({
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="flex items-center rounded-md border">
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - step))}
      >
        <Minus className="size-3.5" />
      </Button>
      <span className="min-w-7 px-1 text-center text-sm tabular-nums">{value}</span>
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + step))}
      >
        <Plus className="size-3.5" />
      </Button>
    </div>
  );
}

// The system's setting, not the config's: applied at once.
function OpenAtLogin() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    loginItem.get().then(setOn, () => setOn(false));
  }, []);
  return (
    <Row label="Mở app khi bật máy">
      <Switch
        checked={!!on}
        disabled={on === null}
        onCheckedChange={async (next) => setOn(await loginItem.set(next).catch(() => !next))}
      />
    </Row>
  );
}

export function Settings({
  state,
  onChange,
  onRedoSetup,
}: {
  state: AgentState;
  onChange: (s: AgentState) => void;
  onRedoSetup: () => void;
}) {
  const [name, setName] = useState(state.config.name);
  const [changingHub, setChangingHub] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (patch: Partial<Config>) => {
    setError(null);
    try {
      onChange(await call<AgentState>('POST', '/ui/config', { ...state.config, ...patch }));
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    }
  };
  const c = state.config;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <Group title="Máy này">
        <Row label="Tên máy" hint={`${hubLabel(state, c.hub)} · bản ${state.version}`}>
          <Input
            className="h-8 w-48"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() && name !== c.name && save({ name: name.trim() })}
          />
        </Row>
        <OpenAtLogin />
      </Group>

      <section className="flex flex-col gap-2">
        <h3 className="px-1 text-sm font-semibold">Việc máy này nhận</h3>
        <Card className="p-4">
          <Abilities state={state} onChange={onChange} />
        </Card>
      </section>

      <Group title="Mạng">
        <div className="p-4">
          <NetworkPicker state={state} onChange={onChange} />
        </div>
      </Group>

      <Collapsible open={advanced} onOpenChange={setAdvanced}>
        <CollapsibleTrigger asChild>
          <button type="button" className="hover:text-foreground/80 flex items-center gap-1 px-1 text-sm font-semibold">
            Nâng cao
            <ChevronDown className={`size-3.5 transition-transform ${advanced ? 'rotate-180' : ''}`} />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-2 flex flex-col gap-6">
          <Card className="gap-0 divide-y py-0">
            {changingHub ? (
              <div className="p-4">
                <ConnectForm
                  state={state}
                  onChange={onChange}
                  pickHub
                  onDone={() => setChangingHub(false)}
                  onCancel={() => setChangingHub(false)}
                />
              </div>
            ) : (
              <Row label="Hub" hint={c.hub}>
                <Button variant="outline" size="sm" disabled={state.running} onClick={() => setChangingHub(true)}>
                  Đổi
                </Button>
              </Row>
            )}
            <Row label="Nghỉ giữa hai trang TikTok" hint="giây">
              <Stepper
                value={Math.round(c.pageGapMs / 1000)}
                min={2}
                max={60}
                onChange={(n) => save({ pageGapMs: n * 1000 })}
              />
            </Row>
            <Row label="Tối đa trang TikTok mỗi ngày" hint="Ít hơn thì an toàn hơn">
              <Stepper value={c.pagesPerDay} min={50} max={2000} step={50} onChange={(n) => save({ pagesPerDay: n })} />
            </Row>
            <Row label="Thiết lập lại" hint="Kết nối, mạng, extension">
              <Button variant="outline" size="sm" onClick={onRedoSetup}>
                Mở
              </Button>
            </Row>
          </Card>

          <Group title="Số việc cùng lúc">
            {KINDS.map((k) => (
              <Row key={k} label={KIND_SHORT[k]} hint={KIND_LABEL[k]}>
                <Stepper
                  value={c.slots[k] ?? 0}
                  min={0}
                  max={10}
                  onChange={(n) => save({ slots: { ...c.slots, [k]: n } })}
                />
              </Row>
            ))}
          </Group>

          <Group title="Thư mục">
            {(
              [
                ['Extension', c.extensionDir],
                ['Làm việc', c.workDir],
                ['Nhật ký', state.logFile],
              ] as const
            ).map(([label, path]) => (
              <Row key={label} label={label} hint={path}>
                <Button variant="ghost" size="sm" onClick={() => void revealItemInDir(path)}>
                  <FolderOpen /> Mở
                </Button>
              </Row>
            ))}
          </Group>
          <p className="text-muted-foreground px-1 text-xs">Số việc và khoảng nghỉ áp dụng khi bắt đầu lại.</p>
        </CollapsibleContent>
      </Collapsible>

      {error && <p className="text-destructive text-sm">{error}</p>}
    </div>
  );
}
