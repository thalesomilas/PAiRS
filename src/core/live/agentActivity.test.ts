import { describe, expect, it } from 'vitest';
import { AgentDetector, sessionLabel, type Activity } from './agentActivity';

function setup(opts: { idleMs?: number } = {}) {
  let t = 1_000_000;
  const d = new AgentDetector({ now: () => t, idleMs: opts.idleMs ?? 10_000, debounceMs: 1000 });
  const seen: Activity[] = [];
  d.onChange((a) => seen.push(a));
  const tick = (ms: number): Activity => {
    t += ms;
    return d.poll();
  };
  return { d, seen, tick };
}

const bulk = { chars: 900, lines: 30, active: false };
const key = { chars: 1, lines: 0, active: true };

describe('AgentDetector', () => {
  it('starts idle', () => {
    expect(setup().tick(0).state).toBe('idle');
  });

  it('calls steady typing in the active editor human, never agent', () => {
    const { d, tick } = setup();
    for (let i = 0; i < 40; i++) {
      d.edit(key);
      tick(150);
    }
    const a = tick(1200);
    expect(a.state).toBe('human');
    expect(a.reason).toContain('typing');
  });

  it('does not take one paste for an agent', () => {
    const { d, tick } = setup();
    d.edit({ chars: 900, lines: 30, active: true });
    tick(1000);
    expect(tick(1000).state).toBe('idle');
  });

  it('detects bulk edits to inactive files, after the debounce', () => {
    const { d, tick, seen } = setup();
    d.edit(bulk);
    d.edit(bulk);
    expect(tick(100).state).toBe('idle'); // candidate, not yet held
    const a = tick(1000);
    expect(a.state).toBe('agent');
    expect(a.reason).toContain('multi-line');
    expect(seen).toHaveLength(1);
  });

  it('detects several saves within seconds and disk changes to unopened files', () => {
    const { d, tick } = setup();
    d.save();
    tick(500);
    d.save();
    tick(500);
    d.save();
    d.disk(false);
    tick(100);
    expect(tick(1000).state).toBe('agent');
  });

  it('ignores disk changes of open files and slow saves', () => {
    const { d, tick } = setup();
    for (let i = 0; i < 6; i++) {
      d.disk(true);
      d.save();
      tick(6000);
    }
    expect(tick(1000).state).not.toBe('agent');
  });

  it('names Claude Code from the hook and keeps the agent state while a person types', () => {
    const { d, tick } = setup();
    d.hook();
    tick(100);
    const a = tick(1000);
    expect(a.state).toBe('agent');
    expect(a.source).toBe('Claude Code');
    for (let i = 0; i < 20; i++) {
      d.edit(key);
      tick(200);
    }
    expect(d.activity.state).toBe('agent');
  });

  it('uses product labels only to name the source', () => {
    const { d, tick } = setup();
    d.label('copilot', true);
    tick(5000);
    expect(tick(1000).state).toBe('idle');
    d.edit(bulk);
    d.edit(bulk);
    tick(100);
    expect(tick(1000)).toMatchObject({ state: 'agent', source: 'Copilot' });
  });

  it('goes idle after the quiet period and reports it once', () => {
    const { d, tick, seen } = setup({ idleMs: 10_000 });
    d.edit(bulk);
    d.edit(bulk);
    tick(100);
    tick(1000);
    expect(d.activity.state).toBe('agent');
    tick(7000);
    expect(d.activity.state).toBe('agent');
    tick(3000);
    expect(d.activity.state).toBe('idle');
    expect(seen.map((s) => s.state)).toEqual(['agent', 'idle']);
  });

  it('does not report flapping evidence below the debounce', () => {
    const { d, tick, seen } = setup();
    d.edit(bulk);
    d.edit(bulk);
    tick(10);
    tick(100);
    expect(seen).toHaveLength(0);
  });

  it('formats the panel header', () => {
    expect(sessionLabel({ source: 'Claude Code', files: 3, ended: false })).toBe('Agent session · Claude Code · 3 files');
    expect(sessionLabel({ source: 'Cursor', files: 1, ended: true })).toBe('Agent session finished · Cursor · 1 file');
  });

  it('keeps per-event work constant (no growth with the number of events)', () => {
    const { d } = setup();
    const t0 = performance.now();
    for (let i = 0; i < 200_000; i++) d.edit(key);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
