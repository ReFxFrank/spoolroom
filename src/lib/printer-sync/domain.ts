/**
 * Printer sync domain wiring (server-only): the one place where parser events reach the database.
 *
 * Every report from the worker (addReportListener) goes through the parser (state.ts) and the
 * resulting events are applied here, each in its own savepoint so one bad event can't block the
 * others or crash the worker:
 * - TrayInserted / TrayChanged / TraySettled / RemainChanged: store the slot reading; a settled tray
 *   is linked, claimed, kept or asked about (claims.ts).
 * - TrayRemoved: the spool leaves the slot (claims.ts).
 * - PrintStarted / ActiveTrayChanged / PrintEnded: the print's start snapshot, active-tray timeline
 *   and end (usage.ts); a FINISH / FAILED end arms the bounded cloud task lookup (tasks.ts).
 *   PrintProgress hands a task id that only arrived after PREPARE to the running job and keeps its
 *   highest progress current (the run-out check reads it).
 * - Run-out warning (the owner's decision 2026-12-13): a PrintStarted arms at most 3 Bambu Cloud task
 *   lookups for the running print's planned grams per slot (runout-plan.ts: 20 s, 60 s and 120 s
 *   after the start, once per print, only prints after the feature's baseline); a restart resumes the
 *   tries left. The warning itself is decided by the alerts runner (src/lib/print-notify), DB only.
 * - A changed AMS remain of a linked RFID spool may set its cross-check baseline, and once the
 *   report's events are applied (so a print that starts, or switches to a tray, in the same frame
 *   already holds that slot back) SPOOLROOM follows the AMS reading of linked RFID spools
 *   (ams-follow.ts), except in the slots a running or unbooked print uses; the active and target tray
 *   the printer reports right now count as used while it prints. The first report from a
 *   printer after a start, and then at most once a minute, also checks every RFID slot it reported,
 *   so spools linked before a fix (or a print that went to review) catch up without a new reading.
 * - A printer reporting AMS units SPOOLROOM doesn't have opens the setup prompt ("ask once").
 * - NozzleReported: the installed nozzle's size / type is stored (src/lib/accessories/nozzle.ts);
 *   when it disagrees with the hotend SPOOLROOM has on that printer, the Printers screen asks which
 *   hotend is installed. Nothing is installed or changed automatically.
 * - SPOOLROOM may have missed part of a running print (the first report after a server start, after
 *   an MQTT reconnect, after the printer came back online, or after TRACKING_GAP_MS without a report):
 *   before that report's events, the printer's running job is marked as not seen from its start
 *   (usage.ts markTrackingGap), so its booking lets any anchor after the start win.
 *
 * The parser state is kept per printer and saved to printer_sync_state (after any frame with events,
 * else at most once a minute) so a print running across a restart still ends and books correctly.
 * An MQTT (re)connect (sync log "connect") marks every printer's picture as possibly stale until its
 * next full frame (events then say "catch_up").
 *
 * registerPrinterSyncDomain() is called once from src/instrumentation.ts before the worker starts.
 */
import "server-only";
import { eq } from "drizzle-orm";
import { printerSyncState } from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import { describeUnexpectedError } from "@/lib/inventory/errors";
import { findTray, PrinterStateStore, type ApplyResult, type PrinterEvent, type PrinterState } from "./state";
import {
  getTrayReading,
  handleSettledTray,
  handleTrayRemoved,
  slotLabel,
  syncPrinterSetupPrompt,
  upsertTrayReading,
  type DetectedUnit,
  type SlotOutcome,
  type TrayReading,
  type TrayReadingInput,
} from "./claims";
import { captureAmsBaseline, followAmsForPrinter, followAmsForReading, type LiveTrays } from "./ams-follow";
import { emitPrinterSyncChange, subscribePrinterSync } from "./status";
import { appendSyncLog } from "./store";
import { lookupPrintTask, type LookupDeps, type LookupOutcome } from "./tasks";
import { adoptTaskId, listJobsAwaitingTask, markTrackingGap, recordActiveTray, recordPrintEnded, recordPrintStarted, recordProgress, requeuePrintLookup } from "./usage";
import { listPendingPlanJobs, lookupRunningPlan, nextPlanLookupAt, runoutBaseline, type PlanLookupOutcome } from "./runout-plan";
import { addReportListener } from "./worker";
import { recordNozzleReport } from "@/lib/accessories/nozzle";

