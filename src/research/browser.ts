import { randomUUID } from "node:crypto";

/**
 * Dependency-injected browser boundary for public research.
 *
 * This module deliberately contains no browser, network, shell, or script runtime.
 * A backend must enforce its own public-read destination policy (including redirects
 * and subrequests) and must treat page text as untrusted input.
 */

export interface ResearchBrowserElement {
  /** Backend-private locator key. Never expose this value to callers. */
  readonly locator: string;
  readonly role?: string;
  readonly name?: string;
  readonly text?: string;
}

export interface ResearchBrowserObservation {
  readonly url: string;
  readonly title?: string;
  readonly text: string;
  readonly elements: readonly ResearchBrowserElement[];
}

export interface ResearchBrowserSearchResult {
  readonly url: string;
  readonly title: string;
}

/** The injected implementation is responsible for isolated, unauthenticated browsing. */
export interface ResearchBrowserBackend {
  open(signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
  openTab(url: string | undefined, signal: AbortSignal): Promise<string>;
  navigate(tabHandle: string, url: string, signal: AbortSignal): Promise<void>;
  observe(tabHandle: string, signal: AbortSignal): Promise<ResearchBrowserObservation>;
  activate(tabHandle: string, locator: string, signal: AbortSignal): Promise<void>;
  searchPublic(query: string, signal: AbortSignal): Promise<readonly ResearchBrowserSearchResult[]>;
}

export interface BrowserElementReference {
  readonly id: string;
  readonly tabHandle: string;
  readonly observationId: string;
  readonly role?: string;
  readonly name?: string;
  readonly text?: string;
}

export interface BrowserView {
  readonly tabHandle: string;
  readonly observationId: string;
  readonly url: string;
  readonly title?: string;
  readonly text: string;
  readonly elements: readonly BrowserElementReference[];
}

export class BrowserAdapterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserAdapterError";
  }
}

interface ObservationRecord {
  readonly id: string;
  readonly tabHandle: string;
  readonly refs: Map<string, string>;
}

/**
 * A single job-scoped browser session. Element references are valid only for the
 * exact observation that produced them and only on that observation's tab.
 */
export class ResearchBrowser {
  private readonly controller = new AbortController();
  private readonly tabs = new Set<string>();
  private readonly observations = new Map<string, ObservationRecord>();
  private currentTab?: string;
  private closed = false;
  private closePromise?: Promise<void>;
  private serial = 0;
  private readonly namespace = randomUUID();
  private readonly onExternalAbort: () => void;

  private constructor(private readonly backend: ResearchBrowserBackend, signal?: AbortSignal) {
    this.onExternalAbort = () => {
      this.controller.abort(signal?.reason);
      void this.close();
    };
    if (signal?.aborted) this.onExternalAbort();
    else signal?.addEventListener("abort", this.onExternalAbort, { once: true });
    this.externalSignal = signal;
  }

  private readonly externalSignal?: AbortSignal;

  static async open(backend: ResearchBrowserBackend, signal?: AbortSignal): Promise<ResearchBrowser> {
    const browser = new ResearchBrowser(backend, signal);
    try {
      browser.ensureActive();
      await browser.call((operationSignal) => backend.open(operationSignal));
      return browser;
    } catch (error) {
      await browser.close();
      throw error;
    }
  }

  async openTab(url?: string): Promise<string> {
    this.ensureActive();
    if (url !== undefined) validatePublicUrl(url);
    const tabHandle = await this.call((signal) => this.backend.openTab(url, signal));
    if (!tabHandle || typeof tabHandle !== "string") throw new BrowserAdapterError("Browser backend returned an invalid tab handle");
    this.tabs.add(tabHandle);
    this.currentTab = tabHandle;
    return tabHandle;
  }

  selectTab(tabHandle: string): void {
    this.ensureTab(tabHandle);
    this.currentTab = tabHandle;
  }

  selectedTab(): string {
    this.ensureActive();
    if (!this.currentTab) throw new BrowserAdapterError("No browser tab is selected");
    return this.currentTab;
  }

  async navigate(tabHandle: string, url: string): Promise<void> {
    this.ensureTab(tabHandle);
    validatePublicUrl(url);
    this.invalidateTab(tabHandle);
    await this.call((signal) => this.backend.navigate(tabHandle, url, signal));
  }

