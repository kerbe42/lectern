import { Chunk, PlaybackState, TokenMap } from '../../shared/types';
import { tokenAtOffset } from '../extract/token-map';
import { estimateDurationMs, estimateSchedule } from './estimator';

export interface EngineCallbacks {
  onWord(tokenIndex: number): void;
  onSentence(sentenceId: number): void;
  onState(state: PlaybackState): void;
  onEnd(): void;
}

/** Silence before and after a heading, at 1× speed (shorter when reading faster). */
export const HEADING_PAUSE_MS = 450;

export class SpeechEngine {
  private map: TokenMap = { spokenText: '', tokens: [], sentences: [] };
  private chunks: Chunk[] = [];
  private voice: SpeechSynthesisVoice | null = null;
  private rate = 1;
  private ci = 0;
  private current = 0;
  private state: PlaybackState = 'idle';
  private gotBoundary = false;
  private voiceTimesWords = false; // this voice has sent real word timing: never guess for it
  private uttLast = -1;            // last token highlighted in the current utterance
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private estTimers: ReturnType<typeof setTimeout>[] = [];
  private gapTimer: ReturnType<typeof setTimeout> | null = null;
  private resumeAtChunk = false; // paused during a heading pause: resume starts the next chunk

  constructor(private synth: SpeechSynthesis, private cb: EngineCallbacks) {}

  load(map: TokenMap, chunks: Chunk[], voice: SpeechSynthesisVoice | null, rate: number) {
    this.stop();
    if (voice !== this.voice) this.voiceTimesWords = false;
    this.map = map; this.chunks = chunks; this.voice = voice; this.rate = rate;
    this.ci = 0; this.current = 0;
  }
  /**
   * Use another voice without losing the place. Takes effect from the next utterance; the caller
   * restarts the current one if the change should be heard at once.
   */
  setVoice(voice: SpeechSynthesisVoice | null) {
    if (voice?.voiceURI !== this.voice?.voiceURI) this.voiceTimesWords = false;
    this.voice = voice;
  }
  getState() { return this.state; }
  currentToken() { return this.current; }

  play(fromToken?: number) {
    if (fromToken != null) this.ci = this.chunkForToken(fromToken);
    this.resumeAtChunk = false;
    this.synth.cancel();
    this.setState('playing');
    this.speakCurrent(fromToken);
  }
  pause() {
    if (this.state !== 'playing') return;
    if (this.gapTimer) { clearTimeout(this.gapTimer); this.gapTimer = null; this.resumeAtChunk = true; }
    else this.synth.pause();
    this.setState('paused');
  }
  resume() {
    if (this.state !== 'paused') return;
    this.setState('playing');
    if (this.resumeAtChunk) { this.resumeAtChunk = false; this.speakCurrent(); }
    else this.synth.resume();
  }
  stop() { this.clearTimers(); this.resumeAtChunk = false; this.synth.cancel(); if (this.state !== 'idle') this.setState('idle'); }
  setRate(rate: number) { this.rate = rate; if (this.state === 'playing') this.play(this.current); }

  nextSentence() {
    const sid = this.map.tokens[this.current]?.sentenceId ?? 0;
    const next = this.map.sentences[sid + 1];
    if (next) this.play(next.firstToken); else this.finish();
  }
  prevSentence() {
    const sid = this.map.tokens[this.current]?.sentenceId ?? 0;
    const prev = this.map.sentences[Math.max(0, sid - 1)];
    if (prev) this.play(prev.firstToken);
  }
  seekToToken(ti: number) { this.play(ti); }

  private chunkForToken(ti: number) {
    for (let i = 0; i < this.chunks.length; i++) if (ti <= this.chunks[i].lastToken) return i;
    return Math.max(0, this.chunks.length - 1);
  }
  private setState(s: PlaybackState) { this.state = s; this.cb.onState(s); }

  private speakCurrent(fromToken?: number) {
    this.clearTimers();
    const c = this.chunks[this.ci];
    if (!c) return this.finish();

    let text = c.text;
    let baseOffset = c.startOffset;
    if (fromToken != null && fromToken > c.firstToken && fromToken <= c.lastToken) {
      const tk = this.map.tokens[fromToken];
      const adj = tk.charIndex - c.startOffset;
      text = c.text.slice(adj);
      baseOffset = tk.charIndex;
    }

    const u = new SpeechSynthesisUtterance(text);
    if (this.voice) u.voice = this.voice;
    u.rate = this.rate;
    this.gotBoundary = false;
    this.uttLast = -1;

    u.onstart = () => {
      // Guess the pace only for voices that don't report word timing. Online voices can take a
      // while to send their first word, so give them longer before falling back.
      if (this.voiceTimesWords) return;
      const wait = this.voice && !this.voice.localService ? 1200 : 400;
      this.fallbackTimer = setTimeout(() => {
        if (!this.gotBoundary) this.runEstimated(c, baseOffset, text);
      }, wait);
    };
    u.onboundary = (e) => {
      // Only word boundaries move the highlight. Some voices also report sentence boundaries,
      // which point back at the sentence's first word and made the highlight jump backwards.
      if (e.name && e.name !== 'word') return;
      if (!this.gotBoundary) {
        this.gotBoundary = true;
        this.voiceTimesWords = true;
        // Real timing arrived: drop the fallback and any guessed timings already scheduled,
        // otherwise both would drive the highlight and it would bounce around.
        this.clearTimers();
      }
      const ti = tokenAtOffset(this.map, baseOffset + (e.charIndex || 0));
      if (ti < this.uttLast) return; // never step backwards within one utterance
      this.uttLast = ti;
      this.emit(ti);
    };
    u.onend = () => {
      this.clearTimers();
      if (this.state !== 'playing') return;
      this.advance();
    };
    u.onerror = (e) => {
      if (this.state !== 'playing') return;
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      this.advance();
    };
    this.synth.speak(u);
  }

  /** Move to the next chunk, leaving a short silence before and after headings. */
  private advance() {
    const prev = this.chunks[this.ci];
    this.ci++;
    const next = this.chunks[this.ci];
    if (!next) return this.finish();
    if (!prev?.heading && !next.heading) return this.speakCurrent();
    this.gapTimer = setTimeout(() => {
      this.gapTimer = null;
      if (this.state === 'playing') this.speakCurrent(); else this.resumeAtChunk = true;
    }, Math.round(HEADING_PAUSE_MS / Math.max(1, this.rate)));
  }

  private emit(ti: number) {
    if (ti < 0) return;
    this.current = ti;
    this.cb.onWord(ti);
    const sid = this.map.tokens[ti]?.sentenceId;
    if (sid != null) this.cb.onSentence(sid);
  }
  private runEstimated(c: Chunk, baseOffset: number, text: string) {
    const endG = c.startOffset + c.text.length;
    const toks = this.map.tokens.filter(t => t.charIndex >= baseOffset && t.charIndex < endG);
    const sched = estimateSchedule(toks.map(t => ({ index: t.index, length: t.text.length })),
                                   estimateDurationMs(text, this.rate));
    for (const s of sched) this.estTimers.push(setTimeout(() => this.emit(s.tokenIndex), s.atMs));
  }
  private clearTimers() {
    if (this.fallbackTimer) { clearTimeout(this.fallbackTimer); this.fallbackTimer = null; }
    for (const t of this.estTimers) clearTimeout(t);
    this.estTimers = [];
    if (this.gapTimer) { clearTimeout(this.gapTimer); this.gapTimer = null; }
  }
  private finish() { this.clearTimers(); this.setState('idle'); this.cb.onEnd(); }
}