/** Parser state is saved at least this often per printer while reports arrive. */
export const STATE_SAVE_INTERVAL_MS = 60_000;
/** Every RFID slot of a printer is checked against the AMS at most this often (and on its first report). */
export const AMS_SWEEP_INTERVAL_MS = 60_000;
/** A running print not heard from for this long may have used a tray SPOOLROOM didn't see. */
export const TRACKING_GAP_MS = 5 * 60_000;
/** Pending cloud lookups resume no sooner than this after a start. */
export const RESUME_MIN_DELAY_MS = 20_000;

/** A timer handle (setTimeout's, or a test fake). */
export type Timer = object;

export interface DomainConfig {
  getDb?: () => DbLike;
  now?: () => number;
  /** Cloud client / env / clock for the task lookups (tests pass a fake). */
  lookupDeps?: LookupDeps;
  setTimer?: (fn: () => void, ms: number) => Timer;
  clearTimer?: (t: Timer) => void;
}

export interface ReportOutcome {
  events: PrinterEvent[];
  slots: SlotOutcome[];
  /** Spools whose remaining followed the AMS reading in this report. */
  amsFollowed: number[];
  /** Jobs whose cloud lookup was armed by this report. */
  lookups: number[];
  /** Running jobs whose run-out plan lookups may be armed (started in this report). */
  planLookups: number[];
}

export class PrinterSyncDomain {
  readonly store = new PrinterStateStore();
  private readonly restored = new Set<string>();
  private readonly lastSaved = new Map<string, number>();
  private readonly lastSweep = new Map<string, number>();
  private readonly unitSignature = new Map<string, string>();
  /** Printers whose next report may follow a stretch SPOOLROOM didn't see (start, reconnect). */
  private readonly trackingGap = new Set<string>();
  private readonly timers = new Map<number, Timer>();
  private readonly inflight = new Map<number, Promise<LookupOutcome>>();
  /** Run-out plan lookups (runout-plan.ts), per running job. */
  private readonly planTimers = new Map<number, Timer>();
  private readonly planInflight = new Map<number, Promise<PlanLookupOutcome>>();
  private stopped = false;

  constructor(private readonly config: DomainConfig = {}) {}

  private db(): DbLike {
    if (!this.config.getDb) throw new Error("PrinterSyncDomain needs getDb");
    return this.config.getDb();
  }

  private now(): number {
    return (this.config.now ?? Date.now)();
  }

  // -------------------------------------------------------------------------
  // Reports
  // -------------------------------------------------------------------------

