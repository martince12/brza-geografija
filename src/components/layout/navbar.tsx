"use client";
import { useState } from "react";
import Link from "next/link";
import { BookOpen, Settings2, Zap } from "lucide-react";
import { RulesDialog } from "@/components/home/rules-dialog";
import { SettingsDialog } from "@/components/settings/settings-dialog";
import { useAudio } from "@/components/settings/audio-provider";
export function Navbar() {
  const [dialog, setDialog] = useState<"rules" | "settings" | null>(null);
  const { play } = useAudio();
  return <><a className="skip-link" href="#main-content">Кон главната содржина</a><header className="navbar">
    <Link href="/" className="brand" aria-label="Брза Географија — почетна"><span className="brand-icon"><Zap size={23} fill="currentColor" /></span><span>Брза<span>Географија</span></span></Link>
    <nav aria-label="Главна навигација"><button className="nav-button" onClick={() => { play(); setDialog("rules"); }}><BookOpen size={18} /><span>Правила</span></button><button className="nav-button" onClick={() => { play(); setDialog("settings"); }}><Settings2 size={18} /><span>Поставки</span></button></nav>
  </header><RulesDialog open={dialog === "rules"} onClose={() => setDialog(null)} /><SettingsDialog open={dialog === "settings"} onClose={() => setDialog(null)} /></>;
}
