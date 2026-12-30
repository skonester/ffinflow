import Store from 'electron-store';
import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type { AppSettings, DownloadLogEntry, JobProgress, JobRecord, JobState } from './types';

const defaultProgress: JobProgress = { percent: 0, phase: 'Queued' };
const SAVE_DELAY_MS = 2000;
const activeStates: JobState[] = ['analyzing', 'downloading', 'postprocessing'];

interface StoreShape {
  settings: Partial<AppSettings>;
  jobs: JobRecord[];
  logs: DownloadLogEntry[];
  downloadRoots: string[];
}

export class DownloaderStore {
  private readonly store: Store<StoreShape>;
  // Progress arrives many times a second and every save rewrites the whole file, so jobs and
  // logs live in memory and are saved now and then.
  private jobs: JobRecord[];
  private logs: DownloadLogEntry[];
  private saveTimer: NodeJS.Timeout | undefined;

  constructor() {
    this.store = new Store<StoreShape>({ name: 'downloader', defaults: { settings: {}, jobs: [], logs: [], downloadRoots: [] } });
    this.jobs = this.store.get('jobs', []);
    this.logs = this.store.get('logs', []);
    this.recoverInterruptedJobs();
  }

  /** Writes changes to disk now. Call before quitting. */
  flush(): void {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.store.set({ jobs: this.jobs, logs: this.logs });
  }

  private saveSoon(): void { this.saveTimer ??= setTimeout(() => this.flush(), SAVE_DELAY_MS); }

  private recoverInterruptedJobs(): void {
    const now = new Date().toISOString();
    let changed = false;
    this.jobs = this.jobs.map((job) => {
      if (!activeStates.includes(job.state)) return job;
      changed = true;
      return { ...job, state: 'paused' as JobState, errorCode: undefined, errorMessage: 'The previous session ended before this download finished. Resume when ready.', progress: { ...job.progress, phase: 'Paused' }, updatedAt: now };
    });
    if (changed) this.saveSoon();
  }

  rememberDownloadRoot(path: string): void {
    const roots = this.store.get('downloadRoots', []);
    if (!roots.includes(path)) this.store.set('downloadRoots', [...roots, path]);
  }

  getDownloadRoots(): string[] { return this.store.get('downloadRoots', []); }

  getSettings(): AppSettings {
    const defaults: AppSettings = {
      outputDirectory: join(app.getPath('downloads'), 'ffinflow Downloads'),
      maxConcurrent: 2,
      keepPartialFiles: true,
      defaultQuality: '1080',
      defaultVideoContainer: 'mp4',
      defaultAudioContainer: 'mp3',
      retryLimit: 3,
      connectionTimeout: 30,
      concurrentFragments: 4,
      playlistPacing: 0.5,
      completionNotifications: true,
      completionSound: true,
      filenameStyle: 'title-id'
    };
    const merged: AppSettings = { ...defaults, ...this.store.get('settings', {}) };
    merged.maxConcurrent = Math.max(1, Math.min(4, Number(merged.maxConcurrent) || 2));
    merged.retryLimit = Math.max(1, Math.min(8, Number(merged.retryLimit) || 3));
    merged.connectionTimeout = Math.max(10, Math.min(120, Number(merged.connectionTimeout) || 30));
    merged.concurrentFragments = Math.max(1, Math.min(8, Number(merged.concurrentFragments) || 4));
    merged.playlistPacing = Math.max(0, Math.min(5, Number.isFinite(Number(merged.playlistPacing)) ? Number(merged.playlistPacing) : 0.5));
    return merged;
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.getSettings();
    // Keep only known settings of the right type; the numbers are clamped when read.
    const valid = Object.fromEntries(Object.entries(patch).filter(([key, value]) =>
      Object.hasOwn(current, key) && typeof value === typeof current[key as keyof AppSettings] && value !== '' && !Number.isNaN(value))) as Partial<AppSettings>;
    if (valid.outputDirectory && !isAbsolute(valid.outputDirectory)) throw new Error('Choose a full folder path.');
    this.store.set('settings', { ...this.store.get('settings', {}), ...valid });
    if (valid.outputDirectory) this.rememberDownloadRoot(valid.outputDirectory);
    return this.getSettings();
  }

  createJob(input: Omit<JobRecord, 'createdAt' | 'updatedAt' | 'attempts' | 'progress'> & { progress?: JobProgress }): JobRecord {
    const now = new Date().toISOString();
    const job: JobRecord = { ...input, progress: input.progress ?? defaultProgress, attempts: 0, createdAt: now, updatedAt: now };
    this.jobs = [job, ...this.jobs];
    this.saveSoon();
    return job;
  }

  updateJob(id: string, patch: Partial<JobRecord>): JobRecord {
    const index = this.jobs.findIndex((job) => job.id === id);
    if (index === -1) throw new Error(`Unknown download job: ${id}`);
    const previous = this.jobs[index];
    const next: JobRecord = { ...previous, ...patch, updatedAt: new Date().toISOString() };
    this.jobs[index] = next;
    this.saveSoon();
    // A state change matters after a crash; a new percentage does not.
    if (next.state !== previous.state) this.flush();
    return next;
  }

  getJob(id: string): JobRecord | undefined { return this.jobs.find((job) => job.id === id); }

  listJobs(): JobRecord[] { return [...this.jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }

  listRunnable(): JobRecord[] { return this.jobs.filter((job) => job.state === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }

  removeJob(id: string): void {
    const job = this.getJob(id);
    if (!job) return;
    if (!['completed', 'cancelled'].includes(job.state)) throw new Error('Pause or cancel this item before removing it from history.');
    this.jobs = this.jobs.filter((existing) => existing.id !== id);
    this.saveSoon();
  }

  clearHistory(): void {
    this.jobs = this.jobs.filter((job) => !['completed', 'cancelled'].includes(job.state));
    this.saveSoon();
  }

  ownsOutputPath(path: string): boolean { return this.jobs.some((job) => job.outputPath === path); }

  addLog(jobId: string | undefined, level: DownloadLogEntry['level'], message: string): DownloadLogEntry {
    const entry: DownloadLogEntry = { id: randomUUID(), jobId, level, message: message.slice(0, 2000), createdAt: new Date().toISOString() };
    this.logs = [entry, ...this.logs].slice(0, 500);
    this.saveSoon();
    return entry;
  }

  listLogs(jobId?: string): DownloadLogEntry[] {
    return jobId ? this.logs.filter((entry) => entry.jobId === jobId) : this.logs;
  }

  clearLogs(): void {
    this.logs = [];
    this.saveSoon();
  }
}
