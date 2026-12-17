import { PlaybackState } from '../../shared/types';
import { stepRate } from '../../shared/rate';

export interface ControlBarCallbacks {
  onPlayPause(): void; onStop(): void; onPrev(): void; onNext(): void;
  onRate(rate: number): void; onVoice(uri: string): void; onSeekFraction(f: number): void;
  onToggleMode(): void; onRefresh(): void; onClose(): void;
}

export class ControlBar {
  private bar: HTMLElement;
  private playBtn: HTMLButtonElement;
  private rateLabel: HTMLElement;
  private progFill: HTMLElement;
  private prog: HTMLElement;
  private voiceSel: HTMLSelectElement;
  private rate = 1;

  constructor(shadow: ShadowRoot, private cb: ControlBarCallbacks) {
    this.bar = el('div', 'lec-bar');
    const prev = btn('⏮', cb.onPrev);
    this.playBtn = btn('▶', cb.onPlayPause);
    const next = btn('⏭', cb.onNext);
    const stop = btn('■', cb.onStop);
    const slower = btn('−', () => this.bumpRate(-0.1));
    this.rateLabel = el('span', 'lec-rate'); this.rateLabel.textContent = '1.0×';
    const faster = btn('+', () => this.bumpRate(0.1));
    this.prog = el('div', 'lec-prog'); this.progFill = el('div', ''); this.prog.appendChild(this.progFill);
    this.prog.addEventListener('click', e => {
      const r = this.prog.getBoundingClientRect();
      cb.onSeekFraction(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
    });
    this.voiceSel = document.createElement('select');
    this.voiceSel.addEventListener('change', () => cb.onVoice(this.voiceSel.value));
    const mode = btn('▤', cb.onToggleMode); mode.title = 'Toggle overlay / in-place';
    const refresh = btn('↻', cb.onRefresh); refresh.title = 'Re-scan the page now (it also happens by itself when the page changes)';
    const close = btn('✕', cb.onClose);
    this.bar.append(prev, this.playBtn, next, stop, slower, this.rateLabel, faster, this.prog, this.voiceSel, mode, refresh, close);
    shadow.appendChild(this.bar);
  }

  private bumpRate(d: number) {
    const next = stepRate(this.rate, d);
    this.setRate(next);
    this.cb.onRate(next);
  }
  setRate(r: number) { this.rate = r; this.rateLabel.textContent = r.toFixed(1) + '×'; }
  setState(s: PlaybackState) { this.playBtn.textContent = s === 'playing' ? '⏸' : '▶'; }
  setProgress(f: number) { this.progFill.style.width = Math.round(f * 100) + '%'; }
  /** Fill the voice menu. `note` (if any) goes first, as a line that can't be picked. */
  setVoices(voices: SpeechSynthesisVoice[], selectedUri: string | null, note = '') {
    this.voiceSel.innerHTML = '';
    this.voiceSel.title = note;
    if (note) {
      const o = document.createElement('option');
      o.disabled = true; o.value = ''; o.textContent = note;
      this.voiceSel.appendChild(o);
    }
    for (const v of voices) {
      const o = document.createElement('option');
      o.value = v.voiceURI; o.textContent = `${v.name} (${v.lang})${v.localService ? '' : ' ☁'}`;
      if (v.voiceURI === selectedUri) o.selected = true;
      this.voiceSel.appendChild(o);
    }
  }
  destroy() { this.bar.remove(); }
}

function el(tag: string, cls: string) { const e = document.createElement(tag); if (cls) e.className = cls; return e as HTMLElement; }
function btn(label: string, on: () => void) {
  const b = document.createElement('button'); b.textContent = label; b.addEventListener('click', on); return b;
}
