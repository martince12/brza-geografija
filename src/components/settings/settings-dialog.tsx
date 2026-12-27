"use client";
import { Music2, Volume2 } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { useAudio } from "./audio-provider";
export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { settings, toggle } = useAudio();
  return <Dialog title="Поставки" open={open} onClose={onClose}>
    <p className="dialog-intro">Твој ритам. Твоја игра.</p>
    {([{ key: "music", label: "Позадинска музика", icon: Music2, description: "Музиката ќе биде додадена наскоро. Во моментов не се репродуцира." }, { key: "effects", label: "Звучни ефекти", icon: Volume2, description: "Кратки звуци при притискање на копчињата." }] as const).map(({ key, label, icon: Icon, description }) => <div className="setting-row" key={key}>
      <Icon size={23} aria-hidden="true" /><div><span id={`${key}-label`}>{label}</span><p id={`${key}-description`}>{description}</p></div>
      <button type="button" role="switch" className="switch" aria-checked={settings[key]} aria-labelledby={`${key}-label`} aria-describedby={`${key}-description`} onClick={() => toggle(key)}><span /></button>
    </div>)}
    <p className="settings-note">Поставките се зачувуваат на овој уред.</p>
  </Dialog>;
}

