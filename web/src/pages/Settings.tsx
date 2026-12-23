import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Check, Plus, Trash2, X } from 'lucide-react';
import { api, session, type Attempt, type ProviderView, type Settings } from '../api';
import { Button, Loading, Segmented, Toggle, useToast } from '../components/ui';
import { tf, LOCALES, useLocale } from '../i18n';
import { AppearanceSettings } from '../components/ThemePicker';
import { Reminders } from '../components/Reminders';
import { DownloadBackup, RestoreBackup, backupAgo } from '../components/Backup';
import { useTitle } from '../title';

const PRESETS = [
  { name: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { name: 'Groq', url: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' },
  { name: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash' },
  { name: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { name: 'Ollama', url: 'http://localhost:11434/v1', model: 'llama3.1' },
];

interface Draft {
  key: string; // stable React key
  id?: string;
  name: string;
  base_url: string;
  model: string;
  light_model: string; // optional cheaper model for light tasks (grading, re-teach, explain)
  api_key: string; // blank = keep saved key
  key_hint: string | null;
  clear_key: boolean;
  enabled: boolean;
}
type TestState = { busy: boolean; ok?: boolean; text?: string };

const toDraft = (p: ProviderView): Draft => ({
  key: p.id,
  id: p.id,
  name: p.name,
  base_url: p.base_url,
  model: p.model,
  light_model: p.light_model ?? '',
  api_key: '',
  key_hint: p.key_hint,
  clear_key: false,
  enabled: p.enabled,
});
const payload = (d: Draft[]) => d.map(({ id, name, base_url, model, light_model, api_key, clear_key, enabled }) => ({ id, name, base_url, model, light_model, api_key, clear_key, enabled }));
const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? tf('set.agoS', { n: s }) : s < 3600 ? tf('set.agoMin', { n: Math.round(s / 60) }) : tf('set.agoH', { n: Math.round(s / 3600) });
};
const isLocal = (u: string) => /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)/i.test(u);

export default function SettingsPage() {
  const { locale, setLocale, t } = useLocale();
  useTitle(t('nav.settings'));
  const toast = useToast();
  const [s, setS] = useState<Settings | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [snapshot, setSnapshot] = useState('[]');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [busy, setBusy] = useState(false);
  const [chain, setChain] = useState<{ busy: boolean; result?: { ok: boolean; served_by?: string; error?: string; attempts: Attempt[] } }>({ busy: false });

  const adopt = useCallback((r: Settings, keepOpen = false) => {
    setS(r);
    const d = r.providers.map(toDraft);
    setDrafts(d);
    setSnapshot(JSON.stringify(payload(d)));
    if (!keepOpen) setOpen(new Set(r.providers.filter((p) => !p.usable).map((p) => p.id)));
  }, []);
  useEffect(() => {
    api<Settings>('/settings').then((r) => adopt(r));
  }, [adopt]);
  // refresh health every 10 s while the page is open (without touching unsaved edits)
  useEffect(() => {
    const healthTimer = setInterval(
      () =>
        api<Settings>('/settings')
          .then((r) => setS(r))
          .catch(() => {}),
      10_000,
    );
    return () => clearInterval(healthTimer);
  }, []);

  const dirty = useMemo(() => JSON.stringify(payload(drafts)) !== snapshot, [drafts, snapshot]);
  const max = s?.max_providers ?? 3;

  const update = (key: string, patch: Partial<Draft>) => setDrafts((all) => all.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const move = (i: number, dir: -1 | 1) =>
    setDrafts((all) => {
      const next = [...all];
      [next[i], next[i + dir]] = [next[i + dir], next[i]];
      return next;
    });
  const add = () => {
    const used = new Set(drafts.map((d) => d.base_url));
    const preset = PRESETS.find((p) => !used.has(p.url)) ?? PRESETS[0];
    const key = `new-${Date.now()}`;
    setDrafts((all) => [...all, { key, name: preset.name, base_url: preset.url, model: preset.model, light_model: '', api_key: '', key_hint: null, clear_key: false, enabled: true }]);
    setOpen((o) => new Set(o).add(key));
  };

  const save = async () => {
    setBusy(true);
    try {
      const r = await api<Settings>('/settings', { method: 'PUT', body: { providers: payload(drafts) } });
      adopt(r);
      window.dispatchEvent(new Event('lumen-settings'));
      setTests({});
      setChain({ busy: false });
      toast(r.providers.length ? tf('set.savedProviders', { n: r.providers.filter((p) => p.usable).length, s: r.providers.length === 1 ? '' : 's' }) : t('set.saved'));
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const test = async (d: Draft) => {
    setTests((prev) => ({ ...prev, [d.key]: { busy: true } }));
    try {
      const r = await api<{ reply: string; ms: number }>('/settings/test', { body: { id: d.id, name: d.name, base_url: d.base_url, model: d.model, api_key: d.clear_key ? '' : d.api_key } });
      setTests((prev) => ({ ...prev, [d.key]: { busy: false, ok: true, text: tf('settings.connectedIn', { s: (r.ms / 1000).toFixed(1) }) } }));
    } catch (e) {
      setTests((prev) => ({ ...prev, [d.key]: { busy: false, ok: false, text: (e as Error).message } }));
    }
  };

  const testChain = async () => {
    setChain({ busy: true });
    try {
      const r = await api<{ ok: boolean; served_by?: string; error?: string; attempts: Attempt[] }>('/settings/test-chain', { body: {} });
      setChain({ busy: false, result: r });
      api<Settings>('/settings').then(setS);
    } catch (e) {
      setChain({ busy: false, result: { ok: false, error: (e as Error).message, attempts: [] } });
    }
  };

  if (!s) return <Loading />;
  const health = (id?: string) => s.providers.find((p) => p.id === id)?.health;

  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 pt-10 md:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="title">{t('settings.title')}</h1>
        <Button variant="ghost" size="sm" onClick={() => window.dispatchEvent(new CustomEvent('lumen:tour-start'))} data-tour-replay>
          {t('settings.replayTour')}
        </Button>
      </div>

      {session.backups && (
        <section className="mt-10" id="backup">
          <div className="flex items-center justify-between border-b border-ink pb-2">
            <h2 className="eyebrow">{t('settings.backup')}</h2>
            <span className="text-[12px] text-muted">
              {t('settings.lastBackup')} {backupAgo(s.backup?.lastBackupAt)}
            </span>
          </div>
          <div className="pt-6">
            <p className="max-w-xl text-[14px] leading-relaxed text-ink-2">
              {t('settings.backup.intro1')} <span className="font-mono text-[12.5px]">.lumen</span> {t('settings.backup.intro2')}
            </p>
            {s.backup?.dirtySince && <p className="mt-3 text-[13px] font-medium text-bad">{tf('settings.dirty.line', { ago: backupAgo(s.backup.dirtySince) })}</p>}
            <div className="mt-5 flex flex-wrap gap-2">
              <DownloadBackup variant="primary" label={t('backup.download')} />
              <RestoreBackup variant="secondary" label={t('backup.restore')} />
            </div>
            {s.backup?.autoBackup && (
              <p className="mt-3 text-[12px] text-faint" data-testid="auto-backup-status">
                {t('settings.autoBackup.pre')} {s.backup.autoBackup.keep} {t('settings.autoBackup.mid')} <span className="font-mono">{s.backup.autoBackup.dir}</span> {t('settings.autoBackup.last')}{' '}
                {backupAgo(s.backup.autoBackup.lastAt)}).
              </p>
            )}
            <p className="mt-3 text-[12px] text-faint">{t('settings.download.help')}</p>
          </div>
        </section>
      )}

      <section className="mt-14" id="language">
        <div className="border-b border-ink pb-2">
          <h2 className="eyebrow">{t('settings.language')}</h2>
        </div>
        <div className="flex max-w-xl flex-wrap items-center justify-between gap-4 pt-6">
          <p className="text-[13.5px] text-muted">{t('settings.language.help')}</p>
          <Segmented value={locale} onChange={setLocale} options={LOCALES.map((l) => ({ value: l.id, label: l.label }))} label={t('settings.language')} />
        </div>
      </section>

      <section className="mt-14" id="appearance">
        <div className="border-b border-ink pb-2">
          <h2 className="eyebrow">{t('settings.appearance')}</h2>
        </div>
        <div className="pt-6">
          <AppearanceSettings />
        </div>
      </section>

      <section className="mt-14" id="reminders">
        <div className="border-b border-ink pb-2">
          <h2 className="eyebrow">{t('settings.reminders')}</h2>
        </div>
        <div className="pt-6">
          <Reminders publicKey={s.push?.publicKey ?? null} />
        </div>
      </section>

      <DailyGoalsSection goals={s.goals ?? { newPerDay: null, practicePerDay: null }} onSaved={(g) => setS({ ...s, goals: g })} />

      <section className="mt-14" id="ai">
        <div className="flex items-center justify-between border-b border-ink pb-2">
          <h2 className="eyebrow">{t('settings.ai.providers')}</h2>
          <span className="flex items-center gap-1.5 text-[12px] text-muted">
            <span className={`size-1.5 rounded-full ${s.ai ? 'bg-good' : 'bg-faint'}`} />
            {s.ai ? `AI · ${s.llm_model}` : t('settings.offline')}
          </span>
        </div>

        <p className="max-w-2xl py-5 text-[13.5px] leading-relaxed text-ink-2">
          {tf('settings.ai.intro1', { max })} <b>{t('settings.in.order')}</b>
          {t('settings.ai.intro2')}
          {!s.ai && t('settings.ai.noprovider')}
        </p>

        {s.env_provider && drafts.length === 0 && (
          <div className="mb-4 rounded-lg border border-line bg-sunk px-4 py-3 text-[12.5px] text-ink-2">
            {t('settings.using')} <b>{s.env_provider.name}</b> · <span className="font-mono">{s.env_provider.model}</span> {t('settings.envProviderTail')}
          </div>
        )}

        {s.ollama && (
          <div className="mb-4 rounded-lg border border-line bg-sunk px-4 py-3 text-[12.5px] text-ink-2">
            {t('settings.using')} <b>Ollama</b> · <span className="font-mono">{s.ollama.model}</span> {t('settings.ollamaTail')}
          </div>
        )}

        <ol className="space-y-3">
          {drafts.map((d, i) => {
            const h = health(d.id);
            const expanded = open.has(d.key);
            const testState = tests[d.key];
            const hasKey = !!d.api_key || (!!d.key_hint && !d.clear_key) || isLocal(d.base_url);
            return (
              <li key={d.key} className={`rounded-xl border bg-surface transition ${d.enabled ? 'border-line' : 'border-dashed border-line-strong opacity-70'}`}>
                <div className="flex items-center gap-3 px-4 py-3">
                  <span
                    className={`num flex size-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-semibold ${i === 0 ? 'bg-ink text-on-ink' : 'border border-line-strong text-muted'}`}
                  >
                    {i + 1}
                  </span>
                  <button
                    className="min-w-0 flex-1 text-left"
                    onClick={() => setOpen((o) => (o.has(d.key) ? new Set([...o].filter((k) => k !== d.key)) : new Set(o).add(d.key)))}
                    aria-expanded={expanded}
                  >
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-[14px] font-medium">{d.name || t('settings.untitled')}</span>
                      <span className="text-[11.5px] uppercase tracking-[0.08em] text-faint">{t('set.role.' + i)}</span>
                    </div>
                    <div className="truncate font-mono text-[12px] text-muted">
                      {d.model}
                      {d.key_hint && !d.clear_key && !d.api_key ? ` · ${d.key_hint}` : d.api_key ? t('settings.newKey') : !isLocal(d.base_url) ? t('settings.noKey') : ''}
                    </div>
                  </button>
                  <HealthPill d={d} h={h} />
                  <div className="flex items-center">
                    <IconBtn label={t('settings.moveUp')} disabled={i === 0} onClick={() => move(i, -1)}>
                      <ArrowUp className="size-3.5" />
                    </IconBtn>
                    <IconBtn label={t('settings.moveDown')} disabled={i === drafts.length - 1} onClick={() => move(i, 1)}>
                      <ArrowDown className="size-3.5" />
                    </IconBtn>
                    <IconBtn label={t('settings.removeProvider')} onClick={() => setDrafts((all) => all.filter((x) => x.key !== d.key))}>
                      <Trash2 className="size-3.5" />
                    </IconBtn>
                  </div>
                </div>

                {expanded && (
                  <div className="space-y-4 border-t border-line px-4 pb-4 pt-4">
                    <div className="flex flex-wrap gap-1.5">
                      {PRESETS.map((p) => (
                        <button
                          key={p.name}
                          onClick={() => update(d.key, { base_url: p.url, model: p.model, name: p.name })}
                          className={`rounded-md border px-2.5 py-1 text-[12px] font-medium transition ${d.base_url === p.url ? 'border-ink bg-ink text-on-ink' : 'border-line-strong text-ink-2 hover:bg-sunk'}`}
                        >
                          {p.name}
                        </button>
                      ))}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-[1fr_1.4fr]">
                      <Field label={t('settings.name')}>
                        <input className="input" value={d.name} onChange={(e) => update(d.key, { name: e.target.value })} aria-label={tf('settings.providerNameAria', { n: i + 1 })} />
                      </Field>
                      <Field label={t('settings.model')}>
                        <input
                          className="input font-mono text-[12.5px]"
                          value={d.model}
                          onChange={(e) => update(d.key, { model: e.target.value })}
                          aria-label={tf('settings.providerModelAria', { n: i + 1 })}
                        />
                      </Field>
                    </div>
                    <Field label={t('settings.baseUrl')}>
                      <input
                        className="input font-mono text-[12.5px]"
                        value={d.base_url}
                        onChange={(e) => update(d.key, { base_url: e.target.value })}
                        placeholder="https://api.openai.com/v1"
                        aria-label={tf('settings.providerUrlAria', { n: i + 1 })}
                      />
                    </Field>
                    <Field label={t('settings.lightModel')} hint={t('settings.lightModelHint')}>
                      <input
                        className="input font-mono text-[12.5px]"
                        value={d.light_model}
                        onChange={(e) => update(d.key, { light_model: e.target.value })}
                        placeholder="e.g. gemini-3.5-flash-lite"
                        aria-label={tf('settings.providerLightAria', { n: i + 1 })}
                      />
                    </Field>
                    <Field label={t('settings.apiKey')}>
                      <input
                        className="input font-mono text-[12.5px]"
                        type="password"
                        autoComplete="off"
                        value={d.api_key}
                        onChange={(e) => update(d.key, { api_key: e.target.value, clear_key: false })}
                        placeholder={d.key_hint && !d.clear_key ? tf('set.savedHint', { hint: d.key_hint }) : isLocal(d.base_url) ? t('set.notNeededLocal') : 'sk-…'}
                        aria-label={tf('settings.providerKeyAria', { n: i + 1 })}
                      />
                      {d.key_hint && !d.clear_key && (
                        <button className="mt-1.5 text-[12px] text-muted hover:text-bad" onClick={() => update(d.key, { clear_key: true, api_key: '' })}>
                          {t('settings.removeSavedKey')}
                        </button>
                      )}
                    </Field>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
                      <Toggle checked={d.enabled} onChange={(v) => update(d.key, { enabled: v })} label={t('settings.useProvider')} />
                      <div className="ml-auto flex items-center gap-3">
                        {testState && !testState.busy && (
                          <span className={`flex max-w-[340px] items-center gap-1 text-[12px] ${testState.ok ? 'text-good' : 'text-bad'}`}>
                            {testState.ok ? <Check className="size-3.5 shrink-0" /> : <X className="size-3.5 shrink-0" />}
                            <span className="truncate" title={testState.text}>
                              {testState.text}
                            </span>
                          </span>
                        )}
                        <Button size="sm" loading={testState?.busy} disabled={!d.base_url || !d.model || !hasKey} onClick={() => test(d)}>
                          {t('settings.test')}
                        </Button>
                      </div>
                    </div>
                    {h?.lastError && !testState && (
                      <p className="text-[12px] text-muted">
                        {t('settings.lastError')} {h.lastErrorAt ? ago(h.lastErrorAt) : ''}: <span className="text-ink-2">{h.lastError}</span>
                      </p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>

        {drafts.length < max && (
          <button
            onClick={add}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong py-3.5 text-[13px] font-medium text-muted transition hover:border-faint hover:bg-surface hover:text-ink"
          >
            <Plus className="size-4" />
            {drafts.length === 0 ? t('settings.addProvider') : tf('settings.addAnotherProvider', { n: drafts.length, max })}
          </button>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <Button variant="ghost" onClick={testChain} loading={chain.busy} disabled={dirty || !s.ai}>
            {t('settings.testAll')}
          </Button>
          <div className="flex items-center gap-3">
            {dirty && <span className="text-[12px] text-muted">{t('settings.unsaved')}</span>}
            {dirty && (
              <Button variant="ghost" onClick={() => adopt(s)}>
                {t('settings.discard')}
              </Button>
            )}
            <Button variant="primary" loading={busy} disabled={!dirty} onClick={save}>
              {t('settings.saveChanges')}
            </Button>
          </div>
        </div>

        {chain.result && (
          <div className="rise mt-4 rounded-xl border border-line bg-surface p-4">
            <div className={`text-[13.5px] font-medium ${chain.result.ok ? 'text-good' : 'text-bad'}`}>
              {chain.result.ok ? tf('settings.answeredBy', { by: chain.result.served_by ?? '' }) : t('settings.everyFailed')}
            </div>
            <AttemptList attempts={chain.result.attempts} />
            {!chain.result.ok && !chain.result.attempts.length && <p className="mt-1 text-[12.5px] text-muted">{chain.result.error}</p>}
          </div>
        )}

        {s.activity.length > 0 && (
          <div className="mt-10">
            <div className="mb-2 flex items-baseline justify-between">
              <h3 className="text-[13.5px] font-medium">{t('settings.recent.requests')}</h3>
              <span className="text-[12px] text-muted">{t('settings.this.session')}</span>
            </div>
            <div className="border-t border-line">
              {s.activity.slice(0, 8).map((a, i) => {
                const failed = a.attempts.filter((x) => !x.ok);
                return (
                  <div key={i} className="flex items-baseline gap-3 border-b border-line py-2.5 text-[12.5px]">
                    <span className={`size-1.5 shrink-0 -translate-y-0.5 rounded-full ${!a.ok ? 'bg-bad' : failed.length ? 'bg-mark-strong' : 'bg-good'}`} />
                    <span className="min-w-0 flex-1 text-ink-2">
                      {a.ok ? (
                        <>
                          <b className="font-medium text-ink">{a.servedBy}</b>
                          {failed.length > 0 && (
                            <span className="text-muted">
                              {' '}
                              {t('settings.after')} {failed.map((f) => `${f.provider} (${shortErr(f.error)})`).join(', ')}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-bad">
                          {t('settings.allFailedDash')} {failed.map((f) => `${f.provider}: ${shortErr(f.error)}`).join(', ')}
                        </span>
                      )}
                    </span>
                    <span className="num shrink-0 text-faint">{ago(a.at)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {session.authRequired && (
        <section className="mt-14" id="account">
          <div className="border-b border-ink pb-2">
            <h2 className="eyebrow">{t('settings.account')}</h2>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-6">
            <p className="max-w-md text-[14px] leading-relaxed text-ink-2">{t('settings.account.body')}</p>
            <Button
              onClick={async () => {
                await fetch('/api/logout', { method: 'POST' }).catch(() => {});
                window.location.assign('/');
              }}
            >
              {t('settings.signOut')}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}

const shortErr = (e?: string) => (e ?? '').replace(/:.*$/, '');

function HealthPill({ d, h }: { d: Draft; h?: ProviderView['health'] }) {
  const { t } = useLocale();
  if (!d.enabled) return <span className="hidden text-[12px] text-faint sm:inline">{t('settings.off')}</span>;
  if (!d.id || !h) return <span className="hidden text-[12px] text-faint sm:inline">{t('settings.not.saved')}</span>;
  const recentFail = h.lastErrorAt && (!h.lastOkAt || h.lastErrorAt > h.lastOkAt);
  const [dot, text] = h.cooling
    ? ['bg-mark-strong', t('set.takingBreak')]
    : recentFail
      ? ['bg-bad', t('set.lastFailed')]
      : h.lastOkAt
        ? ['bg-good', h.last_served ? tf('set.inUse', { t: ((h.lastLatencyMs ?? 0) / 1000).toFixed(1) }) : t('set.healthy')]
        : ['bg-faint', t('set.ready')];
  return (
    <span className="hidden items-center gap-1.5 whitespace-nowrap text-[12px] text-muted sm:flex" title={h.lastError ?? undefined}>
      <span className={`size-1.5 rounded-full ${dot}`} />
      {text}
    </span>
  );
}

function AttemptList({ attempts }: { attempts: Attempt[] }) {
  return (
    <ol className="mt-2 space-y-1">
      {attempts.map((a, i) => (
        <li key={i} className="flex items-baseline gap-2 text-[12.5px]">
          <span className={`shrink-0 ${a.ok ? 'text-good' : 'text-bad'}`}>{a.ok ? '✓' : '✕'}</span>
          <span className="font-medium">{a.provider}</span>
          <span className="font-mono text-[11.5px] text-muted">{a.model}</span>
          <span className="min-w-0 flex-1 truncate text-muted" title={a.error}>
            {a.ok ? tf('settings.answeredIn', { s: (a.ms / 1000).toFixed(1) }) : a.error}
          </span>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- daily goals
type Goals = { newPerDay: number | null; practicePerDay: number | null };

function DailyGoalsSection({ goals, onSaved }: { goals: Goals; onSaved: (g: Goals) => void }) {
  const { t } = useLocale();
  const toast = useToast();
  const [newPerDay, setNewPerDay] = useState(goals.newPerDay == null ? '' : String(goals.newPerDay));
  const [practicePerDay, setPracticePerDay] = useState(goals.practicePerDay == null ? '' : String(goals.practicePerDay));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setNewPerDay(goals.newPerDay == null ? '' : String(goals.newPerDay));
    setPracticePerDay(goals.practicePerDay == null ? '' : String(goals.practicePerDay));
  }, [goals.newPerDay, goals.practicePerDay]);
  const num = (v: string): number | null => {
    if (v.trim() === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.min(500, Math.max(0, Math.round(n)));
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ goals: Goals }>('/goals', { method: 'PUT', body: { goals: { newPerDay: num(newPerDay), practicePerDay: num(practicePerDay) } } });
      onSaved(r.goals);
      toast(t('toast.daily.goals.saved'), 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : t('set.goalsFail'), 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="mt-14" id="goals">
      <div className="flex items-center justify-between border-b border-ink pb-2">
        <h2 className="eyebrow">{t('settings.daily.goals')}</h2>
        <Button size="sm" variant="primary" loading={busy} onClick={save}>
          {t('action.save')}
        </Button>
      </div>
      <p className="mt-3 text-[13px] text-faint">{t('settings.goals.help')}</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label={t('settings.newCardsPerDay')} hint={t('settings.newCardsHint')}>
          <input className="input" type="number" min={0} max={500} value={newPerDay} placeholder="Auto" onChange={(e) => setNewPerDay(e.target.value)} aria-label={t('aria.new.cards.per.day')} />
        </Field>
        <Field label={t('settings.practicePerDay')} hint={t('settings.practiceHint')}>
          <input
            className="input"
            type="number"
            min={0}
            max={500}
            value={practicePerDay}
            placeholder="Auto"
            onChange={(e) => setPracticePerDay(e.target.value)}
            aria-label={t('aria.practice.questions.per.day')}
          />
        </Field>
      </div>
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12px] text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11.5px] text-faint">{hint}</span>}
    </label>
  );
}

function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30"
    >
      {children}
    </button>
  );
}