  /** Parses one report, applies its events to the DB and arms cloud lookups. Never throws. */
  handleReport(serial: string, payload: unknown, receivedAt: number): ReportOutcome {
    const out: ReportOutcome = { events: [], slots: [], amsFollowed: [], lookups: [], planLookups: [] };
    const readings: TrayReading[] = [];
    let db: DbLike;
    let result: ApplyResult;
    let gap: boolean;
    try {
      db = this.db();
      this.ensureRestored(db, serial);
      const lastAt = this.store.get(serial)?.lastMessageAt ?? null;
      result = this.store.apply(serial, payload, receivedAt);
      gap =
        this.trackingGap.delete(serial) ||
        (lastAt !== null && receivedAt - lastAt > TRACKING_GAP_MS) ||
        result.events.some((e) => e.type === "PrinterOnlineChanged" && e.online);
    } catch (e) {
      console.error(`[printer-sync] report parsing failed: ${describeUnexpectedError(e)}`);
      return out;
    }
    out.events = result.events;
    const state = result.state;
    try {
      db.transaction((tx) => {
        if (gap) {
          try {
            tx.transaction((sp) => markTrackingGap(sp, serial));
          } catch (e) {
            console.error(`[printer-sync] tracking gap not recorded: ${describeUnexpectedError(e)}`);
          }
        }
        for (const ev of result.events) {
          try {
            tx.transaction((sp) => this.applyEvent(sp, state, ev, out, readings));
          } catch (e) {
            console.error(`[printer-sync] ${ev.type} for a printer not applied: ${describeUnexpectedError(e)}`);
          }
        }
        if (result.report.kind === "status") {
          try {
            tx.transaction((sp) => this.checkSetup(sp, state, receivedAt));
          } catch (e) {
            console.error(`[printer-sync] printer setup check failed: ${describeUnexpectedError(e)}`);
          }
        }
        try {
          const live: LiveTrays = { serial, activeTray: state.activeTray, targetTray: state.targetTray };
          tx.transaction((sp) => this.followAms(sp, serial, readings, receivedAt, out, live));
        } catch (e) {
          console.error(`[printer-sync] AMS follow failed: ${describeUnexpectedError(e)}`);
        }
      });
    } catch (e) {
      console.error(`[printer-sync] report not applied: ${describeUnexpectedError(e)}`);
    }
    this.maybeSave(db, state, receivedAt, result.events.length > 0);
    for (const jobId of out.lookups) this.scheduleLookup(jobId, this.lookupDelay(db, jobId));
    for (const jobId of out.planLookups) this.armPlanLookup(jobId);
    if (out.events.length) emitPrinterSyncChange({ type: "log", serial, kind: "domain", at: receivedAt });
    return out;
  }

  private applyEvent(db: DbLike, state: PrinterState, ev: PrinterEvent, out: ReportOutcome, readings: TrayReading[]): void {
    switch (ev.type) {
      case "TrayInserted":
      case "TrayChanged":
      case "TraySettled":
      case "RemainChanged": {
        const tray = findTray(state, ev.slot);
        if (!tray) return;
        const input: TrayReadingInput = { ...tray, settled: ev.settled };
        const prev = getTrayReading(db, ev.serial, ev.slot);
        const reading = upsertTrayReading(db, ev.serial, input, ev.at);
        captureAmsBaseline(db, prev, reading, ev.at);
        if (reading.trayUuid) readings.push(reading);
        if (ev.type !== "RemainChanged" && ev.settled && tray.occupied === true) {
          const outcome = handleSettledTray(db, ev.serial, reading, ev.at);
          out.slots.push(outcome);
          this.logOutcome(db, ev.serial, ev.slot, outcome, ev.at);
        }
        return;
      }
      case "TrayRemoved": {
        const tray = findTray(state, ev.slot);
        upsertTrayReading(
          db,
          ev.serial,
          { ...(tray ?? { ...ev.previous, slot: ev.slot, remainPct: null, remainG: null, weightG: null }), occupied: false, settled: false } as TrayReadingInput,
          ev.at,
        );
        const moved = handleTrayRemoved(db, ev.serial, ev.slot, ev.at);
        if (moved.length) this.log(db, ev.serial, `${slotLabel(ev.slot)}: ${moved.map((s) => s.code).join(", ")} left the slot`, ev.at);
        return;
      }
      case "PrintStarted":
        out.planLookups.push(recordPrintStarted(db, ev).id);
        return;
      case "PrintProgress":
        // A task id that only arrives after PREPARE belongs to the job already running.
        adoptTaskId(db, ev.serial, ev.taskId, null);
        recordProgress(db, ev.serial, ev.percent);
        return;
      case "ActiveTrayChanged":
        recordActiveTray(db, ev.serial, ev.to, state.print.percent, ev.at);
        return;
      case "NozzleReported":
        recordNozzleReport(db, { serial: ev.serial, extruder: ev.nozzle, diameterMm: ev.diameterMm, rawType: ev.nozzleType, at: ev.at });
        return;
      case "PrintEnded": {
        const r = recordPrintEnded(db, ev);
        if (r.lookup) out.lookups.push(r.job.id);
        return;
      }
      default:
        return;
    }
  }

