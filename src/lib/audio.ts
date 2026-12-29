export type SoundEffect = "click" | "letter" | "countdown" | "roundComplete" | "victory" | "gameStart" | "roulette" | "reveal" | "stop" | "intermission" | "gameComplete";
// Short synthesized interface cues; no music asset is bundled.
export class AudioManager {
  private context: AudioContext | null = null;
  private music: HTMLAudioElement | null = null;
  private effectsEnabled = true;
  private musicEnabled = true;
  configure(settings: { music: boolean; effects: boolean }) {
    this.effectsEnabled = settings.effects;
    this.musicEnabled = settings.music;
    if (!settings.music) this.music?.pause();
    if (!settings.effects && typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }
  setMusicSource(source: string) {
    this.music?.pause();
    this.music = new Audio(source);
    this.music.loop = true;
    this.music.volume = .18;
  }
  // Call only from a user gesture and report the actual playback outcome.
  async startMusic(): Promise<boolean> {
    if (!this.musicEnabled || !this.music) return false;
    try { await this.music.play(); return true; } catch { return false; }
  }
  announce(text: string) {
    if (!this.effectsEnabled || !("speechSynthesis" in window) || (navigator.userActivation && !navigator.userActivation.hasBeenActive)) return;
    const voice = window.speechSynthesis.getVoices().find(voice => /^mk(?:-|$)/i.test(voice.lang));
    if (!voice) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice; utterance.lang = voice.lang; utterance.rate = 1;
    window.speechSynthesis.speak(utterance);
  }
  async play(effect: SoundEffect) {
    if (!this.effectsEnabled || (navigator.userActivation && !navigator.userActivation.hasBeenActive)) return;
    try {
      this.context ??= new AudioContext();
      if (this.context.state === "suspended") await this.context.resume();
      if (!this.effectsEnabled || this.context.state !== "running") return;
      const frequencies: Record<SoundEffect, number> = { click: 520, letter: 680, countdown: 400, roundComplete: 800, victory: 960, gameStart: 620, roulette: 320, reveal: 740, stop: 220, intermission: 580, gameComplete: 880 };
      const oscillator = this.context.createOscillator();
      const gain = this.context.createGain();
      const now = this.context.currentTime;
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequencies[effect], now);
      oscillator.frequency.exponentialRampToValueAtTime(frequencies[effect] * .6, now + .07);
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(.035, now + .005);
      gain.gain.exponentialRampToValueAtTime(.001, now + .09);
      oscillator.connect(gain); gain.connect(this.context.destination);
      oscillator.start(now); oscillator.stop(now + .1);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    } catch { /* Audio is optional on unsupported or restricted browsers. */ }
  }
}
