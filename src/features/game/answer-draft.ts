import type { Answers, SavedAnswers, SaveResult } from "./model";
export type DraftStatus = "saved" | "dirty" | "saving" | "error" | "conflict" | "closed";
export type DraftSnapshot = { answers: Answers; revision: number; status: DraftStatus; stopping: boolean; error: string };
export type SaveDraft = (revision: number, answers: Answers, stop: boolean) => Promise<SaveResult>;
const fingerprint = (answers: Answers) => JSON.stringify(Object.entries(answers).sort(([a],[b]) => a.localeCompare(b)));

// A serial autosave queue with optimistic concurrency. It is independent of React
// so overlapping requests, lost responses and cross-tab conflicts can be tested.
export class AnswerDraft {
  private state: DraftSnapshot;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | null = null;
  private disposed = false;
  private stopPending = false;
  private edits = 0;
  private persisted: string;
  private remote: { answers: Answers; revision: number } | null = null;
  private save: SaveDraft;
  private onClosed: () => void;
  constructor(saved: SavedAnswers | undefined, save: SaveDraft, onClosed: () => void) {
    this.save = save;
    this.onClosed = onClosed;
    this.state = { answers: saved?.answers ?? {}, revision: saved?.revision ?? 0, status: "saved", stopping: false, error: "" };
    this.persisted = fingerprint(this.state.answers);
  }
  getSnapshot = () => this.state;
  subscribe = (callback: () => void) => { this.listeners.add(callback); return () => { this.listeners.delete(callback); }; };
  private update(patch: Partial<DraftSnapshot>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(callback => callback());
  }
  change(category: string, text: string) {
    if (this.state.stopping || this.state.status === "closed" || this.disposed) return;
    this.edits++;
    this.update({ answers: { ...this.state.answers, [category]: text }, status: this.state.status === "conflict" ? "conflict" : "dirty", error: "" });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, 450);
  }
  reconcile(saved: SavedAnswers | undefined) {
    if (!saved || this.inFlight || saved.revision <= this.state.revision || this.disposed) return;
    if (fingerprint(this.state.answers) !== this.persisted) {
      this.remote = saved;
      this.update({ status: "conflict", error: "Одговорите се сменети во друг таб. Вчитај ја зачуваната верзија пред да продолжиш." });
    } else {
      this.persisted = fingerprint(saved.answers);
      this.update({ answers: saved.answers, revision: saved.revision, status: "saved", error: "" });
    }
  }
  acceptRemote = () => {
    if (!this.remote) return;
    this.persisted = fingerprint(this.remote.answers);
    this.edits++;
    this.update({ answers: this.remote.answers, revision: this.remote.revision, status: "saved", error: "" });
    this.remote = null;
  };
  async flush(stop = false) {
    clearTimeout(this.timer);
    if (stop) { this.stopPending = true; this.update({ stopping: true }); }
    while (this.inFlight) await this.inFlight;
    if (this.disposed || this.state.status === "closed" || this.state.status === "conflict") { if (stop) this.stopPending = false; this.update({ stopping: this.stopPending }); return; }
    if (!stop && fingerprint(this.state.answers) === this.persisted) { this.update({ stopping: this.stopPending, status: "saved" }); return; }
    const answers = { ...this.state.answers }, revision = this.state.revision, edits = this.edits;
    this.update({ status: "saving", stopping: this.stopPending, error: "" });
    this.inFlight = (async () => {
      try {
        const result = await this.save(revision, answers, stop);
        if (this.disposed) return;
        if (!result.ok) {
          if (result.error === "ROUND_CLOSED") { this.update({ status: "closed" }); this.onClosed(); return; }
          this.remote = { answers: result.answers ?? {}, revision: result.revision ?? revision };
          this.update({ status: "conflict", error: "Друг таб зачувал понови одговори. Вчитај ја зачуваната верзија; твојот незачуван текст останува видлив дотогаш." });
          return;
        }
        this.persisted = fingerprint(result.answers ?? answers);
        this.update({ revision: result.revision ?? revision + 1, status: stop ? "closed" : edits === this.edits ? "saved" : "dirty" });
        if (stop) this.onClosed();
      } catch {
        this.update({ status: "error", error: "Одговорите не се потврдени како зачувани. Провери ја врската и обиди се повторно пред да заврши рундата." });
      } finally { if (stop) this.stopPending = false; this.update({ stopping: this.stopPending }); }
    })();
    await this.inFlight;
    this.inFlight = null;
    if (!this.disposed && this.state.status === "dirty") this.timer = setTimeout(() => { void this.flush(); }, 450);
  }
  dispose() { this.disposed = true; clearTimeout(this.timer); this.listeners.clear(); }
}
