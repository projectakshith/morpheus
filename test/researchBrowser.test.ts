import test from "node:test";
import assert from "node:assert/strict";
import {
  BrowserAdapterError,
  ResearchBrowser,
  type ResearchBrowserBackend,
} from "../src/research/browser";

function fakeBackend(overrides: Partial<ResearchBrowserBackend> = {}) {
  let closeCount = 0;
  let activation: { tab: string; locator: string } | undefined;
  let observeCount = 0;
  const backend: ResearchBrowserBackend = {
    open: async () => {},
    close: async () => { closeCount++; },
    openTab: async (_url) => `tab-${Math.random()}`,
    navigate: async () => {},
    observe: async () => ({
      url: `https://example.com/page-${++observeCount}`,
      title: "Example",
      text: "Fixture page",
      elements: [{ locator: `link-${observeCount}`, role: "link", name: "Next result" }],
    }),
    activate: async (tab, locator) => { activation = { tab, locator }; },
    searchPublic: async () => [{ url: "https://example.com", title: "Example" }],
    ...overrides,
  };
  return { backend, closeCount: () => closeCount, activation: () => activation };
}

test("browser references are observation-scoped and reject stale references", async () => {
  const fake = fakeBackend();
  const browser = await ResearchBrowser.open(fake.backend);
  const tab = await browser.openTab("https://example.com");
  const first = await browser.observe(tab);
  const second = await browser.observe(tab);

  await assert.rejects(browser.activate(first.elements[0]), BrowserAdapterError);
  await browser.activate(second.elements[0], second.observationId);
  assert.deepEqual(fake.activation(), { tab, locator: "link-2" });
  await browser.close();
});

test("browser references cannot be replayed against a different tab", async () => {
  const fake = fakeBackend();
  const browser = await ResearchBrowser.open(fake.backend);
  const tabA = await browser.openTab("https://example.com/a");
  const tabB = await browser.openTab("https://example.com/b");
  const view = await browser.observe(tabA);
  const forged = { ...view.elements[0], tabHandle: tabB };

  await assert.rejects(browser.activate(forged), BrowserAdapterError);
  assert.equal(fake.activation(), undefined);
  await browser.close();
});

test("browser rejects unsafe schemes and invalidates refs after navigation", async () => {
  const fake = fakeBackend();
  const browser = await ResearchBrowser.open(fake.backend);
  const tab = await browser.openTab("https://example.com");
  const view = await browser.observe(tab);
  await assert.rejects(browser.navigate(tab, "javascript:alert(1)"), BrowserAdapterError);
  await browser.navigate(tab, "https://example.com/next");
  await assert.rejects(browser.activate(view.elements[0]), BrowserAdapterError);
  await browser.close();
});

test("cancellation rejects in-flight work and closes the backend exactly once", async () => {
  const controller = new AbortController();
  let releaseObserve!: () => void;
  const observePending = new Promise<void>((resolve) => { releaseObserve = resolve; });
  const fake = fakeBackend({
    observe: async () => {
      await observePending;
      return { url: "https://example.com", text: "late", elements: [] };
    },
  });
  const browser = await ResearchBrowser.open(fake.backend, controller.signal);
  const tab = await browser.openTab("https://example.com");
  const pending = browser.observe(tab);
  controller.abort();
  await assert.rejects(pending, /cancelled/);
  await browser.close();
  releaseObserve();
  assert.equal(fake.closeCount(), 1);
});

test("public search results are validated before leaving the adapter", async () => {
  const fake = fakeBackend({ searchPublic: async () => [{ url: "file:///etc/passwd", title: "bad" }] });
  const browser = await ResearchBrowser.open(fake.backend);
  await assert.rejects(browser.searchPublic("fixture"), BrowserAdapterError);
  await browser.close();
});