  /**
   * After a report's events: linked RFID spools whose tray changed follow the AMS reading; on the
   * printer's first report since start (then at most once a minute) every RFID slot it reported is
   * checked too. The rules (tolerance, slots a pending print uses, a person's weigh-in wins) are in
   * ams-follow.ts.
   */
  private followAms(db: DbLike, serial: string, readings: readonly TrayReading[], at: number, out: ReportOutcome, live: LiveTrays): void {
    const done = new Set<number>();
    for (const r of readings) {
      const latest = getTrayReading(db, serial, { unit: r.unitIndex, tray: r.trayIndex });
      const ev = latest ? followAmsForReading(db, latest, at, live) : null;
      if (ev && !done.has(ev.spoolId)) {
        done.add(ev.spoolId);
        out.amsFollowed.push(ev.spoolId);
        this.log(db, serial, `${slotLabel({ unit: r.unitIndex, tray: r.trayIndex })}: remaining follows the AMS reading`, at);
      }
    }
    const last = this.lastSweep.get(serial);
    if (last !== undefined && at - last < AMS_SWEEP_INTERVAL_MS) return;
    this.lastSweep.set(serial, at);
    const swept = followAmsForPrinter(db, serial, at, live);
    for (const id of swept) if (!done.has(id)) out.amsFollowed.push(id);
    if (swept.length) this.log(db, serial, `${swept.length} RFID spool${swept.length === 1 ? "" : "s"}: remaining follows the AMS reading`, at);
  }

  private checkSetup(db: DbLike, state: PrinterState, at: number): void {
    if (!state.units.length) return;
    const units: DetectedUnit[] = state.units.map((u) => ({ unit: u.unit, kind: u.kind, trayCount: u.trayCount }));
    const sig = JSON.stringify(units);
    if (this.unitSignature.get(state.serial) === sig) return;
    syncPrinterSetupPrompt(db, state.serial, units, at);
    this.unitSignature.set(state.serial, sig);
  }

  private logOutcome(db: DbLike, serial: string, slot: { unit: number; tray: number }, o: SlotOutcome, at: number): void {
    const label = slotLabel(slot);
    if (o.kind === "claim_prompt") this.log(db, serial, `${label}: unknown RFID spool, asking which spool it is`, at);
    else if (o.kind === "assign_prompt") this.log(db, serial, `${label}: spool without RFID, asking which spool it is`, at);
    else if (o.kind === "auto_linked") this.log(db, serial, `${label}: linked RFID spool moved into the slot`, at);
    else if (o.kind === "restored") this.log(db, serial, `${label}: the same spool without RFID went back in`, at);
  }

  private log(db: DbLike, serial: string, detail: string, at: number): void {
    try {
      appendSyncLog(db, { at, kind: "tray_change", serial, detail });
    } catch {
      // never break the domain over a log line
    }
  }

  // -------------------------------------------------------------------------
  // State persistence and connection resets
  // -------------------------------------------------------------------------

  private ensureRestored(db: DbLike, serial: string): void {
    if (this.restored.has(serial)) return;
    this.restored.add(serial);
    // The first report in this process: the server was down (or never listened) before it.
    this.trackingGap.add(serial);
    const row = db.select().from(printerSyncState).where(eq(printerSyncState.serial, serial)).get();
    if (!row) return;
    try {
      this.store.restore(serial, JSON.parse(row.state));
    } catch {
      // unreadable state starts fresh
    }
  }

  private maybeSave(db: DbLike, state: PrinterState, at: number, force: boolean): void {
    const last = this.lastSaved.get(state.serial) ?? 0;
    if (!force && at - last < STATE_SAVE_INTERVAL_MS) return;
    try {
      const json = JSON.stringify(state);
      db.insert(printerSyncState)
        .values({ serial: state.serial, state: json, savedAt: at })
        .onConflictDoUpdate({ target: printerSyncState.serial, set: { state: json, savedAt: at } })
        .run();
      this.lastSaved.set(state.serial, at);
    } catch (e) {
      console.error(`[printer-sync] printer state not saved: ${describeUnexpectedError(e)}`);
    }
  }