  async observe(tabHandle = this.selectedTab()): Promise<BrowserView> {
    this.ensureTab(tabHandle);
    this.invalidateTab(tabHandle);
    const observation = await this.call((signal) => this.backend.observe(tabHandle, signal));
    if (!observation || typeof observation.url !== "string" || typeof observation.text !== "string" || !Array.isArray(observation.elements)) {
      throw new BrowserAdapterError("Browser backend returned an invalid observation");
    }
    const observationId = this.nextId("obs");
    const refs = new Map<string, string>();
    const elements = observation.elements.map((element) => {
      if (!element || typeof element.locator !== "string" || element.locator.length === 0) {
        throw new BrowserAdapterError("Browser backend returned an invalid element locator");
      }
      const id = this.nextId("el");
      refs.set(id, element.locator);
      return Object.freeze({ id, tabHandle, observationId, role: element.role, name: element.name, text: element.text });
    });
    this.observations.set(observationId, { id: observationId, tabHandle, refs });
    return Object.freeze({
      tabHandle,
      observationId,
      url: observation.url,
      title: observation.title,
      text: observation.text,
      elements: Object.freeze(elements),
    });
  }

  async activate(reference: BrowserElementReference, expectedObservationId = reference.observationId): Promise<void> {
    this.ensureActive();
    if (!reference || typeof reference.id !== "string") throw new BrowserAdapterError("A valid observed element reference is required");
    if (reference.observationId !== expectedObservationId) throw new BrowserAdapterError("Element reference does not match the expected observation");
    const observation = this.observations.get(reference.observationId);
    if (!observation || observation.tabHandle !== reference.tabHandle || !this.tabs.has(reference.tabHandle)) {
      throw new BrowserAdapterError("Element reference is stale or belongs to another tab");
    }
    const locator = observation.refs.get(reference.id);
    if (locator === undefined) throw new BrowserAdapterError("Element reference is stale or unknown");
    this.invalidateTab(reference.tabHandle);
    await this.call((signal) => this.backend.activate(reference.tabHandle, locator, signal));
  }

  async searchPublic(query: string): Promise<readonly ResearchBrowserSearchResult[]> {
    this.ensureActive();
    if (typeof query !== "string" || query.trim().length === 0 || query.length > 2_000) {
      throw new BrowserAdapterError("Search query must contain 1 to 2000 characters");
    }
    const results = await this.call((signal) => this.backend.searchPublic(query.trim(), signal));
    if (!Array.isArray(results)) throw new BrowserAdapterError("Browser backend returned invalid public search results");
    return Object.freeze(results.map((result) => {
      if (!result || typeof result.title !== "string") throw new BrowserAdapterError("Browser backend returned an invalid search result");
      validatePublicUrl(result.url);
      return Object.freeze({ url: result.url, title: result.title });
    }));
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.controller.abort();
    this.externalSignal?.removeEventListener("abort", this.onExternalAbort);
    this.observations.clear();
    this.tabs.clear();
    this.currentTab = undefined;
    this.closePromise = Promise.resolve().then(() => this.backend.close());
    return this.closePromise;
  }

  private invalidateTab(tabHandle: string): void {
    for (const [id, observation] of this.observations) {
      if (observation.tabHandle === tabHandle) this.observations.delete(id);
    }
  }

  private ensureTab(tabHandle: string): void {
    this.ensureActive();
    if (!this.tabs.has(tabHandle)) throw new BrowserAdapterError("Browser tab is unknown or belongs to another session");
  }

  private ensureActive(): void {
    if (this.controller.signal.aborted) throw new BrowserAdapterError("Browser operation was cancelled");
    if (this.closed) throw new BrowserAdapterError("Browser session is closed");
  }

  private nextId(prefix: string): string {
    return `${prefix}_${this.namespace}_${++this.serial}`;
  }

  private async call<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.ensureActive();
    const signal = this.controller.signal;
    return new Promise<T>((resolve, reject) => {
      const aborted = () => reject(new BrowserAdapterError("Browser operation was cancelled"));
      signal.addEventListener("abort", aborted, { once: true });
      operation(signal).then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
    });
  }
}

function validatePublicUrl(value: string): void {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new BrowserAdapterError("Browser URL must be an absolute HTTP or HTTPS URL"); }
  if (!(url.protocol === "https:" || url.protocol === "http:") || url.username || url.password) {
    throw new BrowserAdapterError("Browser URL must use HTTP or HTTPS and cannot contain credentials");
  }
}
