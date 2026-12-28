"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Settings2, Zap } from "lucide-react";
import { FloatingLetters } from "@/components/home/floating-letters";
import { SettingsDialog } from "@/components/settings/settings-dialog";
import { useAudio } from "@/components/settings/audio-provider";
export function GameShell({ children, back = true }: { children: React.ReactNode; back?: boolean }) {
  const [settings, setSettings] = useState(false);
  const { play } = useAudio();
  return <div className="game-shell"><FloatingLetters /><header className="game-header">
    {back ? <Link href="/" className="game-back"><ArrowLeft size={18} /> Почетна</Link> : <span className="game-back"><Zap size={19} /> Брза Географија</span>}
    <button className="nav-button" onClick={() => { play(); setSettings(true); }}><Settings2 size={18} /> Поставки</button>
  </header><main className="game-main">{children}</main><SettingsDialog open={settings} onClose={() => setSettings(false)} /></div>;
}