  /** Every printer's picture may be stale after an MQTT (re)connect until its next full frame. */
  connectionReset(at: number): void {
    for (const serial of this.store.serials()) {
      this.store.connectionReset(serial, at);
      this.trackingGap.add(serial);
    }
  }

  // -------------------------------------------------------------------------
  // Cloud task lookups (bounded, per print end)
  // -------------------------------------------------------------------------

  private lookupDelay(db: DbLike, jobId: number): number {
    const row = listJobsAwaitingTask(db).find((j) => j.id === jobId);
    return Math.max(0, (row?.nextFetchAt ?? this.now()) - this.now());
  }

  private scheduleLookup(jobId: number, delayMs: number): void {
    if (this.stopped) return;
    const existing = this.timers.get(jobId);
    if (existing) (this.config.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(existing);
    const set = this.config.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    const t = set(() => {
      this.timers.delete(jobId);
      void this.runLookup(jobId);
    }, Math.max(0, delayMs));
    (t as { unref?: () => void }).unref?.();
    this.timers.set(jobId, t);
  }

  /** Runs one lookup for a job now (one at a time per job) and arms the next try when needed. */
  runLookup(jobId: number): Promise<LookupOutcome> {
    const running = this.inflight.get(jobId);
    if (running) return running;
    const p = (async (): Promise<LookupOutcome> => {
      try {
        const db = this.db();
        const outcome = await lookupPrintTask(db, jobId, { now: this.config.now, ...this.config.lookupDeps });
        if (outcome.kind === "retry") this.scheduleLookup(jobId, outcome.at - this.now());
        if (outcome.kind !== "skipped") emitPrinterSyncChange({ type: "log", serial: null, kind: "print_usage", at: this.now() });
        return outcome;
      } catch (e) {
        console.error(`[printer-sync] print task lookup crashed: ${describeUnexpectedError(e)}`);
        return { kind: "skipped" } as LookupOutcome;
      } finally {
        this.inflight.delete(jobId);
      }
    })();
    this.inflight.set(jobId, p);
    return p;
  }

  /** "Look it up in Bambu Cloud" from a review item: one more bounded round, the first try now. */
  async lookupAgain(jobId: number): Promise<LookupOutcome> {
    requeuePrintLookup(this.db(), jobId, this.now());
    return this.runLookup(jobId);
  }

  /** Re-arms lookups that were pending when the server stopped. */
  resumePendingLookups(): number {
    let n = 0;
    try {
      const db = this.db();
      for (const job of listJobsAwaitingTask(db)) {
        this.scheduleLookup(job.id, Math.max(RESUME_MIN_DELAY_MS, (job.nextFetchAt ?? 0) - this.now()));
        n++;
      }
    } catch (e) {
      console.error(`[printer-sync] pending print lookups not resumed: ${describeUnexpectedError(e)}`);
    }
    return n;
  }

  pendingLookups(): number[] {
    return [...this.timers.keys()];
  }

  // -------------------------------------------------------------------------
  // Run-out plan lookups (bounded, per print start)
  // -------------------------------------------------------------------------

  /** Arms the next run-out plan lookup for a running job, when one is due (never more than 3 per print). */
  armPlanLookup(jobId: number, minDelayMs = 0): void {
    if (this.stopped) return;
    let at: number | null;
    try {
      at = nextPlanLookupAt(this.db(), jobId);
    } catch (e) {
      console.error(`[printer-sync] run-out plan lookup not armed: ${describeUnexpectedError(e)}`);
      return;
    }
    if (at === null) return;
    const clear = this.config.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    const existing = this.planTimers.get(jobId);
    if (existing) clear(existing);
    const set = this.config.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    const t = set(() => {
      this.planTimers.delete(jobId);
      void this.runPlanLookup(jobId);
    }, Math.max(minDelayMs, at - this.now(), 0));
    (t as { unref?: () => void }).unref?.();
    this.planTimers.set(jobId, t);
  }

  /** Runs one run-out plan lookup for a job now (one at a time per job) and arms the next try when needed. */
  runPlanLookup(jobId: number): Promise<PlanLookupOutcome> {
    const running = this.planInflight.get(jobId);
    if (running) return running;
    const p = (async (): Promise<PlanLookupOutcome> => {
      try {
        const db = this.db();
        const outcome = await lookupRunningPlan(db, jobId, { now: this.config.now, ...this.config.lookupDeps });
        if (outcome.kind === "retry") this.armPlanLookup(jobId);
        // The alerts runner re-checks ~2 s after this; the Printers card re-renders.
        if (outcome.kind === "known" || outcome.kind === "none") emitPrinterSyncChange({ type: "log", serial: null, kind: "domain", at: this.now() });
        return outcome;
      } catch (e) {
        console.error(`[printer-sync] run-out plan lookup crashed: ${describeUnexpectedError(e)}`);
        return { kind: "skipped" } as PlanLookupOutcome;
      } finally {
        this.planInflight.delete(jobId);
      }
    })();
    this.planInflight.set(jobId, p);
    return p;
  }

  /** Re-arms run-out plan lookups of running prints after a restart (past the window: DB-only fallback). */
  resumePlanLookups(): number {
    let n = 0;
    try {
      for (const job of listPendingPlanJobs(this.db())) {
        this.armPlanLookup(job.id, RESUME_MIN_DELAY_MS);
        n++;
      }
    } catch (e) {
      console.error(`[printer-sync] run-out plan lookups not resumed: ${describeUnexpectedError(e)}`);
    }
    return n;
  }

  pendingPlanLookups(): number[] {
    return [...this.planTimers.keys()];
  }

  stop(): void {
    this.stopped = true;
    const clear = this.config.clearTimer ?? ((x) => clearTimeout(x as ReturnType<typeof setTimeout>));
    for (const t of this.timers.values()) clear(t);
    this.timers.clear();
    for (const t of this.planTimers.values()) clear(t);
    this.planTimers.clear();
  }
}

// ---------------------------------------------------------------------------
// Process-wide registration
// ---------------------------------------------------------------------------

interface DomainGlobals {
  domain: PrinterSyncDomain;
  unsubscribe: (() => void)[];
}

const globalForDomain = globalThis as unknown as { __spoolroomPrinterSyncDomain?: DomainGlobals };

/**
 * Registers the domain once per process: listens to every report, resets on MQTT (re)connects and
 * resumes pending cloud lookups. Never throws.
 */
export function registerPrinterSyncDomain(config: DomainConfig & { getDb: () => DbLike }): PrinterSyncDomain | null {
  try {
    const existing = globalForDomain.__spoolroomPrinterSyncDomain;
    if (existing) return existing.domain;
    if (!config.getDb) throw new Error("registerPrinterSyncDomain needs getDb");
    const domain = new PrinterSyncDomain(config);
    const unsubscribe = [
      addReportListener((serial, payload, receivedAt) => {
        domain.handleReport(serial, payload, receivedAt);
      }),
      subscribePrinterSync((change) => {
        if (change.type === "log" && change.kind === "connect") domain.connectionReset(change.at);
      }),
    ];
    globalForDomain.__spoolroomPrinterSyncDomain = { domain, unsubscribe };
    domain.resumePendingLookups();
    try {
      // The run-out warning's baseline: prints already running before the first start are never looked at.
      runoutBaseline(config.getDb(), (config.now ?? Date.now)());
    } catch (e) {
      console.error(`[printer-sync] run-out baseline not set: ${describeUnexpectedError(e)}`);
    }
    domain.resumePlanLookups();
    return domain;
  } catch (e) {
    console.error(`[printer-sync] domain not registered: ${describeUnexpectedError(e)}`);
    return null;
  }
}

/** The registered domain (null when printer sync isn't running in this process). */
export function getPrinterSyncDomain(): PrinterSyncDomain | null {
  return globalForDomain.__spoolroomPrinterSyncDomain?.domain ?? null;
}

/** Forgets the registration (tests only). */
export function resetPrinterSyncDomainForTests(): void {
  const g = globalForDomain.__spoolroomPrinterSyncDomain;
  if (g) {
    g.domain.stop();
    for (const u of g.unsubscribe) u();
  }
  globalForDomain.__spoolroomPrinterSyncDomain = undefined;
}
