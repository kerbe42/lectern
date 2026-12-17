// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { Controller } from '../src/content/controller';
import { NO_NATURAL_NOTE } from '../src/content/speech/voices';

// The reader runs against the browser's voice list as it really behaves: empty or partial when
// the page loads, filled in later with or without a 'voiceschanged' event.

const v = (name: string, lang: string, localService: boolean) => ({ name, lang, localService, voiceURI: name, default: false });
const DAVID = v('Microsoft David - English (United States)', 'en-US', true);
const ZIRA = v('Microsoft Zira - English (United States)', 'en-US', true);
const AVA = v('Microsoft AvaMultilingual Online (Natural) - English (United States)', 'en-US', false);
const CLARA = v('Microsoft Clara Online (Natural) - English (Canada)', 'en-CA', false);
const GOOGLE_US = v('Google US English', 'en-US', false);

class FakeUtterance {
  voice: any = null; rate = 1;
  onstart: any = null; onend: any = null; onerror: any = null; onboundary: any = null;
  constructor(public text: string) {}
}

/** speechSynthesis with a voice list the test controls. Utterances are kept, never finished. */
class FakeSynth extends EventTarget {
  list: any[] = [];
  spoken: FakeUtterance[] = [];
  getVoices() { return [...this.list]; }
  speak(u: FakeUtterance) { this.spoken.push(u); }
  cancel() {} pause() {} resume() {}
  /** The browser adds voices; `announce` = it also fires 'voiceschanged'. */
  setVoices(list: any[], announce = true) { this.list = list; if (announce) this.dispatchEvent(new Event('voiceschanged')); }
}

let synth: FakeSynth;
let stored: Record<string, any>;
let controller: Controller | null = null;

function fakeChrome() {
  const area = (bag: Record<string, any>) => ({
    get: async (k: string | null) => (k == null ? { ...bag } : k in bag ? { [k]: bag[k] } : {}),
    set: async (o: Record<string, any>) => { Object.assign(bag, o); },
    remove: async (k: string | string[]) => { for (const x of [k].flat()) delete bag[x]; },
  });
  (globalThis as any).chrome = {
    storage: { sync: area(stored), local: area({}), session: area({}) },
    runtime: { sendMessage: () => Promise.resolve(), id: 'test' },
  };
}

beforeAll(() => {
  (globalThis as any).SpeechSynthesisUtterance = FakeUtterance;
  (Element.prototype as any).scrollIntoView = () => {};
});
beforeEach(() => {
  synth = new FakeSynth();
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  stored = { settings: { mode: 'overlay' } };
  fakeChrome();
  document.documentElement.lang = 'en-US';
  document.body.innerHTML = '<main><p>Cats run fast. Dogs nap now.</p><p>Birds sing all day long.</p></main>';
});
afterEach(() => { controller?.['close'](); controller = null; });

/** Open the reader like the toolbar button does, with the voices the browser lists at that moment. */
async function open(initial: any[]) {
  synth.list = initial;
  controller = new Controller();
  await controller.start('page');
  return controller;
}
const voiceMenu = () => document.getElementById('lectern-host')!.shadowRoot!.querySelector('select')!;
const lastSpoken = () => synth.spoken[synth.spoken.length - 1];
const settled = () => new Promise(r => setTimeout(r, 0)); // saving settings is async

describe('voice list that fills in after the reader opens', () => {
  it('moves to the natural voice when the browser adds it after the built-in ones', async () => {
    const c = await open([DAVID, ZIRA]);
    synth.setVoices([DAVID, ZIRA, AVA]);
    c.playPause();
    expect(lastSpoken().voice.name).toBe(AVA.name);
    expect(voiceMenu().value).toBe(AVA.voiceURI);
  });

  it('starts with the natural voice even when the browser added it without an event', async () => {
    const c = await open([DAVID, ZIRA]);
    synth.setVoices([DAVID, ZIRA, AVA], false);
    c.playPause();
    expect(lastSpoken().voice.name).toBe(AVA.name);
  });

  it('uses the voice the user saved once it appears, instead of keeping a stand-in', async () => {
    stored.settings.defaultVoiceURI = CLARA.voiceURI;
    const c = await open([DAVID, ZIRA]);
    synth.setVoices([DAVID, ZIRA, AVA, CLARA]);
    c.playPause();
    expect(lastSpoken().voice.name).toBe(CLARA.name);
    // The stand-in was never saved over the user's choice.
    expect(stored.settings.defaultVoiceURI).toBe(CLARA.voiceURI);
  });

  it('opens with an empty list and still gets the natural voice', async () => {
    const c = await open([]);
    synth.setVoices([DAVID, AVA]);
    c.playPause();
    expect(lastSpoken().voice.name).toBe(AVA.name);
  });
});

describe('picking a voice from the menu', () => {
  it('keeps the place instead of going back to the top of the page', async () => {
    const c = await open([DAVID, AVA]);
    c.playPause();
    const first = lastSpoken();
    first.onstart?.();
    first.onboundary?.({ name: 'word', charIndex: first.text.indexOf('fast') });
    const menu = voiceMenu();
    menu.value = DAVID.voiceURI;
    menu.dispatchEvent(new Event('change'));
    const after = lastSpoken();
    expect(after).not.toBe(first);
    expect(after.voice.name).toBe(DAVID.name);
    expect(after.text.startsWith('fast')).toBe(true);
    await settled();
    expect(stored.settings.defaultVoiceURI).toBe(DAVID.voiceURI);
  });

  it("doesn't start reading when the reader is waiting for a tap", async () => {
    await open([DAVID, AVA]);
    const menu = voiceMenu();
    menu.value = DAVID.voiceURI;
    expect(menu.value).toBe(DAVID.voiceURI);
    menu.dispatchEvent(new Event('change'));
    expect(synth.spoken.length).toBe(0);
    await settled();
    expect(stored.settings.defaultVoiceURI).toBe(DAVID.voiceURI);
  });
});

describe('browsers without natural voices', () => {
  it('says so at the top of the voice menu (Chrome)', async () => {
    await open([DAVID, ZIRA, GOOGLE_US]);
    const first = voiceMenu().options[0];
    expect(first.textContent).toBe(NO_NATURAL_NOTE);
    expect(first.disabled).toBe(true);
    expect(voiceMenu().value).toBe(GOOGLE_US.voiceURI);
  });
  it('says nothing when natural voices are there (Edge)', async () => {
    await open([DAVID, AVA]);
    expect([...voiceMenu().options].some(o => o.textContent === NO_NATURAL_NOTE)).toBe(false);
  });
  it('drops the note once natural voices arrive', async () => {
    await open([DAVID, ZIRA]);
    expect(voiceMenu().options[0].textContent).toBe(NO_NATURAL_NOTE);
    synth.setVoices([DAVID, ZIRA, AVA]);
    expect(voiceMenu().options[0].textContent).not.toBe(NO_NATURAL_NOTE);
  });
});
