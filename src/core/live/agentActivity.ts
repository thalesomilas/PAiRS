/**
 * Tells whether an AI agent (Copilot agent mode, Claude Code, Cursor, Cline ...)
 * or a person is editing the code. Editor-agnostic: an adapter reports raw
 * signals, this class scores them. No model, no network.
 *
 * Cost: every signal is O(1) bookkeeping (a decayed score per evidence
 * category). Nothing is scanned per keystroke; {@link AgentDetector.poll}
 * decides the state and is meant to run on a slow timer.
 */

export type ActivityState = 'idle' | 'human' | 'agent';

export interface Activity {
  state: ActivityState;
  /** 0..1 */
  confidence: number;
  reason: string;
  /** Who the agent is, when a marker tells; empty unless the state is agent. */
  source: string;
}

export interface EditSignal {
  /** Characters inserted by one change event. */
  chars: number;
  /** Newlines in the inserted text. */
  lines: number;
  /** Whether the file is the one the person is looking at. */
  active: boolean;
}

export interface DetectorOptions {
  now?: () => number;
  /** The agent is over after this long without any evidence. */
  idleMs?: number;
  /** A new state must hold this long before it is reported. */
  debounceMs?: number;
}

type Evidence = 'bulk' | 'offscreen' | 'saves' | 'disk' | 'hook' | 'session';
const KINDS: Evidence[] = ['bulk', 'offscreen', 'saves', 'disk', 'hook', 'session'];

const REASON: Record<Evidence, string> = {
  bulk: 'large multi-line inserts in a single change',
  offscreen: 'edits to files that are not the active editor',
  saves: 'several files saved within seconds',
  disk: 'files changed on disk that are not open',
  hook: 'Claude Code PreToolUse hook fired',
  session: 'Claude Code session activity',
};

const HALF_LIFE_MS = 8000;
const AGENT_ENTER = 3;
const HUMAN_ENTER = 2;
const SAVE_WINDOW_MS = 5000;
/** An insert this big in one event is not typing. */
export const BULK_LINES = 4;
export const BULK_CHARS = 200;

/** File in `.pairs/` whose mtime the PreToolUse hook bumps on every tool call. */
export const AGENT_MARKER = 'agent-activity';

export const DEFAULT_IDLE_MS = 30_000;
export const DEFAULT_DEBOUNCE_MS = 1000;

export type AgentLabel = 'copilot' | 'cursor' | 'cline';

export class AgentDetector {
  private readonly now: () => number;
  private idleMs: number;
  private readonly debounceMs: number;
  private score: Record<Evidence, number> = { bulk: 0, offscreen: 0, saves: 0, disk: 0, hook: 0, session: 0 };
  private human = 0;
  private stamp: number;
  /** Times of the last saves, newest last. */
  private saves: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  private lastEvidence = -Infinity;
  private claude = false;
  private labels = new Set<AgentLabel>();
  private current: Activity = { state: 'idle', confidence: 1, reason: 'no recent activity', source: '' };
  private candidate: ActivityState = 'idle';
  private since: number;
  private listeners: ((a: Activity) => void)[] = [];

  constructor(opts: DetectorOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.stamp = this.since = this.now();
  }

  get activity(): Activity {
    return this.current;
  }

  setIdleMs(ms: number): void {
    this.idleMs = ms;
  }

  onChange(fn: (a: Activity) => void): void {
    this.listeners.push(fn);
  }

  /** Decay every score to now: constant work. */
  private decay(): number {
    const t = this.now();
    const dt = t - this.stamp;
    if (dt > 0) {
      const f = Math.pow(0.5, dt / HALF_LIFE_MS);
      for (const k of KINDS) this.score[k] *= f;
      this.human *= f;
      this.stamp = t;
    }
    return t;
  }

  private add(kind: Evidence, w: number): void {
    this.lastEvidence = this.decay();
    this.score[kind] += w;
  }

  /** One text change. A keystroke touches one number. */
  edit(e: EditSignal): void {
    const bulk = e.lines >= BULK_LINES || e.chars >= BULK_CHARS;
    // A product that can write for the person makes unexplained edits likelier to be its.
    const boost = this.labels.size ? 1.5 : 1;
    if (bulk) this.add('bulk', (e.active ? 1 : 2) * boost);
    else if (!e.active) this.add('offscreen', 1.5 * boost);
    else {
      this.decay();
      this.human += 0.25;
    }
  }

  /** A document was saved. Three saves within a few seconds is not a person. */
  save(): void {
    const t = this.now();
    this.saves = [this.saves[1], this.saves[2], t];
    if (t - this.saves[0] <= SAVE_WINDOW_MS) this.add('saves', 2);
  }

  /** A watcher saw a file change on disk; `open` says whether an editor has it open. */
  disk(open: boolean): void {
    if (!open) this.add('disk', 1.5);
  }

  /** PAiRS's own PreToolUse hook ran: Claude Code is calling a tool. */
  hook(): void {
    this.claude = true;
    this.add('hook', 4);
  }

  /** Claude Code session files moved. */
  claudeSession(): void {
    this.claude = true;
    this.add('session', 1);
  }

  /** An agent product is present. It names the source and sharpens bulk-edit evidence, but never decides alone. */
  label(name: AgentLabel, on: boolean): void {
    if (on) this.labels.add(name);
    else this.labels.delete(name);
  }

  private sourceName(): string {
    if (this.claude) return 'Claude Code';
    if (this.labels.has('cursor')) return 'Cursor';
    if (this.labels.has('cline')) return 'Cline';
    if (this.labels.has('copilot')) return 'Copilot';
    return 'AI agent';
  }

  /** Re-evaluate. Call on a timer of a second or two; returns the reported activity. */
  poll(): Activity {
    const t = this.decay();
    const total = KINDS.reduce((n, k) => n + this.score[k], 0);
    let want: ActivityState;
    let reason: string;
    let confidence: number;
    if (total >= AGENT_ENTER && total >= this.human) {
      want = 'agent';
      reason = REASON[KINDS.reduce((a, b) => (this.score[b] > this.score[a] ? b : a))];
      confidence = Math.min(1, total / (AGENT_ENTER * 2));
    } else if (this.current.state === 'agent' && t - this.lastEvidence < this.idleMs) {
      // A person typing beside the agent does not end it; only quiet does.
      want = 'agent';
      reason = 'agent still active';
      confidence = this.current.confidence;
    } else if (this.human >= HUMAN_ENTER) {
      want = 'human';
      reason = 'typing in the active editor';
      confidence = Math.min(1, this.human / (HUMAN_ENTER * 2));
    } else {
      want = 'idle';
      reason = 'no recent activity';
      confidence = 1;
    }
    if (want !== this.candidate) {
      this.candidate = want;
      this.since = t;
    }
    const leavingAgent = this.current.state === 'agent';
    if (want !== this.current.state && (leavingAgent || t - this.since >= this.debounceMs)) {
      this.current = { state: want, confidence, reason, source: want === 'agent' ? this.sourceName() : '' };
      this.claude = want === 'agent' ? this.claude : false;
      for (const fn of this.listeners) fn(this.current);
    } else if (want === 'agent' && want === this.current.state) {
      this.current = { state: want, confidence, reason, source: this.sourceName() };
    }
    return this.current;
  }
}

/** Header text of the panel: "Agent session · Claude Code · 3 files". */
export function sessionLabel(s: { source: string; files: number; ended: boolean }): string {
  return `${s.ended ? 'Agent session finished' : 'Agent session'} · ${s.source} · ${s.files} ${s.files === 1 ? 'file' : 'files'}`;
}
